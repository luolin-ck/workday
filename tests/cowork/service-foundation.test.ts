import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store,TABLES} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {settledRequest} from '../fixtures/request-completion';
import {clearLegacyChats,filterLegacyChatBackup} from '../../src/main/storage/legacy-chat-cleanup';
import {emptyContext,type ModelRef} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS,type HarnessAgentNode,type HarnessBinding,type HarnessDefinition,type HarnessGraph} from '../../src/shared/cowork';
import type {WorkRecord} from '../../src/main/cowork/work-coordinator';
import {readTree,treeHash} from '../../src/main/plugin/components';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';

const processGuard=vi.hoisted(()=>({enabled:false,calls:[] as string[]}));
vi.mock('node:child_process',async importOriginal=>{
 const actual=await importOriginal<typeof import('node:child_process')>(),guarded:any={...actual};
 for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])guarded[name]=(...args:any[])=>{if(processGuard.enabled){processGuard.calls.push(name);throw new Error('Native/process execution forbidden in this targeted regression');}return (actual as any)[name](...args);};
 return guarded;
});

const cleanup:(()=>Promise<unknown>)[]=[];
const bootstrapBodies:any[]=[];
// Existing scripts below describe the business phase. The fixture first answers
// the real serialized loader-only request, and the host executes/persists it.
function mockModel(script:any){return async(url:any,init:any)=>{const b=JSON.parse(init.body),defs=(b.tools??[]).map((t:any)=>t.function??t);if(defs.length===1&&defs[0].name==='workday_skill_read'&&defs[0].parameters.properties.skillId?.enum){bootstrapBodies.push(b);const id=randomUUID(),args=JSON.stringify({skillId:defs[0].parameters.properties.skillId.enum[0],path:'SKILL.md'});return new Response(JSON.stringify(String(url).endsWith('/responses')?{status:'completed',output:[{type:'function_call',call_id:id,name:'workday_skill_read',arguments:args}]}:{choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:'workday_skill_read',arguments:args}}]}}]}),{headers:{'content-type':'application/json'}});}return script(url,init);};}

function noProcesses(){processGuard.enabled=true;processGuard.calls=[];cleanup.push(async()=>{try{expect(processGuard.calls).toEqual([]);}finally{processGuard.enabled=false;}});}
afterEach(async()=>{bootstrapBodies.length=0;for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();vi.unstubAllEnvs();});
const entity=()=>({id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
async function fixture(){const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-cowork-service-')));const store=await Store.open(path.join(dir,'workday.sqlite'));const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();let backupPath:string|null=null;const dialogs={openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>backupPath,openExternal:async()=>{},openDirectory:async()=>{}} as any;const service=new AppService(store,credentials,dialogs,dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 await service.call('knowledge.setAutoMemory',{enabled:false});
 return {dir,store,service,credentials,dialogs,setBackup:(file:string)=>backupPath=file};}

it('rolls back work resumption atomically when the conversation changes before its commit',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);const fetch=vi.fn(async()=>{throw new Error('synthetic transport failure');});vi.stubGlobal('fetch',mockModel(fetch));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Initial attempt',model,context:emptyContext()});await settled(f,sent.requestId);
 const work=(await f.service.call('work.list',{conversationId:conversation.id}))[0],transaction=f.store.transaction.bind(f.store);let interleave=true;
 const spy=vi.spyOn(f.store,'transaction').mockImplementation(async fn=>{if(interleave){interleave=false;await transaction(()=>{const c=f.store.get<any>('conversations',conversation.id);f.store.put('conversations',{...c,archived:true,version:c.version+1});});}return transaction(fn);});
 try{await expect(f.service.call('work.resume',{id:work.id})).rejects.toThrow(/归档|变化/);expect((await f.service.call('work.get',{id:work.id})).status).toBe('failed');expect(fetch).toHaveBeenCalledTimes(1);}finally{spy.mockRestore();}
});

it('preserves all engine histories, references and owned renamed media during migration',async()=>{
 const {store,dir}=await fixture();const conversations=['codex','workday',undefined,'legacy'].map(engine=>({...entity(),...(engine?{engine}:{}),title:'History',projectId:null,model:null,context:emptyContext(),activeRequestId:null,archived:false}));
 const mediaId=randomUUID(),messageId=randomUUID();await store.transaction(()=>{for(const c of conversations)store.put('conversations',c);store.put('messages',{id:messageId,conversationId:conversations[2].id,requestId:randomUUID(),role:'assistant',content:'preserved history',status:'complete',createdAt:new Date().toISOString(),imageJobId:mediaId});store.put('settings',{id:'legacy-chat-cleanup-media-v1',jobs:[{id:mediaId,owner:conversations[2].id}]});});
 const retired=path.join(dir,'image-jobs','.legacy-'+mediaId);await fs.mkdir(retired,{recursive:true});await fs.writeFile(path.join(retired,'manifest.json'),JSON.stringify({id:mediaId,conversationId:conversations[2].id}));await fs.writeFile(path.join(retired,'source.png'),'preserved bytes');
 await clearLegacyChats(store,dir);await clearLegacyChats(store,dir);
 expect(store.list<any>('conversations').map(c=>c.id)).toEqual(conversations.map(c=>c.id));expect(store.get<any>('messages',messageId)?.content).toBe('preserved history');expect(await fs.readFile(path.join(dir,'image-jobs',mediaId,'source.png'),'utf8')).toBe('preserved bytes');expect(store.get('settings','legacy-chat-cleanup-media-v1')).toBeUndefined();
});

it('backup retains legacy and workday messages and media while removing private thread continuation',()=>{
 const ids=[randomUUID(),randomUUID(),randomUUID()],rows=Object.fromEntries(TABLES.map(t=>[t,[]])) as any,jobId=randomUUID();rows.conversations=ids.map((id,index)=>({id,...(index===0?{engine:'codex',codexThread:{id:'private-thread'}}:index===1?{engine:'workday'}:{}),context:emptyContext()}));rows.messages=[{id:randomUUID(),conversationId:ids[2],media:[{jobId}]}];const images={[jobId]:{marker:'preserve'}};
 filterLegacyChatBackup(rows,images);expect(rows.conversations.map((c:any)=>c.id)).toEqual(ids);expect(rows.conversations[0].codexThread).toBeUndefined();expect(rows.messages).toHaveLength(1);expect(images[jobId]).toEqual({marker:'preserve'});
});

it('persists explicit source protocol and exposes built-in executable harness definitions',async()=>{
 const {service}=await fixture();const source=await service.call('sources.save',{name:'Synthetic',baseUrl:'https://cowork.invalid/v1',protocol:'chat-completions',models:[{id:'test',name:'test',supportsTools:true}]});expect(source.protocol).toBe('chat-completions');const harnesses=await service.call('harness.list',{});expect(harnesses.some(h=>h.builtin&&h.name==='读知识库')).toBe(false);expect(harnesses.every(h=>h.versions.length===1&&h.versions[0].graph.nodes.at(-1)?.type==='verify')).toBe(true);
});


it('ordinary chat executes direct API tools with project scope and persists a WorkSession without Codex',async()=>{
 vi.stubEnv('WORKDAY_CODEX_CLI','/nonexistent/cowork-must-not-spawn-codex');
 const {service,store}=await fixture();const source=await service.call('sources.save',{name:'API',baseUrl:'https://cowork.invalid/v1',protocol:'chat-completions',models:[{id:'agent',name:'agent',supportsTools:true}]});const model={sourceId:source.id,modelId:'agent'};
 const project={...entity(),name:'Current project',description:'',directory:null,repository:null,archived:false};
 await store.transaction(()=>store.put('projects',project));
 const c=await service.call('conversations.create',{projectId:project.id,date:null,model});
 const task={...entity(),title:'visible task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:project.id,completed:false,completedDate:null,deletedAt:null};const foreign={...task,...entity(),title:'foreign hidden task',projectId:randomUUID()};await store.transaction(()=>{store.put('tasks',task);store.put('tasks',foreign);});
 const bodies:any[]=[];vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);return new Response(JSON.stringify({id:'r'+bodies.length,choices:[{index:0,finish_reason:bodies.length===1?'tool_calls':'stop',message:bodies.length===1?{role:'assistant',content:null,tool_calls:[{id:'query',type:'function',function:{name:'workday_tasks_list',arguments:'{}'}}]}:{role:'assistant',content:'You have one visible task.'}}],usage:{prompt_tokens:5,completion_tokens:5}}),{headers:{'content-type':'application/json'}});})));
 await service.call('chat.send',{conversationId:c.id,text:'What tasks do I have?',model,context:emptyContext()});
 await vi.waitFor(()=>expect(store.list<any>('messages').find(m=>m.role==='assistant')?.status).toBe('complete'),{timeout:3000});
 expect(c.engine).toBe('workday');expect(bodies).toHaveLength(2);expect(JSON.stringify(bodies[1])).toContain('visible task');expect(JSON.stringify(bodies[1])).not.toContain('foreign hidden task');const works=await service.call('work.list',{conversationId:c.id});expect(works).toHaveLength(1);expect(works[0]).toMatchObject({status:'completed',usage:{modelCalls:3,toolCalls:2}});expect(JSON.stringify(works)).not.toContain('nativeHistory');
});

