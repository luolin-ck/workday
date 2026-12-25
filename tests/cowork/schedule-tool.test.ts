import {randomUUID} from 'node:crypto';
import {DateTime} from 'luxon';
import {expect,it,vi} from 'vitest';
import {emptyContext,type Schedule,type ScheduleRun} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';

const name='workday_schedule_create';
const daily={kind:'daily',time:'08:00',timezone:'Asia/Shanghai'};
const args={name:'晨间摘要',prompt:'总结当天待办',spec:daily};

it('records a busy automatic slot and keeps the recurring schedule enabled',async()=>{
 const f=await fixture(),schedule=await f.service.call('schedules.save',{...args,model:f.model,projectId:null,context:emptyContext(),spec:{kind:'daily',time:'08:00',timezone:'UTC'}});
 const enabled=await f.service.call('schedules.toggle',{id:schedule.id,expectedVersion:schedule.version,enabled:true});
 const manual:ScheduleRun={id:randomUUID(),scheduleId:schedule.id,triggerId:randomUUID(),triggerType:'manual',scheduledFor:null,startedAt:new Date().toISOString(),endedAt:null,status:'running',conversationId:null,error:null,model:f.model};
 await f.store.transaction(()=>f.store.put('runs',manual));
 await f.service.tick(false,enabled.nextRunAt!);
 await f.service.tick(false,enabled.nextRunAt!);
 expect(f.store.get<Schedule>('schedules',schedule.id)).toMatchObject({status:'active',enabled:true});
 expect(f.store.list<ScheduleRun>('runs')).toMatchObject([manual,{triggerType:'auto',status:'missed',scheduledFor:enabled.nextRunAt,error:expect.stringContaining('执行中')}]);
 await f.store.transaction(()=>f.store.put('runs',{...manual,status:'success'}));
 const scheduledFor=f.store.get<Schedule>('schedules',schedule.id)!.nextRunAt!;
 f.response(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["核对当日待办"]}':'已核对'));
 await f.service.tick(false,scheduledFor);
 const run=f.store.scheduledRun(schedule.id,{scheduledFor});
 const request=f.store.list<{id:string;conversationId:string}>('requests').find(item=>item.conversationId===run.conversationId);
 expect(request).toBeDefined();
 await done(f,{requestId:request!.id});
 expect(f.store.scheduledRun(schedule.id,{scheduledFor})).toMatchObject({triggerType:'auto',status:'success'});
});

it('pauses a one-time schedule when dispatch fails before a request starts',async()=>{
 const f=await fixture(),source=await f.service.call('sources.save',{name:'Test',baseUrl:'https://fixture.invalid/v1',models:[{id:'plain',name:'Plain',supportsTools:false,toolPolicy:'disabled'}]});
 const schedule=await f.service.call('schedules.save',{...args,model:{sourceId:source.id,modelId:'plain'},projectId:null,context:emptyContext(),spec:{kind:'once',time:'09:00',date:'2099-01-01',timezone:'UTC'}});
 const enabled=await f.service.call('schedules.toggle',{id:schedule.id,expectedVersion:schedule.version,enabled:true});
 await f.service.tick(false,enabled.nextRunAt!);
 const [run]=f.store.list<ScheduleRun>('runs');
 expect(run.status).toBe('failed');
 expect(f.store.get<Schedule>('schedules',schedule.id)).toMatchObject({status:'paused',enabled:false,nextRunAt:null,pauseReason:run.error});
});

async function completed(f:Awaited<ReturnType<typeof fixture>>,sent:{requestId:string}){
 await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId)?.status).not.toBe('running'),{timeout:10000});
 const request=f.store.get<any>('requests',sent.requestId);
 expect(request.status,request.error).toBe('complete');
}

