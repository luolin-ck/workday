import {it,expect,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {done,fixture} from '../fixtures/chat-service';

const duration=600000; // Historical WorkDay window
const advanceClock=()=>{const original=Date.now.bind(Date);let offset=0;vi.spyOn(Date,'now').mockImplementation(()=>original()+offset);return (ms:number)=>{offset=ms;};};
const send=(f:Awaited<ReturnType<typeof fixture>>,text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,context:emptyContext(),text});

it('keeps working past the former deadline without a timer or extension',async()=>{
 const f=await fixture(),advance=advanceClock();let businessReads=0;
 f.response(async turn=>{
  advance(duration*.7);
  await turn.onTool('unique-time','workday_time',{});
  businessReads++;advance(duration+1000);await turn.onDelta('FINISHED_AFTER_FIRST_LIMIT');
 });
 const sent=await send(f,'Active work');await done(f,sent);
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 expect(work.events.filter(e=>e.type==='time_extended')).toHaveLength(0);
 expect(work.harness.graph).not.toHaveProperty('budget');
 expect(f.store.get<any>('workSessions',work.id).runtime).not.toHaveProperty('deadline');
 expect(businessReads).toBe(1);
 expect(f.store.list<any>('messages').find(m=>m.requestId===sent.requestId&&m.role==='assistant').content).toBe('FINISHED_AFTER_FIRST_LIMIT');
});

it('can resume an overnight pause without an expiring deadline',async()=>{
 const f=await fixture(),advance=advanceClock();
 f.response(turn=>new Promise<void>((_,reject)=>turn.signal.addEventListener('abort',()=>reject(turn.signal.reason),{once:true})));
 const sent=await send(f,'Pause me');
 await vi.waitFor(()=>expect(f.host.turns.length).toBe(1),{timeout:10000});
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 advance(2000);await f.service.call('work.pause',{id:work.id});
 advance(24*3600*1000);f.response(turn=>turn.onDelta('RESUMED'));
 await f.service.call('work.resume',{id:work.id});await done(f,sent);
 const resumed=f.store.get<any>('workSessions',work.id);
 expect(resumed.runtime).not.toHaveProperty('deadline');
 expect(resumed.status).toBe('completed');
});

it('accepts a long first model turn without requiring an intermediate tool call',async()=>{
 const f=await fixture(),advance=advanceClock();
 f.response(async turn=>{advance(24*3600000);await turn.onDelta('LONG_ANSWER');});
 const sent=await send(f,'Deep analysis');await done(f,sent);
 expect((await f.service.call('work.list',{conversationId:f.chat.id}))[0].status).toBe('completed');
});

it('projects old exact built-in refs to current versions in the picker without rewriting the original',async()=>{
 const f=await fixture();
 const harness={id:BUILTIN_HARNESS_IDS.standard,version:1,hash:'5b93b8cd0256c361d5f841a075ddd72b8a55d3abb63347f45bd0fef0d17fafe3'};
 await f.store.transaction(()=>{f.store.put('conversations',{...f.chat,harness});});
 const state=await f.service.call('state.get',{});
 expect(state.conversations.find(c=>c.id===f.chat.id)?.harness).toEqual(state.defaultHarness);
 expect(f.store.get<any>('conversations',f.chat.id).harness).toEqual(harness);
});

it.each(['工作已达到总时限','模型调用已达到工作或节点预算','工具调用批次超过工作剩余预算'])('continues a historical stop (%s) from committed receipts without replaying them or changing later turns',async reason=>{
 const f=await fixture();let businessReads=0;
 f.response(async turn=>{await turn.onTool('old-time','workday_time',{});businessReads++;await turn.onDelta('OLD_ANSWER');});
 const old=await send(f,'Historical work');await done(f,old);
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 const w=f.store.get<any>('workSessions',work.id),node=w.runtime.failedNodeRunId,cp=w.runtime.agents[node];
 const request=f.store.get<any>('requests',old.requestId),reply=f.store.get<any>('messages',request.assistantMessageId);
 cp.rounds=12;w.usage.modelCalls=32;w.usage.toolCalls=64;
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
 expect(finished.runtime).not.toHaveProperty('deadline');
 await expect(f.service.call('work.resume',{id:w.id})).rejects.toThrow();
});

it('does not resume uncertain writes, scheduled jobs or read-only backups as historical chats',async()=>{
 const f=await fixture();await done(f,await send(f,'Synthetic controls'));
 const work=(await f.service.call('work.list',{conversationId:f.chat.id}))[0],base=f.store.get<any>('workSessions',work.id);
 const original=f.store.get<any>('requests',work.requestId);
 for(const kind of ['uncertain write','schedule','backup']){
  const w=structuredClone(base),r=structuredClone(original),cp=w.runtime.agents[w.runtime.failedNodeRunId];
  w.status='budget_exhausted';w.stopReason='工作已达到总时限';w.runtime.failureCode='BUDGET_EXHAUSTED';w.runtime.deadline=Date.now()-1;
  cp.completed=false;w.runtime.graph={index:0,completed:false};
  switch(kind){
   case 'backup':w.runtime.restored=true;w.runtime.policies={};break;
   case 'uncertain write':cp.receipts.push({effect:'external',status:'unknown'});break;
   case 'schedule':r.scopeType='schedule';break;
  }
  await f.store.transaction(()=>{f.store.put('workSessions',w);f.store.put('requests',r);});
  expect((await f.service.call('work.get',{id:w.id}) as any).canResumeTimeLimit,kind).not.toBe(true);
  await expect(f.service.call('work.resume',{id:w.id}),kind).rejects.toThrow();
 }
});
