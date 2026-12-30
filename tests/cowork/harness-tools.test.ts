import {expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fixture,done,identity} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import {harnessBackupSchema} from '../../src/main/cowork/backup-schemas';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';

const baseGraph=()=>structuredClone(builtinHarnesses()[0].versions[0].graph);
async function idle(){const f=await fixture();const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'hello',model:f.model,context:emptyContext()});await done(f,sent);const request=f.store.get<any>('requests',sent.requestId);await f.store.transaction(()=>{f.store.put('conversations',{...f.store.get<any>('conversations',f.chat.id),activeRequestId:request.id});f.store.put('workSessions',{...f.store.get<any>('workSessions',request.workId),status:'running'});});return {...f,request};}
const tool=(f:Awaited<ReturnType<typeof idle>>,name:string,args:Record<string,unknown>,request=f.request)=>(f.service as any).businessTool(request,name,args,new AbortController().signal);
const save={operation:'save',name:'Managed flow',description:'Fixture flow'};

it('rejects a forced checklist update even when standard execution skipped the planner',async()=>{
 const f=await idle(),h=builtinHarnesses()[0],v=h.versions.at(-1)!;
 const w=f.store.get<any>('workSessions',f.request.workId);
 const harness={ref:{id:h.id,version:v.version,hash:v.hash},graph:v.graph,name:h.name};
 await f.store.transaction(()=>f.store.put('workSessions',{...w,harness}));
 await expect(tool(f,'workday_plan_update',{steps:[]})).rejects.toMatchObject({code:'PERMISSION'});
 expect(f.store.get<any>('workSessions',w.id).plan).toBeUndefined();
});

for(const explicit of [false,true])it(`${explicit?'explicit Cowork':'ordinary chat'} discovers the manager and executes durable CRUD through the actual agent tool loop`,async()=>{
 const f=await fixture(),catalog=await f.service.call('skills.catalog',{}),manager=catalog.skills.find(s=>s.name==='workday-harness');
 expect(manager).toMatchObject({tier:'L2',source:'builtin'});
 const changed=vi.fn();const off=f.service.subscribe(e=>{if(e.type==='stateChanged')changed();});let created:any;
 f.response(async turn=>{
  if(turn.instructions.includes('你是流程规划节点'))return turn.onDelta(JSON.stringify({steps:['更新工作流']}));
  const call=async(name:string,args:Record<string,unknown>)=>JSON.parse(await turn.onTool(randomUUID(),name,args));
  const body=await call('workday_skill_read',{skillId:manager!.id,path:'SKILL.md'});expect(JSON.stringify(body)).toContain('workday_harness_write');
  const list=await call('workday_harness_read',{operation:'list',limit:1});expect(list.items).toHaveLength(1);expect(list.nextCursor).toBe(1);expect(list.items[0]).not.toHaveProperty('graph');
  const source=await call('workday_harness_read',{operation:'get',id:list.items[0].id});expect(source.harness.readOnly).toBe(true);
  created=await call('workday_harness_write',{...save,graph:source.graph});expect(created.applied).toBe(true);expect(created.ref.version).toBe(1);
  const edited=structuredClone(source.graph);edited.nodes[0].label='Updated author';
  const update=await call('workday_harness_write',{...save,id:created.harness.id,expectedVersion:created.harness.version,name:'Updated flow',graph:edited});expect(update.ref.version).toBe(2);
  expect((await call('workday_harness_write',{operation:'set_default',ref:update.ref})).applied).toBe(true);
  const archived=await call('workday_harness_write',{operation:'archive',id:update.harness.id,expectedVersion:update.harness.version,archived:true});expect(archived.harness.archived).toBe(true);expect(archived.recoverable).toBe(true);
  const restored=await call('workday_harness_write',{operation:'archive',id:archived.harness.id,expectedVersion:archived.harness.version,archived:false});expect(restored.harness.archived).toBe(false);
  const read=await call('workday_harness_read',{operation:'get',id:restored.harness.id});expect(read.graph).toEqual(edited);expect(read.versions).toEqual([update.ref]);expect(read.harness.version).toBe(restored.harness.version);
  await turn.onDelta('Harness changes completed from host receipts.');
 });
 const h=builtinHarnesses()[0],sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'管理 Harness',model:f.model,context:emptyContext(),...(explicit?{harness:{id:h.id,version:1,hash:h.versions[0].hash}}:{})});
 await done(f,sent);off();expect(changed).toHaveBeenCalled();
 const saved=f.store.get<any>('harnesses',created.harness.id);expect(saved).toMatchObject({name:'Updated flow',archived:false,draft:null});expect(saved.versions).toHaveLength(1);expect(harnessBackupSchema.safeParse(saved).success).toBe(true);
 const work=f.store.list<any>('workSessions')[0];expect(work.harness.graph).toEqual(h.versions.at(explicit?-1:0)!.graph);
 if(explicit)expect(work.harness.ref).toMatchObject({id:h.id,version:4});
 else expect((await f.service.call('state.get',{})).conversations.find(c=>c.id===f.chat.id)?.harness).toBeUndefined();
 expect((await f.service.call('state.get',{})).defaultHarness!.id).toBe(h.id);
 const calls=f.store.list<any>('messages').flatMap(m=>m.toolCalls??[]);expect(calls.filter(c=>c.name==='workday_harness_write')).toHaveLength(5);expect(calls.every(c=>c.status==='success')).toBe(true);
 expect(f.host.nativeTurns[0].tools.map(t=>t.name)).toEqual(['workday_skill_read']);expect(f.host.nativeTurns.some(turn=>turn.tools.some(t=>t.name==='workday_harness_write'))).toBe(true);
 await (f.service as any).validateBackup(await f.service.backup());
});

