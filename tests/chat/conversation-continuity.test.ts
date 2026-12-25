import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {OPERATIONS} from '../../src/shared/api';
import {emptyContext,type Conversation} from '../../src/shared/types';
import {runModelTurn} from '../../src/main/chat/model-adapter';
import * as dingTalk from '../../src/main/cowork/dingtalk-document';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';
import {AppService} from '../../src/main/service';
import {Credentials} from '../../src/main/storage/credentials';
import {Store} from '../../src/main/storage/store';
import {fixture,done} from '../fixtures/chat-service';
import {createTurnFixture} from '../fixtures/codex-turn';

it('marks only newly created chats, including an atomic draft send, without migrating old rows or portable backups', async()=>{
 const f=await fixture();
 const old={...f.chat,id:randomUUID()};
 delete old.continuity;
 await f.store.transaction(()=>f.store.put('conversations',old));
 const sent=await f.service.call('chat.send',{conversationId:null,owner:{conversationId:null,projectId:null,draftKey:randomUUID()},text:'first',model:f.model,context:emptyContext()});
 await done(f,sent);
 const chats=(await f.service.call('state.get',{})).conversations;
 expect(chats.filter(c=>c.continuity).map(c=>c.id).sort()).toEqual([f.chat.id,sent.conversationId].sort());
 expect(f.store.get('conversations',old.id)).toEqual(old);
 const backup=await f.service.backup();
 expect(backup.rows.conversations.some((c:Conversation)=>c.continuity)).toBe(false);
 await (f.service as any).validateBackup(backup);
});

it('keeps selected tasks after sending an isolated restored draft but never gives the draft access to their links',async()=>{
 const f=await fixture(),draft={id:randomUUID(),text:'Isolated draft'};
 const task=await f.service.call('tasks.save',{title:'Example',notes:'https://alidocs.dingtalk.com/i/nodes/example',date:'2026-12-24',completed:false,projectId:null});
 const selected={...emptyContext(),taskIds:[task.id]};
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,context:selected,restoredDrafts:[draft]}));
 const send={conversationId:f.chat.id,model:f.model};
 await done(f,await f.service.call('chat.send',{...send,text:draft.text,restoredDraftId:draft.id,context:emptyContext()}));
 const hasReader=()=>f.host.nativeTurns.at(-1)?.tools.some(t=>t.name==='workday_dingtalk_read');
 expect(hasReader()).toBe(false);
 const chat=f.store.get<Conversation>('conversations',f.chat.id)!;
 expect(chat.context.taskIds).toEqual([task.id]);
 await done(f,await f.service.call('chat.send',{...send,text:'Continue',context:chat.context}));
 expect(hasReader()).toBe(true);
 await done(f,await f.service.call('chat.send',{...send,text:'Remove',context:emptyContext()}));
 expect(hasReader()).toBe(false);
});

