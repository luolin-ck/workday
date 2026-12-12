import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {createTurnFixture} from '../fixtures/codex-turn';
import {AppService} from '../../src/main/service';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {emptyContext,type AppEvent} from '../../src/shared/types';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();});

async function fixture(run:(turn:any)=>Promise<void>){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'workday-codex-service-'));
  const store=await Store.open(path.join(directory,'workday.sqlite'));
  const credentials=new Credentials(path.join(directory,'keys'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});
  await credentials.init();
  const dialogs={openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}};
  const host=createTurnFixture();host.reply(run);const service=new AppService(store,credentials,dialogs,directory,host.run,{globalSkillRoot:null,globalHarnessRoot:null});
  cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(directory,{recursive:true,force:true});});
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('Unexpected direct completion request',{status:418})));
  const source=await service.call('sources.save',{name:'Synthetic',baseUrl:'https://test.invalid/v1',models:[{id:'fixture',name:'Fixture',supportsTools:true}]});
  const model={sourceId:source.id,modelId:'fixture'};
  const conversation=await service.call('conversations.create',{model,projectId:null,date:null});
  const events:AppEvent[]=[];service.subscribe(e=>events.push(e));
  async function send(text:string) {
    const {requestId}=await service.call('chat.send',{conversationId:conversation.id,text,model,context:emptyContext()});
    await vi.waitFor(()=>expect(events.some(e=>e.type!=='stateChanged'&&e.requestId===requestId&&['chatDone','chatFailed','chatCancelled'].includes(e.type))).toBe(true),{timeout:10000});
    const history=await service.call('conversations.history',{id:conversation.id});
    return history.find(message=>message.requestId===requestId&&message.role==='assistant');
  }
  return {service,store,events,conversation,model,send};
}

