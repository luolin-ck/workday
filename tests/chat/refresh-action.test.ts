import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {createTurnFixture} from '../fixtures/codex-turn';
import type {CodexTurn} from '../../src/main/chat/codex-app-server';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';
import type {WorkRecord} from '../../src/main/cowork/work-coordinator';
import {AppService} from '../../src/main/service';
import {emptyContext} from '../../src/shared/types';
import {visibleChatMessages} from '../../src/renderer/chat/chat-attempts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();vi.unstubAllGlobals();vi.restoreAllMocks();});
const reply=(content:string,total=10)=>(turn:CodexTurn)=>{turn.onUsage?.({inputTokens:2,outputTokens:total-2,totalTokens:total});return turn.onDelta(content);};
async function fixture(){
 const dir=await fs.mkdtemp('/private/tmp/workday-refresh-unit-'),store=await Store.open(path.join(dir,'workday.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();
 let backupPath:string|null=null,picked:string[]=[];
 const host=createTurnFixture(),nativeRequests:ModelTurnInput[]=[];host.reply(reply('FIRST_FINAL'));
 const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,openAttachments:async()=>picked,saveBackup:async()=>null,openBackup:async()=>backupPath,openExternal:async()=>{},openDirectory:async()=>{}},dir,async input=>{if(!(input.tools.length===1&&input.tools[0].name==='workday_skill_read'&&(input.tools[0].parameters as any).properties.skillId?.enum))nativeRequests.push(input);return host.run(input);},{globalSkillRoot:null,globalHarnessRoot:null});
 // These fixtures count model calls made by the chat itself.
 await service.call('knowledge.setAutoMemory',{enabled:false});
 cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const source=await service.call('sources.save',{name:'Synthetic refresh fixture',baseUrl:'https://refresh.invalid/v1',models:[{id:'mock',name:'mock',supportsTools:true}]}),model={sourceId:source.id,modelId:'mock'};
 const chat=await service.call('conversations.create',{projectId:null,date:null,model});
 const done=async(result:{requestId:string},status='complete')=>vi.waitFor(()=>expect(store.get<any>('requests',result.requestId).status).toBe(status),{timeout:10000});
 const send=async(text='ORIGINAL_USER')=>{const result=await service.call('chat.send',{conversationId:chat.id,text,model,context:emptyContext()});await done(result);return result;};
 const work=(requestId:string)=>store.get<WorkRecord>('workSessions',store.get<any>('requests',requestId).workId)!;
 return {dir,store,service,chat,source,model,bodies:host.turns,nativeRequests,done,send,work,response:host.reply,pick:(paths:string[])=>picked=paths,backup:(file:string)=>backupPath=file,history:()=>service.call('conversations.history',{id:chat.id}),retry:(userMessageId:string)=>service.call('chat.retry',{conversationId:chat.id,userMessageId})};
}