it('ordinary unassigned chat exposes the built-in system skill and all personal unfinished tasks read-only',async()=>{
 const {service,store}=await fixture();
 const source=await service.call('sources.save',{name:'API',baseUrl:'https://cowork.invalid/v1',protocol:'chat-completions',models:[{id:'agent',name:'agent',supportsTools:true}]});
 const model={sourceId:source.id,modelId:'agent'},conversation=await service.call('conversations.create',{projectId:null,date:null,model});
 const projectA={...entity(),name:'Project A',description:'',directory:null,repository:null,archived:false};
 const projectB={...entity(),name:'Project B',description:'',directory:null,repository:null,archived:false};
 const tasks=[
  {...entity(),title:'unassigned task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:null,completed:false,completedDate:null,deletedAt:null},
  {...entity(),title:'project A task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:projectA.id,completed:false,completedDate:null,deletedAt:null},
  {...entity(),title:'project B task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:projectB.id,completed:false,completedDate:null,deletedAt:null},
  {...entity(),title:'completed task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:projectA.id,completed:true,completedDate:'2026-11-12',deletedAt:null},
  {...entity(),title:'deleted task',notes:'',date:'2026-11-12',dueDate:null,priority:'P2',projectId:projectB.id,completed:false,completedDate:null,deletedAt:'2026-11-12T00:00:00.000Z'},
 ];
 await store.transaction(()=>{store.put('projects',projectA);store.put('projects',projectB);for(const task of tasks)store.put('tasks',task);});
 const bodies:any[]=[];let calls=0;
 vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);calls++;return new Response(JSON.stringify({id:'r'+calls,choices:[{index:0,finish_reason:calls===1?'tool_calls':'stop',message:calls===1?{role:'assistant',content:null,tool_calls:[{id:'query',type:'function',function:{name:'workday_tasks_list',arguments:JSON.stringify({completed:false})}}]}:{role:'assistant',content:'All personal tasks listed.'}}]}),{headers:{'content-type':'application/json'}});})));
 const sent=await service.call('chat.send',{conversationId:conversation.id,text:'What unfinished tasks do I have?',model,context:emptyContext()});
 await vi.waitFor(()=>expect(store.get<any>('requests',sent.requestId)?.status).toBe('complete'),{timeout:3000});
 expect(JSON.stringify(bodies[0])).toContain('workday_tasks_list');
 const toolResult=JSON.parse(bodies[1].messages.filter((m:any)=>m.role==='tool').at(-1).content);
 expect(toolResult.items.map((item:any)=>item.title)).toEqual(['unassigned task','project A task','project B task']);
 expect(toolResult.items.map((item:any)=>item.title)).not.toContain('completed task');
 expect(toolResult.items.map((item:any)=>item.title)).not.toContain('deleted task');
});


function publishedRef(h:HarnessDefinition){
 const {version,hash}=h.versions.at(-1)!;
 return {id:h.id,version,hash};
}

// Exercise author/reviewer isolation independently of the built-in planner and two-model debate.
async function publishReview(service:AppService,options:{author?:ModelRef;reviewer?:ModelRef;loop?:boolean}){
 const body:HarnessAgentNode[]=[
  {id:'author',type:'agent',label:'Author',instructions:'Write a candidate.',model:options.author??null},
  {id:'reviewer',type:'review',label:'Reviewer',instructions:'Review independently.',model:options.reviewer??null}
 ];
 const graph:HarnessGraph={nodes:options.loop
  ?[{id:'challenge',type:'loop',label:'Review',mode:'at_most',iterations:3,body}]
  :body};
 graph.nodes.push({id:'verify',type:'verify',label:'Verify'});
 const draft=await service.call('harness.saveDraft',{name:'Independent review',description:'Test review roles',graph});
 await service.call('harness.validate',{id:draft.id});
 await service.call('harness.tryRun',{id:draft.id});
 return publishedRef(await service.call('harness.publish',{id:draft.id,expectedVersion:draft.version}));
}

it('archiving the current custom default restores the latest standard workflow and direct chat',async()=>{
 const f=await fixture(),{service}=f,{model,conversation}=await configured(f);
 const builtin=await service.call('harness.get',{id:BUILTIN_HARNESS_IDS.standard});
 const custom=await publishReview(service,{});
 await service.call('harness.setDefault',{ref:custom});
 const definition=await service.call('harness.get',{id:custom.id});
 await service.call('harness.archive',{id:custom.id,expectedVersion:definition.version,archived:true});
 expect((await service.call('state.get',{})).defaultHarness).toEqual(publishedRef(builtin));
 const fetch=vi.fn(async()=>chatReply({content:'Direct answer'}));
 vi.stubGlobal('fetch',mockModel(fetch));
 const sent=await service.call('chat.send',{conversationId:conversation.id,text:'Hello',model,context:emptyContext()});
 expect((await settled(f,sent.requestId)).status).toBe('complete');
 expect(fetch).toHaveBeenCalledTimes(1);
 expect((await service.call('state.get',{})).conversations.find(c=>c.id===conversation.id)?.harness).toBeUndefined();
});

const chatReply=(message:any)=>new Response(JSON.stringify({id:randomUUID(),choices:[{index:0,finish_reason:message.tool_calls?'tool_calls':'stop',message:{role:'assistant',...message}}],usage:{prompt_tokens:5,completion_tokens:3}}),{headers:{'content-type':'application/json'}});
const call=(id:string,name:string,args:any)=>({content:null,tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
async function configured(f:Awaited<ReturnType<typeof fixture>>){const source=await f.service.call('sources.save',{name:'Local API',baseUrl:'https://mock.invalid/v1',protocol:'chat-completions',models:[{id:'agent',name:'Agent',supportsTools:true}]});const model={sourceId:source.id,modelId:'agent'},conversation=await f.service.call('conversations.create',{projectId:null,date:null,model});return {model,conversation,source};}
function settled(f:Awaited<ReturnType<typeof fixture>>,id:string){return settledRequest(f.service,id);}
it('continues a disconnected reply in the same message without replaying the completed tool',async()=>{
 noProcesses();
 const f=await fixture(),{model,conversation}=await configured(f);
 const bodies:any[]=[],deltas:string[]=[];
 const unsubscribe=f.service.subscribe(event=>{if(event.type==='chatDelta')deltas.push(event.text??'');});
 cleanup.push(async()=>unsubscribe());
 vi.stubGlobal('fetch',mockModel(async(_url:unknown,init:RequestInit)=>{
  bodies.push(JSON.parse(String(init.body)));
  if(bodies.length===1)return chatReply(call('query','workday_tasks_list',{}));
  if(bodies.length===2){
   let sent=false;
   return new Response(new ReadableStream<Uint8Array>({pull(sink){
    if(sent){sink.error(new Error('synthetic reset'));return;}
    sent=true;
    sink.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"清单中有"}}]}\n\n'));
   }}),{headers:{'content-type':'text/event-stream'}});
  }
  return chatReply({content:'零个待办。'});
 }));
 const {requestId}=await f.service.call('chat.send',{conversationId:conversation.id,text:'List my tasks',model,context:emptyContext()});
 const request=await settled(f,requestId);
 expect(request.status,request.error).toBe('complete');
 expect(bodies).toHaveLength(3);
 expect(bodies[2].tools).toBeUndefined();
 expect(bodies[2].messages.filter((m:any)=>m.role==='tool'&&m.tool_call_id==='query')).toHaveLength(1);
 expect(bodies[2].messages.at(-2)).toMatchObject({role:'assistant',content:'清单中有'});
 expect(deltas.join('')).toBe('清单中有零个待办。');
 expect(f.store.list<any>('messages').filter(m=>m.role==='assistant')).toMatchObject([{
  id:request.assistantMessageId,content:'清单中有零个待办。',status:'complete',metrics:{rounds:4,completedRounds:3}
 }]);
 const [work]=await f.service.call('work.list',{conversationId:conversation.id});
 expect(work).toMatchObject({status:'completed',usage:{modelCalls:4,toolCalls:2}});
});
it('maps old iteration conversation and schedule references for new work without rewriting historical jobs or backups',async()=>{
 noProcesses();
 const f=await fixture(),{model,conversation}=await configured(f);
 const schedule=await f.service.call('schedules.save',{name:'Old schedule',prompt:'Review',projectId:null,model,context:emptyContext(),spec:{kind:'once',date:'2099-11-12',time:'09:00',timezone:'Asia/Shanghai'}});
 vi.stubGlobal('fetch',mockModel(async()=>chatReply({content:'Archived answer'})));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Earlier request',model,context:emptyContext()});
 expect((await settled(f,sent.requestId)).status).toBe('complete');
 const frozen:HarnessBinding={
  ref:{id:BUILTIN_HARNESS_IDS.iteration,version:1,hash:'c71f602868b0b205cf736f7e70e908efd1c93504d8cffc8742c8de8297d1d225'},
  name:'迭代改进',graph:{nodes:[{id:'iteration',type:'loop',label:'固定轮次改进',mode:'exact',iterations:3,body:[
   {id:'author',type:'agent',label:'作者',instructions:'根据用户目标、当前候选和评审证据改进结果。',model:null},
   {id:'reviewer',type:'review',label:'独立评审',instructions:'检查目标覆盖、证据和交付完整性，指出可核查问题。',model:null}
  ]},{id:'verify',type:'verify',label:'交付验收'}]}
 };
 await f.store.transaction(()=>{
  f.store.put('conversations',{...f.store.get<typeof conversation>('conversations',conversation.id)!,harness:frozen.ref});
  f.store.put('schedules',{...schedule,harness:frozen.ref});
  f.store.put('workSessions',{...f.store.list<WorkRecord>('workSessions')[0],harness:frozen});
 });
 const state=await f.service.call('state.get',{}),review=await f.service.call('harness.get',{id:BUILTIN_HARNESS_IDS.adversarial});
 const next=publishedRef(review);
 expect(review.versions[0].graph.nodes[0].type).toBe('debate');
 expect(state.conversations.find(c=>c.id===conversation.id)?.harness).toEqual(next);
 expect(state.schedules.find(s=>s.id===schedule.id)?.harness).toEqual(next);
 expect(state.workSessions?.[0]?.harness).toEqual(frozen);
 await expect(f.service.call('chat.send',{conversationId:conversation.id,text:'Review again',model,context:emptyContext()})).rejects.toThrow('请先选择两个对话模型');
 // An independently published copy has the same content hash but keeps its own fixed loop.
 const draft=await f.service.call('harness.saveDraft',{name:'Custom exact',description:'',graph:frozen.graph});
 await f.service.call('harness.validate',{id:draft.id});
 await f.service.call('harness.tryRun',{id:draft.id});
 const custom=await f.service.call('harness.publish',{id:draft.id,expectedVersion:draft.version});
 const copy={...frozen.ref,id:custom.id};
 expect(await f.service.call('harness.setDefault',{ref:copy})).toEqual(copy);
 const backup=await f.service.backup();await (f.service as any).validateBackup(backup);
 expect(backup.rows.workSessions[0].harness).toEqual(frozen);
 expect(backup.rows.schedules.find(s=>s.id===schedule.id)?.harness).toEqual(frozen.ref);
});

