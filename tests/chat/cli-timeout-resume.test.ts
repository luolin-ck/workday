import {expect,it} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {AppError} from '../../src/main/validation';
import {done,fixture} from '../fixtures/chat-service';

it.each([false,true])('retries a timed-out HTML draft from saved evidence after a long wait (later message=%s)',async laterMessage=>{
 let attempt=0,retrying=false,followup=false,retryRemainingMs=0;
 const html='<!doctype html><html><head><title>Fixture</title></head><body>Verified preview</body></html>';
 const f=await fixture(async turn=>{
  if(followup)return {text:'later reply',nativeOutput:[{role:'assistant',content:'later reply'}],calls:[]};
  ++attempt;
  if(attempt===1){
   const call={id:'read-once',name:'workday_time',arguments:'{}'};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',id:call.id,function:{name:call.name,arguments:call.arguments}}]}]};
  }
  if(!retrying&&attempt<=3)throw new AppError('CLI_TOOL_NOT_OFFERED','合成工具不在本轮目录中');
  expect(turn.htmlRecovery).toBe(true);
  expect(turn.tools).toEqual([]);
  expect(turn.nativeHistory.filter(item=>item.tool_call_id==='read-once')).toHaveLength(1);
  if(!retrying)throw new AppError('TIMEOUT','本地 Codex CLI 响应超时，请检查 CLI 登录和网络连接');
  retryRemainingMs=f.store.list<any>('workSessions').find(w=>w.status==='running').runtime.deadline-Date.now();
  return {text:'preview ready',htmlDraft:{name:'preview.html',content:html},nativeOutput:[],calls:[]};
 });
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Local fixture',baseUrl:'',models:[]});
 const send=(text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model:{sourceId:source.id,modelId:'codex-default'},text,context:emptyContext()});
 const original=await send('给我一个新的 HTML 预览');await done(f,original,'failed');
 const work=f.store.list<any>('workSessions').find(w=>w.requestId===original.requestId);
 expect(work.runtime.failureCode).toBe('TIMEOUT');
 expect(work.usage).toMatchObject({modelCalls:4,toolCalls:1});
 // The app was closed after the failure. Only the time left at failure belongs to this retry.
 const stopped=new Date(Date.now()-24*3600000).toISOString();
 work.updatedAt=stopped;work.events.at(-1).at=stopped;work.runtime.deadline=Date.parse(stopped)+80000;
 await f.store.transaction(()=>{f.store.put('workSessions',work);});
 followup=laterMessage;
 const later=laterMessage?await send('下一条合成消息'):undefined;
 if(later)await done(f,later);
 followup=false;retrying=true;
 const retried=await f.service.call('chat.retry',{conversationId:f.chat.id,userMessageId:original.userMessageId});
 expect(retried.requestId).toBe(original.requestId);
 await done(f,retried);
 const finished=f.store.get<any>('workSessions',work.id);
 expect(finished.artifacts).toMatchObject([{name:'preview.html',validation:{status:'valid'}}]);
 expect(finished.usage).toMatchObject({modelCalls:5,toolCalls:2});
 expect(retryRemainingMs).toBeGreaterThan(0);
 expect(retryRemainingMs).toBeLessThanOrEqual(80000);
 if(later)expect(f.store.list<any>('messages').find(m=>m.requestId===later.requestId&&m.role==='assistant').content).toBe('later reply');
});