it('marks a new empty conversation as WorkDay without any external thread',async()=>{
  const f=await fixture(async()=>{});
  expect(f.store.get<any>('conversations',f.conversation.id)?.engine).toBe('workday');
});
it('binds the selected API route and seeds each visible history message exactly once',async()=>{
  const turns:any[]=[],threadId=randomUUID();
  const f=await fixture(async turn=>{turns.push(turn);await turn.onThread(threadId);await turn.onDelta('first');await turn.onDelta(' reply');});
  const reply=await f.send('First synthetic question');
  expect(reply).toMatchObject({status:'complete',content:'first reply'});
  await f.send('Follow-up');
  expect(turns).toHaveLength(2);
  expect(turns[0]).toMatchObject({sourceId:f.model.sourceId,model:'fixture',baseUrl:'https://test.invalid/v1',input:[{type:'text',text:'First synthetic question'}]});
  expect(turns[1].native.route.sourceId).toBe(f.model.sourceId);expect(turns[1].threadId).toBeUndefined();expect(turns[1].native.nativeHistory.filter((m:any)=>m.role==='user'&&JSON.stringify(m).includes('First synthetic question'))).toHaveLength(1);
  expect(JSON.stringify(turns[1].input)).not.toContain('First synthetic question');
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
it('denies unselected tools inside a real WorkDay turn and releases the request',async()=>{
  const f=await fixture(async turn=>{await turn.onThread(randomUUID());await turn.onTool('fake-call','arbitrary_mcp',{});});
  const reply=await f.send('Synthetic unauthorized tool request');
  expect(reply?.status).toBe('failed');
  expect(reply?.error).toMatch(/权限|允许|授权|上下文|未注册|selected/i);
  expect(f.store.get<any>('conversations',f.conversation.id)?.activeRequestId).toBeNull();
});
it('persists the local work and resumes a failed model attempt without duplicating the user row',async()=>{
 const id=randomUUID(),turnId=randomUUID(),attempts:any[]=[];
 const f=await fixture(async turn=>{attempts.push(turn);await turn.onThread(id);await turn.onTurn?.(turnId);if(attempts.length===1)throw Error('synthetic interrupted reply');await turn.onDelta('Recovered');});
 await f.send('Unique first input');const first=f.store.list<any>('requests')[0];
 expect(first.workId).toBeTruthy();expect(first.turnId).toBeUndefined();
 const retry=await f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:first.userMessageId});
 await vi.waitFor(()=>expect(f.store.get<any>('requests',retry.requestId).status).toBe('complete'),{timeout:10000});
 expect(retry.requestId).toBe(first.id);expect(f.store.list<any>('messages').filter(m=>m.role==='user')).toHaveLength(1);expect(attempts[1].native.nativeHistory.filter((m:any)=>m.role==='user')).toHaveLength(1);
});
it('retries the original local input after a model connection failure',async()=>{
 const inputs:any[]=[];const f=await fixture(async turn=>{inputs.push(turn.input);if(inputs.length===1)throw Error('synthetic host missing');await turn.onThread(randomUUID());await turn.onTurn?.(randomUUID());await turn.onDelta('Started');});
 await f.send('Unsubmitted text');const first=f.store.list<any>('requests')[0];
 const retry=await f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:first.userMessageId});
 await vi.waitFor(()=>expect(f.store.get<any>('requests',retry.requestId).status).toBe('complete'),{timeout:10000});expect(inputs[1]).toEqual(inputs[0]);
});
it('refuses automatic resume when a persisted side effect has unknown outcome',async()=>{
 const f=await fixture(async()=>{throw Error('synthetic connection failure');});await f.send('Possibly submitted');const request=f.store.list<any>('requests')[0],work=f.store.get<any>('workSessions',request.workId);await f.store.transaction(()=>f.store.put('workSessions',{...work,status:'waiting_user',runtime:{...work.runtime,failureCode:'TOOL_OUTCOME_UNKNOWN'}}));await expect(f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:request.userMessageId})).rejects.toThrow(/不确定/);expect(f.store.list('requests')).toHaveLength(1);
});
it.each(['requests','grants'])('rejects an imported %s row even when its conversation was already deleted',async table=>{
 const f=await fixture(async()=>{}),backup=await f.service.backup();(backup.rows as any)[table].push({id:randomUUID(),scopeType:'conversation',scopeId:randomUUID(),conversationId:randomUUID()});
 const {sha256:_,...contents}=backup;backup.sha256=(await import('node:crypto')).createHash('sha256').update(JSON.stringify(contents)).digest('hex');
 await expect((f.service as any).validateBackup(backup)).rejects.toThrow('恢复不接受授权或进行中的请求');
});
it('supplies project context to a legacy model with unknown tool support and honors explicit opt-out',async()=>{
 const turns:any[]=[];let read='';const f=await fixture(async t=>{turns.push(t);await t.onThread(randomUUID());await t.onTurn?.(randomUUID());read=await t.onTool(randomUUID(),'workday_project_read',{source:'local',operation:'read',path:'README.md'});await t.onDelta('OK');});
 const dir=path.dirname(f.store.file),folder=path.join(dir,'project');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'README.md'),'README_ONLY_FIXTURE');
 const project=await f.service.call('projects.save',{name:'Plain project',description:'',directory:folder});
 const source=await f.service.call('sources.save',{name:'Plain',baseUrl:'https://plain.invalid/v1',models:[{id:'plain',name:'Plain',supportsTools:false},{id:'disabled',name:'Disabled',supportsTools:false,toolPolicy:'disabled'}]}),model={sourceId:source.id,modelId:'plain'};
 const c=await f.service.call('conversations.create',{projectId:project.id,date:null,model});const r=await f.service.call('chat.send',{conversationId:c.id,text:'Project summary',model,context:emptyContext()});
 await vi.waitFor(()=>expect(f.store.get<any>('requests',r.requestId).status).toBe('complete'),{timeout:10000});
 expect(turns[0].instructions).not.toContain('README_ONLY_FIXTURE');
 expect(read).toContain('README_ONLY_FIXTURE');
 expect(turns[0].native.tools).toContainEqual(expect.objectContaining({name:'workday_project_read'}));
 const before=turns.length;
 await expect(f.service.call('chat.send',{conversationId:c.id,text:'Project summary',model:{sourceId:source.id,modelId:'disabled'},context:emptyContext()})).rejects.toThrow(/停用工具/);
 expect(turns).toHaveLength(before);
});