it('routes a project chat with a saved v2 default directly, retaining tool evidence on retry and planning the next complex request',async()=>{
 noProcesses();
 const f=await fixture(),{model}=await configured(f);
 const standard=builtinHarnesses()[0],v2=standard.versions[1];
 const project={...entity(),name:'Fixture',description:'',directory:null,repository:null,archived:false};
 await f.store.transaction(()=>{
  f.store.put('projects',project);
  f.store.put('settings',{id:'default-harness',ref:{id:standard.id,version:2,hash:v2.hash}});
 });
 const {id:conversationId}=await f.service.call('conversations.create',{projectId:project.id,date:null,model});
 const bodies:any[]=[],turns=[
  call('tasks','workday_tasks_list',{}),{content:'没有待办。'},{content:'当前没有待办。'},
  {content:'{"steps":["检查事项","整理摘要"]}'},{content:'{"status":"completed","result":"没有待办"}'},{content:'摘要已整理。'}
 ];
 vi.stubGlobal('fetch',mockModel(async(_url:unknown,init:any)=>{
  bodies.push(JSON.parse(init.body));return chatReply(turns.shift());
 }));
 const check=async(requestId:string)=>{
  const result=await settled(f,requestId);
  expect(result.status,result.error).toBe('complete');
  return (await f.service.call('work.list',{conversationId})).at(-1)!;
 };
 const sent=await f.service.call('chat.send',{conversationId,text:'我有哪些待办？',model,context:emptyContext()});
 const direct=await check(sent.requestId);
 expect(direct.harness.ref).toEqual(publishedRef(standard));
 expect(direct.plan).toBeUndefined();
 expect(direct.events.filter(e=>e.type==='node_started').map(e=>e.nodeId)).toEqual(['author','verify']);
 expect(bodies).toHaveLength(2);
 const retry=await f.service.call('chat.retry',{conversationId,userMessageId:sent.userMessageId});
 expect((await check(retry.requestId)).plan).toBeUndefined();
 expect(bodies).toHaveLength(3);
 expect(bodies[2].tools??[]).toHaveLength(0);
 expect(bodies[2].messages.some((m:any)=>m.role==='tool'&&m.tool_call_id==='tasks')).toBe(true);
 const complex=await f.service.call('chat.send',{conversationId,text:'先检查事项，再整理摘要',model,context:emptyContext()});
 expect((await check(complex.requestId)).plan?.map(item=>item.status)).toEqual(['completed','completed']);
 expect(bodies).toHaveLength(6);
});

