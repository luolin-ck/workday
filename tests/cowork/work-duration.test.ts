import {randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {DEFAULT_WORK_BUDGET} from '../../src/shared/cowork';
import {done,fixture} from '../fixtures/chat-service';

const duration=DEFAULT_WORK_BUDGET.maxDurationMs;
const advanceClock=()=>{const original=Date.now.bind(Date);let offset=0;vi.spyOn(Date,'now').mockImplementation(()=>original()+offset);return (ms:number)=>{offset=ms;};};
const send=(f:Awaited<ReturnType<typeof fixture>>,text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,context:emptyContext(),text});

it('lets a progressing standard interactive run cross the first deadline without dispatching the same work twice',async()=>{
 const f=await fixture(),advance=advanceClock();let businessReads=0;
 f.response(async turn=>{
  advance(duration*.7);
  await turn.onTool('unique-time','workday_time',{});
  businessReads++;advance(duration+1000);await turn.onDelta('FINISHED_AFTER_FIRST_LIMIT');
 });
 const sent=await send(f,'Active work');await done(f,sent);
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 expect(work.events.filter(e=>e.type==='time_extended')).toHaveLength(1);
 expect(businessReads).toBe(1);
 expect(f.store.list<any>('messages').find(m=>m.requestId===sent.requestId&&m.role==='assistant').content).toBe('FINISHED_AFTER_FIRST_LIMIT');
});

it('excludes an explicit overnight pause from the remaining active time',async()=>{
 const f=await fixture(),advance=advanceClock();
 f.response(turn=>new Promise<void>((_,reject)=>turn.signal.addEventListener('abort',()=>reject(turn.signal.reason),{once:true})));
 const sent=await send(f,'Pause me');
 await vi.waitFor(()=>expect(f.host.turns.length).toBe(1),{timeout:10000});
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 advance(2000);await f.service.call('work.pause',{id:work.id});
 advance(24*3600*1000);f.response(turn=>turn.onDelta('RESUMED'));
 await f.service.call('work.resume',{id:work.id});await done(f,sent);
 const remaining=f.store.get<any>('workSessions',work.id).runtime.deadline-Date.now();
 expect(remaining).toBeGreaterThan(duration-10000);expect(remaining).toBeLessThan(duration);
});

it('automatically extends only once and waits for an explicit resume after further progress',async()=>{
 const f=await fixture(),advance=advanceClock();
 f.response(async turn=>{
  advance(duration*.65);await turn.onTool('completed-one','workday_time',{});
  advance(duration*1.4);await turn.onTool('completed-two','workday_time',{});
  advance(duration*2);await turn.onDelta('TOO_LATE');
 });
 const sent=await send(f,'Two long steps');await done(f,sent,'failed');
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 expect(work.status).toBe('budget_exhausted');expect(work.canResumeTimeLimit).toBe(true);
 expect(work.events.filter(e=>e.type==='time_extended')).toHaveLength(1);
 f.response(turn=>turn.onDelta('EXPLICIT_FINISH'));await f.service.call('work.resume',{id:work.id});await done(f,sent);
 const recovered=await f.service.call('work.get',{id:work.id});
 expect(recovered.usage.toolCalls).toBe(work.usage.toolCalls);
 expect(recovered.events.filter(e=>e.type==='time_extended')).toHaveLength(2);
});