it('creates a running project schedule from ordinary chat and reuses it on regeneration',async()=>{
 const f=await fixture(),project=await f.service.call('projects.save',{name:'Synthetic project',description:'',directory:f.dir});
 let receipt:any;
 f.response(async turn=>{
  receipt=JSON.parse(await turn.onTool(randomUUID(),name,args));
  const replay=JSON.parse(await turn.onTool(randomUUID(),name,{...args,name:'晨间汇总'}));expect(replay.id).toBe(receipt.id);
  await turn.onDelta('已创建');
 });
 const sent=await f.service.call('chat.send',{conversationId:null,owner:{projectId:project.id,conversationId:null,draftKey:randomUUID()},model:f.model,text:'每天早上八点总结当天待办',context:emptyContext()});
 await completed(f,sent);
 expect(f.host.nativeTurns.some(turn=>turn.tools.some(t=>t.name===name))).toBe(true);
 expect(receipt).toMatchObject({enabled:true,status:'active',projectId:project.id,spec:daily});
 expect(DateTime.fromISO(receipt.nextRunAt).setZone(daily.timezone).toFormat('HH:mm')).toBe('08:00');
 const saved=(await f.service.call('state.get',{})).schedules;
 expect(saved).toHaveLength(1);
 expect(saved[0]).toMatchObject({id:receipt.id,name:args.name,prompt:args.prompt,model:f.model,projectId:project.id,enabled:true,context:emptyContext()});
 const previousTurns=f.host.nativeTurns.length;
 f.response(turn=>turn.onDelta('已保存定时任务'));
 await completed(f,await f.service.call('chat.retry',{conversationId:sent.conversationId,userMessageId:sent.userMessageId}));
 expect(f.store.list<Schedule>('schedules')).toEqual(saved);
 expect(f.host.nativeTurns.slice(previousTurns).some(t=>t.tools.some(tool=>tool.name===name))).toBe(false);
 expect(saved[0].harness).toEqual((await f.service.call('state.get',{})).defaultHarness);
 f.response(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["整理晨间摘要"]}':'晨间摘要'));
 const beforeRun=f.host.nativeTurns.length;
 await f.service.tick(false,receipt.nextRunAt);
 await vi.waitFor(()=>expect(f.store.list<ScheduleRun>('runs')).toMatchObject([{scheduleId:receipt.id,status:'success',triggerType:'auto'}]),{timeout:10000});
 expect(f.host.nativeTurns.slice(beforeRun).some(t=>t.tools.some(tool=>tool.name===name))).toBe(false);
 expect(f.store.list<Schedule>('schedules')[0].nextRunAt!>receipt.nextRunAt).toBe(true);
 await (f.service as any).validateBackup(await f.service.backup());
});

it('rejects invalid dates, uses the local zone, and can save a paused schedule without granting scheduled runs the creation tool',async()=>{
 const f=await fixture(),receipts:any[]=[];
 f.response(async turn=>{
  receipts.push(JSON.parse(await turn.onTool(randomUUID(),name,{...args,spec:{kind:'once',date:'2025-02-30',time:'09:30'}})));
  receipts.push(JSON.parse(await turn.onTool(randomUUID(),name,{...args,enabled:false,spec:{kind:'weekly',weekday:5,time:'09:30'}})));
  await turn.onDelta('已保存');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'先保存一个每周五九点半总结待办的定时任务，暂不启用',context:emptyContext()});await done(f,sent);
 expect(receipts[0]).toMatchObject({applied:false,error:{code:'INVALID'}});
 expect(receipts[1]).toMatchObject({status:'paused',enabled:false,projectId:null,spec:{kind:'weekly',weekday:5,time:'09:30',timezone:DateTime.local().zoneName}});
 expect(f.store.list('schedules')).toHaveLength(1);
 const original=f.store.get<any>('requests',sent.requestId);
 for(const altered of [{...original,scopeType:'schedule'},{...original,component:{kind:'skill',intent:'create'}}]){
  expect((f.service as any).runtimeTools(altered).map((t:any)=>t.name)).not.toContain(name);
  await expect((f.service as any).businessTool(altered,name,args,new AbortController().signal)).rejects.toThrow(/交互|普通/);
 }
});
