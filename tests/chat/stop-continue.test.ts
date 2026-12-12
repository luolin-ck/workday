import {afterEach,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createTurnFixture} from '../fixtures/codex-turn';
import type {CodexTurn} from '../../src/main/chat/codex-app-server';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';
import type {WorkRecord} from '../../src/main/cowork/work-coordinator';
import {AppService} from '../../src/main/service';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {emptyContext} from '../../src/shared/types';

const cleanup:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();vi.restoreAllMocks();});
async function fixture(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-stop-test-')),store=await Store.open(path.join(dir,'workday.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();
 const host=createTurnFixture(),businessRequests:ModelTurnInput[]=[],bootstrapRequests:ModelTurnInput[]=[];
 const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}},dir,async input=>{(input.tools.length===1&&input.tools[0].name==='workday_skill_read'?bootstrapRequests:businessRequests).push(input);return host.run(input);},{globalSkillRoot:null,globalHarnessRoot:null});
 // These fixtures count model calls made by the chat itself.
 await service.call('knowledge.setAutoMemory',{enabled:false});
 cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const streams:{turn:CodexTurn,finish:()=>void,fail:(e:unknown)=>void}[]=[];
 host.reply(turn=>new Promise<void>((resolve,reject)=>{streams.push({turn,finish:resolve,fail:reject});turn.signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true});}));
 const src=await service.call('sources.save',{name:'Stop fixture',baseUrl:'https://stop.invalid/v1',models:[{id:'stop-fixture',name:'Fixture',supportsTools:true}]});
 const model={sourceId:src.id,modelId:'stop-fixture'},chat=await service.call('conversations.create',{projectId:null,date:null,model});
 const waitRequests=async(n:number)=>vi.waitFor(()=>expect(streams).toHaveLength(n),{timeout:10000});
 const delta=async(n:number,text:string)=>{try{await streams[n].turn.onDelta(text);}catch(e){streams[n].fail(e);}};
 const done=async(n:number,text='DONE')=>{await delta(n,text);streams[n].turn.onUsage?.({inputTokens:10+n,outputTokens:3,totalTokens:13+n});streams[n].finish();await vi.waitFor(()=>expect(store.get<any>('conversations',chat.id).activeRequestId).toBeNull(),{timeout:10000});};
 const send=async(text:string)=>{
  const {conversationId,requestId,userMessageId}=await service.call('chat.send',{conversationId:chat.id,text,model,context:emptyContext()});
  expect(conversationId).toBe(chat.id);
  return {requestId,userMessageId};
 };
 const pause=(requestId:string)=>service.call('chat.cancel',{requestId});
 const resume=(requestId:string)=>service.call('chat.continue',{conversationId:chat.id,requestId});
 const work=(requestId:string)=>store.get<WorkRecord>('workSessions',store.get<any>('requests',requestId).workId)!;
 return {dir,store,service,src,model,chat,requests:host.turns,businessRequests,bootstrapRequests,streams,waitRequests,delta,done,send,pause,resume,work};
}
describe('interrupted conversation continuity',()=>{
 it('settles pause before a new instruction and retains original input and provisional text without treating it as a completed answer',async()=>{
  const f=await fixture(),first=await f.send('ORIGINAL_PROMPT');await f.waitRequests(1);await f.delta(0,'PARTIAL_');await f.delta(0,'A');
  await f.pause(first.requestId);expect(f.work(first.requestId).status).toBe('paused');expect(f.store.get<any>('conversations',f.chat.id).activeRequestId).toBeNull();
  const next=await f.send('NEW_INSTRUCTION');await f.waitRequests(2);
  expect(f.work(next.requestId).id).not.toBe(f.work(first.requestId).id);expect(f.requests[1].input).toEqual([{type:'text',text:'NEW_INSTRUCTION'}]);
  const history=JSON.stringify(f.businessRequests[1].nativeHistory);expect(history).toContain('ORIGINAL_PROMPT');expect(history).not.toContain('PARTIAL_A');
  const rows=f.store.list<any>('messages');expect(rows.filter(m=>m.content==='ORIGINAL_PROMPT')).toHaveLength(1);expect(rows.filter(m=>m.content==='PARTIAL_A')).toHaveLength(1);await f.done(1);
 });
 it('resumes twice in the same work and replaces provisional text with the final candidate, without duplicating users or native history',async()=>{
  const f=await fixture(),first=await f.send('ORIGINAL_PROMPT');await f.waitRequests(1);const original=structuredClone(f.store.get<any>('requests',first.requestId)),workId=f.work(first.requestId).id;
  await f.delta(0,'PREFIX_A');await f.pause(first.requestId);const second=await f.resume(first.requestId);await f.waitRequests(2);await f.delta(1,'PREFIX_B');await f.pause(second.requestId);
  const third=await f.resume(second.requestId);await f.waitRequests(3);await f.done(2,'TAIL_C');
  expect(second).toEqual(first);expect(third).toEqual(first);expect(f.work(first.requestId)).toMatchObject({id:workId,requestId:first.requestId,assistantMessageId:original.assistantMessageId,status:'completed',usage:{modelCalls:4,toolCalls:1,inputTokens:12,outputTokens:3}});
  expect(f.store.get<any>('requests',first.requestId)).toMatchObject({input:original.input,inputHash:original.inputHash,assistantMessageId:original.assistantMessageId});expect(f.store.list('requests')).toHaveLength(1);
  const rows=await f.service.call('conversations.history',{id:f.chat.id}),last=rows.filter(m=>m.role==='assistant').at(-1)!;
  expect(last.parts?.filter(part=>part.type==='text')).toEqual([{type:'text',text:'TAIL_C'}]);expect(last.content).toBe('TAIL_C');expect(last.status).toBe('complete');expect(rows.filter(m=>m.role==='user')).toHaveLength(1);expect(rows.filter(m=>m.role==='assistant')).toHaveLength(1);
  expect(last.metrics).toMatchObject({rounds:1,completedRounds:1,usage:{totalTokens:15},reportedRounds:{totalTokens:1}});
  for(const turn of f.businessRequests.slice(0,3)){expect(turn.nativeHistory).toEqual(f.businessRequests[0].nativeHistory);expect(JSON.stringify(turn.nativeHistory)).not.toMatch(/PREFIX_A|PREFIX_B/);}
  await f.send('FOLLOWUP');await f.waitRequests(4);expect(f.requests[3].input).toEqual([{type:'text',text:'FOLLOWUP'}]);
  const history=JSON.stringify(f.businessRequests[3].nativeHistory);expect(history.match(/ORIGINAL_PROMPT/g)).toHaveLength(1);expect(history.match(/TAIL_C/g)).toHaveLength(1);expect(history).not.toMatch(/PREFIX_A|PREFIX_B/);await f.done(3);
 });
 it('keeps an interrupted user message even before the first token',async()=>{
  const f=await fixture(),first=await f.send('ZERO_TOKEN_PROMPT');await f.waitRequests(1);expect(f.bootstrapRequests).toHaveLength(1);expect(f.bootstrapRequests[0].tools.map(t=>t.name)).toEqual(['workday_skill_read']);await f.pause(first.requestId);await f.send('FOLLOWUP');await f.waitRequests(2);
  expect(f.store.get<any>('messages',first.userMessageId).content).toBe('ZERO_TOKEN_PROMPT');expect(JSON.stringify(f.businessRequests[1].nativeHistory)).toContain('ZERO_TOKEN_PROMPT');expect(f.work(first.requestId).usage).toEqual({modelCalls:2,toolCalls:1});await f.done(1);
 });
 it('accepts one concurrent resume of the current work and rejects it after a newer completed turn',async()=>{
  const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.delta(0,'PREFIX');await f.pause(first.requestId);
  const results=await Promise.allSettled([f.resume(first.requestId),f.resume(first.requestId)]);expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);expect((results.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<any>).value).toEqual(first);
  await f.waitRequests(2);await f.pause(first.requestId);expect(f.store.list('requests')).toHaveLength(1);await f.send('NEWER');await f.waitRequests(3);await f.done(2);await expect(f.resume(first.requestId)).rejects.toThrow(/不能继续/);
 });
});