it('regenerates a completed turn with frozen input, one user, unchanged original and independent metrics; persists replacement through backup',async()=>{
 const f=await fixture(),sent=await f.send(),original=structuredClone(f.store.get<any>('requests',sent.requestId)),oldMessage=(await f.history()).filter(m=>m.role==='assistant').at(-1)!;
 f.response(reply('SECOND_FINAL',23));
 const retry=await f.retry(sent.userMessageId);await f.done(retry);
 expect(retry.requestId).not.toBe(sent.requestId);expect(f.work(retry.requestId).id).not.toBe(f.work(sent.requestId).id);expect(f.bodies[1].input).toEqual(original.input);expect(f.nativeRequests[1].nativeHistory).toEqual(f.nativeRequests[0].nativeHistory);expect(JSON.stringify(f.nativeRequests[1].nativeHistory)).not.toContain('FIRST_FINAL');
 expect(f.store.get('requests',sent.requestId)).toEqual(original);expect(f.store.get<any>('requests',retry.requestId).replacesMessageId).toBe(oldMessage.id);
 const history=await f.history(),current=history.at(-1)!;expect(history.filter(m=>m.role==='user')).toHaveLength(1);expect(history.filter(m=>m.role==='assistant')).toHaveLength(2);
 expect(current.snapshot).toMatchObject({replacesMessageId:oldMessage.id,userMessageId:sent.userMessageId});expect(current.metrics).toMatchObject({rounds:1,completedRounds:1,usage:{totalTokens:23},reportedRounds:{totalTokens:1}});expect(oldMessage.metrics?.usage?.totalTokens).toBe(10);expect(history.find(m=>m.id===oldMessage.id)?.metrics).toEqual(oldMessage.metrics);
 expect(f.work(sent.requestId).usage).toMatchObject({modelCalls:2,toolCalls:1,inputTokens:2,outputTokens:8});expect(f.work(retry.requestId).usage).toMatchObject({modelCalls:1,toolCalls:0,inputTokens:2,outputTokens:21});
 expect(visibleChatMessages(history).filter(m=>m.role!=='tool').map(m=>m.id)).toEqual([sent.userMessageId,current.id]);
 const backup=await f.service.backup(),file=path.join(f.dir,'backup.json');await fs.writeFile(file,JSON.stringify(backup));f.backup(file);
 const preview=await f.service.call('data.validate',{}),restored=await f.service.call('data.restoreCopy',{token:preview!.token}),copy=await Store.open(path.join(restored.path,'workday.sqlite'));
 try{expect(visibleChatMessages(copy.list<any>('messages')).filter(m=>m.role!=='tool').map(m=>m.id)).toEqual([sent.userMessageId,current.id]);}finally{copy.close();}
});

it('reuses attachment and completed tool evidence without replaying calls or stale file proposals',async()=>{
 const f=await fixture(),file=path.join(f.dir,'attachment.txt');await fs.writeFile(file,'FROZEN_ATTACHMENT');f.pick([file]);
 const owner={projectId:null,conversationId:f.chat.id,draftKey:randomUUID()},attachmentRefs=await f.service.call('context.attachments.pick',{owner});
 f.response(async turn=>{const written=JSON.parse(await turn.onTool(randomUUID(),'workday_artifact_write',{name:'evidence.txt',content:'VERIFIED_FILE_EVIDENCE'}));await turn.onTool(randomUUID(),'workday_artifact_validate',{artifactId:written.artifact.id});await reply('FIRST_FINAL')(turn);});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Use attachment',model:f.model,context:{...emptyContext(),attachmentRefs},owner});await f.done(sent);await fs.rm(file);
 const request=f.store.get<any>('requests',sent.requestId),originalWork=structuredClone(f.work(sent.requestId));expect(request.toolCount).toBe(3);expect(Object.values(originalWork.runtime.agents)[0].receipts.every(r=>r.status==='complete')).toBe(true);request.proposedFile={path:'must-not-duplicate.txt'};
 await f.store.transaction(()=>{f.store.put('requests',request);});const frozen=structuredClone(request);
 const tool=vi.spyOn(f.service.mcp,'call');f.response(reply('REGENERATED'));const retry=await f.retry(sent.userMessageId);await f.done(retry);
 expect(f.bodies.at(-1)?.toolsEnabled).toBe(false);expect(f.nativeRequests.at(-1)?.tools).toEqual([]);expect(JSON.stringify(f.nativeRequests.at(-1)?.nativeHistory)).toContain('FROZEN_ATTACHMENT');expect(tool).not.toHaveBeenCalled();expect(f.store.list('drafts')).toHaveLength(0);
 expect(f.store.get<any>('requests',retry.requestId)).toMatchObject({toolCount:3,input:frozen.input,inputHash:frozen.inputHash});expect(f.store.get<any>('requests',retry.requestId).proposedFile).toBeUndefined();expect(f.store.get('requests',sent.requestId)).toEqual(frozen);
 const copied=f.work(retry.requestId);expect(copied.usage).toMatchObject({modelCalls:1,toolCalls:0});expect(copied.artifacts).toHaveLength(1);expect(copied.artifacts[0].sha256).toBe(originalWork.artifacts[0].sha256);expect(copied.artifacts[0].id).not.toBe(originalWork.artifacts[0].id);
 for(const w of [originalWork,copied])expect(await f.service.call('work.artifact.read',{workId:w.id,artifactId:w.artifacts[0].id})).toMatchObject({text:'VERIFIED_FILE_EVIDENCE'});
 expect(f.store.list<any>('messages').filter(m=>m.role==='tool')).toHaveLength(3);expect(f.work(sent.requestId)).toEqual(originalWork);
});

