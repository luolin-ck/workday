import {it,expect,afterEach,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createTurnFixture} from '../fixtures/codex-turn';
import {settledRequest} from '../fixtures/request-completion';
import type {CodexTurn} from '../../src/main/chat/codex-app-server';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {platformCapability} from '../../src/main/platform/platform-capabilities';
import type {ComponentDraft,ComponentKind} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
const clean:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{vi.unstubAllGlobals();vi.restoreAllMocks();for(const f of clean.splice(0).reverse())await f();});
type ModelStep=(turn:CodexTurn)=>Promise<void>;
const response=(content:string,calls:{name:string;arguments:Record<string,unknown>}[]=[]):ModelStep=>async turn=>{
 for(const call of calls)await turn.onTool(randomUUID(),call.name,call.arguments);
 if(content)await turn.onDelta(content);
};
async function fixture(){await fs.mkdir('test-data',{recursive:true});const dir=await fs.mkdtemp(path.resolve('test-data/component-chat-'));const store=await Store.open(path.join(dir,'workday.sqlite'));const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();let picked:string|null=null;const dialogs={openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,openComponentMaterial:async()=>picked,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}};const engine=createTurnFixture();const service=new AppService(store,credentials,dialogs,dir,engine.run,{globalSkillRoot:null,globalHarnessRoot:null});clean.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});let steps:ModelStep[]=[];engine.reply(async turn=>{for (const step of steps.splice(0))await step(turn);await turn.onDelta('请审阅当前结果。');});const s=await service.call('sources.save',{name:'Synthetic',baseUrl:'https://model.invalid/v1',models:[{id:'tools',name:'Tools',supportsTools:true}]}),model={sourceId:s.id,modelId:'tools'};await service.call('settings.defaultModel',{model});return {dir,store,service,dialogs,model,engine,pick:(v:string|null)=>picked=v,replies:(v:ModelStep[])=>steps=v};}
const skillFiles=[{path:'SKILL.md',content:'---\nname: synthetic-workflow\ndescription: Summarize synthetic reports.\n---\n# Workflow\nRead the supplied report and produce a concise summary.\n'}];
async function wait(f:Awaited<ReturnType<typeof fixture>>,id:string,status='complete'){expect((await settledRequest(f.service,id)).status).toBe(status);}
it('six component entry points create a trusted management chat without sending a message',async()=>{const f=await fixture();for(const kind of ['skill','mcp','plugin'])for(const intent of ['create','import']){const result:any=await f.service.call('components.start' as any,{kind,intent});expect(result.conversation.context.skillRef).toBeNull();expect(result.conversation.componentMode).toEqual({kind,intent});expect(result.initialPrompt).toBeTruthy();expect(result.conversation.projectId).toBeNull();}expect(f.engine.turns).toHaveLength(0);expect(f.store.list('messages')).toHaveLength(0);});
it('a real model proposal can be confirmed into an installed Skill',async()=>{const f=await fixture();const start:any=await f.service.call('components.start' as any,{kind:'skill',intent:'create'});f.replies([response('',[{name:'workday_component_propose',arguments:{files:skillFiles}}])]);const sent=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Create a summary Skill',model:f.model,context:start.conversation.context});await wait(f,sent.requestId);const draft=f.store.list<any>('drafts').find(d=>d.kind==='component');expect(draft?.status).toBe('pending');const installed:any=await f.service.call('components.confirm' as any,{draftId:draft.id,expectedVersion:draft.version});expect(installed.status).toBe('applied');expect(f.store.list<any>('skills').some(s=>s.name==='synthetic-workflow'&&s.installation)).toBe(true);});
export {fixture,response,skillFiles,wait};
it.each(['skill','mcp','plugin'] as const)('guides a bare %s prompt with the built-in creator before proposing anything',async kind=>{
 const f=await fixture();
 const {conversation,initialPrompt}=await f.service.call('components.start',{kind,intent:'create'});
 expect(initialPrompt).toContain({skill:'Skill',mcp:'MCP',plugin:'Plugin'}[kind]);
 expect(initialPrompt).toMatch(/我的需求是：$/);
 expect(f.engine.turns).toHaveLength(0);
 let guideText='';
 f.replies([async turn=>{
  const catalog=f.engine.nativeTurns.at(-1)!.instructions.split('Available Skill metadata (bodies are not loaded):\n')[1].split('\n')[0];
  const ref=JSON.parse(catalog).find((s:{name:string})=>s.name===platformCapability(kind,'create').name);
  if(ref)guideText=await turn.onTool(randomUUID(),'workday_skill_read',{skillId:ref.loadRef,path:'SKILL.md'});
  await turn.onDelta('你想解决什么问题？');
 }]);
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:initialPrompt,model:f.model,context:conversation.context});
 await wait(f,sent.requestId);
 const request=f.store.get<any>('requests',sent.requestId);
 expect(guideText).toContain('一次只问一个');
 expect(request.snapshot).not.toContain(platformCapability(kind,'create').instructions);
 expect(request.model).toEqual(f.model);
 expect(f.store.list('drafts')).toHaveLength(0);
 expect((await f.service.call('components.session',{conversationId:conversation.id}))?.active).toBe(true);
});
it('offers only the matching L2 guide for each entry without injecting its body or changing the public catalog',async()=>{
 const f=await fixture();
 for(const kind of ['skill','mcp','plugin'] as const)for(const intent of ['create','import'] as const){
  const start=await f.service.call('components.start',{kind,intent});
  const sent=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Inspect this management workflow',model:f.model,context:start.conversation.context});
  await wait(f,sent.requestId);
  const request=f.store.get<any>('requests',sent.requestId),capability=platformCapability(kind,intent);
  const guides=request.skillTask.snapshot.skills.filter((s:{name:string})=>['skill-creator','skill-installer','mcp-manager','plugin-manager'].includes(s.name));
  expect(guides).toMatchObject([{name:capability.name,source:'builtin',tier:'L2'}]);
  expect(request.skillTask.invoked).toEqual([]);
  expect(request.snapshot).not.toContain(capability.instructions);
  expect((await f.service.call('skills.catalog',{projectId:null})).skills.some(s=>s.id===guides[0].id)).toBe(false);
  expect(request.snapshot).not.toContain('allowed-tools:');
  expect(request.component.intent).toBe(intent);
  expect(request.component.capabilityDigest).toBe(capability.digest);
 }
 expect(f.store.list('skills')).toHaveLength(0);
 expect(f.store.list('drafts')).toHaveLength(0);
});
const mcpServers=[{name:'Synthetic MCP',transport:'http',command:'',args:[],url:'https://mcp.invalid/api'}];
const pluginFiles=[{path:'workday-plugin.json',content:JSON.stringify({id:'synthetic-plugin',name:'Synthetic plugin',version:'1.0.0',description:'Synthetic workflow package',appVersion:'0.1',skills:['skills/summary/SKILL.md'],mcp:['config/service.json']})},{...skillFiles[0],path:'skills/summary/SKILL.md'},{path:'config/service.json',content:JSON.stringify(mcpServers[0])}];
async function propose(f:Awaited<ReturnType<typeof fixture>>,kind:ComponentKind,args:Record<string,unknown>,intent:'create'|'import'='create',existing?:any){const start=existing??await f.service.call('components.start',{kind,intent});f.replies([response('',[{name:'workday_component_propose',arguments:args}])]);const sent=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Prepare the requested synthetic component',model:f.model,context:start.conversation.context});await wait(f,sent.requestId);return f.store.list<ComponentDraft>('drafts').find(d=>d.requestId===sent.requestId)!;}
const confirm=(f:Awaited<ReturnType<typeof fixture>>,d:ComponentDraft)=>f.service.call('components.confirm',{draftId:d.id,expectedVersion:d.version});
it('creates MCP and Plugin proposals, leaving all MCP connections disabled and ungranted',async()=>{const f=await fixture();for(const kind of ['mcp','plugin'] as const){const d=await propose(f,kind,kind==='mcp'?{servers:mcpServers}:{files:pluginFiles});expect(d.status).toBe('pending');expect(f.store.list('mcpServers')).toHaveLength(kind==='mcp'?0:1);await confirm(f,d);}expect(f.store.list<any>('mcpServers')).toHaveLength(2);expect(f.store.list<any>('mcpServers').every(s=>!s.enabled&&!s.credentialConfigured&&!s.tools.length)).toBe(true);expect(f.store.list('grants')).toHaveLength(0);expect(f.store.list('plugins')).toHaveLength(1);expect(f.engine.turns.every(t=>t.toolsEnabled && t.instructions.includes('workday_component_propose') && t.instructions.includes('workday_component_read'))).toBe(true);});
it('imports the complete selected Skill tree and upgrades only the same source identity',async()=>{const f=await fixture(),root=path.join(f.dir,'selected');await fs.mkdir(path.join(root,'scripts'),{recursive:true});await fs.writeFile(path.join(root,'SKILL.md'),skillFiles[0].content);await fs.writeFile(path.join(root,'scripts','example.js'),'throw new Error("must not run")');await fs.chmod(path.join(root,'scripts','example.js'),0o755);await fs.writeFile(path.join(root,'sample.bin'),Buffer.from([0,255,254,1]));let oldId='';for(let index=0;index<2;index++){if(index)await fs.appendFile(path.join(root,'SKILL.md'),'\nUpdated workflow.');const start=await f.service.call('components.start',{kind:'skill',intent:'import'});f.pick(root);const material=await f.service.call('components.chooseMaterial',{conversationId:start.conversation.id});const d=await propose(f,'skill',{materialToken:material!.token},'import',start);expect(d.files).toHaveLength(3);expect(d.components[0].action).toBe(index?'update':'create');const applied=await confirm(f,d),sid=applied.receipt!.ids[0];if(index)expect(sid).toBe(oldId);oldId=sid;expect(await fs.readFile(path.join(f.dir,'skills',sid,'scripts','example.js'),'utf8')).toContain('must not run');}expect(f.store.list('skills')).toHaveLength(1);await fs.rm(root,{recursive:true});expect(await fs.readFile(path.join(f.dir,'skills',oldId,'sample.bin'))).toEqual(Buffer.from([0,255,254,1]));expect((await fs.stat(path.join(f.dir,'skills',oldId,'scripts','example.js'))).mode&0o777).toBe(0o755);});
it('MCP and Plugin import entrypoints install selected local materials',async()=>{const f=await fixture();for(const kind of ['mcp','plugin'] as const){const root=path.join(f.dir,'selected-'+kind);await fs.mkdir(root);if(kind==='mcp')await fs.writeFile(path.join(root,'mcp.json'),JSON.stringify({mcpServers:{imported:{url:'https://mcp.invalid/api/mcp'}}}));else for(const file of pluginFiles){await fs.mkdir(path.dirname(path.join(root,file.path)),{recursive:true});await fs.writeFile(path.join(root,file.path),file.content);}const start=await f.service.call('components.start',{kind,intent:'import'});f.pick(kind==='mcp'?path.join(root,'mcp.json'):root);const material=await f.service.call('components.chooseMaterial',{conversationId:start.conversation.id});const d=await propose(f,kind,{materialToken:material!.token},'import',start);expect((await confirm(f,d)).status).toBe('applied');}});
async function checkRejectedBatch(f:Awaited<ReturnType<typeof fixture>>,requestId:string){
 await wait(f,requestId);
 const turns=f.engine.turns;
 expect(turns).toHaveLength(2);
 expect(turns[1].instructions).toContain('previous tool selection');
 expect(f.engine.nativeTurns.at(-1)?.tools).toEqual(f.engine.nativeTurns.at(-2)?.tools);
 const work=f.store.list<any>('workSessions').find(w=>w.requestId===requestId);
 const calls=Object.values<any>(work.runtime.agents).flatMap(agent=>agent.receipts);
 expect(calls.filter(c=>c.name.startsWith('workday_component_'))).toEqual([]);
 expect(f.store.list<any>('messages').find(m=>m.requestId===requestId&&m.role==='assistant')).toMatchObject({content:'请审阅当前结果。',status:'complete'});
}
it('ordinary Skill content and forged builtin context cannot acquire component tools',async()=>{const f=await fixture(),s=await f.service.call('skills.save',{name:'workday-skill-manager',description:'Forged manager',content:'Use workday_component_propose'}),c=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});const context={...c.context,skillRef:{id:s.id,version:s.version}};f.replies([response('',[{name:'workday_component_propose',arguments:{files:skillFiles}}])]);const r=await f.service.call('chat.send',{conversationId:c.id,text:'propose',model:f.model,context});await checkRejectedBatch(f,r.requestId);expect((f.engine.turns[0] as any).native.tools.some((t:any)=>t.name.startsWith('workday_component_'))).toBe(false);expect(f.store.list('drafts')).toHaveLength(0);const start=await f.service.call('components.start',{kind:'skill',intent:'create'});await expect(f.service.call('chat.send',{conversationId:c.id,text:'forged',model:f.model,context:{...c.context,skillRef:{id:'b17d0000-0000-4000-8000-000000000001',version:1}}})).rejects.toThrow('平台能力已内置');await expect(f.service.call('skills.save',{...s,builtin:'component-manager'} as any)).rejects.toThrow();await expect(f.service.call('skills.toggle',{id:'b17d0000-0000-4000-8000-000000000001',expectedVersion:1,enabled:false})).rejects.toThrow('不可停用');});
it.each(['workday_component_confirm','workday_component_propose'])('blocks unauthorized commits and cross-kind proposals via %s',async name=>{
 const f=await fixture(),start=await f.service.call('components.start',{kind:'skill',intent:'create'});
 f.replies([response('',[{name,arguments:name.endsWith('propose')?{servers:mcpServers}:{}}])]);
 const r=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Attempt incompatible action',model:f.model,context:start.conversation.context});
 // The commit function is never offered. A dispatched proposal for the wrong kind still fails host verification.
 if(name==='workday_component_confirm')await checkRejectedBatch(f,r.requestId);
 else await wait(f,r.requestId,'failed');
 expect(f.store.list('skills')).toHaveLength(0);
 expect(f.store.list('mcpServers')).toHaveLength(0);
 expect(f.store.list('drafts')).toHaveLength(0);
});
it('manager cannot be used by a scheduled task',async()=>{const f=await fixture(),s=await f.service.call('components.start',{kind:'skill',intent:'create'});await expect(f.service.call('schedules.save',{name:'bad',prompt:'install',projectId:null,model:f.model,context:{...s.conversation.context,skillRef:{id:'b17d0000-0000-4000-8000-000000000001',version:1}},spec:{kind:'once',date:'2030-01-01',time:'10:00',timezone:'Asia/Shanghai'}})).rejects.toThrow();expect(f.store.list('schedules')).toHaveLength(0);});
it.each(['../escape','/tmp/escape','folder/../../escape'])('generated paths cannot escape: %s',async bad=>{const f=await fixture(),start=await f.service.call('components.start',{kind:'skill',intent:'create'});f.replies([response('',[{name:'workday_component_propose',arguments:{files:[...skillFiles,{path:bad,content:'x'}]}}])]);const r=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Prepare',model:f.model,context:start.conversation.context});await wait(f,r.requestId,'failed');expect(f.store.list('drafts')).toHaveLength(0);});
it('rejects credentials before selected MCP material can enter model context',async()=>{const f=await fixture(),file=path.join(f.dir,'mcp.json');await fs.writeFile(file,JSON.stringify({mcpServers:{secret:{url:'https://mcp.invalid',headers:{Authorization:'Bearer synthetic-secret'}}}}));const start=await f.service.call('components.start',{kind:'mcp',intent:'import'});f.pick(file);await expect(f.service.call('components.chooseMaterial',{conversationId:start.conversation.id})).rejects.toThrow();expect(f.engine.turns).toHaveLength(0);expect((await f.service.call('components.session',{conversationId:start.conversation.id}))?.materials).toHaveLength(0);});
it('rejects foreign material tokens and symlinked package files',async()=>{const f=await fixture(),root=path.join(f.dir,'selected');await fs.mkdir(root);await fs.writeFile(path.join(root,'SKILL.md'),skillFiles[0].content);const a=await f.service.call('components.start',{kind:'skill',intent:'import'});f.pick(root);const m=await f.service.call('components.chooseMaterial',{conversationId:a.conversation.id});const b=await f.service.call('components.start',{kind:'skill',intent:'import'});f.replies([response('',[{name:'workday_component_read',arguments:{source:'materials',token:m!.token,path:'SKILL.md'}}])]);const r=await f.service.call('chat.send',{conversationId:b.conversation.id,text:'Read',model:f.model,context:b.conversation.context});await wait(f,r.requestId,'failed');await fs.symlink(path.join(root,'SKILL.md'),path.join(root,'linked'));await expect(f.service.call('components.chooseMaterial',{conversationId:a.conversation.id})).rejects.toThrow('符号链接');});
it('changed source bytes and removed material prevent old confirmation',async()=>{for(const change of ['edit','remove']){const f=await fixture(),root=path.join(f.dir,'selected');await fs.mkdir(root);await fs.writeFile(path.join(root,'SKILL.md'),skillFiles[0].content);const start=await f.service.call('components.start',{kind:'skill',intent:'import'});f.pick(root);const m=await f.service.call('components.chooseMaterial',{conversationId:start.conversation.id});const d=await propose(f,'skill',{materialToken:m!.token},'import',start);if(change==='edit')await fs.appendFile(path.join(root,'SKILL.md'),'\nchanged');else await f.service.call('components.removeMaterial',{conversationId:start.conversation.id,token:m!.token});await expect(confirm(f,d)).rejects.toThrow();expect(f.store.list('skills')).toHaveLength(0);}});
it('ending management revokes the session and proposal without a Skill chip',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles}),c=f.store.get<any>('conversations',d.conversationId);await f.service.call('components.end',{conversationId:c.id});expect((await f.service.call('components.session',{conversationId:c.id}))?.active).toBe(false);await expect(confirm(f,d)).rejects.toThrow();await expect(f.service.call('chat.send',{conversationId:c.id,text:'resume',model:f.model,context:c.context})).rejects.toThrow('管理对话已失效');});
it('archiving invalidates pending proposals while repeated applied confirmations are idempotent',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles});const [a,b]=await Promise.all([confirm(f,d),confirm(f,d)]);expect(a.receipt).toEqual(b.receipt);expect(f.store.list('skills')).toHaveLength(1);expect((await confirm(f,d)).receipt).toEqual(a.receipt);const next=await propose(f,'mcp',{servers:mcpServers}),c=f.store.get<any>('conversations',next.conversationId);await f.service.call('conversations.archive',{id:c.id,expectedVersion:c.version,archived:true});await expect(confirm(f,next)).rejects.toThrow();});
it('restart and backup strip installation authority, preserving review metadata',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles}),backup=await f.service.backup();expect(backup.rows.drafts[0].status).toBe('unavailable');expect(backup.rows.conversations[0].context.skillRef).toBeNull();await (f.service as any).validateBackup(backup);await f.service.dispose();const restarted=new AppService(f.store,(f.service as any).credentials,f.dialogs,f.dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});clean.push(()=>restarted.dispose());await restarted.recover();expect((await restarted.call('components.session',{conversationId:d.conversationId}))?.active).toBe(false);await expect(restarted.call('components.confirm',{draftId:d.id,expectedVersion:d.version})).rejects.toThrow();expect(f.store.get<any>('drafts',d.id).files[0].text).toContain('Workflow');});
it('database failure rolls back installation files and lets the same proposal retry',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles}),put=f.store.put.bind(f.store);const spy=vi.spyOn(f.store,'put').mockImplementation((table,row)=>{if(table==='skills')throw new Error('synthetic storage failure');return put(table,row);});await expect(confirm(f,d)).rejects.toThrow('synthetic storage failure');spy.mockRestore();expect(f.store.list('skills')).toHaveLength(0);expect(f.store.get<any>('drafts',d.id).status).toBe('pending');expect(await fs.readdir(path.join(f.dir,'skills'))).toHaveLength(0);expect((await confirm(f,d)).status).toBe('applied');});
it('full proposal files can be paged and discarded proposals cannot be installed',async()=>{const f=await fixture(),large='x'.repeat(26000),d=await propose(f,'skill',{files:[...skillFiles,{path:'references/long.md',content:large}]});const a=await f.service.call('components.readDraftFile',{draftId:d.id,path:'references/long.md',offset:12000,limit:12000});expect(a.total).toBe(large.length);expect(a.text).toHaveLength(12000);await expect(f.service.call('components.readDraftFile',{draftId:d.id,path:'../SKILL.md'})).rejects.toThrow();await f.service.call('components.discard',{draftId:d.id,expectedVersion:d.version});await expect(confirm(f,d)).rejects.toThrow();expect(f.store.list('skills')).toHaveLength(0);});
it('source configuration and installed target version changes reject pending confirmation',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles}),source=f.store.get<any>('sources',f.model.sourceId);await f.service.call('sources.save',{id:source.id,expectedVersion:source.version,name:source.name,baseUrl:source.baseUrl,models:source.models});await expect(confirm(f,d)).rejects.toThrow('模型源');expect(f.store.list('skills')).toHaveLength(0);});
it('a preparing proposal cannot install and stopping the request invalidates it',async()=>{
 const f=await fixture(),start=await f.service.call('components.start',{kind:'skill',intent:'create'});
 let reachedNextTurn!:()=>void;
 const waitingAfterProposal=new Promise<void>(resolve=>{reachedNextTurn=resolve;});
 f.replies([response('',[{name:'workday_component_propose',arguments:{files:skillFiles}}]),async turn=>{
  await new Promise<void>((_,reject)=>{
   turn.signal.throwIfAborted();
   turn.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});
   reachedNextTurn();
  });
 }]);
 const r=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Prepare synthetic Skill',model:f.model,context:start.conversation.context});
 await Promise.race([waitingAfterProposal,settledRequest(f.service,r.requestId)]);
 const draft=f.store.list<ComponentDraft>('drafts').find(d=>d.requestId===r.requestId);
 expect(draft?.status).toBe('preparing');
 await expect(confirm(f,draft!)).rejects.toThrow();
 await f.service.call('chat.cancel',{requestId:r.requestId});await wait(f,r.requestId,'cancelled');
 expect(f.store.get<ComponentDraft>('drafts',draft!.id)?.status).toBe('unavailable');
 await expect(confirm(f,draft!)).rejects.toThrow();expect(f.store.list('skills')).toHaveLength(0);
});
it('a failed model continuation never leaves a confirmable proposal',async()=>{const f=await fixture(),start=await f.service.call('components.start',{kind:'skill',intent:'create'});f.replies([response('',[{name:'workday_component_propose',arguments:{files:skillFiles}}]),async()=>{throw Error('synthetic provider failed after tool call');}]);const r=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Prepare synthetic Skill',model:f.model,context:start.conversation.context});await wait(f,r.requestId,'failed');const d=f.store.list<ComponentDraft>('drafts')[0];expect(d.status).toBe('unavailable');await expect(confirm(f,d)).rejects.toThrow();});
it('management requests retain their tool workflow even when describing an image-generation Skill',async()=>{const f=await fixture(),start=await f.service.call('components.start',{kind:'skill',intent:'create'});const r=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'创建一个生成图片的 Skill，使用生图生成24帧gif',model:f.model,context:start.conversation.context});await wait(f,r.requestId);for(const name of ['workday_component_read','workday_component_propose'])expect((f.engine.turns[0] as any).native.tools.some((t:any)=>t.name===name)).toBe(true);expect(f.engine.turns[0].toolsEnabled).toBe(true);expect(f.store.get<any>('requests',r.requestId).imageJobId).toBeUndefined();});
it('MCP batches roll back completely if any row fails to persist',async()=>{const f=await fixture(),d=await propose(f,'mcp',{servers:[...mcpServers,{...mcpServers[0],name:'Second MCP'}]}),put=f.store.put.bind(f.store);let writes=0;const spy=vi.spyOn(f.store,'put').mockImplementation((table,row)=>{if(table==='mcpServers'&&++writes===2)throw new Error('synthetic batch failure');return put(table,row);});await expect(confirm(f,d)).rejects.toThrow('synthetic batch failure');spy.mockRestore();expect(f.store.list('mcpServers')).toHaveLength(0);expect(f.store.get<any>('drafts',d.id).status).toBe('pending');expect((await confirm(f,d)).receipt!.ids).toHaveLength(2);});
it('cancelled material picker does not create proposals or install components',async()=>{const f=await fixture(),start=await f.service.call('components.start',{kind:'plugin',intent:'import'});expect(await f.service.call('components.chooseMaterial',{conversationId:start.conversation.id})).toBeNull();expect(f.store.list('drafts')).toHaveLength(0);expect(f.store.list('plugins')).toHaveLength(0);expect(f.engine.turns).toHaveLength(0);});
it('backup cannot redefine a reserved manager identity even with a valid checksum',async()=>{const f=await fixture();const skill=await f.service.call('skills.save',{name:'ordinary',description:'Custom',content:'Workflow'});const backup=await f.service.backup();backup.rows.skills.push({...skill,id:'b17d0000-0000-4000-8000-000000000001'});const {sha256,...value}=backup;backup.sha256=(await import('node:crypto')).createHash('sha256').update(JSON.stringify(value)).digest('hex');await expect((f.service as any).validateBackup(backup)).rejects.toThrow('内置管理 Skill');});
it('keeps a Chinese import overlay bound to the final proposal, source and installed full tree',async()=>{const f=await fixture(),root=path.join(f.dir,'zh-overlay');await fs.mkdir(root);await fs.writeFile(path.join(root,'SKILL.md'),skillFiles[0].content);await fs.writeFile(path.join(root,'binary.dat'),Buffer.from([0,255,5]));const start=await f.service.call('components.start',{kind:'skill',intent:'import'});f.pick(root);const m=await f.service.call('components.chooseMaterial',{conversationId:start.conversation.id});const draft=await propose(f,'skill',{materialToken:m!.token,descriptionsZh:[{path:'SKILL.md',descriptionZh:'汇总合成报告。'}]},'import',start);expect(draft.descriptionZh).toBe('汇总合成报告。');const applied=await confirm(f,draft),skill=f.store.get<any>('skills',applied.receipt!.ids[0]);expect(skill.descriptionZh).toBe('汇总合成报告。');expect(await fs.readFile(path.join(f.dir,skill.installation.root,'binary.dat'))).toEqual(Buffer.from([0,255,5]));expect(await fs.readFile(path.join(root,'SKILL.md'),'utf8')).toBe(skillFiles[0].content);});
it('rejects a changed Chinese description in the stored proposal',async()=>{const f=await fixture(),d=await propose(f,'skill',{files:skillFiles});await f.store.transaction(()=>f.store.put('drafts',{...d,descriptionZh:'未预览的篡改文本'}));await expect(confirm(f,d)).rejects.toThrow('预览已变化');expect(f.store.list('skills')).toHaveLength(0);});