async function setup(){
 const mock=createTurnFixture(), turns:{id:string;link?:string;from?:number;history:ModelTurnInput['nativeHistory'];enabled:boolean;tools:string[]}[]=[];
 let rejectNext=false;
 const f=await fixture(async({responseChain,...input})=>{
  const result=await mock.run(input);
  if(!input.tools.length)return result;
  const id='resp_'+(turns.length+1);
  turns.push({id,link:responseChain?.previousResponseId,from:responseChain?.appendFrom,enabled:!!responseChain,history:input.nativeHistory,tools:input.tools.map(t=>t.name)});
  if(rejectNext){rejectNext=false;responseChain?.onUnsupported('local');return result;}
  return {...result,responseId:id};
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const open=()=>f.service.call('conversations.create',{model:f.model,projectId:null,date:null});
 const send=async(chat:Conversation,text:string,context=emptyContext())=>{
  const start=turns.length;
  await done(f,await f.service.call('chat.send',{conversationId:chat.id,model:f.model,context,text}));
  return turns.slice(start);
 };
 return {f,turns,open,send,reject:()=>{rejectNext=true;}};
}

it('chains new Responses chats without a setting and keeps old chats and backups separate',async()=>{
 const {f,turns,open,send}=await setup();
 const old={...f.chat,id:randomUUID()};delete old.continuity;
 await f.store.transaction(()=>f.store.put('conversations',old));
 await send(old,'Legacy');
 expect(turns.every(t=>!t.enabled)).toBe(true);
 const chat=f.chat;
 const first=await send(chat,'First');
 expect(first[0].enabled).toBe(true);
 expect(first[0].link).toBeUndefined();
 expect(first[1].link).toBe(first[0].id);
 expect(first[1].history.slice(first[1].from)).toMatchObject([{type:'function_call_output'}]);
 const next=await send(chat,'Second');
 expect(next[0].link).toBe(first.at(-1)!.id);
 expect(next[0].history.slice(next[0].from)).toEqual([{role:'user',content:[{type:'input_text',text:'Second'}]}]);
 const distinct=await send(await open(),'Separate');
 expect(distinct[0].link).toBeUndefined();
 expect(JSON.stringify(distinct[0].history)).not.toContain('Second');
 const backup=await f.service.backup();
 expect(JSON.stringify(backup)).not.toMatch(/resp_\d|responseChainEnabled|response-chain:/);
 expect(OPERATIONS).not.toContain('sources.continuation');
});

it('stops retrying an unsupported model without disabling other sources or a changed source',async()=>{
 const {f,open,send,reject,turns}=await setup();
 const chat=await open();reject();
 const first=await send(chat,'First');
 expect(first.map(t=>t.enabled)).toEqual([true,false]);
 const next=await send(chat,'Next');
 expect(next.every(t=>!t.enabled)).toBe(true);
 expect(JSON.stringify(next[0].history)).toContain('First');
 expect((await send(await open(),'Same model')).every(t=>!t.enabled)).toBe(true);
 const source=(await f.service.call('state.get',{})).sources[0];
 const options={baseUrl:'https://other.invalid/v1',models:source.models};
 const other=await f.service.call('sources.save',{...options,name:'Other'});
 const model={sourceId:other.id,modelId:f.model.modelId};
 const distinct=await f.service.call('conversations.create',{model,projectId:null,date:null});
 await done(f,await f.service.call('chat.send',{conversationId:distinct.id,model,text:'Independent',context:emptyContext()}));
 expect(turns.at(-1)?.enabled).toBe(true);
 await f.service.call('sources.save',{...options,name:source.name,id:source.id,expectedVersion:source.version});
 expect((await send(await open(),'Updated'))[0].enabled).toBe(true);
});

it('starts from visible chat after a selection change and never chains private attachment content into another turn',async()=>{
 const {f,open,send}=await setup();
 const chat=await open();
 const task=await f.service.call('tasks.save',{title:'Example',notes:'https://alidocs.dingtalk.com/i/nodes/example',date:'2026-12-24',completed:false,projectId:null});
 const context={...emptyContext(),taskIds:[task.id]};
 await send(chat,'Selected',context);
 const changed=await send(chat,'Remove');
 expect(changed[0].link).toBeUndefined();
 expect(JSON.stringify(changed[0].history)).toContain('Selected');
 const refs=await f.service.pasteAttachments({projectId:null,conversationId:chat.id,draftKey:chat.id},[{name:'secret.txt',bytes:Buffer.from('ATTACHMENT_LOCAL_ONLY')}]);
 await send(chat,'With file',{...emptyContext(),attachmentRefs:refs});
 const next=await send(chat,'Without file');
 expect(next[0].link).toBeUndefined();
 expect(JSON.stringify(next[0].history)).not.toContain('ATTACHMENT_LOCAL_ONLY');
});

it('rebuilds an oversized prior role history from the original goal and recent same-source chat, preserving the selected link',async()=>{
 const {f,open,send}=await setup();
 const chat=await open();
 const task=await f.service.call('tasks.save',{title:'Example',notes:'https://alidocs.dingtalk.com/i/nodes/retained',date:'2026-12-24',completed:false,projectId:null});
 const selected={...emptyContext(),taskIds:[task.id]};
 const messages=()=>f.store.conversationMessages(chat.id);
 await f.store.transaction(()=>{
  for(let i=0;i<16;i++){
   const requestId=randomUUID(),userId=randomUUID();
   const model=i===1?{...f.model,sourceId:randomUUID()}:f.model;
   const row={createdAt:new Date().toISOString(),requestId,conversationId:chat.id,snapshot:{projectId:null,model,sourceVersion:1},status:'complete'};
   f.store.put('messages',{...row,role:'user',content:i===0?'ORIGINAL_GOAL':i===1?'OTHER_SOURCE_PRIVATE':'user'+i,id:userId});
   f.store.put('messages',{...row,role:'assistant',content:'answer'+i,replyToMessageId:userId,id:randomUUID()});
  }
 });
 await send(chat,'Last question',selected);
 const before=messages().length;
 const cache=f.store.get<any>('settings','skill-task:'+chat.id);
 for(const role of Object.values<any>(cache.roles)){
  role.history.push(...Array.from({length:300},()=>({role:'assistant',content:'OLD_PRIVATE_CHECKPOINT'})));
 }
 await f.store.transaction(()=>f.store.put('settings',cache));
 const resumed=await send(chat,'Continue now',selected);
 expect(resumed[0].link).toBeUndefined();
 const text=JSON.stringify(resumed.at(-1)!.history);
 expect(text).not.toMatch(/OLD_PRIVATE_CHECKPOINT|OTHER_SOURCE_PRIVATE/);
 expect(text).toContain('ORIGINAL_GOAL');
 expect(text).toContain('Last question');
 expect(text).toContain('Continue now');
 expect(messages().length).toBeGreaterThan(before);
 expect(messages().some(m=>m.content==='OTHER_SOURCE_PRIVATE')).toBe(true);
 expect(resumed.at(-1)?.tools).toContain('workday_dingtalk_read');
});

it('reopens a stored conversation, resumes by response id and recovers an expired id without repeating the document read',async()=>{
 const f=await fixture(runModelTurn),url='https://alidocs.dingtalk.com/i/nodes/test_okr';
 const read=vi.spyOn(dingTalk,'readDingTalkDocument').mockResolvedValue({url,title:'Test',content:'SYNTHETIC_DOCUMENT',nextCursor:null});
 const bodies:any[]=[];
 let expired=false;
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
  const body=JSON.parse(String(init.body));
  bodies.push(body);
  if(expired){
   expired=false;
   return Response.json({error:{code:'previous_response_not_found',param:'previous_response_id'}},{status:404});
  }
  const tool=body.tools[0],id='resp_reopen_'+bodies.length;
  const call=(name:string,args:object)=>({type:'function_call',name,call_id:'call_'+id,arguments:JSON.stringify(args)});
  const item=body.tools.length===1&&tool.name==='workday_skill_read'
   ?call(tool.name,{skillId:tool.parameters.properties.skillId.enum[0],path:'SKILL.md'})
   :!read.mock.calls.length&&body.tools.some((t:any)=>t.name==='workday_dingtalk_read')
    ?call('workday_dingtalk_read',{url})
    :{type:'message',role:'assistant',content:[{type:'output_text',text:'Test answer'}]};
  return Response.json({id,status:'completed',store:body.store,output:[item]},{headers:{'x-request-id':'trace_'+id}});
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const task=await f.service.call('tasks.save',{date:'2026-12-24',title:'OKR',notes:url,completed:false,projectId:null});
 const chat=await f.service.call('conversations.create',{model:f.model,projectId:null,date:null});
 const context={...emptyContext(),taskIds:[task.id]};
 await f.service.call('conversations.context',{id:chat.id,context,expectedVersion:chat.version});
 const send={conversationId:chat.id,model:f.model};
 await done(f,await f.service.call('chat.send',{...send,text:'Read this task',context}));
 expect(read).toHaveBeenCalledOnce();
 expect(bodies[0].store).toBe(true);
 expect(bodies[0]).not.toHaveProperty('previous_response_id');
 expect(bodies[1]).toMatchObject({store:true,previous_response_id:'resp_reopen_1'});
 const start=bodies.length;
 const store=await Store.open(f.store.file);
 const credentials=new Credentials(path.join(f.dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});
 await credentials.init();
 const service=new AppService(store,credentials,{} as any,f.dir,runModelTurn,{globalSkillRoot:null,globalHarnessRoot:null});
 try{
  await service.recover();
  const state=await service.call('state.get',{});
  const saved=state.conversations.find(c=>c.id===chat.id)!;
  expect(saved.context.taskIds).toEqual([task.id]);
  expect(JSON.stringify(state)).not.toContain('resp_reopen_');
  expired=true;
  await done({...f,store,service},await service.call('chat.send',{...send,text:'Try again',context:saved.context}));
  expect(bodies).toHaveLength(start+2);
  expect(bodies[start]).toMatchObject({store:true,previous_response_id:'resp_reopen_'+start,input:[{role:'user'}]});
  expect(JSON.stringify(bodies[start].input)).toContain('Try again');
  expect(bodies[start].tools.some((t:any)=>t.name==='workday_dingtalk_read')).toBe(true);
  expect(bodies[start+1]).not.toHaveProperty('previous_response_id');
  expect(JSON.stringify(bodies[start+1].input)).toContain('SYNTHETIC_DOCUMENT');
  expect(read).toHaveBeenCalledOnce();
  await done({...f,store,service},await service.call('chat.send',{...send,text:'Continue',context:saved.context}));
  expect(bodies[start+2].previous_response_id).toBe('resp_reopen_'+(start+2));
 }finally{await service.dispose();store.close();}
});

it('chains the first atomic draft send with the next message without a setup step',async()=>{
 const {f,turns,send}=await setup();
 const sent=await f.service.call('chat.send',{conversationId:null,owner:{conversationId:null,projectId:null,draftKey:randomUUID()},text:'From draft',model:f.model,context:emptyContext()});
 await done(f,sent);
 expect(turns[0].enabled).toBe(true);
 const previous=turns.at(-1)!.id;
 const chat=f.store.get<Conversation>('conversations',sent.conversationId)!;
 expect((await send(chat,'And then'))[0].link).toBe(previous);
});

it('recognizes the exact direct-chat marker saved by 0.2.20 without changing explicit workflow selections',async()=>{
 const {f,send}=await setup();
 const ref={id:BUILTIN_HARNESS_IDS.standard,version:1,hash:'6a9766dcdbaf33a210fac0c08acd5170adaad9e3169d9fb30d6b926b5ef7fb88'};
 const saved={...f.chat,engine:'workday' as const,continuity:true as const,harness:ref};
 const invalid={...saved,id:randomUUID(),harness:{...ref,hash:'0'.repeat(64)}};
 const explicit={...saved,id:randomUUID(),harness:(await f.service.call('state.get',{})).defaultHarness!};
 await f.store.transaction(()=>{for(const c of [saved,invalid,explicit])f.store.put('conversations',c);});
 const chats=(await f.service.call('state.get',{})).conversations;
 expect(chats.find(c=>c.id===saved.id)?.harness).toBeUndefined();
 expect(chats.find(c=>c.id===invalid.id)?.harness).toEqual(invalid.harness);
 expect(chats.find(c=>c.id===explicit.id)?.harness).toEqual(explicit.harness);
 expect(f.store.get<Conversation>('conversations',saved.id)?.harness).toEqual(ref);
 const turns=await send(saved,'Continue normally');
 expect(turns[0].enabled).toBe(true);
 expect((await send(saved,'Next turn'))[0].link).toBe(turns.at(-1)!.id);
 expect((await f.service.call('work.list',{conversationId:saved.id})).every(w=>w.harness.name==='普通聊天')).toBe(true);
});