it('recovers the original historical time-limited session once from committed receipts, with unchanged later turns',async()=>{
 const f=await fixture();let businessReads=0;
 f.response(async turn=>{await turn.onTool('old-time','workday_time',{});businessReads++;await turn.onDelta('OLD_ANSWER');});
 const old=await send(f,'Historical work');await done(f,old);
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 const w=f.store.get<any>('workSessions',work.id),node=w.runtime.failedNodeRunId,cp=w.runtime.agents[node];
 const request=f.store.get<any>('requests',old.requestId),reply=f.store.get<any>('messages',request.assistantMessageId);
 const reason='工作已达到总时限';
 // The previous binary stopped after committing the tool receipt, before appending the pair to native history.
 delete w.runtime.timeWindow;
 w.status='budget_exhausted';w.stopReason=reason;w.runtime.failureCode='BUDGET_EXHAUSTED';w.runtime.deadline=Date.now()-duration;
 cp.completed=false;cp.nativeHistory.pop();cp.text='';w.runtime.graph={index:0,completed:false};
 const result=cp.nativeHistory.pop(),call=cp.nativeHistory.pop();
 expect(result.call_id).toBe('old-time');expect(call.type).toBe('function_call');
 cp.pendingCalls=[{id:call.call_id,name:call.name,arguments:call.arguments}];cp.pendingOutput=[call];cp.pendingTools=f.host.nativeTurns.at(-1)!.tools;
 await f.store.transaction(()=>{f.store.put('workSessions',w);f.store.put('requests',{...request,status:'failed',error:reason});
  f.store.put('messages',{...reply,content:'',status:'failed',error:reason});});
 f.response(turn=>turn.onDelta('LATER_ANSWER'));
 const later=await send(f,'Newer work');await done(f,later);
 const laterMessage=f.store.list<any>('messages').find(m=>m.requestId===later.requestId&&m.role==='assistant');
 const priorCalls=w.usage.modelCalls,priorTools=w.usage.toolCalls;
 expect((await f.service.call('work.get',{id:w.id}) as any).canResumeTimeLimit).toBe(true);
 f.response(turn=>turn.onDelta('RECOVERED_ANSWER'));
 await f.service.call('work.resume',{id:w.id});await done(f,old);
 expect(f.store.get<any>('messages',request.assistantMessageId).content).toBe('RECOVERED_ANSWER');
 expect(f.store.get<any>('messages',laterMessage.id)).toEqual(laterMessage);
 const finished=f.store.get<any>('workSessions',w.id);
 expect(businessReads).toBe(1);expect(finished.usage.toolCalls).toBe(priorTools);
 expect(finished.usage.modelCalls).toBe(priorCalls+1);
 // After a renewed segment stalls with zero new receipts, repeatedly clicking cannot reset its clock.
 await f.store.transaction(()=>{finished.status='budget_exhausted';finished.stopReason=reason;
  finished.runtime.agents[node].completed=false;finished.runtime.graph={index:0,completed:false};finished.runtime.deadline=Date.now()-1;
  f.store.put('workSessions',finished);});
 await expect(f.service.call('work.resume',{id:w.id})).rejects.toThrow();
});

it('keeps hard limits for stalled, fully used, uncertain, scheduled and explicitly budgeted sessions',async()=>{
 const f=await fixture();await done(f,await send(f,'Synthetic controls'));
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0],base=f.store.get<any>('workSessions',work.id);
 const original=f.store.get<any>('requests',work.requestId);
 for(const kind of ['no progress','model calls','tool calls','agent rounds','uncertain write','schedule','custom','count error']){
  const w=structuredClone(base),r=structuredClone(original),cp=w.runtime.agents[w.runtime.failedNodeRunId];
  w.status='budget_exhausted';w.stopReason='工作已达到总时限';w.runtime.failureCode='BUDGET_EXHAUSTED';w.runtime.deadline=Date.now()-1;
  cp.completed=false;w.runtime.graph={index:0,completed:false};
  switch(kind){
   case 'no progress':cp.receipts=[];break;
   case 'model calls':w.usage.modelCalls=w.harness.graph.budget.maxModelCalls;break;
   case 'tool calls':w.usage.toolCalls=w.harness.graph.budget.maxToolCalls;break;
   case 'agent rounds':cp.rounds=w.harness.graph.budget.maxAgentRounds;break;
   case 'uncertain write':cp.receipts.push({effect:'external',status:'unknown'});break;
   case 'schedule':r.scopeType='schedule';break;
   case 'custom':w.harness.ref.id=randomUUID();break;
   case 'count error':w.stopReason='模型调用已达到工作或节点预算';break;
  }
  await f.store.transaction(()=>{f.store.put('workSessions',w);f.store.put('requests',r);});
  expect((await f.service.call('work.get',{id:w.id}) as any).canResumeTimeLimit,kind).not.toBe(true);
  await expect(f.service.call('work.resume',{id:w.id}),kind).rejects.toThrow();
 }
});