it('uses standard execution per turn with scoped knowledge, private planning and a direct follow-up',async()=>{
 noProcesses();
 const f=await fixture(),{model,conversation}=await configured(f);
 const h=(await f.service.call('harness.list',{}))[0],v=h.versions.at(-1)!;
 const harness={id:h.id,version:v.version,hash:v.hash},bodies:any[]=[],progress:string[][]=[];
 const turns=[
  {content:'{"steps":["查找经验","总结要点"]}'},
  call('read-knowledge','workday_knowledge',{operation:'list'}),
  {content:'{"status":"completed","result":"当前项目没有已保存的经验"}'},
  {content:'没有找到可以引用的项目经验。'},
  {content:'你可以先记录一条经验。'}
 ];
 vi.stubGlobal('fetch',mockModel(async(_url:unknown,init:any)=>{
  bodies.push(JSON.parse(init.body));
  const current=await f.service.call('work.list',{conversationId:conversation.id});
  progress.push(current.at(-1)?.plan?.map(step=>step.status)??[]);
  return chatReply(turns.shift());
 }));
 const send=async(text:string)=>{
  const sent=await f.service.call('chat.send',{conversationId:conversation.id,text,model,context:emptyContext(),harness});
  const request=await settled(f,sent.requestId);
  expect(request.status,request.error).toBe('complete');
  return f.store.get<any>('messages',request.assistantMessageId);
 };
 const message=await send('请查找项目经验并总结要点');
 expect(message.content).toBe('没有找到可以引用的项目经验。');
 expect(progress).toEqual([[],['running','pending'],['running','pending'],['completed','running']]);
 expect(bodies[0].tools??[]).toEqual([]);
 expect(bodies[1].tools.map((t:any)=>t.function.name)).toContain('workday_knowledge');
 expect(bodies[1].tools.map((t:any)=>t.function.name)).not.toContain('workday_plan_update');
 expect(JSON.stringify(bodies[3].messages)).toContain('当前项目没有已保存的经验');
 expect((await f.service.call('work.list',{conversationId:conversation.id}))[0].plan?.map(s=>s.status)).toEqual(['completed','completed']);
 expect((await send('那我应该怎么做？')).content).toBe('你可以先记录一条经验。');
 expect(bodies).toHaveLength(5);
 expect(bodies[4].tools.map((t:any)=>t.function.name)).toContain('workday_knowledge');
 expect(bodies[4].tools.map((t:any)=>t.function.name)).not.toContain('workday_plan_update');
 const followup=(await f.service.call('work.list',{conversationId:conversation.id})).at(-1)!;
 expect(followup.harness.ref).toEqual(harness);
 expect(followup.plan).toBeUndefined();
 expect(followup.events.some(e=>e.nodeId==='plan')).toBe(false);
 expect(JSON.stringify(bodies[4].messages)).toContain(message.content);
 expect(JSON.stringify(bodies[4].messages)).not.toMatch(/WorkDay 当前步骤|当前项目没有已保存的经验/);
 expect(bodies[4].messages.some((m:any)=>m.role==='assistant'&&m.content?.includes('查找经验'))).toBe(false);
 const backup=await f.service.backup();await (f.service as any).validateBackup(backup);
 expect(backup.rows.workSessions[0].plan).toHaveLength(2);
});
it('keeps the current plan item while awaiting input and regenerates only delivery after success',async()=>{
 noProcesses();
 const f=await fixture(),{model,conversation}=await configured(f);
 const h=(await f.service.call('harness.list',{}))[0],v=h.versions.at(-1)!;
 const harness={id:h.id,version:v.version,hash:v.hash},bodies:any[]=[];
 const turns=[
  {content:'{"steps":["确认范围","输出摘要"]}'},
  call('ask','workday_ask_user',{question:'需要哪个季度？'}),
  {content:'{"status":"completed","result":"用户确认了第三季度"}'},
  {content:'三季度摘要。'},
  {content:'重写的三季度摘要。'}
 ];
 vi.stubGlobal('fetch',mockModel(async(_url:unknown,init:any)=>{
  bodies.push(JSON.parse(init.body));return chatReply(turns.shift());
 }));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'先确认季度，再总结所选季度',model,context:emptyContext(),harness});
 const latest=async()=>(await f.service.call('work.list',{conversationId:conversation.id})).at(-1)!;
 await vi.waitFor(async()=>expect((await latest())?.status).toBe('waiting_user'));
 const waiting=await latest();expect(waiting.plan?.map(s=>s.status)).toEqual(['running','pending']);
 await f.service.call('work.answer',{id:waiting.id,questionId:waiting.question!.id,answer:'第三季度'});
 expect((await settled(f,sent.requestId)).status).toBe('complete');
 expect((await latest()).plan?.map(s=>s.status)).toEqual(['completed','completed']);
 const retry=await f.service.call('chat.retry',{conversationId:conversation.id,userMessageId:sent.userMessageId});
 const result=await settled(f,retry.requestId);
 expect(bootstrapBodies).toHaveLength(2);
 expect(result.status,result.error).toBe('complete');
 expect(bodies).toHaveLength(5);expect(bodies.at(-1).tools??[]).toHaveLength(0);
 expect(JSON.stringify(bodies.at(-1).messages)).toContain('用户确认了第三季度');
 expect((await latest()).plan?.map(s=>s.status)).toEqual(['completed','completed']);
});
it('executes plan, local reads, real HTML revision repair and host validation; text retry preserves verified files and backup',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);let n=0;const bodies:any[]=[];const html='<!doctype html><html><head><title>Tasks</title></head><body><h1>Task report</h1></body></html>';
 vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const b=JSON.parse(init.body);bodies.push(b);n++;if(n===1)return chatReply(call('plan','workday_plan_update',{steps:[{id:'read',title:'读取待办',status:'running'},{id:'save',title:'保存 HTML 并检查',status:'pending'}]}));if(n===2)return chatReply(call('tasks','workday_tasks_list',{}));if(n===3)return chatReply(call('bad','workday_artifact_write',{name:'report.html',content:'<p>incomplete</p>'}));if(n===4){const a=JSON.parse(b.messages.at(-1).content).artifact;return chatReply(call('check','workday_artifact_validate',{artifactId:a.id}));}if(n===5){expect(JSON.parse(b.messages.at(-1).content).artifact.validation.status).toBe('invalid');return chatReply(call('fixed','workday_artifact_write',{name:'report.html',content:html}));}return chatReply({content:'HTML 文件已保存并可查看。'});})));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'生成HTML报告',model,context:emptyContext()});expect((await settled(f,sent.requestId)).status).toBe('complete');let works=await f.service.call('work.list',{conversationId:conversation.id});expect(works[0].status).toBe('completed');expect(works[0].plan?.[0].title).toBe('读取待办');expect(works[0].artifacts).toHaveLength(2);expect(works[0].artifacts[0].validation.status).toBe('invalid');expect(works[0].artifacts[1].validation.status).toBe('valid');expect((await f.service.call('work.artifact.read',{workId:works[0].id,artifactId:works[0].artifacts[1].id})).text).toBe(html);
 const retry=await f.service.call('chat.retry',{conversationId:conversation.id,userMessageId:sent.userMessageId});expect((await settled(f,retry.requestId)).status).toBe('complete');works=await f.service.call('work.list',{conversationId:conversation.id});expect(works).toHaveLength(2);expect(works[1].artifacts).toHaveLength(1);expect(works[1].artifacts[0].sha256).toBe(works[0].artifacts[1].sha256);expect(bodies.at(-1).tools??[]).toHaveLength(0);
 const backup=await f.service.backup();expect(backup.version).toBe(6);expect(JSON.stringify(backup)).not.toContain('nativeHistory');expect(backup.rows.requests).toEqual([]);await (f.service as any).validateBackup(backup);const file=path.join(f.dir,'backup.json');await fs.writeFile(file,JSON.stringify(backup));f.setBackup(file);const preview=await f.service.call('data.validate',{}),copy=await f.service.call('data.restoreCopy',{token:preview!.token});const restoredStore=await Store.open(path.join(copy.path,'workday.sqlite'));const restored=new AppService(restoredStore,f.credentials,f.dialogs,copy.path,undefined,{globalSkillRoot:null,globalHarnessRoot:null});try{await restored.recover();expect((await restored.call('work.artifact.read',{workId:works[1].id,artifactId:works[1].artifacts[0].id})).text).toBe(html);await expect(restored.call('work.resume',{id:works[1].id})).rejects.toThrow();}finally{await restored.dispose();restoredStore.close();}
});
it('ordinary HTML questions stay answer-only while explicit file delivery cannot complete from a promise',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);vi.stubGlobal('fetch',mockModel(vi.fn(async()=>chatReply({content:'HTML is a document format. I will create a file.'}))));for(const text of ['HTML 是什么？','这个页面为什么报错？','给我介绍一下HTML','生成HTML报告','给我html方案']){const r=await f.service.call('chat.send',{conversationId:conversation.id,text,model,context:emptyContext()});await settled(f,r.requestId);}const works=await f.service.call('work.list',{conversationId:conversation.id});expect(works.map(w=>[w.deliverable.format,w.status])).toEqual([['answer','completed'],['answer','completed'],['answer','completed'],['html','waiting_user'],['html','waiting_user']]);expect(works[3].artifacts).toEqual([]);
});
it('pause, durable steer and resume keep cumulative work usage and stop emits a terminal chat event',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);let calls=0;const bodies:any[]=[];vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const body=JSON.parse(init.body);bodies.push(body);calls++;if(calls===1)return chatReply(call('tasks','workday_tasks_list',{}));if(calls===2||calls===4)return new Promise<Response>((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));return chatReply({content:'Included the supplemental requirement.'});})));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Read my tasks',model,context:emptyContext()});await vi.waitFor(()=>expect(calls).toBe(2),{timeout:5000});const work=(await f.service.call('work.list',{conversationId:conversation.id}))[0];await f.service.call('work.pause',{id:work.id});expect((await f.service.call('work.get',{id:work.id})).status).toBe('paused');const paused=f.store.get<any>('workSessions',work.id);expect(paused.runtime).not.toHaveProperty('deadline');expect(paused.runtime).not.toHaveProperty('pausedRemainingMs');const inputId=randomUUID();await f.service.call('work.steer',{id:work.id,inputId,text:'Add overdue tasks too'});await f.service.call('work.steer',{id:work.id,inputId,text:'Add overdue tasks too'});await f.service.call('work.resume',{id:work.id});expect((await settled(f,sent.requestId)).status).toBe('complete');const after=await f.service.call('work.get',{id:work.id});expect(after.inbox).toHaveLength(1);expect(after.inbox[0].applied).toBe(true);expect(after.usage).toMatchObject({modelCalls:4,toolCalls:2});expect(after.events.some(e=>e.type==='resumed')).toBe(true);expect(JSON.stringify(bodies[2]).match(/Add overdue tasks too/g)).toHaveLength(1);
 const events:any[]=[];f.service.subscribe(e=>events.push(e));const next=await f.service.call('chat.send',{conversationId:conversation.id,text:'Hold the next work',model,context:emptyContext()});await vi.waitFor(()=>expect(calls).toBe(4));const stopped=(await f.service.call('work.list',{conversationId:conversation.id})).at(-1)!;await f.service.call('work.stop',{id:stopped.id});expect((await f.service.call('work.get',{id:stopped.id})).status).toBe('stopped');expect(events.some(e=>e.type==='chatCancelled'&&e.requestId===next.requestId)).toBe(true);await expect(f.service.call('work.resume',{id:stopped.id})).rejects.toThrow();
});
it('retries malformed read-only Review reports with the same candidate and cumulative usage',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);const harness=await publishReview(f.service,{loop:true});
 let count=0;const bodies:any[]=[];vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const b=JSON.parse(init.body);bodies.push(b);count++;if(count===1)return chatReply({content:'Candidate answer',reasoning_content:'AUTHOR_PRIVATE_REASONING'});if(count===2)return chatReply({content:'not valid review JSON'});const candidate=b.messages.filter((m:any)=>m.role==='user').map((m:any)=>{try{return JSON.parse(typeof m.content==='string'?m.content:m.content.map((p:any)=>p.text??'').join('')).candidate;}catch{return null;}}).find(Boolean);expect(candidate).toBeTruthy();expect(JSON.stringify(b)).not.toContain('AUTHOR_PRIVATE_REASONING');expect(b.tools.every((t:any)=>!['workday_artifact_write','workday_plan_update','workday_media_generate','workday_project'].includes(t.function.name))).toBe(true);return chatReply({content:JSON.stringify({candidateHash:candidate.hash,verdict:'pass',findings:[]})});})));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Answer and review',model,context:emptyContext(),harness});expect((await settled(f,sent.requestId)).status).toBe('failed');const w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];await f.service.call('work.resume',{id:w.id});expect((await settled(f,sent.requestId)).status).toBe('complete');const done=await f.service.call('work.get',{id:w.id});expect(done.usage.modelCalls).toBe(5);expect(f.store.get<any>('messages',done.assistantMessageId).content).toBe('Candidate answer');
});