it('rolls back invalid graphs, stale versions, readonly edits and failed persistence without changing stored Harnesses',async()=>{
 const f=await idle(),graph=baseGraph(),created=await tool(f,'workday_harness_write',{...save,graph});const before=f.store.list('harnesses');
 await expect(tool(f,'workday_harness_write',{...save,graph:{...graph,nodes:[graph.nodes[1],graph.nodes[0]]}})).rejects.toThrow(/校验|无效|验收|结构/);expect(f.store.list('harnesses')).toEqual(before);
 await expect(tool(f,'workday_harness_write',{...save,id:created.harness.id,expectedVersion:1,graph})).rejects.toThrow(/变化/);expect(f.store.list('harnesses')).toEqual(before);
 const builtin=builtinHarnesses()[0];for(const operation of ['save','archive'])await expect(tool(f,'workday_harness_write',operation==='save'?{...save,id:builtin.id,expectedVersion:1,graph}:{operation,id:builtin.id,expectedVersion:1,archived:true})).rejects.toThrow(/只读/);
 const persist=vi.spyOn(f.store as any,'persist').mockRejectedValueOnce(new Error('fixture persistence failure'));
 await expect(tool(f,'workday_harness_write',{...save,graph})).rejects.toThrow('fixture persistence failure');persist.mockRestore();expect(f.store.list('harnesses')).toEqual(before);
 await f.store.transaction(()=>f.store.put('harnesses',{...before[0] as any,versions:Array.from({length:100},(_,i)=>({hash:created.ref.hash,version:i+1,graph,publishedAt:new Date().toISOString()}))}));
 const replacement=await tool(f,'workday_harness_write',{...save,id:created.harness.id,expectedVersion:created.harness.version,graph});
 expect(replacement.ref.version).toBe(101);
 expect(f.store.get<any>('harnesses',created.harness.id).versions).toHaveLength(1);
});

it('keeps project file reads scoped and rejects forged scope, schedule and component writes',async()=>{
 const f=await idle(),directory=path.join(f.dir,'project'),pack=path.join(directory,'.agents/harnesses/private-flow');await fs.mkdir(pack,{recursive:true});await fs.writeFile(path.join(pack,'HARNESS.md'),'---\nname: private-flow\ndescription: Fixture\n---\n');await fs.writeFile(path.join(pack,'harness.json'),JSON.stringify(baseGraph()));
 const project={...identity(),name:'Scoped',description:'',directory,archived:false};await f.store.transaction(()=>f.store.put('projects',project));const item=(await f.service.call('harness.list',{projectId:project.id})).find(h=>h.source==='project')!;
 await expect(tool(f,'workday_harness_read',{operation:'get',id:item.id})).rejects.toThrow(/不存在/);
 await expect(tool(f,'workday_harness_read',{operation:'list',projectId:project.id})).rejects.toThrow();
 for(const request of [{...f.request,scopeType:'schedule'},{...f.request,component:{kind:'skill'}}]){
  expect((f.service as any).runtimeTools(request).map((t:any)=>t.name)).not.toContain('workday_harness_write');
  await expect(tool(f,'workday_harness_write',{...save,graph:baseGraph()},request)).rejects.toThrow(/交互|权限|对话/);
 }
 expect(f.store.list('harnesses')).toEqual([]);
 await f.store.transaction(()=>{f.store.put('conversations',{...f.store.get<any>('conversations',f.chat.id),projectId:project.id});f.store.put('workSessions',{...f.store.get<any>('workSessions',f.request.workId),projectId:project.id});});
 expect((await tool(f,'workday_harness_read',{operation:'get',id:item.id})).harness.source).toBe('project');
 await expect(tool(f,'workday_harness_write',{...save,id:item.id,expectedVersion:item.version,graph:baseGraph()})).rejects.toThrow(/只读/);
 await expect(tool(f,'workday_harness_read',{operation:'list',limit:101})).rejects.toThrow(/参数无效/);
});

