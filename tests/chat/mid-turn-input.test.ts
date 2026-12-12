import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {memoryInstructions} from '../../src/main/cowork/knowledge-memory';
import type {ModelTurnRunner} from '../../src/main/cowork/runtime-contracts';
import {fixture,done} from '../fixtures/chat-service';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {AppService} from '../../src/main/service';
import {Credentials} from '../../src/main/storage/credentials';

it('restores queued text as editable drafts and only sends on an explicit request',async()=>{
 const f=await fixture(),conversationId=f.chat.id,first={id:randomUUID(),text:'First draft'},second={id:randomUUID(),text:'Remove me'};
 const old=await f.service.backup();
 expect(old.version).toBe(6);
 await (f.service as any).validateBackup(old);
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,queuedMessages:[first,second].map(m=>({...m,workId:randomUUID(),error:'local state'}))}));
 const backup=await f.service.backup();
 expect(backup.version).toBe(7);
 expect(backup.rows.conversations[0].restoredDrafts).toEqual([first,second]);
 expect(backup.rows.conversations[0]).not.toHaveProperty('queuedMessages');
 const file=path.join(f.dir,'queued.json');await fs.writeFile(file,JSON.stringify(backup));f.backup(file);
 const preview=await f.service.call('data.validate',{}),copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const store=await Store.open(path.join(copy.path,'workday.sqlite')),credentials=new Credentials(path.join(copy.path,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});
 await credentials.init();
 const service=new AppService(store,credentials,{openBackup:async()=>file} as any,copy.path,f.host.run,{globalSkillRoot:null,globalHarnessRoot:null});
 try{
  await service.recover();
  expect((await service.call('state.get',{})).conversations[0].restoredDrafts).toEqual([first,second]);
  expect(store.list('requests')).toHaveLength(0);
  await service.call('chat.editRestoredDraft',{conversationId,id:first.id,expectedText:first.text,text:'Edited'});
  await service.call('chat.editRestoredDraft',{conversationId,id:second.id,expectedText:second.text,text:null});
  const input={conversationId,restoredDraftId:first.id,text:'Edited',model:f.model,context:emptyContext()};
  await expect(service.call('chat.send',input)).rejects.toThrow();
  const secondBackup=await service.backup();
  expect(secondBackup.rows.conversations[0].restoredDrafts).toEqual([{id:first.id,text:'Edited'}]);
  await fs.writeFile(file,JSON.stringify(secondBackup));
  const secondPreview=await service.call('data.validate',{}),secondCopy=await service.call('data.restoreCopy',{token:secondPreview!.token});
  const reopened=await Store.open(path.join(secondCopy.path,'workday.sqlite'));
  try{expect(reopened.get<any>('conversations',conversationId).restoredDrafts).toEqual([{id:first.id,text:'Edited'}]);}
  finally{reopened.close();}
  const source=await service.call('sources.save',{name:'New fixture',baseUrl:'https://fixture.invalid/v1',models:[{id:'plain',name:'Plain',supportsTools:true}]});
  input.model={sourceId:source.id,modelId:'plain'};
  const attempts=await Promise.allSettled([service.call('chat.send',input),service.call('chat.send',input)]);
  expect(attempts.filter(a=>a.status==='fulfilled')).toHaveLength(1);
  await vi.waitFor(()=>expect(store.list<any>('requests').map(r=>r.status)).toEqual(['complete']));
  await expect(service.call('chat.send',input)).rejects.toThrow();
  expect(store.list<any>('messages').filter(m=>m.role==='user').map(m=>m.content)).toEqual(['Edited']);
  expect((await service.call('state.get',{})).conversations[0].restoredDrafts??[]).toEqual([]);
 }finally{await service.dispose();store.close();}
});

