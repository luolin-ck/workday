import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';
import {loginRequired,retryLink} from '../../src/main/cowork/work-question';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {AppService} from '../../src/main/service';

it.each(['text','option'])('pauses a genuine model question, validates the answer and resumes the same request (%s)',async mode=>{
 let rounds=0;
 const f=await fixture(async turn=>{
  if(++rounds===1){
   expect(turn.tools.some(t=>t.name==='workday_ask_user')).toBe(true);
   const call={id:'question1',name:'workday_ask_user',arguments:JSON.stringify({question:'Which region?',options:['North','South'],allowText:mode==='text'})};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
  }
  expect(turn.nativeHistory.find(m=>m.tool_call_id==='question1')?.content).toContain(mode==='text'?'Elsewhere':'North');
  return {text:'Answered',calls:[],nativeOutput:[{role:'assistant',content:'Answered'}]};
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Fixture',baseUrl:'',models:[]});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Specify a region',model:{sourceId:source.id,modelId:'codex-default'},context:emptyContext()});
 const work=()=>f.service.call('work.list',{conversationId:f.chat.id}).then(rows=>rows[0]);
 await vi.waitFor(async()=>expect((await work())?.status).toBe('waiting_user'),{timeout:2500});
 const {id,question}=await work();expect(question).toMatchObject({kind:'question',prompt:'Which region?',options:['North','South'],allowText:mode==='text'});
 if(mode==='text'){
  // Simulate closing immediately after the durable question, before the UI status transaction.
  await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('waiting_user'));
  await f.store.transaction(()=>{
   for(const [table,key] of [['workSessions',id],['requests',sent.requestId]] as const)f.store.put(table,{...f.store.get<any>(table,key),status:'running'});
  });
  await f.service.recover();
  expect((await work()).question?.id).toBe(question?.id);
  expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('waiting_user');
 }
 await expect(f.service.call('work.resume',{id})).rejects.toThrow();
 const payload={id,questionId:question!.id,answer:mode==='text'?'Elsewhere':'North'};
 await expect(f.service.call('work.answer',{...payload,answer:mode==='text'?' ':'Elsewhere'})).rejects.toThrow();
 expect(rounds).toBe(1);
 await f.service.call('work.answer',payload);await done(f,sent);
 expect(await work()).toMatchObject({id,requestId:sent.requestId,status:'completed',usage:{modelCalls:2,toolCalls:1}});
 await expect(f.service.call('work.answer',payload)).rejects.toThrow();
 expect(rounds).toBe(2);
});

it.each(['read','skip','still_login'] as const)('settles the pinned login link tool before the next model call (%s)',async action=>{
 const link='https://docs.example.test/first',reads:{tab?:string;url:string;request:string;recipient:string}[]=[];
 let rounds=0;
 const f=await fixture(async turn=>{
  if(++rounds===1){
   const call={id:'page',name:'workday_read_link',arguments:JSON.stringify({url:link})};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
  }
  const results=turn.nativeHistory.filter(m=>m.tool_call_id==='page');expect(results).toHaveLength(1);
  expect(results[0].content).toContain(action==='skip'?'skipped':'synthetic page text');
  return {text:'Done',nativeOutput:[{role:'assistant',content:'Done'}],calls:[]};
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 f.service.browserHost={grant:()=>null,release:()=>{},execute:async()=>{throw Error('unexpected tab action');},readLink:async(ctx,url)=>{
  reads.push({tab:ctx.tabId,url,request:ctx.requestId,recipient:ctx.recipient});
  if(reads.length===1||reads.length===2&&action==='still_login')throw loginRequired('original-tab');
  return {text:'synthetic page text'};
 }};
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Fixture',baseUrl:'',models:[]});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Read '+link,model:{sourceId:source.id,modelId:'codex-default'},context:emptyContext()});
 const work=()=>f.service.call('work.list',{conversationId:f.chat.id}).then(rows=>rows[0]);
 await vi.waitFor(async()=>expect((await work())?.question?.kind).toBe('browser_login'));
 const first=await work();
 const toolStatus=()=>f.store.list<any>('messages').find(m=>m.toolCallId==='page')?.toolCalls[0].status;
 expect(toolStatus()).toBe('waiting_user');
 const respond=(questionId:string,answer:string)=>f.service.call('work.answer',{id:first.id,questionId,answer});
 await expect(respond(first.question!.id,link)).rejects.toThrow();
 await respond(first.question!.id,action==='skip'?'跳过此页':retryLink);
 if(action==='still_login'){
  await vi.waitFor(async()=>{const q=(await work()).question;expect(q).toBeDefined();expect(q?.id).not.toBe(first.question?.id);});
  await expect(respond(first.question!.id,retryLink)).rejects.toThrow();
  await respond((await work()).question!.id,retryLink);
 }
 await done(f,sent);
 expect(reads.map(r=>r.tab)).toEqual(action==='skip'?[undefined]:action==='read'?[undefined,'original-tab']:[undefined,'original-tab','original-tab']);
 expect(reads.every(r=>r.url===link&&r.request===sent.requestId&&r.recipient===reads[0].recipient)).toBe(true);
 expect((await work()).usage).toMatchObject({modelCalls:2,toolCalls:1});expect(rounds).toBe(2);
 expect(toolStatus()).toBe(action==='skip'?'skipped':'success');
 expect(f.store.list<any>('messages').filter(m=>m.toolCallId==='page')).toHaveLength(1);
});