it('keeps the running graph fixed and rejects a mutation whose work epoch changed during refresh',async()=>{
 const f=await idle(),created=await tool(f,'workday_harness_write',{...save,graph:baseGraph()}),registry=(f.service as any).harnesses,bound=registry.bind(created.ref);
 await f.store.transaction(()=>f.store.put('workSessions',{...f.store.get<any>('workSessions',f.request.workId),harness:bound}));
 const graph=baseGraph();graph.nodes[0].label='Updated author';const updated=await tool(f,'workday_harness_write',{...save,id:created.harness.id,expectedVersion:created.harness.version,graph});
 await tool(f,'workday_harness_write',{operation:'archive',id:created.harness.id,expectedVersion:updated.harness.version,archived:true});
 expect(f.store.get<any>('workSessions',f.request.workId).harness).toEqual(bound);expect(()=>registry.bind(created.ref)).toThrow(/归档/);
 const refresh=registry.refresh.bind(registry),before=f.store.list('harnesses');vi.spyOn(registry,'refresh').mockImplementationOnce(async(scope:any)=>{const result=await refresh(scope);await f.store.transaction(()=>{const w=f.store.get<any>('workSessions',f.request.workId);f.store.put('workSessions',{...w,epoch:w.epoch+1});});return result;});
 await expect(tool(f,'workday_harness_write',{...save,graph})).rejects.toThrow(/工作状态已变化/);expect(f.store.list('harnesses')).toEqual(before);
});

it('returns a known conflict as an unapplied receipt and deduplicates a repeated write',async()=>{
 const f=await fixture();let created:any;
 f.response(async turn=>{
  const call=async(args:Record<string,unknown>)=>JSON.parse(await turn.onTool(randomUUID(),'workday_harness_write',args));
  const args={...save,graph:baseGraph()};created=await call(args);expect((await call(args)).harness.id).toBe(created.harness.id);
  const stale=await call({...args,id:created.harness.id,expectedVersion:1});expect(stale).toMatchObject({applied:false,error:{code:'CONFLICT'}});await turn.onDelta('Version changed; nothing overwritten.');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Create flow',model:f.model,context:emptyContext()});await done(f,sent);expect(f.store.list('harnesses')).toHaveLength(1);
 const work=f.store.list<any>('workSessions')[0];expect(Object.values<any>(work.runtime.agents).flatMap(c=>c.receipts).filter(r=>r.name==='workday_harness_write')).toHaveLength(2);
});

it('does not offer a Harness write tool to an independent review, and rejects a forged review call before dispatch',async()=>{
 const f=await fixture(),graph=baseGraph();graph.nodes.splice(1,0,{id:'reviewer',type:'review',label:'Review',instructions:'REVIEW_FIXTURE',model:null});let h=await f.service.call('harness.saveDraft',{name:'Review role',description:'',graph});await f.service.call('harness.validate',{id:h.id});await f.service.call('harness.tryRun',{id:h.id});h=await f.service.call('harness.publish',{id:h.id,expectedVersion:h.version});
 f.response(async turn=>{if(turn.instructions.includes('REVIEW_FIXTURE')){expect((turn as any).native.tools.map((t:any)=>t.name)).not.toContain('workday_harness_write');await turn.onTool(randomUUID(),'workday_harness_write',{...save,graph:baseGraph()});}else await turn.onDelta('Candidate');});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'review',model:f.model,context:emptyContext(),harness:{id:h.id,version:1,hash:h.versions[0].hash}});await done(f,sent,'failed');expect(f.store.list('harnesses')).toHaveLength(1);
});
