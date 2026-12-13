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
it('moves only the chosen queued message into the current work once, then drains the remaining queue',async()=>{
 let release!:()=>void,signal:AbortSignal|undefined;
 const gate=new Promise<void>(r=>release=r),turns:string[]=[];
 const f=await fixture(withBootstrap(async turn=>{
  if(!signal){await turn.onDelta?.('old draft');signal=turn.signal;await gate;return reply('stale');}
  await turn.onDelta?.('updated');
  turns.push(JSON.stringify(turn.nativeHistory));return reply('updated');
 }));
 try{
  const conversationId=f.chat.id;
  const stream:string[]=[];
  f.service.subscribe(event=>{
   if(event.type==='chatDelta')stream.push(event.text??'');
   if(event.type==='chatReplan')stream.push('reset');
  });
  await f.service.call('chat.send',{conversationId,text:'first',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(signal).toBeDefined());
  const workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID(),text='QUEUE_MARKER\n请保留第二行';
  for(const [id,value] of [[randomUUID(),'second'],[inputId,text],[randomUUID(),'third']]){
   await f.service.call('chat.enqueue',{workId,inputId:id,text:value});
  }
  const snapshots:{queued:boolean;steered:boolean}[]=[];
  const off=f.service.subscribe(event=>{
   if(event.type!=='stateChanged')return;
   const queued=f.store.get<any>('conversations',conversationId).queuedMessages.some((m:any)=>m.id===inputId);
   const steered=f.store.get<any>('workSessions',workId).inbox.some((m:any)=>m.id===inputId);
   snapshots.push({queued,steered});
  });
  const promote=()=>f.service.call('chat.steerQueued',{conversationId,workId,inputId});
  const [work]=await Promise.all([promote(),promote()]);
  off();
  expect(snapshots[0]).toEqual({queued:false,steered:true});
  expect(work.inbox).toEqual([expect.objectContaining({id:inputId,text})]);
  expect(signal!.aborted).toBe(true);
  await vi.waitFor(()=>expect(f.store.list<any>('requests').map(r=>r.status)).toEqual(['complete','complete','complete']),{timeout:5000});
  expect(turns[0].match(/QUEUE_MARKER/g)).toHaveLength(1);
  expect(stream.slice(0,3)).toEqual(['old draft','reset','updated']);
  expect(f.store.conversationMessages(conversationId).filter(m=>m.role==='user').map(m=>m.content)).toEqual(['first','second','third']);
  const [persisted]=await f.service.call('work.list',{conversationId});
  expect(persisted.inbox).toEqual([expect.objectContaining({id:inputId,text,applied:true})]);
  const backup=await f.service.backup();
  expect(backup.rows.workSessions[0].inbox).toEqual(persisted.inbox);
  await (f.service as any).validateBackup(backup);
  expect(f.store.get<any>('conversations',conversationId).queuedMessages).toEqual([]);
 }finally{release();}
});
it('lets the next turn take an earlier queue entry but never redirects a stale click to that turn',async()=>{
 let release!:()=>void,signal:AbortSignal|undefined,first=true;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(withBootstrap(async turn=>{
  if(first){first=false;await gate;}
  else if(!signal){signal=turn.signal;await new Promise<void>(r=>turn.signal.addEventListener('abort',()=>r(),{once:true}));}
  return reply('ok');
 }));
 const conversationId=f.chat.id;
 try{
  await f.service.call('chat.send',{conversationId,text:'one',model:f.model,context:emptyContext()});
  const workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID();
  await f.service.call('chat.enqueue',{workId,inputId:randomUUID(),text:'two'});
  await f.service.call('chat.enqueue',{workId,inputId,text:'three'});
  release();
  await vi.waitFor(()=>expect(signal).toBeDefined(),{timeout:5000});
  await expect(f.service.call('chat.steerQueued',{conversationId,workId,inputId})).rejects.toThrow();
  const next=f.store.list<any>('workSessions')[1];
  await f.service.call('chat.steerQueued',{conversationId,workId:next.id,inputId});
  expect(signal!.aborted).toBe(true);
  await done(f,{requestId:next.requestId});
  expect((await f.service.call('work.get',{id:next.id})).inbox).toEqual([expect.objectContaining({id:inputId,text:'three',applied:true})]);
  expect(f.store.get('messages',inputId)).toBeFalsy();
 }finally{release();}
});
it('retains settled tool history while replacing a streamed draft after guidance',async()=>{
 let count=0,release!:()=>void,streaming=false;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(async turn=>{
  if(++count===1){
   const call={id:'clock',name:'workday_time',arguments:'{}'};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',id:call.id,function:{name:call.name,arguments:call.arguments}}]}]};
  }
  if(count===2){await turn.onDelta?.('abandoned');streaming=true;await gate;return reply('stale');}
  expect(turn.nativeHistory.some(i=>i.tool_call_id==='clock')).toBe(true);
  await turn.onDelta?.('new draft');return reply('new draft');
 });
 try{
  await f.service.call('knowledge.setAutoMemory',{enabled:false});
  const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Clock fixture',baseUrl:'',models:[]});
  const conversationId=f.chat.id,model={sourceId:source.id,modelId:'codex-default'};
  const sent=await f.service.call('chat.send',{conversationId,model,text:'time',context:emptyContext()});
  await vi.waitFor(()=>expect(streaming).toBe(true));
  const workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID();
  await f.service.call('chat.enqueue',{workId,inputId,text:'include the date'});
  await f.service.call('chat.steerQueued',{conversationId,workId,inputId});
  await done(f,sent);
  const rows=f.store.conversationMessages(conversationId);
  expect(rows.filter(m=>m.toolCallId==='clock')).toHaveLength(1);
  expect(rows.find(m=>m.role==='assistant')?.parts).toEqual([{type:'tool',id:'clock'},{type:'text',text:'new draft'}]);
 }finally{release();}
});
it('refuses stale, foreign or withdrawn queue entries and keeps the queue intact on a failed transfer',async()=>{
 let release!:()=>void;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(withBootstrap(async()=>{await gate;return reply('ok');}));
 try{
  const conversationId=f.chat.id;
  await f.service.call('chat.send',{conversationId,text:'first',model:f.model,context:emptyContext()});
  const workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID(),text='carry me';
  const args={conversationId,workId,inputId};
  const withdrawn=randomUUID();
  await f.service.call('chat.enqueue',{workId,inputId:withdrawn,text:'withdrawn'});
  await f.service.call('chat.dequeue',{conversationId,inputId:withdrawn});
  await expect(f.service.call('chat.steerQueued',{...args,inputId:withdrawn})).rejects.toThrow();
  await f.service.call('chat.enqueue',{workId,inputId,text});
  await expect(f.service.call('chat.steerQueued',{...args,conversationId:randomUUID()})).rejects.toThrow();
  await expect(f.service.call('chat.steerQueued',{...args,text:'replace text'})).rejects.toThrow();
  const queue=()=>f.store.get<any>('conversations',conversationId).queuedMessages;
  expect(queue()).toEqual([{id:inputId,workId,text}]);
  await f.service.call('work.stop',{id:workId});
  await expect(f.service.call('chat.steerQueued',args)).rejects.toThrow();
  const other=await f.service.call('sources.save',{name:'Other source',baseUrl:'https://other.invalid/v1',models:[{id:'plain',name:'Plain',supportsTools:false}]});
  await f.service.call('chat.send',{conversationId,text:'different source',model:{...f.model,sourceId:other.id},context:emptyContext()});
  const next=f.store.list<any>('workSessions').at(-1);
  await expect(f.service.call('chat.steerQueued',{...args,workId:next.id})).rejects.toThrow('排队时的模型或工作流已变化');
  await f.service.call('work.stop',{id:next.id});
  expect(queue()).toEqual([{id:inputId,workId,text}]);
  expect((await f.service.call('work.get',{id:workId})).inbox).toEqual([]);
 }finally{release();}
});
it('rolls back the queue claim and leaves the running model alone if inbox insertion fails',async()=>{
 let release!:()=>void,signal:AbortSignal|undefined;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(withBootstrap(async turn=>{signal=turn.signal;await gate;return reply('ok');}));
 const conversationId=f.chat.id;
 try{
  await f.service.call('chat.send',{conversationId,text:'one',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(signal).toBeDefined());
  const work=f.store.list<any>('workSessions')[0],workId=work.id,inputId=randomUUID();
  await f.service.call('chat.enqueue',{workId,inputId,text:'pending'});
  const full=Array.from({length:100},(_,i)=>({id:randomUUID(),text:String(i),applied:true,revision:i+2,createdAt:work.createdAt}));
  await f.store.transaction(()=>f.store.put('workSessions',{...work,inbox:full,revision:101}));
  await expect(f.service.call('chat.steerQueued',{conversationId,workId,inputId})).rejects.toThrow('补充输入已达上限');
  expect(f.store.get<any>('conversations',conversationId).queuedMessages).toEqual([{workId,id:inputId,text:'pending'}]);
  expect(signal!.aborted).toBe(false);
  await f.service.call('work.stop',{id:workId});
 }finally{release();}
});
it('saves queued guidance on paused work for the next resume and ignores duplicate enqueue retries',async()=>{
 let release!:()=>void,started=false;
 const gate=new Promise<void>(r=>release=r);
 const f=await fixture(withBootstrap(async()=>{
  if(!started){started=true;await gate;}
  return reply('done');
 }));
 const conversationId=f.chat.id;
 try{
  const send=await f.service.call('chat.send',{conversationId,text:'one',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(started).toBe(true));
  const workId=f.store.list<any>('workSessions')[0].id,inputId=randomUUID(),text='more';
  await f.service.call('work.pause',{id:workId});
  await f.service.call('chat.enqueue',{workId,inputId,text});
  const work=await f.service.call('chat.steerQueued',{conversationId,workId,inputId});
  expect(work.status).toBe('paused');
  expect(work.inbox).toEqual([expect.objectContaining({id:inputId,text,applied:false})]);
  await f.service.call('chat.enqueue',{workId,inputId,text});
  expect(f.store.get<any>('conversations',conversationId).queuedMessages).toEqual([]);
  await f.service.call('work.resume',{id:workId});
  await done(f,send);
  expect((await f.service.call('work.get',{id:workId})).inbox).toEqual([expect.objectContaining({id:inputId,text,applied:true})]);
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
 await expect(f.service.call('chat.steerQueued',{inputId,workId:work.id,conversationId})).rejects.toThrow();
 expect((await f.service.call('work.get',{id:work.id})).inbox).toEqual([]);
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