const reply=(text:string)=>({text,calls:[],nativeOutput:[{role:'assistant',content:text}]});
function withBootstrap(run:ModelTurnRunner):ModelTurnRunner{
 return async turn=>{
  if(turn.instructions===memoryInstructions)return reply('[]');
  const tool=turn.tools[0],id=(tool?.parameters as any)?.properties?.skillId?.enum?.[0];
  if(turn.tools.length===1&&tool.name==='workday_skill_read'&&id){
   const call={id:randomUUID(),name:tool.name,arguments:JSON.stringify({skillId:id,path:'SKILL.md'})};
   return {text:'',calls:[call],nativeOutput:[{type:'function_call',call_id:call.id,name:call.name,arguments:call.arguments}]};
  }
  return run(turn);
 };
}
it('interrupts a pending model call and applies the input once in the same work',async()=>{
 let release!:()=>void,signal:AbortSignal|undefined,received='';
 const stalled=new Promise<void>(resolve=>release=resolve);
 const f=await fixture(withBootstrap(async turn=>{
  if(!signal){signal=turn.signal;await stalled;return reply('stale');}
  received=JSON.stringify(turn.nativeHistory);return reply('updated');
 }));
 try{
  const send=await f.service.call('chat.send',{conversationId:f.chat.id,text:'first',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(signal).toBeDefined());
  const work=f.store.list<any>('workSessions')[0];
  const args={id:work.id,inputId:randomUUID(),text:'STEER_MARKER',interrupt:true};
  await f.service.call('work.steer',args);
  expect(signal!.aborted).toBe(true);
  await done(f,send);
  expect(received.match(/STEER_MARKER/g)).toHaveLength(1);
  expect(f.store.list<any>('workSessions')).toHaveLength(1);
  expect(f.store.list<any>('messages').find(m=>m.role==='assistant').content).toBe('updated');
 }finally{release();}
});
it('holds queued turns until completion, supports removal and submits each remaining turn in order',async()=>{
 let release!:()=>void,first=true;
 const gate=new Promise<void>(resolve=>release=resolve);
 const f=await fixture(withBootstrap(async()=>{if(first){first=false;await gate;}return reply('ok');}));
 try{
  await f.service.call('chat.send',{conversationId:f.chat.id,text:'one',model:f.model,context:emptyContext()});
  const workId=f.store.list<any>('workSessions')[0].id;
  const enqueue=(text:string,inputId=randomUUID())=>f.service.call('chat.enqueue',{workId,inputId,text});
  const removed=randomUUID(),two=randomUUID();
  await enqueue('withdrawn',removed);await enqueue('two',two);await enqueue('two',two);await enqueue('three');
  await f.service.call('chat.dequeue',{conversationId:f.chat.id,inputId:removed});
  expect(f.store.get<any>('conversations',f.chat.id).queuedMessages.map((m:any)=>m.text)).toEqual(['two','three']);
  const sent=()=>f.store.list<any>('messages').filter(m=>m.role==='user').map(m=>m.content);
  expect(sent()).toEqual(['one']);
  release();
  await vi.waitFor(()=>expect(sent()).toEqual(['one','two','three']),{timeout:5000});
  await vi.waitFor(()=>expect(f.store.get<any>('conversations',f.chat.id).activeRequestId).toBeNull());
  expect(f.store.get<any>('conversations',f.chat.id).queuedMessages??[]).toEqual([]);
 }finally{release();}
});
it('retains a queued message across stopping, then dispatches once on explicit send',async()=>{
 let started=false,release!:()=>void;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(withBootstrap(async()=>{if(!started){started=true;await gate;}return reply('ok');}));
 try{
  await f.service.call('chat.send',{conversationId:f.chat.id,text:'first',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(started).toBe(true));
  const conversationId=f.chat.id,workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID();
  await f.service.call('chat.enqueue',{workId,inputId,text:'second'});
  await f.service.call('work.stop',{id:workId});
  const users=()=>f.store.list<any>('messages').filter(m=>m.role==='user').map(m=>m.content);
  expect(users()).toEqual(['first']);
  const sends=await Promise.allSettled([1,2].map(()=>f.service.call('chat.sendQueued',{conversationId,inputId})));
  expect(sends.filter(s=>s.status==='fulfilled')).toHaveLength(1);
  expect(users()).toEqual(['first','second']);
  await vi.waitFor(()=>expect(f.store.get<any>('conversations',conversationId).activeRequestId).toBeNull());
 }finally{release();}
});
it('keeps new turns queued while a question is open and resumes FIFO after the answer',async()=>{
 let first=true;
 const f=await fixture(async()=>{
  if(first){first=false;
   const call={id:'ask-order',name:'workday_ask_user',arguments:JSON.stringify({question:'Which day?',options:['Today','Tomorrow'],allowText:false})};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
  }
  return reply('done');
 });
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Queue fixture',baseUrl:'',models:[]});
 const model={sourceId:source.id,modelId:'codex-default'},conversationId=f.chat.id;
 const send=(text:string)=>f.service.call('chat.send',{conversationId,text,model,context:emptyContext()});
 await send('choose');
 await vi.waitFor(()=>expect(f.store.list<any>('requests')[0].status).toBe('waiting_user'));
 const [work]=await f.service.call('work.list',{conversationId});
 const inputId=randomUUID();
 await f.service.call('chat.enqueue',{inputId,workId:work.id,text:'later'});
 await expect(f.service.call('chat.sendQueued',{inputId,conversationId})).rejects.toThrow();
 await expect(send('out of order')).rejects.toThrow();
 expect(f.store.list<any>('requests')).toHaveLength(1);
 await f.service.call('work.answer',{id:work.id,questionId:work.question!.id,answer:'Today'});
 await vi.waitFor(()=>expect(f.store.get<any>('messages',inputId)?.content).toBe('later'));
 await vi.waitFor(()=>expect(f.store.get<any>('conversations',conversationId).activeRequestId).toBeNull());
});
it('continues FIFO when the head is withdrawn while the next turn is being prepared',async()=>{
 let startFirst!:()=>void,startHead!:()=>void,preparing=false,first=true;
 const firstGate=new Promise<void>(r=>startFirst=r),headGate=new Promise<void>(r=>startHead=r);
 const f=await fixture(withBootstrap(async()=>{if(first){first=false;await firstGate;}return reply('ok');}));
 const conversationId=f.chat.id;
 try{
  await f.service.call('chat.send',{conversationId,text:'one',model:f.model,context:emptyContext()});
  const workId=f.store.list<any>('workSessions')[0].id,head=randomUUID(),tail=randomUUID();
  for(const [inputId,text] of [[head,'remove me'],[tail,'still queued']])await f.service.call('chat.enqueue',{workId,inputId,text});
  const service=f.service as any,refresh=service.refreshSkills.bind(service);
  vi.spyOn(service,'refreshSkills').mockImplementation(async(...args)=>{
   const current=f.store.get<any>('conversations',conversationId);
   if(!preparing&&!current.activeRequestId&&current.queuedMessages?.[0]?.id===head){preparing=true;await headGate;}
   return refresh(...args);
  });
  startFirst();
  await vi.waitFor(()=>expect(preparing).toBe(true));
  await f.service.call('chat.dequeue',{conversationId,inputId:head});
  startHead();
  await vi.waitFor(()=>expect(f.store.get<any>('messages',tail)?.content).toBe('still queued'),{timeout:2000});
  await vi.waitFor(()=>expect(f.store.get<any>('conversations',conversationId).activeRequestId).toBeNull());
  expect(f.store.get('messages',head)).toBeFalsy();
 }finally{startFirst();startHead();}
});