it('consumes a supplement arriving during model dispatch in another real model call before completing',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);let count=0;vi.stubGlobal('fetch',mockModel(vi.fn(async()=>{count++;if(count===1){const w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];await f.service.call('work.steer',{id:w.id,inputId:randomUUID(),text:'New acceptance requirement'});}return chatReply({content:count===1?'Old answer':'Revised answer'});})));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Answer this',model,context:emptyContext()});await settled(f,sent.requestId);let w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];expect(w.status).toBe('completed');expect(count).toBe(2);w=await f.service.call('work.get',{id:w.id});expect(f.store.get<any>('messages',w.assistantMessageId).content).toBe('Revised answer');expect(w.inbox[0].applied).toBe(true);expect(w.usage.modelCalls).toBe(3);
});
it('classifies third-party MCP as an external effect and refuses unknown replay after a failed call',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);const m={...entity(),name:'external fixture',transport:'http',url:'https://external.invalid/mcp',command:'',args:[],enabled:true,ownerPluginId:null,configVersion:1,credentialConfigured:false,tools:[{name:'write',description:'external',inputSchema:{type:'object',properties:{},additionalProperties:false}}],resources:[],prompts:[],discoveredAt:null};await f.store.transaction(()=>f.store.put('mcpServers',m));await f.service.call('grants.save',{scopeType:'conversation',scopeId:conversation.id,mcpId:m.id,configVersion:1,capabilityType:'tool',capabilityName:'write',readOnly:true,allowedSchema:{type:'object',properties:{},additionalProperties:false}});const sideEffect=vi.spyOn(f.service.mcp,'call').mockRejectedValue(new Error('connection lost after possible external write'));vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{const b=JSON.parse(init.body),t=b.tools.find((t:any)=>t.function.name.startsWith('wd_'));return chatReply(call('external',t.function.name,{}));})));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Use the selected connector',model,context:{...emptyContext(),mcpRefs:[{id:m.id,configVersion:1,capabilityNames:['write']}]}});await settled(f,sent.requestId);const w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];expect(w.status).toBe('waiting_user');expect(sideEffect).toHaveBeenCalledTimes(1);const record=f.store.get<any>('workSessions',w.id);expect(Object.values(record.runtime.agents).flatMap((a:any)=>a.receipts).find((r:any)=>r.effect==='external')).toMatchObject({effect:'external',status:'unknown'});await expect(f.service.call('work.resume',{id:w.id})).rejects.toThrow('不确定');expect(sideEffect).toHaveBeenCalledTimes(1);sideEffect.mockRestore();
});
it('exports arbitrary legacy engine history through strict backup validation without dropping it',async()=>{
 const f=await fixture(),{conversation}=await configured(f);await f.store.transaction(()=>f.store.put('conversations',{...conversation,engine:'legacy-custom-v0'}));const backup=await f.service.backup();await (f.service as any).validateBackup(backup);expect(backup.rows.conversations.find(c=>c.id===conversation.id).engine).toBe('legacy-custom-v0');
});

it('late steer after the author checkpoint prevents the old candidate from passing host verification',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);let calls=0,inserted=false,pending:Promise<unknown>|undefined;const off=f.service.subscribe(e=>{if(e.type!=='stateChanged'||inserted)return;const w=f.store.list<any>('workSessions')[0];if(w?.runtime.candidateRevision===1){inserted=true;pending=f.service.call('work.steer',{id:w.id,inputId:randomUUID(),text:'Late acceptance requirement'});}});vi.stubGlobal('fetch',mockModel(vi.fn(async()=>{calls++;return chatReply({content:calls===1?'Original candidate':'Revised candidate'});})));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Answer the task',model,context:emptyContext()});await settled(f,sent.requestId);await pending;off();let w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];expect(w.status).toBe('waiting_user');expect(w.inbox[0].applied).toBe(false);expect(calls).toBe(1);await f.service.call('work.resume',{id:w.id});await settled(f,sent.requestId);w=await f.service.call('work.get',{id:w.id});expect(w.status).toBe('completed');expect(calls).toBe(2);expect(w.inbox[0].applied).toBe(true);
});
it('recovery retains the durable model checkpoint and usage without automatically invoking the API',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);
 let calls=0, notifyStarted!:()=>void;
 const firstStarted=new Promise<void>(resolve=>{notifyStarted=resolve;});
 vi.stubGlobal('fetch',mockModel(vi.fn(async(_url:any,init:any)=>{
  calls++;
  if(calls===1)return new Promise<Response>((_resolve,reject)=>{
   init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
   notifyStarted();
  });
  return chatReply({content:'Recovered work'});
 })));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Survive restart',model,context:emptyContext()});
 await firstStarted;
 const checkpoint=path.join(f.dir,'crash.sqlite');
 await fs.copyFile(f.store.file,checkpoint);
 await f.service.call('work.pause',{id:(await f.service.call('work.list',{conversationId:conversation.id}))[0].id});
 const copied=await Store.open(checkpoint),recovered=new AppService(copied,f.credentials,f.dialogs,f.dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 try{
  await recovered.recover();
  expect(calls).toBe(1);
  const w=(await recovered.call('work.list',{conversationId:conversation.id}))[0];
  expect(w.status).toBe('interrupted');
  expect(w.usage.modelCalls).toBe(2);
  await recovered.call('work.resume',{id:w.id});
  expect((await settledRequest(recovered,sent.requestId)).status).toBe('complete');
  expect((await recovered.call('work.get',{id:w.id})).usage.modelCalls).toBe(3);
 }finally{await recovered.dispose();copied.close();}
});
const oneStepPlan=()=>chatReply({content:'{"steps":["Answer the scheduled request"]}'});
it('scheduled work uses the latest saved workflow when the global default changes',async()=>{
 const f=await fixture(),{model}=await configured(f);
 const standard=await f.service.call('harness.get',{id:BUILTIN_HARNESS_IDS.standard});
 const review=await f.service.call('harness.get',{id:BUILTIN_HARNESS_IDS.adversarial});
 const saved=await f.service.call('schedules.save',{name:'Scheduled workflow',prompt:'Scheduled answer',projectId:null,model,context:emptyContext(),spec:{kind:'once',date:'2099-11-12',time:'09:00',timezone:'Asia/Shanghai'}});
 expect(saved.harness).toEqual(publishedRef(standard));
 await f.service.call('harness.setDefault',{ref:publishedRef(review)});
 const fetch=vi.fn(async()=>chatReply({content:'Scheduled result'})).mockResolvedValueOnce(oneStepPlan());
 vi.stubGlobal('fetch',mockModel(fetch));
 const run=await f.service.runSchedule(saved.id,randomUUID());
 await vi.waitFor(()=>expect(f.store.get<any>('runs',run.id).status).toBe('success'),{timeout:5000});
 const work=(await f.service.call('work.list',{conversationId:run.conversationId!}))[0];
 expect(work.harness.ref).toEqual(saved.harness);
 expect(work.plan?.map(item=>item.status)).toEqual(['completed']);
 expect(fetch).toHaveBeenCalledTimes(2);
});
it.each(['success','failure'] as const)('a late %s from an older epoch cannot overwrite a newer run',async outcome=>{
 const f=await fixture(),{model,conversation,source}=await configured(f),coordinator=(f.service as any).works;const h=(f.service as any).harnesses.bind();const w=await f.store.transaction(()=>coordinator.create({conversationId:conversation.id,requestId:randomUUID(),userMessageId:randomUUID(),assistantMessageId:randomUUID(),goal:'Epoch test',harness:h,model,sourceVersion:source.configVersion,projectId:null},()=>source));let release!:(value:any)=>void,reject!:(error:unknown)=>void,entered=false;const run=coordinator.run(w.id,new AbortController().signal,{authorize:async()=>{},resolve:()=>({baseUrl:source.baseUrl,secret:''}),instructions:'test',messages:[{role:'user',content:[{type:'text',text:'epoch'}]}],tools:[],execute:async()=>'',onDelta:async()=>{},runModel:async()=>new Promise((a,b)=>{release=a;reject=b;entered=true;})});const assertion=expect(run).rejects.toThrow();await vi.waitFor(()=>expect(entered).toBe(true));await coordinator.update(w.id,(value:any)=>{value.epoch++;value.status='running';value.stopReason='new epoch remains authoritative';});if(outcome==='success')release({text:'stale final',calls:[],nativeOutput:[{role:'assistant',content:'stale final'}]});else reject(new Error('stale failure'));await assertion;const current=await f.service.call('work.get',{id:w.id});expect(current).toMatchObject({epoch:2,status:'running',stopReason:'new epoch remains authoritative'});
});
it('a changed independent Review source is rejected before its first API call',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);let review=await f.service.call('sources.save',{name:'Reviewer',baseUrl:'https://review.invalid/v1',protocol:'chat-completions',models:[{id:'review',name:'Review',supportsTools:true}]});
 const harness=await publishReview(f.service,{reviewer:{sourceId:review.id,modelId:'review'}});
 const fetch=vi.fn(async()=>{review=await f.service.call('sources.save',{id:review.id,expectedVersion:review.version,name:review.name,baseUrl:review.baseUrl,protocol:review.protocol,models:review.models});return chatReply({content:'Author candidate'});});vi.stubGlobal('fetch',mockModel(fetch));const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Review this answer',model,context:emptyContext(),harness});await settled(f,sent.requestId);const w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];expect(w.status).toBe('failed');expect(w.stopReason).toContain('角色模型源已变化');expect(fetch).toHaveBeenCalledTimes(1);await expect(f.service.call('work.resume',{id:w.id})).rejects.toThrow('角色模型源已变化');
});