it.each(['failed','cancelled'] as const)('keeps the completed answer on %s regeneration, then replaces only after retry succeeds',async status=>{
 const f=await fixture(),sent=await f.send(),first=(await f.history()).filter(m=>m.role==='assistant').at(-1)!;
 if(status==='failed')f.response(()=>{throw Error('synthetic failure');});
 else f.response(({signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true})));
 const retry=await f.retry(sent.userMessageId);
 if(status==='cancelled'){await vi.waitFor(()=>expect(f.bodies).toHaveLength(2));await f.service.call('chat.cancel',{requestId:retry.requestId});}
 await f.done(retry,status);const failed=(await f.history()).filter(m=>m.role==='assistant').at(-1)!;expect(visibleChatMessages(await f.history()).map(m=>m.id)).toContain(first.id);
 expect(failed.snapshot).toMatchObject({replacesMessageId:first.id});f.response(reply('RECOVERED',7));
 const next=await f.retry(sent.userMessageId);await f.done(next);const history=await f.history();expect(visibleChatMessages(history).filter(m=>m.role!=='tool').map(m=>m.id)).toEqual([sent.userMessageId,history.at(-1)!.id]);
 expect(next).toEqual(retry);expect(f.store.get<any>('requests',next.requestId).assistantMessageId).toBe(failed.id);expect(f.store.get<any>('requests',next.requestId).error).toBeUndefined();expect(f.store.list('requests')).toHaveLength(2);expect(f.work(next.requestId).usage).toMatchObject({modelCalls:2,inputTokens:2,outputTokens:5});expect(history.at(-1)?.metrics?.usage?.totalTokens).toBe(7);expect(history.find(m=>m.id===first.id)).toEqual(first);
});

it('rejects preflight corruption, stale source and older turns without losing the answer or latest context',async()=>{
 const f=await fixture(),sent=await f.send(),request=f.store.get<any>('requests',sent.requestId),before=await f.history();
 await f.store.transaction(()=>f.store.put('requests',{...request,input:[...request.input,{type:'text',text:'forged input'}]}));
 await expect(f.retry(sent.userMessageId)).rejects.toThrow('校验失败');expect(await f.history()).toEqual(before);expect(f.bodies).toHaveLength(1);
 await f.store.transaction(()=>f.store.put('requests',request));f.response(reply('LATEST_SECOND'));await f.send('SECOND_USER');
 await expect(f.retry(sent.userMessageId)).rejects.toThrow('最新一轮');expect(f.store.list('requests')).toHaveLength(2);
 await f.send('THIRD_USER');expect(f.bodies[2].input).toEqual([{type:'text',text:'THIRD_USER'}]);const historyText=JSON.stringify(f.nativeRequests[2].nativeHistory);for(const text of ['ORIGINAL_USER','FIRST_FINAL','SECOND_USER','LATEST_SECOND','THIRD_USER'])expect(historyText).toContain(text);
 const latest=f.store.list<any>('requests').at(-1)!;await f.service.call('sources.save',{id:f.source.id,expectedVersion:f.source.version,name:'Changed',baseUrl:f.source.baseUrl,models:f.source.models});
 const history=await f.history();await expect(f.retry(latest.userMessageId)).rejects.toThrow('源配置');expect(await f.history()).toEqual(history);
});

