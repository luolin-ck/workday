import {describe,it,expect,vi,afterEach} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {MeetingCommand,MeetingMinute} from '../../src/shared/meeting-records';
import type {Meeting} from '../../src/shared/types';
import {meetingCommand} from '../../src/main/meetings/commands';
import {MeetingDatabase} from '../../src/main/meetings/database';
import type {CaptureEvents} from '../../src/main/meetings/capture';
import {MeetingController} from '../../src/main/meetings/controller';
import {MeetingModels} from '../../src/main/meetings/pack';
import {alignSpeech} from '../../src/main/meetings/align';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const end of cleanup.splice(0).reverse())await end()});
const testFile={name:'model',url:'https://example.org/model',size:3,sha:createHash('sha256').update('abc').digest('hex')};
async function setup(probe=async()=>{}){
 const dir=await mkdtemp(path.join(tmpdir(),'workday-voice-'));
 cleanup.push(()=>rm(dir,{force:true,recursive:true}));
 const fetch=vi.fn(async(_url:string,_signal:AbortSignal)=>new Response('abc'));
 const models=new MeetingModels(dir,fetch,probe,[testFile],true);
 await models.init();
 return {dir,models,fetch};
}
describe('optional meeting models',()=>{
 it('retries a failed startup locally and never marks the untested pack installed',async()=>{
  const probe=vi.fn(async()=>{}).mockRejectedValueOnce(new Error('private path'));
  const {models,fetch}=await setup(probe);
  await models.install();
  expect(models.state.status).toBe('failed');
  expect(models.state.error).not.toContain('private path');
  await expect(models.verify()).rejects.toThrow();
  await models.install();
  expect(models.state.status).toBe('installed');
  expect(probe).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it('rechecks cached bytes before retry and clears the retry files on quit',async()=>{
  const probe=vi.fn(async()=>{throw new Error()});
  const {models,fetch}=await setup(probe);
  const cached=path.join(models.root+'.part','model');
  await models.install();
  expect(await readFile(cached,'utf8')).toBe('abc');
  await writeFile(cached,'xyz');
  await models.install();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await readFile(cached,'utf8')).toBe('abc');
  await models.dispose();
  await expect(readFile(cached)).rejects.toMatchObject({code:'ENOENT'});
 });
 it('distinguishes saving failures from engine failures and can retry without a download',async()=>{
  const {models,fetch}=await setup();
  await writeFile(models.root,'occupied');
  await models.install();
  expect(models.state.error).toContain('保存');
  expect(await readFile(models.root,'utf8')).toBe('occupied');
  await rm(models.root);
  await models.install();
  expect(models.state.status).toBe('installed');
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it('locks the installed package before asynchronously removing it',async()=>{
  const {models}=await setup();
  await models.install();
  const removing=models.remove();
  expect(models.state.status).not.toBe('installed');
  await expect(models.verify()).rejects.toThrow();
  await removing;
  expect(models.state.status).toBe('absent');
 });
 it('keeps the package absent until requested and checks content before use',async()=>{
  const {models,fetch}=await setup();
  expect(fetch).not.toHaveBeenCalled();
  expect(models.state.status).toBe('absent');
  fetch.mockResolvedValueOnce(new Response('bad'));
  await models.install();
  expect(models.state.status).toBe('failed');
  await models.install();
  expect(models.state.status).toBe('installed');
  expect(await readFile(path.join(models.root,'model'),'utf8')).toBe('abc');
  await writeFile(path.join(models.root,'model'),'xyz');
  await expect(models.verify()).rejects.toThrow();
  await models.remove();
  expect(models.state.status).toBe('absent');
 });
 it('discards a cancelled transfer even when it resolves after cancellation',async()=>{
  const {models,fetch}=await setup();
  let resolve!:(r:Response)=>void;
  fetch.mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
  const installation=models.install();
  await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));
  models.cancel();resolve(new Response('abc'));await installation;
  expect(models.state.status).toBe('absent');
  await expect(readFile(path.join(models.root,'model'))).rejects.toThrow();
 });
});
describe('meeting time alignment',()=>{
 it('splits text on clear speaker changes and keeps overlaps unassigned',()=>{
  const a=Array(40).fill(1),b=Array(40).fill(2);
  const words={text:'可以开始',tokens:['可','以','开','始'],timestamps:[0,0.2,0.4,0.6],start_time:0};
  const parts=alignSpeech(words,[...a,...b],0,800);
  expect(parts.map(p=>[p.text,p.speaker])).toEqual([['可以','发言人 1'],['开始','发言人 2']]);
  expect(alignSpeech({...words,timestamps:[]},[...a,...b],0,800)[0].uncertain).toBe(true);
  expect(alignSpeech(words,Array(80).fill(-1),0,800)[0].uncertain).toBe(true);
 });
});
const meeting:Meeting={id:'review',title:'项目评审',start:new Date(995000).toISOString(),end:new Date(1010000).toISOString(),allDay:false,startDate:null,endDate:null};
const target={model:{sourceId:crypto.randomUUID(),modelId:'synthetic'},configVersion:7};
async function fixture(makeReview?:Parameters<typeof MeetingController.open>[7],getTarget?:Parameters<typeof MeetingController.open>[8]){
 const {dir,models}=await setup();
 let feed!:CaptureEvents, time=1000000;
 const stop=vi.fn(async()=>{});
 const start=vi.fn((e:CaptureEvents)=>{feed=e;return {stop}});
 const writer=vi.fn<Parameters<typeof MeetingController.open>[3]>(async()=>[]);
 const resolveMeeting=vi.fn(async(candidate:Meeting)=>candidate);
 const notify=vi.fn<Parameters<typeof MeetingController.open>[4]>();
 const controller=await MeetingController.open(dir,models,start,writer,notify,resolveMeeting,()=>time,makeReview,getTarget);
 cleanup.push(()=>controller.dispose());
 const run=(cmd:MeetingCommand)=>controller.command(cmd);
 return {dir,models,controller,run,start,writer,resolveMeeting,stop,notify,feed:()=>feed,tick:(ms:number)=>time+=ms};
}
describe('background meeting minutes',()=>{
 function deferred<T>(){
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(r=>{resolve=r});
  return {promise,resolve};
 }
 const say=(f:Awaited<ReturnType<typeof fixture>>,text='周一复查')=>{
  f.tick(500);
  f.feed().speech({text,speaker:'voice',startMs:0,endMs:500});
 };
 it('cuts off live updates at finish, preserves queued final text, and never adds processing time to the last fragment',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  const feed=f.feed(),drain=deferred<void>();
  feed.ready('模拟');f.tick(4200);
  feed.partial('最后一句');
  f.stop.mockImplementationOnce(()=>drain.promise);
  const onActivity=f.controller.activity=vi.fn();
  f.notify.mockClear();
  const finishing=(await f.run({type:'finish',id})).active;
  const stopRequested=f.stop.mock.calls.length;
  f.tick(12000);
  feed.level(.9);
  feed.speech({speaker:'A',text:'已收音的末句',startMs:1800,endMs:2900});
  feed.partial('还没定稿的尾句');
  const during=f.controller.state().active;
  drain.resolve();
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const record=(await f.run({type:'open',id})).detail!;
  expect(stopRequested).toBe(1);
  expect(f.stop.mock.invocationCallOrder[0]).toBeLessThan(f.notify.mock.invocationCallOrder[0]);
  expect(f.stop).toHaveBeenCalledWith(true);
  for(const a of [finishing,during])expect(a).toMatchObject({status:'finishing',durationMs:4200,level:0,partial:''});
  expect(onActivity).not.toHaveBeenCalled();
  expect(record.turns.map(t=>t.text)).toEqual(['已收音的末句','还没定稿的尾句']);
  expect(record.turns.at(-1)).toMatchObject({uncertain:true,endMs:4200});
  expect(Date.parse(record.endedAt!)-Date.parse(record.startedAt)).toBe(4200);
 });
 it('timestamps a failed tail flush at the stop click even when draining takes time',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('模拟');f.tick(3000);
  f.stop.mockImplementationOnce(async()=>{f.tick(18000);throw Error('drain')});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const record=(await f.run({type:'open',id})).detail!;
  expect(record.turns.at(-1)).toMatchObject({kind:'gap',startMs:3000,endMs:3000});
 });
 it('summarizes exactly once after speaker review, closes the finished record and never blocks the next recording',async()=>{
  const review={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[[0,800,2],[800,1800,1]] as [number,number,number][])};
  const f=await fixture(()=>review,()=>target);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');f.tick(2000);f.feed().audio?.(Buffer.alloc(64000));
  f.feed().speech({text:'我来。好，我确认。',speaker:'voice',startMs:0,endMs:1800},[{at:3,startMs:800}]);
  await f.run({type:'speakerCount',id,count:2});
  await f.run({type:'open',id});
  const response=deferred<MeetingMinute[]>();
  f.writer.mockReturnValueOnce(response.promise);
  const closing=await f.run({type:'finish',id});
  expect(closing.detail).toBeNull();
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  expect(f.writer).toHaveBeenCalledOnce();
  const [sent,model,configVersion]=f.writer.mock.calls[0];
  expect({model,configVersion}).toEqual(target);
  expect(sent.endedAt).toBeTruthy();
  expect(sent.turns.map(t=>t.text)).toEqual(['我来。','好，我确认。']);
  expect(new Set(sent.turns.map(t=>t.speaker)).size).toBe(2);
  expect(review.dispose.mock.invocationCallOrder[0]).toBeLessThan(f.writer.mock.invocationCallOrder[0]);
  const pending=(await f.run({type:'open',id})).detail!;
  expect(pending.generating).toBe(true);
  await expect(f.run({type:'summarize',...target,id,version:pending.version})).rejects.toThrow();
  await f.run({type:'open',id:null});
  const next=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');await f.run({type:'open',id:next.id});
  response.resolve([{kind:'概览',text:'已确认分工。',turnIds:[sent.turns[1].id]}]);
  await new Promise(r=>setImmediate(r));
  expect(f.controller.state().detail?.id).toBe(next.id);
  expect((await f.run({type:'open',id})).detail?.minutes[0].kind).toBe('概览');
  await f.run({type:'finish',id:next.id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  expect(f.controller.state().detail?.id).toBe(id);
  expect(f.writer).toHaveBeenCalledOnce();
 });
 it('keeps a model failure local to its record and allows retry',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');say(f);
  f.writer.mockRejectedValueOnce(Error('private'));
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
  expect(f.controller.state().detail).toBeNull();
  expect(f.controller.state().error).toBeUndefined();
  const d=(await f.run({type:'open',id})).detail!;
  expect(d.minutes[0].text).toBe('周一复查');
  expect(d.minutesError).toMatch(/失败/);
  expect(d.minutesError).not.toMatch(/private/);
  f.writer.mockResolvedValueOnce([{kind:'概览',text:'周一复查。',turnIds:[d.turns[0].id]}]);
  await f.run({type:'summarize',...target,id,version:d.version});
  await vi.waitFor(()=>expect(f.controller.state().detail?.minutes[0].kind).toBe('概览'));
 });
 it('pins the selected source, model and version before calendar lookup and keeps the lock across pauses',async()=>{
  let choice:typeof target|undefined;
  const f=await fixture(undefined,()=>choice);await f.models.install();
  for(const replacement of [target,{...target,configVersion:8},{...target,model:{...target.model,modelId:'other'}},
    {...target,model:{...target.model,sourceId:crypto.randomUUID()}},undefined]){
   choice=replacement===target?undefined:target;
   const starting=f.run({type:'start',meeting});
   choice=replacement;
   const {id}=(await starting).active!;
   f.feed().ready('测试');say(f);await f.run({type:'pause',id});
   await f.run({type:'resume',id});f.feed().ready('测试');
   await f.run({type:'finish',id});
   await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
   expect(f.writer).not.toHaveBeenCalled();
   const record=(await f.run({type:'open',id})).detail!;
   expect(record.minutes[0].text).toBe('周一复查');
   expect(record.minutesError).toContain('模型');
  }
 });
 it('persists opting out, and re-enabling never sends a meeting already in progress',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  expect(f.controller.state().autoMinutes).toBe(true);
  for(const toggleAtStart of [false,true]){
   if(toggleAtStart)await f.run({type:'autoMinutes',enabled:false});
   const {id}=(await f.run({type:'start',meeting})).active!;
   f.feed().ready('测试');say(f);
   if(!toggleAtStart)await f.run({type:'autoMinutes',enabled:false});
   await f.run({type:'autoMinutes',enabled:true});
   await f.run({type:'finish',id});
   await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
   expect(f.writer).not.toHaveBeenCalled();
  }
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');say(f);await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.writer).toHaveBeenCalledOnce());
  await f.run({type:'autoMinutes',enabled:false});
  await f.controller.dispose();
  const next=await MeetingController.open(f.dir,f.models,f.start,f.writer,()=>{},f.resolveMeeting,Date.now,undefined,()=>target);
  cleanup.push(()=>next.dispose());
  expect(next.state().autoMinutes).toBe(false);
 });
 it('does not send notes, cancelled recordings, or unfinished meetings on quit',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  const start=async()=>(await f.run({type:'start',meeting})).active!.id;
  await f.run({type:'cancelStart',id:await start()});
  const id=await start();f.feed().ready('测试');await f.run({type:'note',id,text:'仅手记'});
  await f.run({type:'finish',id});await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
  await start();f.feed().ready('测试');say(f);await f.controller.dispose();
  expect(f.writer).not.toHaveBeenCalled();
 });
 it('drops the pending target if the user opts out or the window crashes while draining',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  for(const reason of ['off','crash']){
   await f.run({type:'autoMinutes',enabled:true});
   const {id}=(await f.run({type:'start',meeting})).active!;
   f.feed().ready('测试');say(f);
   const gate=deferred<void>();
   f.stop.mockReturnValueOnce(gate.promise);
   await f.run({type:'finish',id});
   if(reason==='off')await f.run({type:'autoMinutes',enabled:false});
   else f.controller.interrupt('窗口意外关闭');
   gate.resolve();
   await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
   expect(f.writer).not.toHaveBeenCalled();
   expect((await f.run({type:'open',id})).detail?.minutes[0].text).toBe('周一复查');
  }
 });
 it('retains local minutes on a failed background save, even when no detail was visible',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');say(f);
  const response=deferred<MeetingMinute[]>();
  f.writer.mockReturnValueOnce(response.promise);
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.writer).toHaveBeenCalledOnce());
  const d=(await f.run({type:'open',id})).detail!;
  expect(d.generating).toBe(true);
  expect(d.minutesError).toBeUndefined();
  await f.run({type:'open',id:null});
  const save=vi.spyOn(MeetingDatabase.prototype,'save').mockImplementationOnce(()=>{throw Error('disk')});
  try{
   response.resolve([{kind:'概览',text:'生成的纪要',turnIds:[d.turns[0].id]}]);
   await vi.waitFor(()=>expect(f.controller.busy).toBe(false));
  }finally{save.mockRestore()}
  expect(f.controller.state().error).toBeUndefined();
  const reopened=(await f.run({type:'open',id})).detail!;
  expect(reopened.minutes[0].text).toBe('周一复查');
  expect(reopened.minutesError).toMatch(/重试/);
 });
 it('cancels only the affected task when two background summaries are invalidated by edits or deletion',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  async function start(){
   const {id}=(await f.run({type:'start',meeting})).active!;
   f.feed().ready('测试');say(f);
   const response=deferred<MeetingMinute[]>();
   f.writer.mockReturnValueOnce(response.promise);
   await f.run({type:'finish',id});
   await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
   const [record,,,signal]=f.writer.mock.calls.at(-1)!;
   return {id,version:record.version,turnId:record.turns[0].id,signal,
    finish:()=>response.resolve([{kind:'概览',text:'不应保存',turnIds:[record.turns[0].id]}])};
  }
  const a=await start(),b=await start();
  await f.run({type:'open',id:a.id});
  await f.run({type:'revise',id:a.id,version:a.version,turnId:a.turnId,text:'改至周二'});
  expect(a.signal.aborted).toBe(true);
  expect(b.signal.aborted).toBe(false);
  await f.run({type:'open',id:b.id});
  await f.run({type:'delete',id:b.id,version:b.version});
  expect(b.signal.aborted).toBe(true);
  b.finish();a.finish();await new Promise(r=>setImmediate(r));
  expect(f.controller.busy).toBe(false);
  expect(f.controller.state().records.map(r=>r.id)).toEqual([a.id]);
  const edited=(await f.run({type:'open',id:a.id})).detail!;
  expect(edited.turns[0].text).toBe('改至周二');
  expect(edited.minutes[0].text).toBe('周一复查');
 });
 it('aborts a pending writer on exit and permits only a manual retry after restart',async()=>{
  const f=await fixture(undefined,()=>target);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');say(f);
  const response=deferred<MeetingMinute[]>();
  f.writer.mockReturnValueOnce(response.promise);
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.writer).toHaveBeenCalledOnce());
  await f.controller.dispose();
  expect(f.writer.mock.calls[0][3].aborted).toBe(true);
  response.resolve([]);
  const next=await MeetingController.open(f.dir,f.models,f.start,f.writer,()=>{},f.resolveMeeting,Date.now,undefined,()=>target);
  cleanup.push(()=>next.dispose());
  expect((await next.command({type:'open',id})).detail?.minutesError).toMatch(/重试/);
  expect(f.writer).toHaveBeenCalledOnce();
  expect(f.controller.busy).toBe(false);
 });
 it('previews the complete current transcript with stable IDs, anonymous speakers and the recording clock',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');
  const long='长'.repeat(200)+'完整结尾';
  f.tick(2000);
  f.feed().speech({text:long,speaker:'voice',startMs:800,endMs:1200});
  f.feed().speech({text:'最早',speaker:'voice',startMs:100,endMs:500});
  f.feed().speech({text:'待修改',speaker:'voice',startMs:1300,endMs:1800});
  const d=(await f.run({type:'open',id})).detail!;
  await f.run({type:'revise',id,turnId:d.turns[2].id,version:d.version,text:'三',speaker:'私密姓名'});
  await f.run({type:'pause',id});f.tick(60000);
  await f.run({type:'resume',id});f.feed().ready('测试');
  say(f,'恢复后');
  await f.run({type:'note',id,text:'私人笔记'});f.feed().partial('尚未提交');
  const last=f.controller.state().detail!.turns.find(t=>t.text==='恢复后')!;
  expect(f.controller.preview()).toEqual([
   {id:d.turns[0].id,startMs:100,speaker:'发言人 1',text:'最早'},
   {id:d.turns[1].id,startMs:800,speaker:'发言人 1',text:long},
   {id:d.turns[2].id,startMs:1300,speaker:'未知发言人',text:'三'},
   {id:last.id,startMs:2000,speaker:'发言人 2',text:'恢复后'},
  ]);
  await f.run({type:'finish',id});
  expect(f.controller.preview()).toEqual([]);
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  await f.run({type:'start',meeting});f.feed().ready('测试');
  expect(f.controller.preview()).toEqual([]);
 });
 it('never includes uncommitted speech after a failed save',async()=>{
  const f=await fixture();await f.models.install();
  await f.run({type:'start',meeting});f.feed().ready('测试');say(f,'已提交');
  const save=vi.spyOn(MeetingDatabase.prototype,'save').mockImplementationOnce(()=>{throw Error('disk')});
  try{say(f,'写入失败')}finally{save.mockRestore()}
  expect(f.controller.state().active?.status).toBe('interrupted');
  expect(f.controller.preview().map(t=>t.text)).toEqual(['已提交']);
 });
});
describe('private meeting lifecycle',()=>{
 it('revisits merged speech on word boundaries before writing minutes and never persists the analysis',async()=>{
  const review={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[[0,800,2],[800,1800,1]] as [number,number,number][])};
  const f=await fixture(()=>review);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('内置');f.tick(2000);
  f.feed().audio?.(Buffer.alloc(64000,23));
  f.feed().speech({text:'我来。好，我确认。',speaker:'发言人 1',startMs:0,endMs:1800},[{at:3,startMs:800}]);
  const original=(await f.run({type:'open',id})).detail!.turns[0].id;
  await f.run({type:'speakerCount',id,count:2});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const d=(await f.run({type:'open',id})).detail!;
  expect(d.turns.map(t=>t.text)).toEqual(['我来。','好，我确认。']);
  expect(d.turns[0].id).toBe(original);
  expect(d.turns[1].speaker).not.toBe(d.turns[0].speaker);
  expect(d.minutes.some(m=>m.turnIds.includes(d.turns[1].id))).toBe(true);
  expect(JSON.stringify(d)).not.toMatch(/anchors|speakerCount|embedding|samples|voiceprint|audio/);
  expect(review.finish).toHaveBeenCalledWith(2);
  expect(review.dispose).toHaveBeenCalledTimes(1);
 });
 it('releases a failed review, keeps the live transcript and does not leak native errors',async()=>{
  const review={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>{throw Error('private')})};
  const f=await fixture(()=>review);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('麦克风');f.feed().audio?.(Buffer.alloc(20));
  f.feed().speech({text:'原句',speaker:'发言人 1',startMs:0,endMs:500});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  expect((await f.run({type:'open',id})).detail?.turns[0].text).toBe('原句');
  expect(f.controller.state().detail?.reviewIncomplete).toBe(true);
  expect(f.controller.state().error).toBeUndefined();
  expect(f.controller.state().records[0]).not.toHaveProperty('reviewIncomplete');
  expect(review.dispose).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.controller.state())).not.toContain('private');
 });
 it('keeps a single review over a pause but clears it upon interruption',async()=>{
  const review={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[])};
  const f=await fixture(()=>review);await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  const first=f.feed();first.ready('麦克风');first.audio?.(Buffer.alloc(640));
  f.tick(20);await f.run({type:'pause',id});
  expect(review.pause).toHaveBeenCalledOnce();
  first.audio?.(Buffer.alloc(640));
  expect(review.write).toHaveBeenCalledOnce();
  f.tick(2500);await f.run({type:'resume',id});
  f.feed().ready('麦克风');f.feed().audio?.(Buffer.alloc(640));
  expect(review.write).toHaveBeenLastCalledWith(expect.any(Buffer),2520);
  f.controller.interrupt('设备已断开');
  expect(review.dispose).toHaveBeenCalledOnce();
  await f.run({type:'finish',id});
  expect(review.finish).not.toHaveBeenCalled();
 });
 it('starts a fresh review after device loss and keeps the interrupted section intact',async()=>{
  const old={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[])};
  const resumed={...old,write:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[[3000,3800,2],[3800,4800,1]] as [number,number,number][])};
  const f=await fixture(vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(resumed));await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');f.feed().audio?.(Buffer.alloc(32000));
  f.feed().speech({text:'已经保存',speaker:'发言人 1',startMs:0,endMs:1000});
  f.tick(1000);f.controller.interrupt('休眠');
  expect(old.dispose).toHaveBeenCalledOnce();
  f.tick(2000);await f.run({type:'resume',id});
  f.feed().ready('测试');f.feed().audio?.(Buffer.alloc(64000));
  f.feed().speech({text:'收到。谢谢。',speaker:'发言人 1',startMs:0,endMs:1800},[{at:3,startMs:800}]);
  f.tick(2000);
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  expect(resumed.write).toHaveBeenCalledWith(expect.any(Buffer),3000);
  expect(resumed.dispose).toHaveBeenCalledOnce();
  const speech=(await f.run({type:'open',id})).detail!.turns.filter(t=>t.kind==='speech');
  expect(speech.map(t=>t.text)).toEqual(['已经保存','收到。','谢谢。']);
  expect(new Set(speech.map(t=>t.speaker)).size).toBe(3);
 });
 it('drops meeting features immediately on app exit without starting another review while draining',async()=>{
  const review={write:vi.fn(),pause:vi.fn(),dispose:vi.fn(),finish:vi.fn(async()=>[])};
  const factory=vi.fn(()=>review);
  const f=await fixture(factory);await f.models.install();
  await f.run({type:'start',meeting});
  f.feed().ready('测试');f.feed().audio?.(Buffer.alloc(640));
  f.stop.mockImplementationOnce(async()=>{f.feed().audio?.(Buffer.alloc(640))});
  await f.controller.dispose();
  expect(factory).toHaveBeenCalledOnce();
  expect(review.write).toHaveBeenCalledOnce();
  expect(review.dispose).toHaveBeenCalledOnce();
  expect(review.finish).not.toHaveBeenCalled();
 });
 it('uses a per-meeting speaker target across pauses without saving it to the record',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('内置');
  await expect(f.run({type:'speakerCount',id:crypto.randomUUID(),count:2})).rejects.toThrow();
  expect((await f.run({type:'speakerCount',id,count:3})).active?.speakerCount).toBe(3);
  await f.run({type:'pause',id});
  await f.run({type:'speakerCount',id,count:2});
  expect((await f.run({type:'resume',id})).active?.speakerCount).toBe(2);
  f.feed().ready('内置');
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  expect((await f.run({type:'open',id})).detail).not.toHaveProperty('speakerCount');
  expect((await f.run({type:'start',meeting})).active?.speakerCount??0).toBe(0);
 });
 it('shows the live timer and volume while catching up, then clears the temporary hint',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  const source=f.feed();
  source.ready('麦克风');source.buffering?.(true);
  f.tick(3100);source.level(.5);
  expect(f.controller.state().active).toMatchObject({status:'recording',durationMs:3100,level:.5,message:'转写准备中'});
  source.buffering?.(false);
  expect(f.controller.state().active?.message).toBeUndefined();
  await f.run({type:'pause',id});await f.run({type:'resume',id});
  f.feed().ready('麦克风');f.feed().buffering?.(true);
  source.buffering?.(false);
  expect(f.controller.state().active?.message).toBe('转写准备中');
  await f.run({type:'pause',id});
  const record=(await f.run({type:'open',id})).detail!;
  expect(record.turns.at(-1)?.text).toContain('未转写');
 });
 it.each(['start','show'])('rejects %s without a selected meeting',type=>{
  expect(meetingCommand.safeParse({type,meeting:null}).success).toBe(false);
  expect(meetingCommand.safeParse({type,meeting:{...meeting,id:' '}}).success).toBe(false);
  expect(meetingCommand.safeParse({type,meeting}).success).toBe(true);
 });
 it('requires an existing meeting before opening the microphone and uses the calendar title',async()=>{
  const f=await fixture();await f.models.install();
  f.resolveMeeting.mockRejectedValueOnce(new Error('会议已删除')).mockResolvedValueOnce(meeting);
  await expect(f.run({type:'start',meeting})).rejects.toThrow('会议已删除');
  expect(f.start).not.toHaveBeenCalled();
  expect(f.controller.state()).toMatchObject({active:null,records:[]});
  const state=await f.run({type:'start',meeting:{...meeting,title:'旧标题'}});
  expect(state.active).toMatchObject({meetingId:meeting.id,title:meeting.title});
  expect(f.start).toHaveBeenCalledTimes(1);
 });
 it('blocks duplicate starts during calendar lookup and drops stale replies after suspend',async()=>{
  const f=await fixture();await f.models.install();
  let release!:(m:Meeting)=>void;
  f.resolveMeeting.mockImplementationOnce(()=>new Promise<Meeting>(r=>{release=r}));
  const request=f.run({type:'start',meeting});
  expect(f.controller.busy).toBe(true);
  expect(f.controller.recordingMeetingId).toBe(meeting.id);
  await expect(f.run({type:'start',meeting})).rejects.toThrow(/已有/);
  expect(f.start).not.toHaveBeenCalled();
  f.controller.interrupt('休眠');
  expect(f.controller.recordingMeetingId).toBeUndefined();
  release(meeting);
  await expect(request).rejects.toThrow();
  expect(f.controller.busy).toBe(false);
  expect(f.start).not.toHaveBeenCalled();
  expect((await f.run({type:'start',meeting})).active?.meetingId).toBe(meeting.id);
 });
 it('keeps old unlinked transcripts readable and never resumes them',async()=>{
  const {dir,models}=await setup();
  const db=await MeetingDatabase.open(dir);
  const id=crypto.randomUUID();
  const turn={id:crypto.randomUUID(),kind:'note' as const,text:'会后补记',startMs:0,endMs:0,speaker:''};
  db.save({id,meetingId:null,title:'临时会议',version:1,startedAt:meeting.start,endedAt:meeting.end,durationMs:0,
    turns:[turn],minutes:[],minutesStale:false,names:{}},[turn]);
  db.close();
  const start=vi.fn(()=>({stop:async()=>{}}));
  const controller=await MeetingController.open(dir,models,start,async()=>[],()=>{},async m=>m);
  cleanup.push(()=>controller.dispose());
  expect((await controller.command({type:'open',id})).detail).toMatchObject({meetingId:null,turns:[turn]});
  await expect(controller.command({type:'resume',id})).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
 });
 it('does not resend old transcript text for level or draft changes',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试麦克风');f.tick(1000);
  f.feed().speech({startMs:0,endMs:500,speaker:'发言人 1',text:'完整记录'});
  await f.run({type:'open',id});
  const changed=vi.fn();f.controller.activity=changed;
  f.feed().level(0.9);f.feed().partial('实时变化');
  expect(changed).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(changed.mock.calls)).not.toContain('完整记录');
  expect(f.controller.state().detail?.turns[0].text).toBe('完整记录');
 });
 it('recovers committed words after an abrupt exit, without resuming input',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('外接');f.tick(2500);
  f.feed().speech({startMs:0,endMs:2000,speaker:'发言人 1',text:'已提交'});
  const other=await mkdtemp(path.join(tmpdir(),'workday-voice-snapshot-'));
  cleanup.push(()=>rm(other,{force:true,recursive:true}));
  await writeFile(path.join(other,'records.sqlite'),await readFile(path.join(f.dir,'records.sqlite')));
  const next=await MeetingController.open(other,f.models,f.start,f.writer,()=>{},f.resolveMeeting,Date.now,undefined,()=>target);
  cleanup.push(()=>next.dispose());
  const d=await next.command({type:'open',id});
  expect(d.detail?.turns.map(t=>t.kind)).toEqual(['speech','gap']);
  expect(d.detail?.endedAt).toBeTruthy();
  expect(d.active).toBeNull();expect(f.start).toHaveBeenCalledTimes(1);
  expect(f.writer).not.toHaveBeenCalled();
 });
 it('marks uncertain tails and never sends unfinished fragments as settled points',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('麦克风');f.tick(3500);f.feed().partial('临时识别');
  await f.run({type:'pause',id});f.tick(2000);
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const r=(await f.run({type:'open',id})).detail!;
  expect(r.turns[0].uncertain).toBe(true);
  expect(r.minutes[0].kind).toBe('待确认');
  expect(r.turns[1]).toMatchObject({kind:'gap',startMs:3500,endMs:5500});
 });
 it('offers a private note after permission denial and never asks for input again',async()=>{
  const f=await fixture();await f.models.install();
  await f.run({type:'start',meeting});f.feed().error('麦克风权限被拒绝');
  const after=await f.run({type:'saveNote',text:'线下补记'});
  expect(after.active).toBeNull();expect(after.detail?.turns[0]).toMatchObject({kind:'note',text:'线下补记'});
  expect(after.detail?.minutes).toEqual([]);
  expect(f.start).toHaveBeenCalledTimes(1);
 });
 it('keeps recording at the scheduled end and only notifies once the time is up',async()=>{
  const f=await fixture();await f.models.install();
  await f.run({type:'start',meeting});f.feed().ready('麦克风');
  f.tick(12000);f.feed().level(0.8);
  expect(f.controller.state().active).toMatchObject({status:'recording',message:expect.stringContaining('日程')});
 });
 it('rejects unsupported payloads, absent pack and a delayed permission response after cancellation',async()=>{
  const f=await fixture();
  await expect(f.run({type:'start',meeting})).rejects.toThrow();
  await expect(f.run({type:'install',url:'http://example.org'} as MeetingCommand)).rejects.toThrow();
  expect(f.start).not.toHaveBeenCalled();
  await f.models.install();
  const id=(await f.run({type:'start',meeting})).active!.id;
  const feed=f.feed();
  await f.run({type:'cancelStart',id});
  feed.ready('内置');feed.partial('迟到');
  expect((await f.run({type:'state'})).active).toBeNull();
  expect(f.stop).toHaveBeenCalled();
 });
 it('stops at pause, ignores old input, keeps elapsed time and history across uninstall, edits and deletion',async()=>{
  const f=await fixture();await f.models.install();
  const {id}= (await f.run({type:'start',meeting})).active!;
  const old=f.feed();old.ready('外接');f.tick(1000);
  expect(f.controller.recordingMeetingId).toBe(meeting.id);
  old.speech({startMs:0,endMs:800,speaker:'发言人 1',text:'先试用'});
  await expect(f.run({type:'start',meeting})).rejects.toThrow();
  await f.run({type:'pause',id});f.tick(5000);
  expect(f.controller.recordingMeetingId).toBe(meeting.id);
  await expect(f.run({type:'remove'})).rejects.toThrow();
  old.partial('不该出现');
  await f.run({type:'resume',id});
  f.feed().ready('内置');f.tick(1500);
  old.speech({startMs:1000,endMs:1100,speaker:'A',text:'不该出现'});
  f.feed().speech({startMs:0,endMs:1000,speaker:'发言人 1',text:'下周再看'});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const d=(await f.run({type:'open',id})).detail!;
  expect(f.controller.recordingMeetingId).toBeUndefined();
  expect(d.durationMs).toBe(2500);expect(d.turns.map(t=>t.kind)).toEqual(['speech','gap','speech']);
  expect(d.turns[2].startMs).toBe(6000);
  expect(d.turns[2].speaker).toBe('发言人 2');
  expect(f.writer).not.toHaveBeenCalled();
  const edited=(await f.run({type:'revise',id,turnId:d.turns[0].id,version:d.version,text:'修改'})).detail!;
  expect(edited.minutesStale).toBe(true);
  await expect(f.run({type:'delete',id,version:d.version})).rejects.toThrow();
  await f.run({type:'remove'});
  expect((await f.run({type:'open',id})).detail!.turns[0].text).toBe('修改');
  await f.run({type:'delete',id,version:edited.version});
  expect(f.controller.state().records).toHaveLength(0);
 });
 it('keeps local citations through split, merge, edits and reopening; leaves unrelated minutes intact',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('外接');f.tick(2500);
  f.feed().speech({startMs:0,endMs:800,speaker:'发言人 1',text:'先试用再说'});
  f.feed().speech({startMs:900,endMs:1700,speaker:'发言人 2',text:'下周复查'});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const record=(await f.run({type:'open',id})).detail!;
  const turnId=record.turns[0].id;
  const split=(await f.run({type:'split',id,version:record.version,turnId,at:3})).detail!;
  expect(split.turns.map(t=>t.text)).toEqual(['先试用','再说','下周复查']);
  expect(split.minutes[0].turnIds).toEqual([turnId,split.turns[1].id]);
  expect(split.minutes[0].stale).toBe(true);expect(split.minutes[1].stale).toBeFalsy();
  await f.run({type:'merge',id,version:split.version,turnId});
  const after=(await f.run({type:'open',id})).detail!;
  expect(after.turns.map(t=>t.text)).toEqual(['先试用再说','下周复查']);
  expect(after.minutes[0].turnIds).toEqual([turnId]);
  await expect(f.run({type:'merge',id,version:after.version,turnId:after.turns[1].id})).rejects.toThrow();
 });
 it('keeps a complete document on empty regeneration, with traceable diagram through a revision',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('测试');f.tick(2000);
  f.feed().speech({startMs:0,endMs:1500,speaker:'发言人 1',text:'先测试，再发布。'});
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const read=async()=>(await f.run({type:'open',id})).detail!;
  const record=await read();
  const turnIds=[record.turns[0].id];
  const minutes:MeetingMinute[]=[{kind:'概览',text:'团队讨论了发布顺序。',turnIds},
   {kind:'议题',heading:'如何推进',text:'发布前先测试。',turnIds},
   {kind:'逻辑图',text:'发布顺序',steps:['测试','发布'],turnIds}];
  const request={type:'summarize' as const,id,model:{modelId:'test',sourceId:crypto.randomUUID()},configVersion:1};
  expect(f.writer).not.toHaveBeenCalled();
  f.writer.mockResolvedValueOnce(minutes);
  await f.run({...request,version:record.version});
  await vi.waitFor(()=>expect(f.controller.state().detail?.generating).toBeFalsy());
  const saved=await read();
  expect(saved.minutes).toEqual(minutes);
  await f.run({...request,version:saved.version});
  await vi.waitFor(()=>expect(f.controller.state().detail?.generating).toBeFalsy());
  const failed=await read();
  expect(failed.minutes).toEqual(minutes);
  expect(failed.minutesError).toBeTruthy();
  await f.run({type:'revise',id,version:failed.version,turnId:turnIds[0],text:'暂缓发布。'});
  const edited=await read();
  expect(edited.minutes.every(m=>m.stale)).toBe(true);
  expect(edited.minutes[2].turnIds).toEqual(turnIds);
 });
 it('prevents a late summary from reviving a deleted record',async()=>{
  const f=await fixture();await f.models.install();
  const {id}=(await f.run({type:'start',meeting})).active!;
  f.feed().ready('麦克风');f.tick(2000);
  f.feed().speech({startMs:0,endMs:700,speaker:'发言人 1',text:'周一讨论'});
  f.feed().error('输入设备已改变');
  expect(f.controller.state().active?.status).toBe('interrupted');
  await f.run({type:'finish',id});
  await vi.waitFor(()=>expect(f.controller.state().active).toBeNull());
  const record=(await f.run({type:'open',id})).detail!;
  let resolve!:()=>void;
  f.writer.mockImplementationOnce(()=>new Promise<never[]>(r=>{resolve=()=>r([])}));
  await f.run({type:'summarize',id,version:record.version,model:{modelId:'test',sourceId:crypto.randomUUID()},configVersion:1});
  await f.run({type:'delete',id,version:record.version});
  resolve();await new Promise(r=>setImmediate(r));
  expect(f.controller.state().records).toHaveLength(0);
  await expect(f.run({type:'open',id})).rejects.toThrow();
 });
});
