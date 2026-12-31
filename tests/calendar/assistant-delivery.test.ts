import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {emptyContext,type Message,type Schedule} from '../../src/shared/types';
import {fixture} from '../fixtures/chat-service';
import {AssistantDeliveryEngine} from '../../src/main/calendar/assistant-delivery';
import {testDeliveryAdapter} from '../fixtures/assistant-delivery';
import type {DeliveryView} from '../../src/shared/assistant-delivery';

const labels={organization:'模拟组织',account:'模拟账号',group:'测试群'};
const text='今天发布准备就绪。\n请确认测试清单。';
function deferred(){
 let resolve!:()=>void;
 const promise=new Promise<void>(done=>{resolve=done;});
 return {promise,resolve};
}
async function prepare(){
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'模拟研发',description:'',directory:f.dir});
 const schedule=await f.service.call('schedules.save',{name:'研发晨报',projectId:project.id,prompt:'优先汇总阻塞',model:f.model,
  context:emptyContext(),spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'},assistant:{ai:false}});
 await f.service.runSchedule(schedule.id,randomUUID());
 await vi.waitFor(()=>expect(f.store.runningSchedule(schedule.id)).toBeUndefined());
 const run=f.store.scheduleHistory(schedule.id).at(-1)!;
 const preview=f.store.get<Schedule>('schedules',schedule.id)!;
 const active=await f.service.call('schedules.toggle',{id:schedule.id,expectedVersion:preview.version,enabled:true});
 const message=f.store.get<Message>('messages',run.delivery!.messageId!)!;
 await f.store.transaction(()=>{
  f.store.put('messages',{...message,content:'## 晨报\n\n### AI 摘要\n\n- 发布准备就绪（T1、G2）\n- 请确认[测试清单](https://project.invalid/a)（T2）\n- 密钥：SYNTHETIC_ONLY（W1）\n\n### 项目事项\n\n- T1 内部编号'});
  f.store.put('messages',{...message,id:randomUUID(),content:'### AI 摘要\n\n- 后续对话不能代替晨报（T1）'});
 });
 return {...f,run,runId:run.id,active,message};
}
it('prefills the local draft from only the cited report and strictly validates plain text',async()=>{
 const {runId,store}=await prepare();
 const engine=new AssistantDeliveryEngine(store);
 expect(await engine.execute({kind:'get',runId})).toMatchObject({status:'draft',version:0,text:'发布准备就绪。\n请确认测试清单。'});
 const save={kind:'save' as const,runId,...labels,text,expectedVersion:0};
 for(const value of ['','@所有人','＠all','token: SYNTHETIC_ONLY','https://private.invalid','a\u202eb','文'.repeat(2001)]){
  await expect(engine.execute({...save,text:value})).rejects.toThrow();
 }
 const view=await engine.execute(save);
 expect(view).toMatchObject({status:'draft',version:1,...labels,text});
 expect(await new AssistantDeliveryEngine(store).execute({kind:'get',runId})).toEqual(view);
 await expect(engine.execute(save)).rejects.toThrow('更新');
});
it('opens the exact committed summary and saves an editable, local-only draft without an approved transport',async()=>{
 const {runId,service}=await prepare();
 const view=await service.call('schedules.delivery',{kind:'get',runId});
 expect(view).toMatchObject({status:'draft',version:0,text:'发布准备就绪。\n请确认测试清单。'});
 const draft=await service.call('schedules.delivery',{kind:'save',runId,...labels,text,expectedVersion:0});
 expect(draft).toMatchObject({status:'draft',version:1,...labels,text});
 expect(draft.ticket).toBeUndefined();
 expect(await service.call('schedules.delivery',{kind:'get',runId})).toEqual(draft);
 await expect(service.call('schedules.delivery',{kind:'confirm',runId,expectedVersion:1,ticket:randomUUID()})).rejects.toThrow();
 expect(JSON.stringify((await service.backup()).rows.settings)).not.toContain(labels.group);
});

const confirm=(view:DeliveryView)=>({kind:'confirm' as const,runId:view.runId,expectedVersion:view.version,ticket:view.ticket});
async function setup(){
 const f=await prepare();
 const mock=testDeliveryAdapter();
 let now=Date.now();
 const engine=new AssistantDeliveryEngine(f.store,mock.adapter,()=>now);
 const save=(expectedVersion=0,value=text)=>engine.execute({kind:'save',runId:f.runId,...labels,text:value,expectedVersion});
 const get=()=>engine.execute({kind:'get',runId:f.runId});
 return {...f,...mock,engine,get,save,expire:()=>{now+=600000;}};
}
it('requires an expiring, exact approval and persists one claim before a single dispatch across 100 clicks',async()=>{
 const f=await setup();
 const ready=await f.save();
 expect(ready).toMatchObject({status:'ready',channel:f.adapter.channel,targetId:'fixture-group',ticket:expect.any(String)});
 expect(f.resolve.mock.calls[0][0]).toEqual(labels);
 expect(f.send).not.toHaveBeenCalled();
 expect(JSON.stringify(f.store.list('settings'))).not.toContain(ready.ticket);
 await expect(f.engine.execute({...confirm(ready),ticket:randomUUID()})).rejects.toThrow();
 await expect(f.engine.execute({...confirm(ready),text:'替换正文'} as any)).rejects.toThrow();
 f.send.mockImplementationOnce(async action=>{
  if((await f.get()).status!=='sending')throw Error('no durable claim');
  f.lookup.mockResolvedValueOnce({...action,receiptId:'receipt-1'});
 });
 const outcomes=await Promise.allSettled(Array.from({length:100},()=>f.engine.execute(confirm(ready))));
 expect(outcomes.filter(item=>item.status==='fulfilled')).toHaveLength(1);
 expect(f.send).toHaveBeenCalledOnce();
 expect(f.send.mock.calls[0][0]).toMatchObject({...labels,text,targetId:'fixture-group',intentId:expect.any(String)});
 expect(f.lookup).toHaveBeenCalledOnce();
 const result=await f.get();
 expect(result).toMatchObject({status:'sent',receiptId:'receipt-1'});
 expect(result.ticket).toBeUndefined();
 await expect(f.save(result.version)).rejects.toThrow();
});
it('revokes unused approvals on edit, cancel, stop, expiry, restart and report revision',async()=>{
 const f=await setup();
 const first=await f.save();
 const changed=await f.save(first.version,'已核对。');
 expect(changed.ticket).not.toEqual(first.ticket);
 await expect(f.engine.execute(confirm(first))).rejects.toThrow();
 const cancelled=await f.engine.execute({kind:'cancel',runId:f.runId,expectedVersion:changed.version});
 expect(cancelled.status).toBe('cancelled');
 await expect(f.engine.execute(confirm(changed))).rejects.toThrow();
 const old=await f.save(cancelled.version);
 f.engine.stop(f.active.id);
 await expect(f.engine.execute(confirm(old))).rejects.toThrow();
 const expiring=await f.save(old.version);
 f.expire();
 await expect(f.engine.execute(confirm(expiring))).rejects.toThrow();
 expect((await f.get()).status).toBe('draft');
 const ready=await f.save(expiring.version);
 const newEngine=new AssistantDeliveryEngine(f.store,f.adapter);
 await expect(newEngine.execute(confirm(ready))).rejects.toThrow();
 await f.store.transaction(()=>f.store.put('runs',{...f.run,delivery:{...f.run.delivery!,revision:2}}));
 await expect(f.engine.execute(confirm(ready))).rejects.toThrow();
 await expect(f.save(ready.version)).rejects.toThrow();
 expect(await f.get()).toMatchObject({status:'draft',group:'',text:'发布准备就绪。\n请确认测试清单。'});
 expect(f.send).not.toHaveBeenCalled();
});
it('keeps drafts for unverifiable targets, account changes, partial reports and paused jobs',async()=>{
 const f=await setup();
 f.resolve.mockResolvedValueOnce(null);
 const local=await f.save();
 expect(local.status).toBe('draft');
 const ready=await f.save(local.version);
 expect(ready.status).toBe('ready');
 f.resolve.mockResolvedValueOnce({...labels,organizationId:'fixture-org',accountId:'changed',targetId:'fixture-group'});
 await expect(f.engine.execute(confirm(ready))).rejects.toThrow();
 expect((await f.get()).status).toBe('draft');
 const paused=await f.save(ready.version);
 await f.store.transaction(()=>f.store.put('schedules',{...f.active,enabled:false,status:'paused'}));
 await expect(f.engine.execute(confirm(paused))).rejects.toThrow();
 expect((await f.save(paused.version)).status).toBe('draft');
 await f.store.transaction(()=>{
  f.store.put('schedules',f.active);
  f.store.put('runs',{...f.run,delivery:{...f.run.delivery!,partial:true}});
 });
 expect((await f.save((await f.get()).version)).status).toBe('draft');
 expect(f.send).not.toHaveBeenCalled();
});
it('never treats a click, changed body or wrong target as delivery; checking again is read only',async()=>{
 const f=await setup();
 const ready=await f.save();
 f.lookup.mockImplementationOnce(async action=>({...action,text:'不同消息',receiptId:'wrong'}));
 const unknown=await f.engine.execute(confirm(ready));
 expect(unknown).toMatchObject({status:'unknown'});
 await expect(f.save(unknown.version)).rejects.toThrow();
 await expect(f.engine.execute({kind:'cancel',runId:f.runId,expectedVersion:unknown.version})).rejects.toThrow();
 f.lookup.mockImplementationOnce(async action=>({...action,targetId:'wrong',receiptId:'wrong'}));
 const again=await f.engine.execute({kind:'check',runId:f.runId,expectedVersion:unknown.version});
 expect(again.status).toBe('unknown');
 const checked=await f.engine.execute({kind:'check',runId:f.runId,expectedVersion:again.version});
 expect(checked).toMatchObject({status:'sent',receiptId:expect.stringMatching(/^receipt-/)});
 expect(f.send).toHaveBeenCalledOnce();
});
it.each(['markSent','markUnsent'] as const)('preserves interrupted attempts without replay, explicitly records %s',async kind=>{
 const f=await setup();
 const ready=await f.save();
 expect(ready.status).toBe('ready');
 const during=deferred();
 f.send.mockImplementationOnce(()=>during.promise);
 const dispatch=f.engine.execute(confirm(ready));
 await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
 const next=new AssistantDeliveryEngine(f.store,f.adapter);
 await next.recover();
 f.engine.stop();
 await dispatch;
 during.resolve();
 const unknown=await next.execute({kind:'get',runId:f.runId});
 expect(unknown.status).toBe('unknown');
 expect(f.lookup).not.toHaveBeenCalled();
 await expect(next.execute(confirm(ready))).rejects.toThrow();
 const manual=await next.execute({kind,runId:f.runId,expectedVersion:unknown.version});
 expect(manual).toMatchObject({status:kind==='markSent'?'sent':'notSent',manual:true});
 expect(f.send).toHaveBeenCalledOnce();
});
it('freezes duplicate unresolved sends across runs and does not dispatch after stop during revalidation',async()=>{
 const f=await setup();
 const first=await f.save();
 const gate=deferred();
 f.resolve.mockImplementationOnce(async()=>{await gate.promise;return null;});
 const interrupted=f.engine.execute(confirm(first));
 f.engine.stop();
 await expect(interrupted).rejects.toThrow();
 gate.resolve();
 expect(f.send).not.toHaveBeenCalled();
 const second=await f.save(first.version);
 f.send.mockRejectedValueOnce(Error('disconnect'));
 const unknown=await f.engine.execute(confirm(second));
 expect(unknown.status).toBe('unknown');
 const runId=randomUUID();
 await f.store.transaction(()=>f.store.put('runs',{...f.run,id:runId,assistantKey:runId,triggerId:runId}));
 const duplicate=await f.engine.execute({kind:'save',runId,expectedVersion:0,...labels,text});
 await expect(f.engine.execute(confirm(duplicate))).rejects.toThrow();
 expect(f.send).toHaveBeenCalledOnce();
});

it('never authorizes an earlier report after the role is cleared and re-enabled',async()=>{
 const f=await setup();
 const before=await f.save();
 expect(before.status).toBe('ready');
 await f.store.transaction(()=>f.store.put('schedules',{...f.active,assistantEpoch:randomUUID()}));
 await expect(f.engine.execute(confirm(before))).rejects.toThrow();
 const local=await f.save(before.version);
 expect(local.status).toBe('draft');
 expect(f.send).not.toHaveBeenCalled();
});
it('stops one role without cancelling an independent active role; only that role can send',async()=>{
 const f=await setup();
 const otherId=randomUUID(),otherRole=randomUUID();
 await f.store.transaction(()=>{
  f.store.put('schedules',{...f.active,id:otherRole});
  f.store.put('runs',{...f.run,id:otherId,scheduleId:otherRole,assistantKey:otherId,triggerId:otherId});
 });
 const [a,b]=await Promise.all([f.save(),f.engine.execute({kind:'save',runId:otherId,expectedVersion:0,...labels,text:'第二岗位'})]);
 expect(a.status).toBe('ready');expect(b.status).toBe('ready');
 f.engine.stop(f.active.id);
 await expect(f.engine.execute(confirm(a))).rejects.toThrow();
 expect(await f.engine.execute(confirm(b))).toMatchObject({status:'sent',text:'第二岗位'});
 expect(f.send).toHaveBeenCalledOnce();
 expect(f.send.mock.calls[0][0].text).toBe('第二岗位');
});

it('binds even an unsaved draft to the first viewed delivery through successive repairs',async()=>{
 const f=await setup();
 const first=await f.get();
 for(const revision of [2,3]){
  await f.store.transaction(()=>f.store.put('runs',{...f.run,delivery:{...f.run.delivery!,revision}}));
  await expect(f.save(revision-2,first.text)).rejects.toThrow('更新');
  expect((await f.get()).version).toBe(revision-1);
 }
 expect(f.resolve).not.toHaveBeenCalled();
});
it('excludes sensitive links and secrets from draft highlights and never gives them to a channel',async()=>{
 const f=await setup();
 await f.store.transaction(()=>f.store.put('messages',{...f.message,content:'### 优先查看\n\n- P1 · 确认排期（T1）\n- 私密路径：/Users/example/private（T2）\n- github\\_pat\\_SYNTHETIC\\_CREDENTIAL（T3）'}));
 expect((await f.get()).text).toBe('确认排期。');
 for(const secret of ['github_pat_SYNTHETIC_CREDENTIAL','Authorization: Basic dGVzdA==','password = simulated']){
  await expect(f.save(0,secret)).rejects.toThrow();
 }
 expect(f.resolve).not.toHaveBeenCalled();
});
it('isolates 100 simulated attempts under ambiguity, double click, interruption and account switches',async()=>{
 const f=await setup();
 const stats={sent:0,draft:0,unknown:0,blocked:0};
 for(let i=0;i<100;i++){
  const runId=randomUUID();
  await f.store.transaction(()=>f.store.put('runs',{...f.run,id:runId,assistantKey:runId,triggerId:runId}));
  const scenario=i%5;
  if(scenario===1)f.resolve.mockResolvedValueOnce(null);
  const ready=await f.engine.execute({runId,kind:'save',...labels,text:'测试正文'+i,expectedVersion:0});
  if(scenario===1){
   expect(ready.status).toBe('draft');
   stats.draft++;
   continue;
  }
  expect(ready.status).toBe('ready');
  if(scenario===2)f.resolve.mockResolvedValueOnce({...labels,organizationId:'fixture-org',accountId:'other',targetId:'fixture-group'});
  if(scenario===3)f.send.mockImplementationOnce(async()=>{f.engine.stop();});
  if(scenario===4)f.expire();
  const results=await Promise.allSettled([f.engine.execute(confirm(ready)),f.engine.execute(confirm(ready))]);
  const status=(await f.engine.execute({kind:'get',runId})).status;
  if(scenario===2||scenario===4){
   expect(status).toBe('draft');
   expect(results.every(r=>r.status==='rejected')).toBe(true);
   stats.blocked++;
  }else{
   expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
   expect(status).toBe(scenario===0?'sent':'unknown');
   if(status==='sent')stats.sent++;
   else stats.unknown++;
  }
 }
 expect(stats).toEqual({sent:20,draft:20,unknown:20,blocked:40});
 expect(f.send).toHaveBeenCalledTimes(40);
 expect(f.lookup).toHaveBeenCalledTimes(20);
 expect(new Set(f.send.mock.calls.map(([action])=>action.intentId)).size).toBe(40);
 console.info('simulated group attempts',JSON.stringify(stats));
});