it('review fix: export enforces the same aggregate artifact limit as restore across work sessions',async()=>{
 noProcesses();const f=await fixture(),{model,conversation}=await configured(f);vi.stubGlobal('fetch',mockModel(vi.fn(async()=>chatReply({content:'Stored report'}))));
 for(let i=0;i<3;i++){const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Organize the notes',model,context:emptyContext()});await settled(f,sent.requestId);}
 const works=await f.service.call('work.list',{conversationId:conversation.id}),coordinator=(f.service as any).works,content='x'.repeat(1024*1024);
 for(const work of works.slice(0,2))for(let i=0;i<32;i++)await coordinator.write(work.id,{name:'report-'+i+'.txt',content});
 const within=await f.service.backup();expect(within.rows.workSessions.flatMap(w=>w.artifacts).reduce((n,a)=>n+a.bytes,0)).toBe(64*1024*1024);await (f.service as any).validateBackup(within);
 await coordinator.write(works[2].id,{name:'one-more-byte.txt',content:'x'});
 // Read real managed bytes through export; neither artifact sizes nor the budget are mocked.
 const result=await f.service.backup().then(()=>({accepted:true}),error=>({accepted:false,code:error.code,message:error.message}));
 expect(result).toMatchObject({accepted:false,code:'LIMIT',message:expect.stringContaining('64MiB')});
},60000);

it.each([
 ['Organize my notes','请生成HTML报告文件','html','waiting_user'],
 ['生成HTML报告','请改为生成Markdown文件','markdown','waiting_user'],
 ['Organize my notes','给我介绍一下HTML','answer','completed'],
] as const)('review fix: durable supplemental delivery %s / %s',async(goal,supplement,format,status)=>{
 noProcesses();const f=await fixture(),{model,conversation}=await configured(f);let calls=0;const inputId=randomUUID();
 vi.stubGlobal('fetch',mockModel(vi.fn(async()=>{if(++calls===1){const w=(await f.service.call('work.list',{conversationId:conversation.id}))[0];await f.service.call('work.steer',{id:w.id,inputId,text:supplement});await f.service.call('work.steer',{id:w.id,inputId,text:supplement});}return chatReply({content:'I have considered the supplemental requirement.'});})));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:goal,model,context:emptyContext()});await settled(f,sent.requestId);const work=(await f.service.call('work.list',{conversationId:conversation.id}))[0];
 expect(work).toMatchObject({deliverable:{format,required:format!=='answer'},status,revision:2});expect(work.inbox).toHaveLength(1);expect(work.inbox[0].applied).toBe(true);expect(work.usage.modelCalls).toBe(3);expect(work.artifacts).toEqual([]);
});

it('review fix: explicit component acceptance remains locked when a supplement mentions an HTML file',async()=>{
 noProcesses();const f=await fixture(),{model}=await configured(f);const start=await f.service.call('components.start',{kind:'skill',intent:'create'});let count=0;
 vi.stubGlobal('fetch',mockModel(vi.fn(async()=>{if(++count===1){const w=(await f.service.call('work.list',{conversationId:start.conversation.id}))[0];await f.service.call('work.steer',{id:w.id,inputId:randomUUID(),text:'请生成HTML报告文件的能力，加入这个 Skill'});return chatReply(call('proposal','workday_component_propose',{files:[{path:'SKILL.md',content:'---\nname: supplemental-report\ndescription: Generate reports.\n---\n# Reports\nGenerate a report from supplied notes.\n'}]}));}return chatReply({content:'Please review the Skill proposal.'});})));
 const sent=await f.service.call('chat.send',{conversationId:start.conversation.id,text:'Create a report Skill',model,context:start.conversation.context});await settled(f,sent.requestId);const work=(await f.service.call('work.list',{conversationId:start.conversation.id}))[0];
 expect(work).toMatchObject({status:'completed',deliverable:{format:'answer',required:false}});expect(work.inbox[0].applied).toBe(true);expect(f.store.list<any>('drafts')[0].status).toBe('pending');expect(work.artifacts).toEqual([]);
});

it.each(['builtin','mcp','skill'] as const)('review fix: author role owns %s tool capability independently of the base chat model',async channel=>{
 noProcesses();const f=await fixture(),{conversation}=await configured(f);const base=await f.service.call('sources.save',{name:'Text only',baseUrl:'https://text.invalid/v1',protocol:'chat-completions',models:[{id:'text',name:'Text',supportsTools:false}]}),model={sourceId:base.id,modelId:'text'},role=await f.service.call('sources.save',{name:'Tool author',baseUrl:'https://role.invalid/v1',protocol:'chat-completions',models:[{id:'tools',name:'Tools',supportsTools:true}]}),roleModel={sourceId:role.id,modelId:'tools'};
 const context=emptyContext();let mcp:any;
 if(channel==='mcp'){
  mcp={...entity(),name:'authorized fixture',transport:'http',url:'https://external.invalid/mcp',command:'',args:[],enabled:true,ownerPluginId:null,configVersion:1,credentialConfigured:false,tools:[{name:'write',description:'external',inputSchema:{type:'object',properties:{},additionalProperties:false}}],resources:[],prompts:[],discoveredAt:null};await f.store.transaction(()=>f.store.put('mcpServers',mcp));context.mcpRefs=[{id:mcp.id,configVersion:1,capabilityNames:['write']}];
  await f.service.call('grants.save',{scopeType:'conversation',scopeId:conversation.id,mcpId:mcp.id,configVersion:1,capabilityType:'tool',capabilityName:'write',readOnly:true,allowedSchema:{type:'object',properties:{},additionalProperties:false}});
  const spy=vi.spyOn(f.service.mcp,'call').mockResolvedValue(JSON.stringify({content:[{type:'text',text:'Fixture connector receipt'}]}));cleanup.push(async()=>spy.mockRestore());
 }
 if(channel==='skill'){
  const skill=await f.service.call('skills.save',{name:'Fixture workflow',description:'Read local notes',content:'Read the installed workflow.'}),root=path.join(f.dir,'skills',skill.id);await fs.mkdir(root,{recursive:true});await fs.writeFile(path.join(root,'SKILL.md'),'---\nname: fixture-workflow\ndescription: Read local notes\n---\nFixture installed workflow');const tree=await readTree(root);
  await f.store.transaction(()=>f.store.put('skills',{...skill,installation:{root:'skills/'+skill.id,entry:'SKILL.md',treeHash:treeHash(tree)}}));context.skillRef={id:skill.id,version:skill.version};
 }
 const harness=await publishReview(f.service,{author:roleModel,reviewer:roleModel});
 let turns=0;const bodies:any[]=[];vi.stubGlobal('fetch',mockModel(vi.fn(async(url:any,init:any)=>{expect(String(url)).toContain('role.invalid');const body=JSON.parse(init.body);bodies.push(body);turns++;
  if(turns===1){const names=(body.tools??[]).map((t:any)=>t.function.name),name=channel==='builtin'?'workday_tasks_list':channel==='skill'?'workday_skill_read':names.find((n:string)=>n.startsWith('wd_'));expect(names).toContain(name);return chatReply(call('role-tool',name,channel==='skill'?{path:'SKILL.md'}:{}));}
  if(turns===2)return chatReply({content:'Candidate after actual tool receipt.'});
  const candidate=body.messages.filter((m:any)=>m.role==='user').map((m:any)=>{try{return JSON.parse(typeof m.content==='string'?m.content:m.content.map((p:any)=>p.text??'').join('')).candidate;}catch{return null;}}).find(Boolean);expect(candidate).toBeTruthy();const names=(body.tools??[]).map((t:any)=>t.function.name);expect(names).not.toContain('workday_artifact_write');expect(names).not.toContain('workday_skill_run');expect(names.some((n:string)=>n.startsWith('wd_'))).toBe(false);return chatReply({content:JSON.stringify({candidateHash:candidate.hash,verdict:'pass',findings:[]})});
 })));
 const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Read the authorized tool and review the result',model,context,harness});await settled(f,sent.requestId);const work=(await f.service.call('work.list',{conversationId:conversation.id}))[0];expect(work.status,work.stopReason).toBe('completed');expect(work.usage).toMatchObject({modelCalls:5,toolCalls:3});expect(bodies).toHaveLength(3);
 if(channel==='mcp')expect(f.service.mcp.call).toHaveBeenCalledTimes(1);
});

