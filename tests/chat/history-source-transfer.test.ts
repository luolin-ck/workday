import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {emptyContext,type Message,type ModelRef} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';

it('shares only named visible chat text for one send, including a previous unanswered user turn',async()=>{
 const f=await fixture();
 const cli=await f.service.call('sources.save',{name:'本地 CLI',protocol:'codex-cli',baseUrl:'',models:[]});
 const local={sourceId:cli.id,modelId:'codex-default'};
 const send=async(text:string,model:ModelRef,historySourceId?:string)=>{
  const start=f.host.nativeTurns.length;
  const result=await f.service.call('chat.send',{conversationId:f.chat.id,text,model,context:emptyContext(),...(historySourceId?{historyTransfer:{sourceId:historySourceId,sourceVersion:1,destinationVersion:cli.configVersion}}:{})});
  await done(f,result);
  return JSON.stringify(f.host.nativeTurns.slice(start).map(turn=>turn.nativeHistory));
 };
 await send('LOCAL_FIRST',local);
 await send('ORIGINAL_QUESTION',f.model);
 // Model-private state and non-chat content must never travel with a source switch.
 const user=(await f.service.call('conversations.history',{id:f.chat.id})).find(m=>m.content==='ORIGINAL_QUESTION')!;
 const previous=f.store.list<Message>('messages').find(m=>m.replyToMessageId===user.id)!;
 await f.store.transaction(()=>{
  f.store.put('messages',{...previous,content:'SUPERSEDED_REPLY',snapshot:{...previous.snapshot as object,text:'PRIVATE_SNAPSHOT'}});
  f.store.put('messages',{...previous,id:randomUUID(),requestId:randomUUID(),content:'PUBLISHED_REPLY',snapshot:{...previous.snapshot as object,replacesMessageId:previous.id},toolCalls:[{id:'t',name:'t',arguments:'{}',result:'PRIVATE_TOOL_RESULT'}]});
  f.store.put('messages',{...user,id:randomUUID(),requestId:randomUUID(),content:'UNRELATED_CHAT',conversationId:randomUUID()});
  const last={...user,id:randomUUID(),requestId:randomUUID(),content:'UNANSWERED_QUESTION',snapshot:{...user.snapshot as object,attachments:[{name:'PRIVATE_FILE_NAME'}],text:'PRIVATE_ATTACHMENT_TEXT'}};
  f.store.put('messages',last);
  f.store.put('messages',{...previous,id:randomUUID(),requestId:last.requestId,replyToMessageId:last.id,status:'failed',content:'INCOMPLETE_ANSWER'});
 });
 const noConsent=await send('FIRST_UNSHARED_SEND',local);
 expect(noConsent).not.toMatch(/ORIGINAL_QUESTION|UNANSWERED_QUESTION|PUBLISHED_REPLY/);
 f.response(turn=>turn.onDelta('LOCAL_VISIBLE_REPLY'));
 const shared=await send('继续',local,f.model.sourceId);
 for(const wanted of ['LOCAL_FIRST','ORIGINAL_QUESTION','UNANSWERED_QUESTION','PUBLISHED_REPLY','继续'])expect(shared).toContain(wanted);
 expect(shared).not.toMatch(/SUPERSEDED_REPLY|PRIVATE_|UNRELATED_CHAT|INCOMPLETE_ANSWER/);
 const next=await send('LOCAL_NEXT',local);
 expect(next).not.toMatch(/ORIGINAL_QUESTION|UNANSWERED_QUESTION|PUBLISHED_REPLY/);
 expect(next).toContain('继续');
 expect(next).toContain('LOCAL_VISIBLE_REPLY');
 await expect(send('invalid',local,randomUUID())).rejects.toThrow();
 await expect(send('invalid',local,cli.id)).rejects.toThrow();
 for(const [sourceVersion,destinationVersion] of [[2,cli.configVersion],[1,cli.configVersion+1]]){
  await expect(f.service.call('chat.send',{conversationId:f.chat.id,text:'stale choice',model:local,context:emptyContext(),
   historyTransfer:{sourceId:f.model.sourceId,sourceVersion,destinationVersion}})).rejects.toThrow('模型源或聊天记录已变化');
 }
});

it('keeps public turns when switching models within one source and returning to a previously used model',async()=>{
 const f=await fixture();
 const source=f.store.get<any>('sources',f.model.sourceId);
 await f.service.call('sources.save',{id:source.id,expectedVersion:source.version,name:source.name,baseUrl:source.baseUrl,models:[...source.models,{id:'second',name:'Second',supportsTools:true}]});
 for(const [modelId,text] of [['plain','FIRST_QUESTION'],['second','SECOND_QUESTION'],['plain','THIRD_QUESTION']]){
  const start=f.host.nativeTurns.length;
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text,model:{...f.model,modelId},context:emptyContext()}));
  const history=JSON.stringify(f.host.nativeTurns.slice(start).at(-1)?.nativeHistory);
  expect(history).toContain('FIRST_QUESTION');
  if(text==='THIRD_QUESTION')expect(history).toContain('SECOND_QUESTION');
 }
});

it('isolates the old source version after changing the endpoint and credential on the same source ID',async()=>{
 const f=await fixture();
 const send=(text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,text,model:f.model,context:emptyContext()});
 await done(f,await send('OLD_ACCOUNT_TEXT https://alidocs.dingtalk.com/i/nodes/old-account'));
 const source=f.store.get<any>('sources',f.model.sourceId);
 await f.service.call('sources.save',{id:source.id,expectedVersion:source.version,name:source.name,baseUrl:'https://second.invalid/v1',secret:'synthetic-new-key',models:source.models});
 const start=f.host.nativeTurns.length;
 await done(f,await send('NEW_ACCOUNT_TEXT'));
 expect(JSON.stringify(f.host.nativeTurns.slice(start))).not.toMatch(/OLD_ACCOUNT_TEXT|old-account/);
});
