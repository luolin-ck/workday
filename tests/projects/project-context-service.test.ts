import {it,expect,afterEach,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createTurnFixture} from '../fixtures/codex-turn';
import type {CodexTurn} from '../../src/main/chat/codex-app-server';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {emptyContext,type AppEvent,type Message} from '../../src/shared/types';
const cleanup:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();vi.restoreAllMocks();});
const projectCall=(turn:CodexTurn,operation:string,file:string,source='local')=>turn.onTool(randomUUID(),'workday_project_read',{source,operation,path:file});
async function fixture(supportsTools=true){await fs.mkdir('test-data',{recursive:true});const dir=await fs.mkdtemp(path.resolve('test-data/context-')),folder=path.join(dir,'source');await fs.mkdir(path.join(folder,'src'),{recursive:true});await fs.writeFile(path.join(folder,'README.md'),'LOCAL_ROOT_README_SENTINEL');await fs.writeFile(path.join(folder,'src','answer.ts'),'export const answer = "DEEP_SOURCE_SENTINEL";');const store=await Store.open(path.join(dir,'workday.sqlite'));const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();const engine=createTurnFixture();const service=new AppService(store,credentials,{openProject:async()=>folder,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>path.join(dir,'backup.json'),openExternal:async()=>{},openDirectory:async()=>{}},dir,engine.run,{globalSkillRoot:null,globalHarnessRoot:null});cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});const p=await service.call('projects.save',{name:'Source fixture',description:'',directory:folder}),s=await service.call('sources.save',{name:'Synthetic',baseUrl:'https://model.invalid/v1',models:[{id:'plain',name:'plain',supportsTools}]}),model={sourceId:s.id,modelId:'plain'},c=await service.call('conversations.create',{projectId:p.id,date:null,model});return {service,store,engine,dir,folder,p,s,model,c};}
async function wait(f:Awaited<ReturnType<typeof fixture>>,id:string,status='complete'){await Promise.all([...(f.service as any).pending]);expect(f.store.get<any>('requests',id)?.status,f.store.get<any>('requests',id)?.error).toBe(status);return f.store.get<any>('requests',id);}
type Fixture=Awaited<ReturnType<typeof fixture>>;
function receipts(f:Fixture,requestId:string){
 return f.store.list<Message>('messages').filter(m=>m.role==='tool'&&m.requestId===requestId).flatMap(m=>m.toolCalls??[]);
}
const systemRead=expect.objectContaining({name:'workday_skill_read',kind:'skill',status:'success'});
const projectRead=expect.objectContaining({name:'workday_project_read',kind:'project',status:'success'});
const send=(f:Fixture,text='Read source')=>f.service.call('chat.send',{conversationId:f.c.id,text,model:f.model,context:emptyContext()});
const command=(operation:string,pathValue:string,query?:string)=>'```workday-project\n'+JSON.stringify({source:'local',operation,path:pathValue,...(query?{query}:{})})+'\n```';
const commit='a'.repeat(40),blob='b'.repeat(40),deepBlob='c'.repeat(40);
function gitFixture(overrides?:(url:URL,init:RequestInit)=>Response|Promise<Response|undefined>|undefined){const calls:string[]=[];const fetch=vi.fn(async(input:string,init:RequestInit={})=>{const url=new URL(input),override=await overrides?.(url,init);calls.push(url.pathname);if(override)return override;if(url.hostname==='api.github.com'){if(url.pathname==='/user')return Response.json({id:7,login:'fixture-user'});if(url.pathname==='/repos/fixture/repo')return Response.json({id:12,name:'repo',owner:{login:'fixture'},default_branch:'main',private:true,description:'Fixture',fork:true,parent:{id:13,name:'upstream',owner:{login:'original'}}});if(url.pathname.includes('/commits/'))return new Response(commit);if(url.pathname.includes('/git/trees/'))return Response.json({tree:[{path:'README.md',mode:'100644',type:'blob',sha:blob},{path:'src',mode:'040000',type:'tree',sha:'d'.repeat(40)},{path:'src/answer.ts',mode:'100644',type:'blob',sha:deepBlob}],truncated:false});if(url.pathname.includes('/git/blobs/')){const text=url.pathname.endsWith(deepBlob)?'GITHUB_DEEP_SENTINEL':'GITHUB_README_SENTINEL';return Response.json({encoding:'base64',size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')});}throw Error('Unexpected synthetic route');}throw Error('Unexpected non-GitHub network endpoint');});vi.stubGlobal('fetch',fetch);return {calls,fetch};}
async function link(f:Awaited<ReturnType<typeof fixture>>){const account=await f.service.call('git.connect',{secret:'SYNTHETIC_GITHUB_TOKEN'});await f.store.transaction(()=>f.store.put('projects',{...f.p,directory:null}));const p=await f.service.call('projects.save',{id:f.p.id,expectedVersion:f.p.version,name:f.p.name,description:'',directory:null,repository:{provider:'github',connectionId:account.connectionId,repositoryId:12,owner:'fixture',name:'repo',defaultBranch:'main'}});return {account,p};}
it('sends only bound project context and verifies legacy unknown tool support with a real system read',async()=>{
 const f=await fixture(false);
 await f.service.call('knowledge.save',{name:'Unselected',content:'UNSELECTED_KNOWLEDGE_SENTINEL',projectId:f.p.id});
 const sent=await send(f);await wait(f,sent.requestId);
 const turn=f.engine.turns[0];
 expect(turn.instructions).not.toContain('LOCAL_ROOT_README_SENTINEL');
 for(const {instructions,messages,nativeHistory,tools} of f.engine.nativeTurns){
  const modelInput=JSON.stringify({instructions,messages,nativeHistory,tools});
  expect(modelInput).not.toContain(f.folder);
  expect(modelInput).not.toContain('UNSELECTED_KNOWLEDGE_SENTINEL');
 }
 expect(f.engine.nativeTurns[0].tools.map(t=>t.name)).toEqual(['workday_skill_read']);
 expect(receipts(f,sent.requestId)).toEqual([systemRead]);
 expect(f.engine.nativeTurns[1].tools.map(t=>t.name)).toContain('workday_project_read');
});
it('returns scoped file content through a native tool and includes visible history on the next turn',async()=>{
 const f=await fixture(),deltas:string[]=[];let result='';
 f.service.subscribe((e:AppEvent)=>{if(e.type==='chatDelta')deltas.push(e.text!);});
 f.engine.reply(async turn=>{result=await projectCall(turn,'read','src/answer.ts');await turn.onDelta('The answer is in the file.');});
 const first=await send(f);const previous=await wait(f,first.requestId);
 expect(result).toContain('DEEP_SOURCE_SENTINEL');expect(deltas.join('')).toBe('The answer is in the file.');
 const history=await f.service.call('conversations.history',{id:f.c.id});
 const receipts=history.filter(m=>m.role==='tool'&&m.requestId===first.requestId).flatMap(m=>m.toolCalls??[]);
 expect(receipts.find(call=>call.name==='workday_project_read')).toMatchObject({kind:'project',status:'success'});
 f.engine.reply(turn=>turn.onDelta('Follow-up'));const second=await send(f,'Next');await wait(f,second.requestId);
 expect(JSON.stringify(f.engine.nativeTurns.at(-1)?.nativeHistory)).toContain('The answer is in the file.');expect(previous.workId).toBeTruthy();expect(f.store.list('drafts')).toEqual([]);
});
it('does not treat text resembling an old inline command as a tool call',async()=>{
 const f=await fixture(),answer='Explanation\n'+command('read','src/answer.ts');
 f.engine.reply(turn=>turn.onDelta(answer));const sent=await send(f);await wait(f,sent.requestId);
 expect(f.store.list<any>('messages').find(m=>m.role==='assistant').content).toBe(answer);
 expect(receipts(f,sent.requestId)).toEqual([systemRead]);
});
it('includes the explicitly bound project read scope in schedule requests',async()=>{
 const f=await fixture();
 f.engine.reply(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["检查项目"]}':'已检查'));
 const sent=await (f.service as any).send({conversationId:f.c.id,text:'Schedule fixture',model:f.model,context:emptyContext()},'schedule','synthetic-schedule');
 await wait(f,sent.requestId);
 const author=f.engine.turns.find(t=>t.instructions.includes('当前执行计划第'));
 expect(author?.instructions).toContain('LOCAL_ROOT_README_SENTINEL');
 expect((author as any).native.tools.some((t:any)=>t.name==='workday_project_read')).toBe(true);
});
it('continues the same Work with completed tool evidence and rejects changed project bindings',async()=>{
 const f=await fixture();f.engine.reply(async turn=>{await projectCall(turn,'read','src/answer.ts');throw Error('failure after tool result');});
 const first=await send(f);await wait(f,first.requestId,'failed');
 await fs.writeFile(path.join(f.folder,'src/answer.ts'),'REPLACED_CONTENT');
 f.engine.reply(async turn=>{
  expect(JSON.stringify((turn as any).native.nativeHistory)).toContain('DEEP_SOURCE_SENTINEL');
  expect(JSON.stringify((turn as any).native.nativeHistory)).not.toContain('REPLACED_CONTENT');
  await turn.onDelta('Using the previous result');
 });
 const retry=await f.service.call('chat.retry',{conversationId:f.c.id,userMessageId:first.userMessageId});await wait(f,retry.requestId);
 expect(retry.requestId).toBe(first.requestId);expect(f.store.list('workSessions')).toHaveLength(1);
 expect(receipts(f,first.requestId)).toEqual([systemRead,projectRead]);
 f.engine.reply(async()=>{throw Error('synthetic failure');});const last=await send(f);await wait(f,last.requestId,'failed');
 await f.service.call('projects.save',{id:f.p.id,expectedVersion:f.p.version,name:'Changed',description:'',directory:f.folder});
 await expect(f.service.call('chat.retry',{conversationId:f.c.id,userMessageId:last.userMessageId})).rejects.toThrow('项目来源');
});
it('denies a tool result after the bound project changes mid-turn',async()=>{
 const f=await fixture();let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
 f.engine.reply(async turn=>{await gate;await projectCall(turn,'read','src/answer.ts');});
 const sent=await send(f);await vi.waitFor(()=>expect(f.engine.turns).toHaveLength(1));
 await f.service.call('projects.archive',{id:f.p.id,expectedVersion:f.p.version,archived:true});release();
 await wait(f,sent.requestId,'failed');
 expect(receipts(f,sent.requestId)).toEqual([systemRead]);
 expect(JSON.stringify(f.engine.nativeTurns)).not.toContain('DEEP_SOURCE_SENTINEL');
});
it('counts Skill and project reads without stopping on old tool limits or running README commands',async()=>{
 const f=await fixture();const base=(await f.service.call('harness.list',{}))[0],graph=structuredClone(base.versions[0].graph);graph.nodes=graph.nodes.filter(n=>n.type!=='decision'&&n.type!=='plan');graph.budget={maxModelCalls:1,maxToolCalls:4,maxDurationMs:1000,maxAgentRounds:1};const draft=await f.service.call('harness.saveDraft',{name:'Four-tool budget',description:'',graph});await f.service.call('harness.validate',{id:draft.id});await f.service.call('harness.tryRun',{id:draft.id});const published=await f.service.call('harness.publish',{id:draft.id,expectedVersion:draft.version}),v=published.versions.at(-1)!;await f.service.call('harness.setDefault',{ref:{id:published.id,version:v.version,hash:v.hash}});await fs.writeFile(path.join(f.folder,'README.md'),command('read','.env'));
 f.engine.reply(async turn=>{for(let i=0;i<5;i++)await projectCall(turn,'list','');await turn.onDelta('Finished reads');});
 const sent=await send(f);await wait(f,sent.requestId);
 const calls=receipts(f,sent.requestId);
 expect(calls).toEqual([systemRead,...Array(5).fill(projectRead)]);
 for(const call of calls.slice(1))expect(JSON.parse(call.arguments)).toEqual({source:'local',operation:'list',path:''});
 expect(f.store.get<any>('requests',sent.requestId).toolCount).toBe(6);
});
it('rejects paths outside the selected directory without returning file content to the model',async()=>{
 const f=await fixture();await fs.writeFile(path.join(f.dir,'outside.txt'),'OUTSIDE_SOURCE_SENTINEL');
 let result='';f.engine.reply(async turn=>{result=await projectCall(turn,'read','../outside.txt');await turn.onDelta('The requested path is outside this project.');});
 const sent=await send(f);await wait(f,sent.requestId);
 expect(JSON.parse(result)).toMatchObject({error:{code:'SECURITY'},applied:false});expect(result.length).toBeLessThan(30000);expect(result).not.toContain('OUTSIDE_SOURCE_SENTINEL');
 expect(receipts(f,sent.requestId)).toEqual([systemRead,expect.objectContaining({name:'workday_project_read',kind:'project',status:'failed'})]);
 expect(JSON.stringify(f.engine.nativeTurns)).not.toContain('OUTSIDE_SOURCE_SENTINEL');
});
it('cannot retry an old request that has no new-engine input binding',async()=>{
 const f=await fixture();f.engine.reply(async()=>{throw Error('synthetic provider failed');});
 const sent=await send(f);const request=await wait(f,sent.requestId,'failed');
 delete request.inputHash;delete request.threadId;await f.store.transaction(()=>f.store.put('requests',request));
 await expect(f.service.call('chat.retry',{conversationId:f.c.id,userMessageId:sent.userMessageId})).rejects.toThrow();
 expect(f.engine.turns).toHaveLength(1);
});
it('keeps a project chat offline until the agent asks for repository data',async()=>{
 const f=await fixture(),api=gitFixture();await link(f);
 const before=api.calls.length;
 await wait(f,(await send(f,'Hello')).requestId);
 expect(api.calls.slice(before)).toEqual([]);
 expect(JSON.stringify(f.engine.nativeTurns)).not.toContain('GITHUB_README_SENTINEL');
});
it('preserves remote-only fork metadata and pins reads to the correct GitHub commit',async()=>{
 const f=await fixture(),api=gitFixture();await link(f);let result='',overview='';
 f.engine.reply(async turn=>{result=await projectCall(turn,'read','src/answer.ts','github');expect(api.calls.some(p=>p.endsWith(blob))).toBe(false);overview=await projectCall(turn,'overview','','github');await turn.onDelta('Verified');});
 await wait(f,(await send(f)).requestId);
 const first=f.engine.turns[0].instructions;for(const text of ['fixture/repo','Fork: true','original/upstream','GITHUB_README_SENTINEL',commit])expect(overview).toContain(text);expect(first).not.toContain('GITHUB_README_SENTINEL');
 expect(api.calls.filter(p=>p.includes('/commits/'))).toHaveLength(1);
 expect(result).toContain('GITHUB_DEEP_SENTINEL');expect(first+result).not.toContain('SYNTHETIC_GITHUB_TOKEN');expect(first+result).not.toContain(f.folder);
 expect(api.calls.filter(p=>p.includes('/git/trees/')).every(p=>p.endsWith(commit))).toBe(true);
});
it('preserves fork false and unknown distinctly without inventing a parent',async()=>{for(const fork of [false,undefined]){const f=await fixture(),api=gitFixture(url=>url.pathname==='/repos/fixture/repo'?Response.json({id:12,name:'repo',owner:{login:'fixture'},default_branch:'main',private:false,description:null,...(fork===undefined?{}:{fork})}):undefined);await link(f);let overview='';f.engine.reply(async turn=>{overview=await projectCall(turn,'overview','','github');await turn.onDelta('Verified');});const sent=await f.service.call('chat.send',{conversationId:f.c.id,text:'Fork?',model:f.model,context:emptyContext()});await wait(f,sent.requestId);expect(overview).toContain('Fork: '+(fork===false?'false':'unknown'));expect(overview).not.toContain('original/upstream');}});
it('actually aborts a pending GitHub read and sends no model payload after cancellation',async()=>{const f=await fixture();let reading=false,aborted=false;const api=gitFixture((url,init)=>url.pathname.includes('/git/blobs/')?new Promise((_resolve,reject)=>{reading=true;init.signal!.addEventListener('abort',()=>{aborted=true;reject(new DOMException('Aborted','AbortError'));});}):undefined);await link(f);f.engine.reply(async turn=>{await projectCall(turn,'read','src/answer.ts','github');});const sent=await f.service.call('chat.send',{conversationId:f.c.id,text:'Read',model:f.model,context:emptyContext()});await vi.waitFor(()=>expect(reading).toBe(true));await f.service.call('chat.cancel',{requestId:sent.requestId});await wait(f,sent.requestId,'cancelled');expect(aborted).toBe(true);expect(JSON.stringify(f.engine.nativeTurns)).not.toContain('GITHUB_DEEP_SENTINEL');});
it('keeps an unrequested README out of a large selected context',async()=>{const f=await fixture();await fs.writeFile(path.join(f.folder,'README.md'),'X'.repeat(12000));const tasks=await Promise.all(Array.from({length:6},(_,i)=>f.service.call('tasks.save',{title:'Task '+i,notes:'K'.repeat(9000),date:'2026-11-01',completed:false,projectId:f.p.id})));const sent=await f.service.call('chat.send',{conversationId:f.c.id,text:'Read',model:f.model,context:{...emptyContext(),taskIds:tasks.map(t=>t.id)}});const request=await wait(f,sent.requestId);expect(request.snapshot.length).toBeLessThanOrEqual(60000);expect(request.snapshot).not.toContain('X'.repeat(50));});
it.each(['project','account','source','conversation'])('stops delayed GitHub metadata when the %s binding changes',async mutation=>{const f=await fixture();let reading=false,block=false,release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),api=gitFixture(async url=>{if(block&&url.pathname==='/repos/fixture/repo'){reading=true;await gate;}return undefined;});const {account,p}=await link(f);block=true;f.engine.reply(async turn=>{await projectCall(turn,'overview','','github');});const sent=await f.service.call('chat.send',{conversationId:f.c.id,text:'Read delayed',model:f.model,context:emptyContext()});await vi.waitFor(()=>expect(reading).toBe(true));if(mutation==='project')await f.service.call('projects.save',{id:p.id,expectedVersion:p.version,name:'Rebound',description:'',directory:f.folder});if(mutation==='account')await f.service.call('git.disconnect',{connectionId:account.connectionId});if(mutation==='source')await f.service.call('sources.toggle',{id:f.s.id,expectedVersion:f.s.version,enabled:false});if(mutation==='conversation')await f.store.transaction(()=>{const c=f.store.get<any>('conversations',f.c.id);f.store.put('conversations',{...c,projectId:null,version:c.version+1});});release();await wait(f,sent.requestId,'failed');expect(JSON.stringify(f.engine.nativeTurns)).not.toContain('GITHUB_README_SENTINEL');});
it('round-trips builtin query records in backups without copying private bindings into message snapshots',async()=>{
 const f=await fixture();
 f.engine.reply(async turn=>{await projectCall(turn,'read','src/answer.ts');await turn.onDelta('Answer');});
 const sent=await send(f);await wait(f,sent.requestId);
 const backup=await f.service.backup();
 expect(backup.rows.requests).toEqual([]);expect(JSON.stringify(backup.rows.messages)).not.toContain(f.folder);
 await fs.writeFile(path.join(f.dir,'backup.json'),JSON.stringify(backup));
 const preview=await f.service.call('data.validate',{});expect(preview).toBeTruthy();
 const copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const restored=await Store.open(path.join(copy.path,'workday.sqlite'));
 try{
  const restoredCalls=restored.list<Message>('messages').filter(m=>m.requestId===sent.requestId&&m.role==='tool').flatMap(m=>m.toolCalls??[]);
  expect(restoredCalls).toEqual([systemRead,projectRead]);
  expect(restoredCalls[1].result).toContain('DEEP_SOURCE_SENTINEL');
  expect(restored.list('requests')).toEqual([]);
 }finally{restored.close();}
});
it('accounts for both project and granted MCP reads and isolates private history when the model source changes',async()=>{
 const f=await fixture();
 let server=await f.service.call('mcp.save',{name:'Synthetic MCP',transport:'stdio',command:process.execPath,args:[],url:''});
 server=await f.service.call('mcp.toggle',{id:server.id,expectedVersion:server.version,enabled:true});
 const schema={type:'object' as const,properties:{query:{type:'string'}},additionalProperties:false};
 vi.spyOn(f.service.mcp,'discover').mockResolvedValue({tools:[{name:'lookup',inputSchema:schema}],resources:[],prompts:[]});
 server=await f.service.call('mcp.discover',{id:server.id});
 await f.service.call('grants.save',{scopeType:'conversation',scopeId:f.c.id,mcpId:server.id,configVersion:server.configVersion,capabilityType:'tool',capabilityName:'lookup',readOnly:true,allowedSchema:schema});
 const native=vi.spyOn(f.service.mcp,'call').mockResolvedValue('NATIVE_MCP_REFERENCE');
 f.engine.reply(async turn=>{
  const name=f.engine.nativeTurns.at(-1)!.tools.find(t=>t.name.startsWith('wd_'))?.name;expect(name).toBeTruthy();
  await projectCall(turn,'list','');await turn.onTool(randomUUID(),name!,{query:'first'});
  await projectCall(turn,'read','src/answer.ts');await turn.onTool(randomUUID(),name!,{query:'second'});
  await turn.onDelta('Combined evidence');
 });
 const context={...emptyContext(),mcpRefs:[{id:server.id,configVersion:server.configVersion,capabilityNames:['lookup']}]};
 const sent=await f.service.call('chat.send',{conversationId:f.c.id,text:'Use both',model:f.model,context});
 const request=await wait(f,sent.requestId);
 const mcpRead=expect.objectContaining({mcpId:server.id,capabilityName:'lookup',status:'success'});
 expect(receipts(f,sent.requestId)).toEqual([systemRead,projectRead,mcpRead,projectRead,mcpRead]);
 expect(request.toolCount).toBe(5);expect(native).toHaveBeenCalledTimes(2);
 const source=await f.service.call('sources.save',{id:f.s.id,expectedVersion:f.s.version,name:f.s.name,baseUrl:f.s.baseUrl,models:[{id:'plain',name:'plain',supportsTools:false}]});
 const earlier=f.engine.nativeTurns.length;
 f.engine.reply(turn=>turn.onDelta('New source binding'));const next=await send(f,'Next plain');await wait(f,next.requestId);
 const rebound=f.engine.nativeTurns.slice(earlier);
 expect(rebound.map(t=>t.route.sourceVersion)).toEqual([source.configVersion,source.configVersion]);
 expect(rebound[0].tools.map(t=>t.name)).toEqual(['workday_skill_read']);
 expect(receipts(f,next.requestId)).toEqual([systemRead]);
 for(const turn of rebound){
  expect(turn.tools.some(t=>t.name.startsWith('wd_'))).toBe(false);
  const modelInput=JSON.stringify({instructions:turn.instructions,messages:turn.messages,nativeHistory:turn.nativeHistory,tools:turn.tools});
  expect(modelInput).not.toContain('NATIVE_MCP_REFERENCE');
  expect(modelInput).not.toContain('DEEP_SOURCE_SENTINEL');
 }
 const disabled=await f.service.call('sources.save',{id:source.id,expectedVersion:source.version,name:source.name,baseUrl:source.baseUrl,models:[{id:'plain',name:'plain',supportsTools:false,toolPolicy:'disabled'}]});
 expect(disabled.models[0].toolPolicy).toBe('disabled');
 const beforeDisabled=f.engine.nativeTurns.length;
 await expect(send(f,'Not authorized')).rejects.toThrow(/停用工具/);
 expect(f.engine.nativeTurns).toHaveLength(beforeDisabled);
});

it('reads a large local project file across tool calls and finds content beyond the old byte and offset limits',async()=>{
 const f=await fixture(),file='src/large.log';
 const body='测试行 abc\n'.repeat(40000)+'TAIL_ONLY_42';
 await fs.writeFile(path.join(f.folder,file),body);
 const replies:any[]=[];
 f.engine.reply(async turn=>{
  const call=async (input:Record<string,unknown>)=>{
   const value=JSON.parse(await turn.onTool(randomUUID(),'workday_project_read',{source:'local',path:file,...input}));
   replies.push(value);
   return value;
  };
  let offset=0;
  for(let i=0;i<6;i++){
   const page=await call({operation:'read',offset});
   if(!page.truncated)break;
   offset=page.nextOffset;
  }
  const search=await call({operation:'search',query:'TAIL_ONLY_42'});
  const hit=search.matches?.[0];
  if(hit)await call({operation:'read',offset:hit.offset});
  await turn.onDelta('Checked the requested pages');
 });
 const sent=await send(f,'在大文件末尾找标记');
 await wait(f,sent.requestId);
 expect(replies[0]).toMatchObject({totalCharacters:body.length,truncated:true,editableComplete:false});
 expect(replies.slice(0,6).map(r=>r.text).join('')).toBe(body.slice(0,replies[5].nextOffset));
 expect(replies[6].matches[0].offset).toBeGreaterThan(65536);
 expect(replies[7].text).toContain('TAIL_ONLY_42');
 expect(replies[7].truncated).toBe(false);
 expect(JSON.stringify(f.engine.nativeTurns)).not.toContain(f.folder);
 expect(f.store.list('drafts')).toEqual([]);
});