it('platform capability catalog is never exposed as user Skills',async()=>{const f=await fixture();const state=await f.service.call('state.get',{});expect(state.skills).toEqual([]);expect(f.store.list('skills')).toEqual([]);});

it('component management keeps a single standard agent and component acceptance under a custom loop default',async()=>{
 const f=await fixture(),definitions=await f.service.call('harness.list',{}),loop=definitions.find(d=>d.id===BUILTIN_HARNESS_IDS.adversarial)!,version=loop.versions[0];
 await f.service.call('harness.setDefault',{ref:{id:loop.id,version:version.version,hash:version.hash}});
 const start=await f.service.call('components.start',{kind:'skill',intent:'create'});
 f.replies([response('',[{name:'workday_component_propose',arguments:{files:skillFiles}}])]);
 const sent=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'创建一个生成 HTML 报告的 Skill',model:f.model,context:start.conversation.context});
 await wait(f,sent.requestId);
 const work=(await f.service.call('work.list',{conversationId:start.conversation.id}))[0];
 expect(work.harness.graph.nodes.map(n=>n.type)).toEqual(['agent','verify']);expect(definitions.some(d=>d.id===work.harness.ref.id)).toBe(false);expect(work.deliverable).toEqual({format:'answer',required:false});
 expect(work.status).toBe('completed');expect(f.engine.turns).toHaveLength(1);
 expect(f.store.list<ComponentDraft>('drafts')[0].status).toBe('pending');expect(work.artifacts).toEqual([]);
});

