import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {AppError} from '../../src/main/validation';
import {done,fixture} from '../fixtures/chat-service';

it('finishes one chat in place after repeated tool rejection, keeping receipts but discarding failed draft text',async()=>{
 let round=0;
 const f=await fixture(async input=>{
  ++round;
  if(round===1||round===4){
   const id='time-'+round;
   if(round===4){
    expect(input.toolRecovery).toBe(true);
    expect(input.nativeHistory.some(item=>item.tool_call_id==='time-1')).toBe(true);
    expect(JSON.stringify(input.nativeHistory)).not.toContain('DISCARDED');
   }
   const name='workday_time';
   return {text:'',calls:[{id,name,arguments:'{}'}],nativeOutput:[{role:'assistant',content:null,tool_calls:[{id,type:'function',namespace:'workday',function:{name,arguments:'{}'}}]}]};
  }
  if(round<4){
   await input.onDelta?.('DISCARDED');
   throw new AppError('CLI_TOOL_NOT_OFFERED','invalid selection');
  }
  const text='时间已核实';
  await input.onDelta?.(text);
  return {text,calls:[],nativeOutput:[{role:'assistant',content:text}]};
 });
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Local fixture',baseUrl:'',models:[]});
 const events:string[]=[];
 const off=f.service.subscribe(e=>events.push(e.type));
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:{sourceId:source.id,modelId:'codex-default'},context:emptyContext(),text:'核实时间'});
 await done(f,sent);off();
 const messages=f.store.list<any>('messages').filter(m=>m.requestId===sent.requestId);
 expect(messages.filter(m=>m.role==='user')).toHaveLength(1);
 expect(messages.filter(m=>m.role==='assistant')).toMatchObject([{content:'时间已核实',status:'complete'}]);
 expect(JSON.stringify(messages)).not.toContain('DISCARDED');
 const work=f.store.list<any>('workSessions').find(w=>w.requestId===sent.requestId);
 expect(work.usage).toMatchObject({modelCalls:5,toolCalls:2});
 expect(events.filter(type=>type==='chatReplan')).toHaveLength(2);
 expect(events.filter(type=>['chatFailed','chatDone','chatWaiting','chatCancelled'].includes(type))).toEqual(['chatDone']);
});

it('waits for essential user input from the restricted choice and resumes the same conversation',async()=>{
 let round=0;
 const f=await fixture(async input=>{
  if(++round<3)throw new AppError('CLI_TOOL_NOT_OFFERED','invalid selection');
  if(round===3){
   expect(input.toolRecovery).toBe(true);
   const call={id:'ask',name:'workday_ask_user',arguments:JSON.stringify({question:'需要哪个城市的数据？'})};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',id:call.id,function:{name:call.name,arguments:call.arguments},namespace:'workday'}]}]};
  }
  expect(input.nativeHistory.filter(i=>i.tool_call_id==='ask')).toMatchObject([{content:expect.stringContaining('杭州')}]);
  return {text:'杭州',calls:[],nativeOutput:[{role:'assistant',content:'杭州'}]};
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Local fixture',baseUrl:'',models:[]});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:{sourceId:source.id,modelId:'codex-default'},context:emptyContext(),text:'使用我指定的城市'});
 const work=async()=>(await f.service.call('work.list',{conversationId:f.chat.id}))[0];
 await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('waiting_user'));
 const {id,question}=await work();
 expect(round).toBe(3);
 await f.service.call('work.answer',{id,questionId:question!.id,answer:'杭州'});
 await done(f,sent);
 expect(await work()).toMatchObject({id,requestId:sent.requestId,status:'completed',usage:{modelCalls:4,toolCalls:1}});
});
