import {describe,it,expect,vi,afterEach} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createTurnFixture} from '../fixtures/codex-turn';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {emptyContext,type Message} from '../../src/shared/types';
import {backupSchemas} from '../../src/main/storage/backup-schema';
import {MessageMeter} from '../../src/main/chat/message-metrics';
import {OPERATIONS} from '../../src/shared/api';
import {Settings} from 'luxon';

const normalized={inputTokens:100,outputTokens:20,totalTokens:120,cachedInputTokens:80,cacheWriteTokens:5};
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function fixture(){
 const dir=await fs.mkdtemp('/private/tmp/workday-metrics-test-'),store=await Store.open(path.join(dir,'workday.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();let backupFile:string|null=null;
 const dialogs={openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>backupFile,openBackup:async()=>backupFile,openExternal:async()=>{},openDirectory:async()=>{}};
 const host=createTurnFixture();const service=new AppService(store,credentials,dialogs,dir,host.run,{globalSkillRoot:null,globalHarnessRoot:null});cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const source=await service.call('sources.save',{name:'Metrics fixture',baseUrl:'https://metrics-fixture.invalid/v1',models:[{id:'fixture',name:'Fixture',supportsTools:true}]});
 const model={sourceId:source.id,modelId:'fixture'},conversation=await service.call('conversations.create',{projectId:null,date:null,model});
 const terminal=()=>new Promise<string>(resolve=>{const off=service.subscribe(e=>{if(['chatDone','chatFailed','chatCancelled'].includes(e.type)){off();resolve(e.type);}});});
 const send=async(context=emptyContext(),text='metrics fixture')=>{const done=terminal();const sent=await service.call('chat.send',{conversationId:conversation.id,text,model,context});return{...sent,done};};
 const assistant=()=>store.list<Message>('messages').filter(m=>m.role==='assistant').at(-1)!;
 return{host,dir,store,service,credentials,dialogs,source,model,conversation,terminal,send,assistant,setBackup:(file:string)=>backupFile=file};
}

describe('per-source token activity',()=>{
 it('checkpoints a second reported tool round before the next token, preserving it through interruption and failure',async()=>{
  const f=await fixture();
  let fail!:()=>void;
  const hold=new Promise<void>(resolve=>{fail=resolve;});
  f.host.reply(async t=>{
   t.onUsage?.(normalized);await t.onTool(randomUUID(),'workday_tasks_list',{});
   await t.onDelta('another round');
   t.onUsage?.({totalTokens:7});await t.onTool(randomUUID(),'workday_time',{});
   await hold;throw Error('final turn failed');
  });
  const sent=await f.send();
  try{
   await vi.waitFor(()=>expect(f.host.nativeTurns.length).toBe(4),{timeout:10000});
   const saved=(await f.service.backup()).rows.messages.find((m:any)=>m.role==='assistant');
   expect(saved.metrics.interrupted).toBe(true);
   expect(saved.metrics.activity.map((a:any)=>a.total)).toEqual([120,7]);
  }finally{fail();await sent.done;}
  expect(f.assistant().status).toBe('failed');
  expect(await f.service.call('sources.usage',{})).toEqual([{sourceId:f.source.id,days:[{date:expect.any(String),input:100,output:20,total:127}]}]);
 });
 it('groups saved replies by their original source and local day, including retries and partial reports, without adding cache twice',async()=>{
  const f=await fixture(),other=await f.service.call('sources.save',{name:'Unused',baseUrl:'https://other.invalid/v1',models:[]});
  const put=(at:string,usage:object,extra={} as object)=>f.store.put('messages',{
   id:randomUUID(),role:'assistant',status:'complete',createdAt:at,snapshot:{model:f.model},metrics:{startedAt:at,rounds:1,completedRounds:1,usage},...extra
  });
  await f.store.transaction(()=>{
   put('2026-11-01T06:30:00Z',{totalTokens:8});
   put('2026-11-01T07:30:00Z',normalized);
   put('2026-11-01T08:30:00Z',{inputTokens:6,outputTokens:2},{status:'failed'});
   put('2026-11-01T09:30:00Z',{inputTokens:4},{status:'cancelled'});
   put('2026-11-01T09:30:00Z',normalized,{role:'tool'});
   put('2026-11-01T09:30:00Z',normalized,{snapshot:{model:{sourceId:randomUUID()}}});
   put('2026-12-01T00:00:00Z',{cachedInputTokens:12});
  });
  const before=Settings.defaultZone;
  try{
   Settings.defaultZone='America/Los_Angeles';
   expect(await f.service.call('sources.usage',{})).toEqual([{sourceId:f.source.id,days:[
    {date:'2026-10-31',input:0,output:0,total:8},{date:'2026-11-01',input:110,output:22,total:132}
   ]},{sourceId:other.id,days:[]}]);
   expect(OPERATIONS).toContain('sources.usage');
  }finally{Settings.defaultZone=before;}
 });
 it('uses each actual route once across resumed work, including rounds that only report components',async()=>{
  const f=await fixture(),other=await f.service.call('sources.save',{name:'Reviewer',baseUrl:'https://review.invalid/v1',models:[]});
  const first=new MessageMeter();first.beginRound();first.observe(normalized);first.completeRound(f.source.id);
  const resumed=new MessageMeter(first.snapshot().activity);
  resumed.beginRound();resumed.observe({inputTokens:7,outputTokens:5});resumed.completeRound(other.id);
  resumed.beginRound();resumed.observe({totalTokens:3});resumed.completeRound(other.id);
  resumed.finish();
  const reply={id:randomUUID(),conversationId:f.conversation.id,requestId:randomUUID(),role:'assistant',content:'',status:'complete',createdAt:new Date().toISOString(),snapshot:{model:f.model},metrics:resumed.snapshot()};
  await f.store.transaction(()=>f.store.put('messages',backupSchemas.messages.parse(reply)));
  expect(await f.service.call('sources.usage',{})).toEqual([
   {sourceId:f.source.id,days:[{date:expect.any(String),input:100,output:20,total:120}]},
   {sourceId:other.id,days:[{date:expect.any(String),input:7,output:5,total:15}]}
  ]);
 });
});

describe('meter boundaries',()=>{
 it('uses monotonic duration despite wall-clock rollback and finalizes once',()=>{
  let now=100;vi.spyOn(performance,'now').mockImplementation(()=>now);vi.useFakeTimers({toFake:['Date']});
  try{vi.setSystemTime(new Date('2026-10-27T10:00:00Z'));const meter=new MessageMeter();now=1210;vi.setSystemTime(new Date('2026-10-27T09:00:00Z'));meter.finish();const ended=meter.snapshot();expect(ended.durationMs).toBe(1110);expect(ended.completedAt).toBe('2026-10-27T09:00:00.000Z');now=9000;meter.finish();expect(meter.snapshot()).toEqual(ended);}finally{vi.useRealTimers();}
 });
 it('preserves independent field coverage with missing whole rounds and safely omits overflow',()=>{
  const meter=new MessageMeter();meter.beginRound();meter.observe({inputTokens:Number.MAX_SAFE_INTEGER,outputTokens:0});meter.completeRound();meter.beginRound();meter.completeRound();meter.beginRound();meter.observe({inputTokens:1,totalTokens:2});meter.completeRound();meter.finish();
  expect(meter.snapshot()).toMatchObject({rounds:3,completedRounds:3,usage:{outputTokens:0,totalTokens:2},reportedRounds:{outputTokens:1,totalTokens:1}});expect(meter.snapshot().usage?.inputTokens).toBeUndefined();expect(meter.snapshot().reportedRounds?.inputTokens).toBeUndefined();
 });
});

describe('message metrics lifecycle',()=>{
 it('finishes a provider response with no usage without inventing token counters',async()=>{
  const f=await fixture();f.host.reply(t=>t.onDelta('fixture reply'));const sent=await f.send();expect(await sent.done).toBe('chatDone');const m=f.assistant();expect(m.content).toBe('fixture reply');expect(m.metrics).toMatchObject({rounds:2,completedRounds:2});expect(m.metrics?.durationMs).toBeGreaterThanOrEqual(0);expect(m.metrics?.usage).toBeUndefined();expect(m.metrics?.reportedRounds).toBeUndefined();
 });
 it.each(['complete','failed'] as const)('records image %s duration without invented text-model usage',async outcome=>{
  const f=await fixture();await f.service.call('sources.imageModels',{id:f.source.id,expectedVersion:f.source.version,imageModelIds:[f.model.modelId]});await f.service.call('settings.imageGeneration',{primary:f.model,fallback:null});vi.spyOn(f.service.images,'run').mockImplementation(async id=>{await new Promise(r=>setTimeout(r,20));if(outcome==='failed')throw new Error('fixture image error');return{...await f.service.images.load(id),stage:'complete',generation:'complete',media:[]};});const fetch=vi.fn(async()=>{throw new Error('image must not call text backend');});vi.stubGlobal('fetch',fetch);
  const sent=await f.send(emptyContext(),'使用生图，生成24帧，最后拼成一个gif动图');expect(await sent.done).toBe(outcome==='complete'?'chatDone':'chatFailed');const m=f.assistant();expect(m.metrics).toMatchObject({rounds:0,completedRounds:0});expect(m.metrics?.durationMs).toBeGreaterThanOrEqual(15);expect(m.metrics?.completedAt).toBeTruthy();expect(m.metrics?.usage).toBeUndefined();expect(fetch).not.toHaveBeenCalled();
 });
 it('persists actual completion time, duration and provider usage; backup restore preserves it independently of requests',async()=>{
  const f=await fixture();f.host.reply(async t=>{await new Promise(r=>setTimeout(r,20));t.onUsage?.(normalized);await t.onDelta('fixture reply');});
  const sent=await f.send();expect(await sent.done).toBe('chatDone');const m=f.assistant() as any;
  expect(m.metrics).toMatchObject({rounds:2,completedRounds:2,usage:normalized,reportedRounds:{inputTokens:1,outputTokens:1,totalTokens:1,cachedInputTokens:1,cacheWriteTokens:1}});
  expect(m.metrics.activity).toEqual([expect.objectContaining({sourceId:f.source.id})]);
  expect(await f.service.call('sources.usage',{})).toEqual([{sourceId:f.source.id,days:[{date:expect.any(String),input:100,output:20,total:120}]}]);
  expect(m.metrics.durationMs).toBeGreaterThanOrEqual(15);expect(Date.parse(m.metrics.completedAt)).toBeGreaterThanOrEqual(Date.parse(m.metrics.startedAt));
  const backup=await f.service.backup();expect(backup.rows.requests).toEqual([]);const file=path.join(f.dir,'backup.json');f.setBackup(file);await fs.writeFile(file,JSON.stringify(backup));const preview=await f.service.call('data.validate',{}),restored=await f.service.call('data.restoreCopy',{token:preview!.token}),copy=await Store.open(path.join(restored.path,'workday.sqlite'));
  try{expect(copy.get<any>('messages',m.id).metrics).toEqual(m.metrics);}finally{copy.close();}
 });
 it('does not invent usage from an incomplete model result and gives each retry a fresh meter',async()=>{
  const f=await fixture();let count=0;f.host.reply(async t=>{if(++count===1){t.onUsage?.(normalized);throw Error('fixture failure');}t.onUsage?.({inputTokens:3,outputTokens:2,totalTokens:5});await t.onDelta('recovered');});
  const sent=await f.send();expect(await sent.done).toBe('chatFailed');const failed=f.assistant() as any;
  expect(failed.metrics).toMatchObject({rounds:2,completedRounds:1});expect(failed.metrics.usage).toBeUndefined();expect(failed.metrics.durationMs).toBeGreaterThanOrEqual(0);
  const done=f.terminal();await f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:sent.userMessageId});expect(await done).toBe('chatDone');
  expect((f.assistant() as any).metrics).toMatchObject({rounds:1,completedRounds:1,usage:{inputTokens:3,outputTokens:2,totalTokens:5}});expect((f.assistant() as any).metrics.usage.cachedInputTokens).toBeUndefined();expect((await f.service.call('work.list',{conversationId:f.conversation.id}))[0].usage.modelCalls).toBe(3);
 });
 it('records elapsed cancellation and marks backup/restart interruption without offline duration',async()=>{
  const f=await fixture();f.host.reply(async t=>{t.onUsage?.(normalized);await t.onDelta('partial');await new Promise<void>((resolve,reject)=>t.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));});
  const sent=await f.send();await vi.waitFor(()=>expect(f.assistant().content).toBe('partial'),{timeout:10000});expect((f.assistant() as any).metrics?.usage).toBeUndefined();
  const backup=await f.service.backup(),saved=backup.rows.messages.find((m:any)=>m.role==='assistant');expect(saved.metrics.interrupted).toBe(true);expect(saved.metrics.durationMs).toBeUndefined();expect(saved.metrics.completedAt).toBeUndefined();
  const file=path.join(f.dir,'crash.sqlite');await fs.copyFile(f.store.file,file);const copy=await Store.open(file),recovered=new AppService(copy,f.credentials,f.dialogs,f.dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
  try{await recovered.recover();const interrupted=copy.list<any>('messages').find(m=>m.role==='assistant');expect(interrupted.status).toBe('failed');expect(interrupted.metrics).toMatchObject({interrupted:true});expect(interrupted.metrics.usage).toBeUndefined();expect(interrupted.metrics.durationMs).toBeUndefined();expect(interrupted.metrics.completedAt).toBeUndefined();}finally{await recovered.dispose();copy.close();}
  await f.service.call('chat.cancel',{requestId:sent.requestId});expect(await sent.done).toBe('chatCancelled');expect((f.assistant() as any).metrics.durationMs).toBeGreaterThanOrEqual(0);expect((f.assistant() as any).metrics.completedAt).toBeTruthy();
 });
 it('records the latest native turn usage after tools without summing cumulative updates twice',async()=>{
  const f=await fixture();f.host.reply(async t=>{t.onUsage?.({inputTokens:5,outputTokens:2});t.onUsage?.(normalized);await t.onDelta('complete');});
  const sent=await f.send();expect(await sent.done).toBe('chatDone');
  expect(f.assistant().metrics).toMatchObject({rounds:2,completedRounds:2,usage:normalized,reportedRounds:{inputTokens:1,cachedInputTokens:1}});
 });
 it('keeps old backup messages valid and rejects impossible or unknown metric data',()=>{
  const m={id:randomUUID(),conversationId:randomUUID(),requestId:randomUUID(),role:'assistant',content:'old',status:'complete',createdAt:new Date().toISOString()};expect(backupSchemas.messages.parse(m).metrics).toBeUndefined();
  const base={startedAt:m.createdAt,rounds:1,completedRounds:1,usage:{inputTokens:0},reportedRounds:{inputTokens:1}};expect(backupSchemas.messages.parse({...m,metrics:base}).metrics).toEqual(base);
  for(const metrics of [{...base,durationMs:-1},{...base,rounds:0},{...base,completedRounds:2},{...base,reportedRounds:{inputTokens:2}},{...base,usage:{inputTokens:Number.MAX_SAFE_INTEGER+1}},{...base,secret:'not allowed'}])expect(()=>backupSchemas.messages.parse({...m,metrics})).toThrow();
 });
});