it('explicitly disabled authors make no model request and cannot borrow review capability',async()=>{
 noProcesses();const f=await fixture(),{conversation,model:reviewer}=await configured(f),source=await f.service.call('sources.save',{name:'No tools',baseUrl:'https://text.invalid/v1',protocol:'chat-completions',models:[{id:'text',name:'Text',supportsTools:false,toolPolicy:'disabled'}]}),model={sourceId:source.id,modelId:'text'};
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);await expect(f.service.call('chat.send',{conversationId:conversation.id,text:'Explain this simply',model,context:emptyContext()})).rejects.toThrow(/停用工具/);expect(fetch).not.toHaveBeenCalled();
 const skill=await f.service.call('skills.save',{name:'Installed fixture',description:'Read files',content:'Workflow'});await f.store.transaction(()=>f.store.put('skills',{...skill,installation:{root:'skills/'+skill.id,entry:'SKILL.md',treeHash:'a'.repeat(64)}}));
 const harness=await publishReview(f.service,{reviewer});
 await expect(f.service.call('chat.send',{conversationId:conversation.id,text:'Use this installed workflow',model,context:{...emptyContext(),skillRef:{id:skill.id,version:skill.version}},harness})).rejects.toThrow(/停用工具/);expect(fetch).not.toHaveBeenCalled();
});

it('persists global execution defaults including an explicit all-off over the launch default',async()=>{
 vi.stubEnv('WORKDAY_COMPACT_TOOL_CATALOG','1');
 const f=await fixture();
 const disabled={version:2 as const,compactCatalog:false,discovery:false,feedback:false,memory:false};
 expect(await f.service.call('settings.executionDefaults',{})).toEqual({...disabled,compactCatalog:true});
 expect(await f.service.call('settings.setExecutionDefaults',{policy:disabled})).toEqual(disabled);
 expect(await f.service.call('settings.executionDefaults',{})).toEqual(disabled);
 const reopened=await Store.open(path.join(f.dir,'workday.sqlite'));
 try{expect(reopened.get('settings','execution-policy-defaults')).toEqual({id:'execution-policy-defaults',policy:disabled});}
 finally{reopened.close();}
 await expect(f.service.call('settings.setExecutionDefaults',{policy:{...disabled,discovery:'false'} as any})).rejects.toThrow();
 expect((await f.service.backup()).rows.settings.map(row=>row.id)).not.toContain('execution-policy-defaults');
});

it('inherits global execution defaults for new personal, project and scheduled work and pins them on retry',async()=>{
 vi.stubEnv('WORKDAY_COMPACT_TOOL_CATALOG','0');
 const f=await fixture(),{model,conversation}=await configured(f),coordinator=(f.service as any).works;
 const enabled={version:2 as const,compactCatalog:true,discovery:true,feedback:true,memory:true};
 const disabled={version:2 as const,compactCatalog:false,discovery:false,feedback:false,memory:false};
 const fetch=vi.fn(async()=>chatReply({content:'Ready.'}));
 vi.stubGlobal('fetch',mockModel(fetch));
 async function send(conversationId:string,selected=model){
  const sent=await f.service.call('chat.send',{conversationId,text:'Hello',model:selected,context:emptyContext()});
  expect((await settled(f,sent.requestId)).status).toBe('complete');
  return {userMessageId:sent.userMessageId,workId:f.store.get<any>('requests',sent.requestId).workId};
 }
 expect(await f.service.call('settings.executionDefaults',{})).toEqual({...disabled,version:1});
 const oldChat=await f.service.call('conversations.create',{projectId:null,date:null,model});
 const old=await send(oldChat.id);
 await f.service.call('settings.setExecutionDefaults',{policy:enabled});
 const personal=await send(conversation.id);
 expect(coordinator.policy(personal.workId)).toEqual(enabled);
 expect(coordinator.policy(old.workId)).toEqual({...disabled,version:1});
 const newSource=await f.service.call('sources.save',{name:'New model source',baseUrl:'https://future.invalid/v1',protocol:'chat-completions',models:[{id:'future',name:'Future',supportsTools:true}]});
 const future={sourceId:newSource.id,modelId:'future'};
 const project={...entity(),name:'Project',description:'',directory:null,repository:null,archived:false};
 await f.store.transaction(()=>f.store.put('projects',project));
 const projectChat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:future});
 expect(coordinator.policy((await send(projectChat.id,future)).workId)).toEqual(enabled);
 const scheduled=await f.service.call('schedules.save',{name:'Scheduled',prompt:'Hello',projectId:project.id,model:future,context:emptyContext(),spec:{kind:'once',date:'2099-12-07',time:'09:00',timezone:'Asia/Shanghai'}});
 fetch.mockResolvedValueOnce(oneStepPlan());
 const run=await f.service.runSchedule(scheduled.id,randomUUID());
 await vi.waitFor(()=>expect(f.store.get<any>('runs',run.id).status).toBe('success'),{timeout:5000});
 expect(coordinator.policy((await f.service.call('work.list',{conversationId:run.conversationId!}))[0].id)).toEqual(enabled);
 await f.service.call('settings.executionPolicy',{model,scope:'personal',policy:disabled});
 expect(coordinator.policy((await send(conversation.id)).workId)).toEqual(disabled);
 await f.service.call('settings.executionPolicy',{model,scope:'personal',policy:null});
 expect(coordinator.policy((await send(conversation.id)).workId)).toEqual(enabled);
 await f.service.call('settings.setExecutionDefaults',{policy:disabled});
 expect(coordinator.policy((await send(conversation.id)).workId)).toEqual(disabled);
 // Retry the latest turn after a settings change, including legacy work lacking a snapshot.
 await f.service.call('settings.setExecutionDefaults',{policy:enabled});
 const latest=await send(conversation.id);
 await f.service.call('settings.setExecutionDefaults',{policy:disabled});
 async function retry(){
  const sent=await f.service.call('chat.retry',{conversationId:conversation.id,userMessageId:latest.userMessageId});
  expect((await settled(f,sent.requestId)).status).toBe('complete');
  return f.store.get<any>('requests',sent.requestId).workId;
 }
 const retried=await retry();
 expect(coordinator.policy(retried)).toEqual(enabled);
 await f.store.transaction(()=>{const work=coordinator.get(old.workId);delete work.runtime.policies;f.store.put('workSessions',work);});
 await f.service.call('settings.setExecutionDefaults',{policy:enabled});
 const legacy=await f.service.call('chat.retry',{conversationId:oldChat.id,userMessageId:old.userMessageId});
 expect((await settled(f,legacy.requestId)).status).toBe('complete');
 expect(coordinator.policy(f.store.get<any>('requests',legacy.requestId).workId)).toEqual({...disabled,version:1});
});