it('rejects older failed regeneration chains and rechecks latest user inside the commit',async()=>{
 const f=await fixture(),sent=await f.send();f.response(()=>{throw Error('synthetic failure');});const retry=await f.retry(sent.userMessageId);await f.done(retry,'failed');
 f.response(reply('NEXT'));await f.send('LATER_USER');await expect(f.retry(sent.userMessageId)).rejects.toThrow(/最新/);
 const latest=f.store.list<any>('requests').at(-1)!;const secretChange=(f.service as any).secretChange.bind(f.service);
 vi.spyOn(f.service as any,'secretChange').mockImplementationOnce(async(work:any)=>{await f.store.transaction(()=>f.store.put('messages',{id:randomUUID(),requestId:randomUUID(),conversationId:f.chat.id,role:'user',status:'complete',content:'racing user',createdAt:new Date().toISOString()}));return secretChange(work);});
 await expect(f.retry(latest.userMessageId)).rejects.toThrow('最新一轮');expect(f.bodies).toHaveLength(3);
});

it('allows just one concurrent regeneration and keeps running, archived and management requests guarded',async()=>{
 const f=await fixture(),sent=await f.send();f.response(({signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true})));
 const results=await Promise.allSettled([f.retry(sent.userMessageId),f.retry(sent.userMessageId)]);expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
 const retry=(results.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<any>).value;await vi.waitFor(()=>expect(f.bodies).toHaveLength(2));await expect(f.retry(sent.userMessageId)).rejects.toThrow();
 await f.service.call('chat.cancel',{requestId:retry.requestId});await f.done(retry,'cancelled');
 const c=f.store.get<any>('conversations',f.chat.id);await f.service.call('conversations.archive',{id:c.id,expectedVersion:c.version,archived:true});await expect(f.retry(sent.userMessageId)).rejects.toThrow('归档');
 const archived=f.store.get<any>('conversations',f.chat.id);await f.service.call('conversations.archive',{id:archived.id,expectedVersion:archived.version,archived:false});
 const r=f.store.get<any>('requests',retry.requestId);await f.store.transaction(()=>f.store.put('requests',{...r,component:{fixture:true}}));await expect(f.retry(sent.userMessageId)).rejects.toThrow(/管理/);expect(f.bodies).toHaveLength(2);
 expect((await f.history()).filter(m=>m.role==='user')).toHaveLength(1);
});

it('refreshes a completed image from its verified source without generation and keeps the unknown guard',async()=>{
 const f=await fixture();await f.service.call('sources.imageModels',{id:f.source.id,expectedVersion:f.source.version,imageModelIds:[f.model.modelId]});await f.service.call('settings.imageGeneration',{primary:f.model,fallback:null});
 const generation=vi.spyOn(f.service.images as any,'generate').mockRejectedValue(new Error('must not generate'));
 const run=vi.spyOn(f.service.images,'run').mockImplementationOnce(async id=>{
  const job=await f.service.images.load(id),bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
  const media={id:randomUUID(),jobId:id,name:'source.png' as const,mime:'image/png' as const,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),width:1,height:1,frameCount:1 as const,relativePath:`image-jobs/${id}/source.png`};
  await fs.writeFile(path.join(f.dir,media.relativePath),bytes);const complete={...job,stage:'complete' as const,generation:'complete' as const,source:media,media:[media]};
  await fs.writeFile(path.join(f.dir,'image-jobs',id,'manifest.json'),JSON.stringify(complete));return complete;
 });
 const sent=await f.send('生成图片'),original=f.store.get<any>('requests',sent.requestId),old=(await f.history()).filter(m=>m.role==='assistant').at(-1)!;run.mockRestore();
 const retry=await f.retry(sent.userMessageId);await f.done(retry);const history=await f.history();expect(history.at(-1)?.media).toEqual(old.media);
 expect(visibleChatMessages(history).filter(m=>m.role!=='tool').map(m=>m.id)).toEqual([sent.userMessageId,history.at(-1)!.id]);expect(generation).not.toHaveBeenCalled();expect(f.bodies).toHaveLength(0);
 expect(f.store.get<any>('requests',retry.requestId).input).toEqual(original.input);
 const file=path.join(f.dir,'image-jobs',original.imageJobId,'manifest.json'),manifest=JSON.parse(await fs.readFile(file,'utf8'));await fs.writeFile(file,JSON.stringify({...manifest,generation:'unknown',stage:'unknown'}));
 await expect(f.retry(sent.userMessageId)).rejects.toThrow('计费');expect(await f.history()).toEqual(history);expect(f.store.list('requests')).toHaveLength(2);
});
