import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {emptyContext,type Schedule,type ScheduleRun,type Message} from '../../src/shared/types';
import {fixture} from '../fixtures/chat-service';
import {settledRequest} from '../fixtures/request-completion';
import {AppError} from '../../src/main/validation';

async function setup(){
 const f=await fixture();
 const harness=(await f.service.call('state.get',{})).defaultHarness!;
 const input={name:'离线计划',projectId:null,prompt:'测试',model:f.model,harness,
  spec:{kind:'once',date:'2099-03-21',time:'08:30',timezone:'Asia/Shanghai'},context:emptyContext(),enabled:true};
 const s=await f.service.call('schedules.save',input);
 const execute=vi.fn(async()=>{});
 f.response(async turn=>{
  if(turn.instructions.includes('你是流程规划节点'))return turn.onDelta('{"steps":["执行测试任务"]}');
  await execute();await turn.onDelta('OK');
 });
 return {...f,s,execute};
}
it.each(['success','failed'] as const)('commits each due slot and terminal result atomically (%s)',async status=>{
 const f=await setup();
 if(status==='failed')f.execute.mockRejectedValueOnce(new AppError('MODEL','无法连接'));
 const gaps:string[]=[];
 const off=f.service.subscribe(e=>{
  if(e.type!=='stateChanged')return;
  const schedule=f.store.get<Schedule>('schedules',f.s.id)!;
  const run=f.store.list<ScheduleRun>('runs')[0];
  if(schedule.nextRunAt!==f.s.nextRunAt&&!run)gaps.push('advanced before dispatch was recorded');
  const response=f.store.list<Message>('messages').find(m=>m.role==='assistant'&&m.status!=='running');
  if(response&&run?.status==='running')gaps.push('chat finished but execution still running');
 });
 await f.service.tick(false,f.s.nextRunAt!);
 // A terminal chat event must already have a committed schedule result,
 // regardless of how long the local planner and author fixtures took.
 const response=f.store.list<Message>('messages').find(m=>m.role==='assistant')!;
 const request=await settledRequest(f.service,response.requestId);
 expect(request.status).toBe(status==='success'?'complete':'failed');
 expect(f.store.list<ScheduleRun>('runs')[0]?.status).toBe(status);
 off();
 const [work]=await f.service.call('work.list',{conversationId:response.conversationId});
 expect(work.events.some(event=>event.nodeId==='plan'&&event.type==='node_completed')).toBe(true);
 expect(gaps).toEqual([]);
 expect(f.store.get('schedules',f.s.id)).toMatchObject({enabled:false,status:status==='success'?'completed':'paused'});
 expect(f.execute).toHaveBeenCalledOnce();
});
it('recovery resolves interrupted one-time schedules instead of leaving an active schedule with no next slot',async()=>{
 const f=await setup();
 const at=f.s.nextRunAt;
 await f.store.transaction(()=>{
  f.store.put('schedules',{...f.s,enabled:false,nextRunAt:null,nextSlot:null});
  f.store.put('runs',{id:randomUUID(),triggerId:null,triggerType:'auto',scheduleId:f.s.id,scheduledFor:at,startedAt:at!,endedAt:null,status:'running',model:f.model,conversationId:null,error:null} satisfies ScheduleRun);
 });
 await f.service.recover();
 expect(f.store.list('runs')).toMatchObject([{status:'interrupted'}]);
 expect(f.store.get('schedules',f.s.id)).toMatchObject({status:'paused',pauseReason:expect.stringContaining('中断')});
 expect(f.execute).not.toHaveBeenCalled();
});
it('does not run a stale prompt after a concurrent binding change',async()=>{
 const f=await setup();
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const edited=f.store.transaction(async()=>{
  await gate;
  f.store.put('schedules',{...f.s,version:f.s.version+1,prompt:'更新后的提示词'});
 });
 const request=f.service.runSchedule(f.s.id,randomUUID());
 release();await edited;
 await expect(request).rejects.toThrow('计划已变化');
 expect(f.execute).not.toHaveBeenCalled();
});
it('never scans all runs per missed time, manual trigger or log lookup',async()=>{
 const f=await setup();
 const recurring={...f.s,spec:{kind:'daily' as const,time:'08:30',timezone:'Asia/Shanghai'}};
 await f.store.transaction(()=>f.store.put('schedules',recurring));
 const reads=vi.spyOn(f.store,'list');
 await f.service.tick(true,'2099-06-01T01:00:00.000Z');
 const triggerId=randomUUID();
 const run=await f.service.runSchedule(f.s.id,triggerId);
 expect((await f.service.runSchedule(f.s.id,triggerId)).id).toBe(run.id);
 const logs=await f.service.call('schedules.runs',{id:f.s.id});
 expect(logs.length).toBeGreaterThan(70);
 const scans=reads.mock.calls.filter(([table])=>table==='runs').length;
 console.info('full run-table reads',scans,'for',logs.length,'slots');
 expect(scans).toBe(0);
});

it('recovers schedules without a saved flow using the current standard graph and matching hash',async()=>{
 const {s,service,store}=await setup();
 await store.transaction(()=>store.put('schedules',{...s,harness:undefined}));
 await service.recover();
 const state=await service.call('state.get',{});
 const standard=state.harnesses!.find(item=>item.name==='标准执行')!;
 const latest=standard.versions.at(-1)!;
 expect(store.get<Schedule>('schedules',s.id)?.harness).toEqual({id:standard.id,version:latest.version,hash:latest.hash});
});