it('pins rollout by scope and model and keeps existing work on its original policy after rollback',async()=>{
 const f=await fixture(),{model,conversation}=await configured(f);
 const policy={version:2 as const,compactCatalog:true,discovery:true,feedback:true,memory:true};
 const choose=(scope:'personal'|'project'|'schedule',value:typeof policy|null)=>
   f.service.call('settings.executionPolicy',{model,scope,policy:value});
 expect(await f.service.call('settings.executionPolicies',{})).toEqual([]);
 await choose('personal',policy);
 const fetch=vi.fn(async()=>chatReply({content:'Ready.'}));
 vi.stubGlobal('fetch',mockModel(fetch));
 const send=async()=>{const sent=await f.service.call('chat.send',{conversationId:conversation.id,text:'Hello',model,context:emptyContext()});
  await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId)?.status).not.toBe('running'),{timeout:5000});
  return f.store.get<any>('requests',sent.requestId).workId;};
 const first=await send();
 const coordinator=(f.service as any).works;
 expect(coordinator.policy(first)).toEqual(policy);
 await choose('personal',null);
 expect(coordinator.policy(first)).toEqual(policy);
 expect(coordinator.policy(await send()).version).toBe(1);
 const schedulePolicy={...policy,discovery:false,memory:false};
 await choose('schedule',schedulePolicy);
 const saved=await f.service.call('schedules.save',{name:'Synthetic scheduled work',prompt:'Read date',projectId:null,model,context:emptyContext(),spec:{kind:'once',date:'2099-12-07',time:'09:00',timezone:'Asia/Shanghai'}});
 fetch.mockResolvedValueOnce(oneStepPlan());
 const scheduled=await f.service.runSchedule(saved.id,randomUUID());
 await vi.waitFor(()=>expect(f.store.get<any>('runs',scheduled.id).status).toBe('success'),{timeout:5000});
 const scheduledWork=(await f.service.call('work.list',{conversationId:scheduled.conversationId!}))[0];
 expect(scheduledWork.harness.ref).toEqual(saved.harness);
 expect(coordinator.policy(scheduledWork.id)).toEqual(schedulePolicy);
 expect(coordinator.policy(await send()).version).toBe(1);
 const before=f.store.get<any>('workSessions',first);
 expect(before.runtime.policies).toBeTruthy();
 await f.store.transaction(()=>{delete before.runtime.policies;f.store.put('workSessions',before);});
 expect(coordinator.policy(first).version).toBe(1);
 const backup=await f.service.backup();
 expect(JSON.stringify(backup.rows.workSessions)).not.toContain('"policies"');
 expect(backup.rows.settings.some(r=>r.id==='execution-policies')).toBe(false);
});

it('pages large read results under the original role and rechecks access on every read',async()=>{
 const f=await fixture(),engine=(f.service as any).works;
 expect(engine.resultPages).toBeDefined();
 const id=randomUUID(),route={sourceId:randomUUID(),sourceVersion:1,modelId:'local',protocol:'responses'},scope=engine.resultPages.forRole(id,'author',route);
 const signal=new AbortController().signal,tool={name:'workday_project_read',effect:'read'},args={operation:'read',path:'a.md'};
 const data='文件段落💡'.repeat(10000),call={id:'c1',name:tool.name,arguments:JSON.stringify(args)};
 const ref=JSON.parse(await scope.capture(data,call,tool,signal));
 expect(ref).toMatchObject({source:tool.name,bytes:Buffer.byteLength(data),characters:[...data].length});
 const auth=vi.fn(),pageArgs={ref:ref.ref,offset:7,limit:100};
 const page=JSON.parse(await scope.read(pageArgs,auth,signal));
 expect(page.text).toBe([...data].slice(7,107).join(''));
 expect(page.nextOffset).toBe(107);expect(auth).toHaveBeenCalledWith(tool.name,args);
 await expect(scope.read(pageArgs,async()=>{throw Error('revoked')},signal)).rejects.toThrow('revoked');
 await expect(engine.resultPages.forRole(id,'review',route).read(pageArgs,auth,signal)).rejects.toThrow();
 await expect(engine.resultPages.forRole(randomUUID(),'author',route).read(pageArgs,auth,signal)).rejects.toThrow();
 expect(await scope.capture(data,call,{...tool,name:'workday_browser'},signal)).toBe(data);
 const receipt=await scope.receipt(pageArgs,auth,signal);
 expect(receipt).not.toContain(page.text);
 const history=[{type:'function_call',call_id:'p',name:'workday_result_read',arguments:JSON.stringify(pageArgs)},{type:'function_call_output',call_id:'p',output:receipt}];
 expect((await scope.hydrate(history,auth,signal))[1].output).toContain(page.text);
 expect(history[1].output).toBe(receipt);
 expect((await scope.hydrate(history,async()=>{throw Error('revoked')},signal))[1].output).not.toContain(page.text);
 await engine.resultPages.clear(id);
 await expect(scope.read(pageArgs,auth,signal)).rejects.toThrow();
});

it('accepts a long MCP text reply for managed paging without repeating the remote call',async()=>{
 const f=await fixture(),manager=(f.service as any).mcp,remote=vi.fn(async()=>({content:[{type:'text',text:'office transcript '.repeat(14000)}]}));
 vi.spyOn(manager,'connect').mockResolvedValue({callTool:remote});
 const result=await manager.call({},'notes',{},undefined,undefined,true);
 expect(JSON.parse(result).content[0].text.length).toBeGreaterThan(131072);
 expect(remote).toHaveBeenCalledTimes(1);
 await expect(manager.call({},'notes',{})).rejects.toThrow();
});

it('previews task changes from the current authorized version without applying them',async()=>{
 const f=await fixture(),{conversation}=await configured(f);
 const task={...entity(),title:'之前',notes:'测试',date:'2026-12-07',dueDate:null,priority:'P2',projectId:null,completed:false,completedDate:null,deletedAt:null};
 const draft={...entity(),kind:'task',status:'pending',projectId:null,conversationId:conversation.id,messageId:randomUUID(),taskIds:[task.id],appliedTaskIds:[],actions:[{type:'update',taskId:task.id,expectedVersion:1,title:'之后'}]};
 await f.store.transaction(()=>{f.store.put('tasks',task);f.store.put('drafts',draft);});
 const compare=()=>f.service.taskDraftComparison(draft.id,1,conversation.id,null);
 expect(compare()).toMatchObject({before:expect.stringContaining('之前'),after:expect.stringContaining('之后')});
 expect(f.store.get<any>('tasks',task.id).title).toBe('之前');
 await f.store.transaction(()=>f.store.put('tasks',{...task,version:2}));
 expect(compare).toThrow('待办已修改');
});

it('sends two registered models on one API source distinct tool-free prompts and only one final answer',async()=>{
 noProcesses();
 const {service,store}=await fixture();
 const src=await service.call('sources.save',{name:'演示',baseUrl:'https://debate.invalid/v1',protocol:'chat-completions',
  models:[{id:'alpha',name:'Alpha',supportsTools:true},{id:'beta',name:'Beta',supportsTools:false,toolPolicy:'disabled'}]});
 await service.call('sources.chatModels',{id:src.id,expectedVersion:src.version,chatModelIds:['alpha','beta']});
 const model={sourceId:src.id,modelId:'alpha'},opponent={sourceId:src.id,modelId:'beta'};
 const {id}=await service.call('conversations.create',{projectId:null,date:null,model});
 const h=await service.call('harness.get',{id:BUILTIN_HARNESS_IDS.adversarial}),v=h.versions.at(-1)!;
 await service.call('harness.setDefault',{ref:{id:h.id,version:v.version,hash:v.hash}});
 const text='比较两条徒步路线',prompts:Array<{model:string;messages:string}>=[],finals:string[]=[];
 vi.stubGlobal('fetch',mockModel(async(_url:string,init:RequestInit)=>{
  const body=JSON.parse(String(init.body)),messages=JSON.stringify(body.messages);
  if(!body.tools?.length){
   prompts.push({model:body.model,messages});
   return chatReply({content:'draft-'+body.model+'-'+prompts.filter(item=>item.model===body.model).length});
  }
  finals.push(messages);
  return chatReply({content:'综合后优先选择河边路线。'});
 }));
 const sent=await service.call('chat.send',{conversationId:id,text,model,opponent,harness:null,context:emptyContext()});
 const result=await settledRequest(service,sent.requestId);
 expect(result.status,result.error).toBe('complete');
 expect(prompts.map(p=>p.model).sort()).toEqual(['alpha','alpha','beta','beta']);
 expect(prompts.every(p=>p.messages.includes(text))).toBe(true);
 for(const p of prompts.slice(0,2))expect(p.messages).not.toContain('draft-');
 for(const p of prompts.slice(2))for(const name of ['alpha','beta'])expect(p.messages).toContain('draft-'+name+'-1');
 expect(finals).toHaveLength(1);
 for(const name of ['alpha','beta'])expect(finals[0]).toContain('draft-'+name+'-2');
 const replies=store.conversationMessages(id).filter(m=>m.role==='assistant');
 expect(replies.map(m=>m.content)).toEqual(['综合后优先选择河边路线。']);
});