it.each(['question','browser_login'])('exports, previews and restores a read-only %s waiting checkpoint',async kind=>{
 const url='https://fixture.invalid/page',isLogin=kind==='browser_login';
 const f=await fixture(async()=>{
  const call={id:'pending',name:isLogin?'workday_read_link':'workday_ask_user',arguments:JSON.stringify(isLogin?{url}:{question:'Which one?'})};
  return {text:'',calls:[call],nativeOutput:[{role:'assistant',tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
 });
 f.service.browserHost={grant:()=>null,release:()=>{},execute:async()=>{throw Error('unexpected');},readLink:async()=>{throw loginRequired('private-tab-token');}};
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Backup CLI fixture',baseUrl:'',models:[]});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Read '+url,model:{sourceId:source.id,modelId:'codex-default'},context:emptyContext()});
 const live=await vi.waitFor(async()=>{const [w]=await f.service.call('work.list',{conversationId:f.chat.id});expect(w?.question?.kind).toBe(kind);expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('waiting_user');return w;});
 const backup=await f.service.backup(),file=path.join(f.dir,'waiting.json');
 expect(backup.rows.messages.find(m=>m.id===live.assistantMessageId)).toMatchObject({status:'cancelled'});
 expect(backup.rows.workSessions.find(w=>w.id===live.id)).toMatchObject({status:'stopped'});
 expect(JSON.stringify(backup)).not.toContain(live.question!.id);expect(JSON.stringify(backup)).not.toContain('private-tab-token');
 if(isLogin)expect(backup.rows.messages.find(m=>m.toolCallId==='pending')?.toolCalls[0].status).toBe('skipped');
 await fs.writeFile(file,JSON.stringify(backup));f.backup(file);
 const preview=await f.service.call('data.validate',{}),copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const store=await Store.open(path.join(copy.path,'workday.sqlite')),restored=new AppService(store,f.service.credentials,{} as never,copy.path,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 try{
  await restored.recover();
  const work=await restored.call('work.get',{id:live.id});expect(work.question).toBeUndefined();expect(work.status).toBe('stopped');
  expect(store.get<any>('conversations',f.chat.id).waitingRequestId).toBeUndefined();expect(store.list('requests')).toHaveLength(0);
  await expect(restored.call('work.answer',{id:live.id,questionId:live.question!.id,answer:'Yes'})).rejects.toThrow();
  await expect(restored.call('work.resume',{id:live.id})).rejects.toThrow();
 }finally{await restored.dispose();store.close();}
 expect((await f.service.call('work.get',{id:live.id})).question).toEqual(live.question);
});