it('resumes from a completed tool receipt and native call/result pair without repeating the tool or losing cumulative usage',async()=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);const callId=randomUUID();
 f.requests[0].onUsage?.({inputTokens:5,outputTokens:3,totalTokens:8});const result=await f.requests[0].onTool(callId,'workday_tasks_list',{});expect(JSON.parse(result).items).toEqual([]);
 await vi.waitFor(()=>expect(f.businessRequests).toHaveLength(2));await f.delta(0,'PARTIAL');await f.pause(first.requestId);
 const before=f.work(first.requestId),checkpoint=Object.values(before.runtime.agents)[0];expect(checkpoint.receipts).toHaveLength(2);expect(checkpoint.receipts[1]).toMatchObject({callId,name:'workday_tasks_list',effect:'read',status:'complete',result});expect(before.usage).toMatchObject({modelCalls:3,toolCalls:2,inputTokens:5,outputTokens:3});
 const second=await f.resume(first.requestId);await f.waitRequests(2);expect(second).toEqual(first);expect(f.businessRequests[2].nativeHistory).toEqual(checkpoint.nativeHistory);expect(f.businessRequests[2].tools.some(t=>t.name==='workday_tasks_list')).toBe(true);
 expect(f.businessRequests[2].nativeHistory.filter(v=>v.type==='function_call'&&v.call_id===callId)).toHaveLength(1);expect(f.businessRequests[2].nativeHistory.filter(v=>v.type==='function_call_output'&&v.call_id===callId)).toHaveLength(1);
 await f.done(1,'FINAL');expect(f.work(first.requestId).usage).toMatchObject({modelCalls:4,toolCalls:2,inputTokens:16,outputTokens:6});expect(Object.values(f.work(first.requestId).runtime.agents)[0].receipts).toEqual(checkpoint.receipts);
 expect(f.store.list<any>('messages').filter(m=>m.role==='tool')).toHaveLength(2);expect(f.store.get<any>('requests',first.requestId).toolCount).toBe(2);
});
it.each(['draft','external'] as const)('blocks an unknown %s receipt before another model/tool dispatch, then accepts a separate instruction',async effect=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.pause(first.requestId);
 const work=f.work(first.requestId),checkpoint=Object.values(work.runtime.agents)[0];checkpoint.receipts.push({key:'a'.repeat(64),callId:randomUUID(),name:'unknown-side-effect',arguments:'{}',effect,status:'executing'});await f.store.transaction(()=>f.store.put('workSessions',work));
 await expect(f.service.call('work.resume',{id:work.id})).rejects.toThrow(/不能自动重放/);await expect(f.resume(first.requestId)).rejects.toThrow(/不能继续/);
 expect(f.businessRequests).toHaveLength(1);expect(f.work(first.requestId)).toEqual(work);expect(f.store.get<any>('conversations',f.chat.id).activeRequestId).toBeNull();
 await f.send('NEW_INSTRUCTION');await f.waitRequests(2);expect(f.requests[1].input).toEqual([{type:'text',text:'NEW_INSTRUCTION'}]);await f.done(1);
});
it('uses the checkpoint rather than a stale request pendingTool flag to resume an interrupted model turn',async()=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.pause(first.requestId);
 const request=f.store.get<any>('requests',first.requestId);await f.store.transaction(()=>f.store.put('requests',{...request,pendingTool:'stale-read-flag'}));
 const resumed=await f.resume(first.requestId);expect(resumed).toEqual(first);await f.waitRequests(2);expect(f.businessRequests[1].nativeHistory).toEqual(f.businessRequests[0].nativeHistory);await f.done(1);
 expect(f.store.get<any>('requests',first.requestId).pendingTool).toBeUndefined();expect(f.work(first.requestId).usage.toolCalls).toBe(1);
});
it('rejects stale source, archive, management, images and ambiguous original input before adding a continuation',async()=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.delta(0,'PARTIAL');await f.pause(first.requestId);
 const original=f.store.get<any>('requests',first.requestId),chat=f.store.get<any>('conversations',f.chat.id);
 for(const patch of [{component:{fixture:true}},{imageJobId:randomUUID()},{inputHash:'wrong'}]){
  await f.store.transaction(()=>f.store.put('requests',{...original,...patch}));await expect(f.resume(first.requestId)).rejects.toThrow();expect(f.store.list('requests')).toHaveLength(1);expect(f.businessRequests).toHaveLength(1);
 }
 await f.store.transaction(()=>{f.store.put('requests',original);f.store.put('conversations',{...chat,archived:true});});await expect(f.resume(first.requestId)).rejects.toThrow('归档');
 await f.store.transaction(()=>f.store.put('conversations',chat));await f.service.call('sources.save',{id:f.src.id,expectedVersion:f.src.version,name:'Changed',baseUrl:f.src.baseUrl,models:f.src.models});await expect(f.resume(first.requestId)).rejects.toThrow(/源.*变化/);expect(f.store.list('requests')).toHaveLength(1);
});
it('makes work.stop terminal while chat.cancel remains resumable',async()=>{
 const f=await fixture(),first=await f.send('FIRST');await f.waitRequests(1);await f.delta(0,'PARTIAL');await f.service.call('work.stop',{id:f.work(first.requestId).id});
 expect(f.work(first.requestId).status).toBe('stopped');await expect(f.service.call('work.resume',{id:f.work(first.requestId).id})).rejects.toThrow('此状态不能继续');await expect(f.resume(first.requestId)).rejects.toThrow(/不能继续/);
 await f.send('SECOND');await f.waitRequests(2);await f.done(1,'SECOND_FINAL');await expect(f.resume(first.requestId)).rejects.toThrow();expect(f.store.list<any>('messages').at(-1).content).toBe('SECOND_FINAL');
});
it('backs up interrupted text and public work history without native execution or recovery permissions',async()=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.delta(0,'PARTIAL');await f.pause(first.requestId);
 const backup=await f.service.backup(),message=backup.rows.messages.find((m:any)=>m.role==='assistant');expect(message.content).toBe('PARTIAL');expect(backup.rows.conversations[0].codexThread).toBeUndefined();expect(backup.rows.requests).toEqual([]);expect(message.continuable).toBeUndefined();
 expect(backup.rows.workSessions).toHaveLength(1);expect(backup.rows.workSessions[0]).toMatchObject({id:f.work(first.requestId).id,status:'stopped'});expect(backup.rows.workSessions[0].runtime).toBeUndefined();expect(JSON.stringify(backup)).not.toContain('nativeHistory');
});
it('bounds each resumed candidate without prefixing provisional text or making saved snapshots unreadable',async()=>{
 const f=await fixture(),first=await f.send('ORIGINAL');await f.waitRequests(1);await f.delta(0,'A'.repeat(199999));await f.pause(first.requestId);
 const continued=await f.resume(first.requestId);await f.waitRequests(2);await f.delta(1,'B'.repeat(199999));await f.delta(1,'OVER');
 await vi.waitFor(()=>expect(f.store.get<any>('requests',continued.requestId).status).toBe('failed'),{timeout:5000});
 const rows=await f.service.call('conversations.history',{id:f.chat.id}),last=rows.filter(m=>m.role==='assistant').at(-1)!;expect(last.content).toBe('B'.repeat(199999));expect(last.error).toBe('回复过长');expect(f.store.list('requests')).toHaveLength(1);
 expect(f.businessRequests[1].nativeHistory).toEqual(f.businessRequests[0].nativeHistory);expect(f.store.get<any>('requests',continued.requestId).input).toEqual([{type:'text',text:'ORIGINAL'}]);
});