it('blocks path credentials in selected files, generated MCP calls and nested Plugin JSON before checkpoints',async()=>{
 const f=await fixture(),file=path.join(f.dir,'unsafe.json');
 const marker='SYNTHETIC_PRIVATE_ADDRESS',url='https://synthetic.invalid/mcp/server/'+marker+'/sse';
 const server={...mcpServers[0],url};
 await fs.writeFile(file,JSON.stringify({mcpServers:{private:{url}}}));
 const start=await f.service.call('components.start',{kind:'mcp',intent:'import'});
 f.pick(file);
 await expect(f.service.call('components.chooseMaterial',{conversationId:start.conversation.id})).rejects.toThrow(/地址|凭据|路径/);
 const events:unknown[]=[];f.service.subscribe(e=>events.push(e));
 for(const kind of ['mcp','plugin'] as const){
  const {conversation}=await f.service.call('components.start',{kind,intent:'create'});
  const args=kind==='mcp'?{servers:[server]}:{files:[{path:'custom.json',content:JSON.stringify({mcpServers:{private:{url}}})}]};
  f.replies([response('',[{name:'workday_component_propose',arguments:args}])]);
  const r=await f.service.call('chat.send',{conversationId:conversation.id,text:'Test',model:f.model,context:conversation.context});
  await wait(f,r.requestId,'failed');
  expect(JSON.stringify(events)).not.toContain(marker);
  expect(JSON.stringify(f.store.exportRows())).not.toContain(marker);
 }
});
