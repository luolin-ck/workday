import {afterEach,expect,it,vi} from 'vitest';
import {businessTools} from '../../src/main/cowork/business-tools';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {settledRequest} from '../fixtures/request-completion';
import {emptyContext} from '../../src/shared/types';
import {readTree,treeHash} from '../../src/main/plugin/components';
import {DateTime} from 'luxon';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';
const close:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of close.splice(0).reverse())await fn();vi.unstubAllGlobals();vi.unstubAllEnvs();});
async function fixture(protocol:'responses'|'chat-completions'='chat-completions',policy:'auto'|'disabled'='auto',roots:{builtinSkillRoot?:string;globalSkillRoot?:string|null}={}){
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-skill-session-'))),store=await Store.open(path.join(dir,'test.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>false,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();
 const dialogs={openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}};
 const service=new AppService(store,credentials,dialogs,dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null,...roots});
 await service.call('knowledge.setAutoMemory',{enabled:false});
 close.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const source=await service.call('sources.save',{name:'Fixture',baseUrl:'https://fixture.invalid/v1',protocol,models:[{id:'agent',name:'Agent',supportsTools:false,toolPolicy:policy}]}),model={sourceId:source.id,modelId:'agent'},conversation=await service.call('conversations.create',{projectId:null,date:null,model});
 return {dir,store,service,source,model,conversation};
}
function reply(protocol:string,call?:{name:string;args:unknown},text='Done'){
 const id=randomUUID();return new Response(JSON.stringify(protocol==='responses'?{id,status:'completed',output:call?[{type:'function_call',call_id:id,name:call.name,arguments:JSON.stringify(call.args)}]:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]}:{id,choices:[{finish_reason:call?'tool_calls':'stop',message:call?{role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]}:{role:'assistant',content:text}}]}),{headers:{'content-type':'application/json'}});
}
async function send(f:Awaited<ReturnType<typeof fixture>>,text:string,extra:Record<string,unknown>={}){
 const r=await f.service.call('chat.send',{conversationId:f.conversation.id,text,model:f.model,context:emptyContext(),...extra});
 return settledRequest(f.service,r.requestId);
}
for(const protocol of ['responses','chat-completions'] as const)it(protocol+' loads the real system entry before tools, preserves role history across messages, and records same-source capability',async()=>{
 const f=await fixture(protocol),bodies:any[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{const b=JSON.parse(init.body);bodies.push(b);const defs=(b.tools??[]).map((t:any)=>t.function??t);if(defs.length===1&&defs[0].name==='workday_skill_read'){const schema=defs[0].parameters;return reply(protocol,{name:'workday_skill_read',args:{skillId:schema.properties.skillId.enum[0],path:'SKILL.md'}});}return reply(protocol); }));
 expect((await send(f,'hello')).status).toBe('complete');expect(bodies).toHaveLength(2);expect((bodies[0].tools??[]).map((t:any)=>(t.function??t).name)).toEqual(['workday_skill_read']);expect(JSON.stringify(bodies[0])).not.toContain('Use `cursor`');expect(JSON.stringify(bodies[1])).toContain('workday_tasks_list');
 const entryReceipt = protocol === 'responses' ? bodies[1].input.find((m:any)=>m.type==='function_call_output').output : bodies[1].messages.find((m:any)=>m.role==='tool').content;
 expect(entryReceipt).toContain('`workday_schedule_create`');
 expect((await send(f,'continue')).status).toBe('complete');expect(bodies).toHaveLength(3);expect(JSON.stringify(bodies[2])).toContain('workday-system');expect(JSON.stringify(bodies[2])).toContain('function_call_output' in (bodies[2].input?.[1]??{})?'function_call_output':'workday_skill_read');
 const source=f.store.get<any>('sources',f.source.id);expect(source.configVersion).toBe(f.source.configVersion);expect(source.models[0].toolObservation).toMatchObject({status:'supported',sourceVersion:f.source.configVersion});
 const backup=await f.service.backup();expect(JSON.stringify(backup.rows.settings)).not.toContain('skill-task:');expect(JSON.stringify(backup)).not.toContain('nativeHistory');
});
it('an explicit disabled policy makes no API request',async()=>{const f=await fixture('chat-completions','disabled'),fetch=vi.fn();vi.stubGlobal('fetch',fetch);await expect(f.service.call('chat.send',{conversationId:f.conversation.id,text:'hello',model:f.model,context:emptyContext()})).rejects.toThrow(/工具|停用/);expect(fetch).not.toHaveBeenCalled();});
it('a textual final before entry loading is a host failure, not successful work',async()=>{const f=await fixture();vi.stubGlobal('fetch',vi.fn(async()=>reply('chat-completions')));const result=await send(f,'hello');expect(result.status).toBe('failed');expect(result.error).toMatch(/入口|加载/);});

async function l1(f:Awaited<ReturnType<typeof fixture>>){return f.service.call('skills.save',{name:'hidden-guide',description:'HIDDEN_DESCRIPTION',content:'---\nname: hidden-guide\ndescription: HIDDEN_DESCRIPTION\nmetadata:\n  tier: L1\n  policy-reason: Explicit user workflow\n---\nHIDDEN_BODY'});}
function installingResponder(protocol:string,bodies:any[],next:(body:any)=>Response|Promise<Response>){return vi.fn(async(_url:any,init:any)=>{const b=JSON.parse(init.body);bodies.push(b);const defs=(b.tools??[]).map((t:any)=>t.function??t);if(defs.length===1&&defs[0].parameters.properties.skillId?.enum)return reply(protocol,{name:'workday_skill_read',args:{skillId:defs[0].parameters.properties.skillId.enum[0],path:'SKILL.md'}});return next(b);});}
it('discovers external skills once for a send that only reads the built-in entry',async()=>{
 const globalSkillRoot=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-scan-count-')));
 close.push(()=>fs.rm(globalSkillRoot,{recursive:true,force:true}));
 const f=await fixture('chat-completions','auto',{globalSkillRoot});
 const visits=vi.spyOn(fs,'opendir');
 try{
  vi.stubGlobal('fetch',installingResponder('chat-completions',[],()=>reply('chat-completions')));
  expect((await send(f,'hello')).status).toBe('complete');
  expect(visits.mock.calls.filter(([directory])=>directory===globalSkillRoot)).toHaveLength(1);
 }finally{visits.mockRestore();}
});

it.each(['responses','chat-completions'] as const)('sends tool descriptions only in native declarations in the compact catalog over %s',async protocol=>{
 const captures=[];
 for(const flag of [undefined,'1']){
  vi.stubEnv('WORKDAY_COMPACT_TOOL_CATALOG',flag);
  const f=await fixture(protocol),bodies:any[]=[];
  vi.stubGlobal('fetch',installingResponder(protocol,bodies,()=>reply(protocol)));
  expect((await send(f,'查看今天的待办')).status).toBe('complete');
  expect(bodies).toHaveLength(2);
  captures.push(bodies.map(body=>({
   instructions:protocol==='responses'?body.instructions:body.messages[0].content,
   tools:body.tools.map((t:any)=>t.function??t),
  })));
 }
 const [baseline,compact]=captures;
 for(const [round,input] of compact.entries()){
  expect(input.tools).toEqual(baseline[round].tools);
  for(const tool of input.tools){
   expect(baseline[round].instructions).toContain(tool.description);
   expect(input.instructions).not.toContain(tool.description);
  }
 }
 expect(compact[0].tools.map((t:any)=>t.name)).toEqual(['workday_skill_read']);
 expect(compact[0].instructions).toContain('- workday_skill_read [read]');
 expect(compact[0].instructions).not.toContain('- workday_tasks_list [read]');
 const tasks=businessTools.find(t=>t.name==='workday_tasks_list')!;
 expect(compact[1].tools).toContainEqual(expect.objectContaining({name:tasks.name,description:tasks.description,parameters:tasks.parameters}));
 expect(compact[1].instructions.split('\n')).toContain('- workday_tasks_list [read]');
});

it.each(['responses','chat-completions'] as const)('publishes author text over %s before the SSE response finishes',async protocol=>{
 const f=await fixture(protocol),bodies:any[]=[];
 let stream!:ReadableStreamDefaultController<Uint8Array>;
 const transport=new ReadableStream<Uint8Array>({start(controller){stream=controller;}});
 const push=(data:unknown)=>stream.enqueue(new TextEncoder().encode('data: '+(data==='[DONE]'?data:JSON.stringify(data))+'\n\n'));
 vi.stubGlobal('fetch',installingResponder(protocol,bodies,()=>new Response(transport,{headers:{'content-type':'text/event-stream'}})));
 const visible:{text?:string;offset?:number}[]=[];
 const off=f.service.subscribe(event=>{
  if(event.type==='chatDelta')visible.push({text:event.text,offset:event.textOffset});
 });
 const text=(chunk:string)=>protocol==='responses'?{type:'response.output_text.delta',delta:chunk}:
  {choices:[{index:0,delta:{content:chunk},finish_reason:null}]};
 try{
  const sent=await f.service.call('chat.send',{conversationId:f.conversation.id,text:'分段回复',model:f.model,context:emptyContext()});
  await vi.waitFor(()=>expect(bodies).toHaveLength(2),{timeout:5000});
  expect(bodies[1].stream).toBe(true);
  push(protocol==='responses'?{type:'response.reasoning_summary_text.delta',delta:'private'}:
   {choices:[{index:0,delta:{reasoning_content:'private'},finish_reason:null}]});
  push(text('第一段'));
  await vi.waitFor(()=>expect(visible).toEqual([{text:'第一段',offset:0}]));
  expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('running');
  expect((await f.service.call('conversations.history',{id:f.conversation.id})).find(m=>m.role==='assistant')?.content).toBe('第一段');
  push(text('第二段'));
  if(protocol==='responses')push({type:'response.completed',response:{id:'fixture_finished',status:'completed',
   output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'第一段第二段'}]}]}});
  else{push({choices:[{index:0,delta:{},finish_reason:'stop'}]});push('[DONE]');}
  stream.close();
  await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId)?.status).toBe('complete'),{timeout:5000});
  expect(visible).toEqual([{text:'第一段',offset:0},{text:'第二段',offset:3}]);
 }finally{off();}
});
it('L1 requires a real invocation; retained selection, quoted code and attachments cannot grant it',async()=>{
 const f=await fixture(),skill=await l1(f),bodies:any[]=[];let stage=0;vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,()=>stage++===0?reply('chat-completions',{name:'workday_skill_read',args:{skillId:skill.id,path:'SKILL.md'}}):reply('chat-completions')));
 const context={...emptyContext(),skillRef:{id:skill.id,version:skill.version}};
 expect((await send(f,'> $hidden-guide\n```\n$hidden-guide\n```\n"$hidden-guide"',{context})).status).toBe('failed');
 expect(JSON.stringify(bodies)).not.toContain('HIDDEN_BODY');expect(JSON.stringify(bodies)).not.toContain('HIDDEN_DESCRIPTION');expect(f.store.list<any>('requests').at(-1).error).toContain('L1 Skill');
 stage=0;bodies.length=0;expect((await send(f,'use it',{context,invokedSkill:{id:skill.id,version:skill.version}})).status).toBe('complete');expect(JSON.stringify(bodies)).toContain('HIDDEN_BODY');expect(bodies[0].messages[0].content).not.toContain('HIDDEN_DESCRIPTION');
 const task=f.store.get<any>('settings','skill-task:'+f.conversation.id);expect(task.grants).toHaveLength(1);const id=task.taskId;
 stage=0;bodies.length=0;expect((await send(f,'continue',{context})).status).toBe('complete');expect(JSON.stringify(bodies[0])).not.toContain('Explicit invocation from this user message');expect(f.store.get<any>('settings',task.id).taskId).toBe(id);
 const backup=await f.service.backup();expect(backup.rows.settings.some((r:any)=>r.id===task.id)).toBe(false);await (f.service as any).validateBackup(backup);
 const project={id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'New identity',description:'',directory:null,archived:false};await f.store.transaction(()=>f.store.put('projects',project));const current=f.store.get<any>('conversations',f.conversation.id);await f.service.call('conversations.move',{id:current.id,expectedVersion:current.version,projectId:project.id});
 stage=0;bodies.length=0;expect((await send(f,'continue',{context})).status).toBe('failed');const moved=f.store.get<any>('settings',task.id);expect(moved.taskId).not.toBe(id);expect(moved.grants).toEqual([]);expect(JSON.stringify(bodies)).not.toContain('HIDDEN_BODY');
});
it('a source/model change gets an isolated entry load rather than inheriting native role history',async()=>{const f=await fixture(),bodies:any[]=[];vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,()=>reply('chat-completions')));expect((await send(f,'hello')).status).toBe('complete');const source=await f.service.call('sources.save',{name:'Second',baseUrl:'https://second.invalid/v1',protocol:'chat-completions',models:[{id:'agent',name:'Agent',supportsTools:false}]});bodies.length=0;expect((await send(f,'continue',{model:{sourceId:source.id,modelId:'agent'}})).status).toBe('complete');expect(bodies).toHaveLength(2);expect(bodies[0].tools.map((t:any)=>t.function.name)).toEqual(['workday_skill_read']);expect(bodies[0].messages.filter((m:any)=>m.role==='tool')).toEqual([]);});
it('revoking a loaded Skill between model turns stops pending business calls',async()=>{const f=await fixture(),skill=await l1(f),bodies:any[]=[];let stage=0;vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,async()=>{if(stage++===0)return reply('chat-completions',{name:'workday_skill_read',args:{skillId:skill.id,path:'SKILL.md'}});await f.service.call('skills.toggle',{id:skill.id,expectedVersion:skill.version,enabled:false});return reply('chat-completions',{name:'workday_tasks_list',args:{}});}));expect((await send(f,'$hidden-guide do this')).status).toBe('failed');expect(f.store.list<any>('messages').flatMap(m=>m.toolCalls??[]).some(c=>c.name==='workday_tasks_list')).toBe(false);});
it('network failure leaves legacy capability unknown rather than unsupported',async()=>{const f=await fixture();vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('offline');}));expect((await send(f,'hello')).status).toBe('failed');expect(f.store.get<any>('sources',f.source.id).models[0]).not.toHaveProperty('toolObservation');});
for(const protocol of ['responses','chat-completions'] as const)it(protocol+' sends actual schemas and time/task receipts, preserving personal scope and empty results',async()=>{
 const f=await fixture(protocol),bodies:any[]=[],today=DateTime.local().toISODate()!;const projectId=randomUUID(),taskId=randomUUID();
 await f.store.transaction(()=>{f.store.put('projects',{id:projectId,version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:'Fixture project',description:'',directory:null,archived:false});for(const [completed,deletedAt,title] of [[false,null,'today'],[true,null,'finished'],[false,new Date().toISOString(),'deleted']] as const)f.store.put('tasks',{id:completed||deletedAt?randomUUID():taskId,version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),title,notes:'',date:today,dueDate:null,projectId,completed,completedDate:completed?today:null,deletedAt,priority:'P2'});});
 let step=0;const last=(b:any)=>JSON.parse(protocol==='responses'?b.input.filter((m:any)=>m.type==='function_call_output').at(-1).output:b.messages.filter((m:any)=>m.role==='tool').at(-1).content);
 vi.stubGlobal('fetch',installingResponder(protocol,bodies,b=>{if(step++===0)return reply(protocol,{name:'workday_time',args:{}});if(step===2){const time=last(b);expect(time.date).toBe(today);expect(time.timezone).toBeTruthy();return reply(protocol,{name:'workday_tasks_list',args:{date:time.date,completed:false}});}const tasks=last(b);expect(tasks.items.map((t:any)=>t.id)).toEqual([taskId]);expect(tasks.nextCursor).toBeNull();return reply(protocol,undefined,'one task');}));
 expect((await send(f,'今天有什么待办')).status).toBe('complete');expect(bodies).toHaveLength(4);const defs=(bodies[1].tools??[]).map((t:any)=>t.function??t);expect(defs.find((t:any)=>t.name==='workday_tasks_list').parameters.properties.completed.type).toBe('boolean');const receipts=f.store.list<any>('messages').filter(m=>m.role==='tool').flatMap(m=>m.toolCalls??[]);expect(receipts.map(r=>r.name)).toEqual(['workday_skill_read','workday_time','workday_tasks_list']);expect(receipts.every(r=>r.status==='success')).toBe(true);
 step=0;vi.stubGlobal('fetch',installingResponder(protocol,bodies,b=>step++===0?reply(protocol,{name:'workday_tasks_list',args:{date:'2099-12-31',completed:false}}):(expect(last(b)).toMatchObject({items:[],nextCursor:null,total:0}),reply(protocol,undefined,'No matches'))));expect((await send(f,'查询2099年12月31日')).status).toBe('complete');
});
it('shared packages cannot lend an L2 ID to a sibling L1 entry or expose it through directory listing',async()=>{
 const f=await fixture(),rootId=randomUUID(),root=path.join(f.dir,'skills',rootId);const entry=(name:string,tier:string)=>`---\nname: ${name}\ndescription: ${name}\nmetadata:\n  tier: ${tier}\n  policy-reason: User selects this workflow\n---\n${tier==='L1'?'PRIVATE_SIBLING_BODY':'PUBLIC_BODY'}`;
 await fs.mkdir(path.join(root,'skills/public'),{recursive:true});await fs.mkdir(path.join(root,'skills/secret'),{recursive:true});await fs.writeFile(path.join(root,'skills/public/SKILL.md'),entry('public-guide','L2'));await fs.writeFile(path.join(root,'skills/secret/SKILL.md'),entry('secret-guide','L1'));const hash=treeHash(await readTree(root)),ids=[rootId,randomUUID()];
 await f.store.transaction(()=>{for(const [i,name] of ['public','secret'].entries())f.store.put('skills',{id:ids[i],version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name:name+'-guide',description:name+' guide',content:'',enabled:true,ownerPluginId:null,installation:{root:'skills/'+rootId,entry:'skills/'+name+'/SKILL.md',treeHash:hash}});});
 let step=0;const bodies:any[]=[];vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,b=>{if(step++===0)return reply('chat-completions',{name:'workday_skill_read',args:{skillId:rootId,path:'.'}});if(step===2){const result=JSON.parse(b.messages.at(-1).content);expect(result.entries).toEqual(['skills/public/SKILL.md']);return reply('chat-completions',{name:'workday_skill_read',args:{skillId:rootId,path:'skills/secret/SKILL.md'}});}expect(JSON.parse(b.messages.at(-1).content).error.code).toBe('PERMISSION');return reply('chat-completions');}));
 expect((await send(f,'read public guide')).status).toBe('complete');expect(JSON.stringify(bodies)).not.toContain('PRIVATE_SIBLING_BODY');
});
it('a partial entry receipt cannot unlock tools or completion; continuation reads remaining pages',async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-long-entry-')));close.push(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(path.join(root,'workday-system'));await fs.writeFile(path.join(root,'workday-system/SKILL.md'),'---\nname: workday-system\ndescription: Mandatory entry\nmetadata:\n  tier: L3\n  policy-reason: Host entry\n---\n'+'reference '.repeat(700));
 const f=await fixture('chat-completions','auto',{builtinSkillRoot:root}),bodies:any[]=[];let calls=0;vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{const b=JSON.parse(init.body);bodies.push(b);if(calls++===0)return reply('chat-completions',{name:'workday_skill_read',args:{skillId:b.tools[0].function.parameters.properties.skillId.enum[0],path:'SKILL.md',limit:6000}});return reply('chat-completions');}));expect((await send(f,'hello')).status).toBe('failed');expect(bodies.every(b=>b.tools.length===1&&b.tools[0].function.name==='workday_skill_read')).toBe(true);expect(f.store.get<any>('sources',f.source.id).models[0].toolObservation).toBeUndefined();
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{const b=JSON.parse(init.body);bodies.push(b);if(b.tools.length===1){const prior=JSON.parse(b.messages.filter((m:any)=>m.role==='tool').at(-1).content);return reply('chat-completions',{name:'workday_skill_read',args:{skillId:prior.skill.id,path:'SKILL.md',offset:prior.nextOffset}});}return reply('chat-completions');}));expect((await send(f,'continue')).status).toBe('complete');expect(bodies.at(-1).tools.length).toBeGreaterThan(1);
});

it('disabling and re-enabling an owning plugin revokes the old L1 grant even with identical Skill bytes',async()=>{
 const f=await fixture(),skill=await l1(f),pluginId=randomUUID(),now=new Date().toISOString();
 await f.store.transaction(()=>{f.store.put('plugins',{id:pluginId,version:1,createdAt:now,updatedAt:now,pluginKey:'fixture',name:'Fixture',description:'',packageVersion:'1',enabled:true,skillIds:[skill.id],mcpIds:[]});f.store.put('skills',{...skill,ownerPluginId:pluginId});});
 let step=0;const bodies:any[]=[];vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,()=>step++===0?reply('chat-completions',{name:'workday_skill_read',args:{skillId:skill.id,path:'SKILL.md'}}):reply('chat-completions')));
 expect((await send(f,'$hidden-guide run')).status).toBe('complete');expect(JSON.stringify(bodies)).toContain('HIDDEN_BODY');
 const paused=await f.service.call('plugins.toggle',{id:pluginId,expectedVersion:1,enabled:false});await f.service.call('plugins.toggle',{id:pluginId,expectedVersion:paused.version,enabled:true});
 bodies.length=0;step=0;expect((await send(f,'continue')).status).toBe('failed');expect(JSON.stringify(bodies)).not.toContain('HIDDEN_BODY');expect(f.store.get<any>('settings','skill-task:'+f.conversation.id).grants).toEqual([]);
});

it('scopes discovered Skills and Harnesses through service IPC and strips virtual selections from portable backups',async()=>{
 const f=await fixture(),projectId=randomUUID(),now=new Date().toISOString(),skillRoot=path.join(f.dir,'project/.agents/skills/local-guide'),harnessRoot=path.join(f.dir,'project/.agents/harnesses/local-flow');
 await fs.mkdir(skillRoot,{recursive:true});await fs.mkdir(harnessRoot,{recursive:true});await fs.writeFile(path.join(skillRoot,'SKILL.md'),'---\nname: local-guide\ndescription: Project guide\n---\nLOCAL_PROJECT_BODY');await fs.writeFile(path.join(harnessRoot,'HARNESS.md'),'---\nname: Project flow\ndescription: Project execution\n---\n');await fs.writeFile(path.join(harnessRoot,'harness.json'),JSON.stringify(builtinHarnesses()[0].versions[0].graph));
 await f.store.transaction(()=>f.store.put('projects',{id:projectId,version:1,createdAt:now,updatedAt:now,name:'Scope',description:'',directory:path.join(f.dir,'project'),archived:false}));
 const catalog=await f.service.call('skills.catalog',{projectId}),skill=catalog.skills.find(s=>s.name==='local-guide')!,harness=(await f.service.call('harness.list',{projectId})).find(h=>h.name==='Project flow')!;
 expect(skill).toMatchObject({tier:'L2',source:'project',readOnly:true,content:''});expect(harness).toMatchObject({source:'project',readOnly:true});expect((await f.service.call('skills.catalog',{})).skills.some(s=>s.id===skill.id)).toBe(false);expect((await f.service.call('harness.list',{})).some(h=>h.id===harness.id)).toBe(false);
 const c=await f.service.call('conversations.create',{projectId,date:null,model:f.model});await f.service.call('conversations.context',{id:c.id,expectedVersion:c.version,context:{...emptyContext(),skillRef:{id:skill.id,version:skill.version}}});
 const backup=await f.service.backup();expect(backup.rows.conversations.find((r:any)=>r.id===c.id).context.skillRef).toBeNull();await (f.service as any).validateBackup(backup);expect(f.store.get<any>('conversations',c.id).context.skillRef.id).toBe(skill.id);
 await expect(f.service.call('harness.get',{id:harness.id})).rejects.toThrow(/不存在/);expect((await f.service.call('harness.get',{id:harness.id,projectId})).id).toBe(harness.id);
 const before=skill.version;await fs.appendFile(path.join(skillRoot,'SKILL.md'),' changed');const changed=(await f.service.call('skills.catalog',{projectId})).skills.find(s=>s.id===skill.id)!;expect(changed.version).not.toBe(before);await expect(f.service.call('chat.send',{conversationId:c.id,text:'read',model:f.model,context:{...emptyContext(),skillRef:{id:skill.id,version:before}}})).rejects.toThrow(/版本|变化/);
});

it('reviews each replacement draft in a fresh read-only session and sends corrections only to its author',async()=>{
 const f=await fixture(),graph=builtinHarnesses().find(h=>h.name==='对抗评审')!.versions[1].graph;
 const draft=await f.service.call('harness.saveDraft',{name:'Evidence review',description:'Fixture',graph});
 await f.service.call('harness.validate',{id:draft.id});
 await f.service.call('harness.tryRun',{id:draft.id});
 const h=await f.service.call('harness.publish',{id:draft.id,expectedVersion:draft.version}),version=h.versions[0];
 const reviews:any[]=[],authors:any[]=[];
 vi.stubGlobal('fetch',installingResponder('chat-completions',[],body=>{
  const answer=(text:string)=>reply('chat-completions',undefined,text);
  const system=body.messages[0].content;
  if(system.includes('你是流程规划节点'))return answer('{"steps":["交付汇总"]}');
  if(!system.includes('candidateHash')){
   authors.push(body);
   return answer(authors.length===1?'DRAFT_ZERO':'最终汇总');
  }
  reviews.push(body);
  const context=body.messages.filter((m:any)=>m.role==='user').map((m:any)=>{
   try{return JSON.parse(typeof m.content==='string'?m.content:m.content.map((p:any)=>p.text??'').join('')).candidate;}catch{return null;}
  }).filter(Boolean).at(-1);
  const ok={pass:true,evidence:'汇总与用户提供的数据一致'};
  return answer(JSON.stringify({candidateHash:context.hash,checks:{requirements:ok,correctness:ok,edgeCases:reviews.length===1?{pass:false,evidence:'空组按零处理',fix:'FIX_BLANK_GROUP'}:ok}}));
 }));
 const result=await send(f,'交付汇总',{harness:{id:h.id,version:version.version,hash:version.hash}});
 expect(result.status).toBe('complete');expect(reviews).toHaveLength(2);expect(authors).toHaveLength(2);
 expect(JSON.stringify(authors[1])).toContain('FIX_BLANK_GROUP');
 expect(JSON.stringify(reviews[1])).toContain('最终汇总');
 expect(JSON.stringify(reviews[1])).not.toMatch(/DRAFT_ZERO|FIX_BLANK_GROUP/);
 for(const review of reviews)expect(review.tools.map((t:any)=>t.function.name)).not.toContain('workday_artifact_write');
});
it('a new Harness review cannot inherit a previous author history with the same node ID',async()=>{
 const f=await fixture(),bodies:any[]=[];vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,()=>reply('chat-completions',undefined,'PREVIOUS_AUTHOR_PRIVATE')));expect((await send(f,'first task')).status).toBe('complete');
 const standard=(await f.service.call('harness.list',{}))[0],graph=structuredClone(standard.versions[0].graph),author=graph.nodes.find(n=>n.type==='agent');
 if(author?.type!=='agent')throw Error('Expected an author');
 graph.nodes=[{...author,id:'new-author'}, {id:author.id,type:'review',label:'Review',instructions:'ISOLATED_REVIEW',model:null},graph.nodes.at(-1)!];
 let harness=await f.service.call('harness.saveDraft',{name:'Role boundary',description:'Isolate same IDs across graphs',graph});await f.service.call('harness.validate',{id:harness.id});await f.service.call('harness.tryRun',{id:harness.id});harness=await f.service.call('harness.publish',{id:harness.id,expectedVersion:harness.version});
 let reviewBody:any;vi.stubGlobal('fetch',installingResponder('chat-completions',bodies,b=>{if(!b.messages[0].content.includes('ISOLATED_REVIEW'))return reply('chat-completions',undefined,'NEW_CANDIDATE');reviewBody=b;const candidate=b.messages.filter((m:any)=>m.role==='user').map((m:any)=>{try{return JSON.parse(typeof m.content==='string'?m.content:m.content.map((p:any)=>p.text??'').join('')).candidate;}catch{return null;}}).find(Boolean);return reply('chat-completions',undefined,JSON.stringify({candidateHash:candidate.hash,verdict:'pass',findings:[]}));}));
 const version=harness.versions[0];expect((await send(f,'review next task',{harness:{id:harness.id,version:version.version,hash:version.hash}})).status).toBe('complete');expect(reviewBody).toBeTruthy();expect(JSON.stringify(reviewBody)).not.toContain('PREVIOUS_AUTHOR_PRIVATE');expect(JSON.stringify(reviewBody)).toContain('NEW_CANDIDATE');
});

it.each(['responses','chat-completions'] as const)('discovers only authorized MCP schemas for the next round and reports resources over %s',async protocol=>{
 const f=await fixture(protocol),bodies:any[]=[];
 const policy={version:2,compactCatalog:false,discovery:true,feedback:true,memory:false} as const;
 await f.service.call('settings.executionPolicy',{model:f.model,scope:'personal',policy});
 const date=new Date().toISOString(),id=randomUUID();
 const schema={type:'object',properties:{},additionalProperties:false};
 const names=Array.from({length:10},(_,i)=>'ledger_'+i);
 const server={id,name:'Books',version:1,createdAt:date,updatedAt:date,transport:'http',url:'https://fixture.invalid/mcp',command:'',args:[],enabled:true,ownerPluginId:null,configVersion:1,credentialConfigured:false,tools:[...names,'secret_unselected'].map(name=>({name,inputSchema:schema})),resources:[],prompts:[],discoveredAt:null};
 await f.store.transaction(()=>f.store.put('mcpServers',server));
 for(const name of names)await f.service.call('grants.save',{scopeType:'conversation',scopeId:f.conversation.id,mcpId:id,configVersion:1,capabilityType:'tool',capabilityName:name,readOnly:true,allowedSchema:schema});
 const remote=vi.spyOn(f.service.mcp,'call').mockResolvedValue('fixture');
 const context={...emptyContext(),mcpRefs:[{id,configVersion:1,capabilityNames:names}]};
 let round=0;
 vi.stubGlobal('fetch',installingResponder(protocol,bodies,body=>{
  if(++round===1)return reply(protocol,{name:'workday_mcp_discover',args:{query:'ledger_3'}});
  const selected=body.tools.map((tool:any)=>tool.function??tool).find((tool:any)=>tool.name.startsWith('wd_'));
  if(round===2&&selected)return reply(protocol,{name:selected.name,args:{}});
  return reply(protocol);
 }));
 const result=await send(f,'查 ledger_3',{context});
 expect(result.status).toBe('complete');
 const defs=(index:number)=>bodies[index].tools.map((t:any)=>t.function??t);
 expect(defs(0).map((t:any)=>t.name)).toEqual(['workday_skill_read']);
 expect(defs(1).filter((t:any)=>t.name.startsWith('wd_'))).toHaveLength(0);
 expect(defs(2).filter((t:any)=>t.name.startsWith('wd_'))).toHaveLength(1);
 expect(JSON.stringify(defs(2))).toContain('ledger_3');
 expect(JSON.stringify(bodies)).not.toContain('secret_unselected');
 const instructions=(b:any)=>protocol==='responses'?b.instructions:b.messages[0].content;
 expect(instructions(bodies[1])).toContain('WorkDay resources');
 expect(instructions(bodies[1])).toContain('window=unknown');
 expect(instructions(bodies[1])).toContain('cost=unknown');
 expect(remote).toHaveBeenCalledTimes(1);
 const metrics=f.store.get<any>('messages',result.assistantMessageId).metrics;
 expect(metrics.resourceRounds.at(-1)).toMatchObject({modelId:'agent',sourceId:f.source.id,discoveryCalls:1});
 const backup=await f.service.backup();
 expect(JSON.stringify(backup.rows.messages)).not.toContain('resourceRounds');
 expect(f.store.get<any>('messages',result.assistantMessageId).metrics.resourceRounds.length).toBeGreaterThan(0);
});

it.each(['responses','chat-completions'] as const)('keeps folded evidence and the exact pre-answer history across regeneration with %s',async protocol=>{
 const f=await fixture(protocol);
 await f.service.call('settings.executionPolicy',{model:f.model,scope:'personal',policy:{version:2,compactCatalog:false,discovery:false,feedback:false,memory:true}});
 let stage=0,finalInput:unknown,retryInput:unknown,readId='',currentGroup='';
 const captures:any[]=[];
 vi.stubGlobal('fetch',installingResponder(protocol,captures,b=>{
  const tools=(b.tools??[]).map((t:any)=>(t.function??t).name);if(stage<4)expect(tools).toContain('workday_working_memory');else expect(tools).toEqual([]);
  const items=protocol==='responses'?b.input:b.messages.filter((m:any)=>m.role!=='system');
  const last=items.at(-1);const result=()=>JSON.parse(last.output??last.content);
  switch(++stage){
   case 1:return reply(protocol,{name:'workday_time',args:{}});
   case 2:readId=last.call_id??last.tool_call_id;return reply(protocol,{name:'workday_working_memory',args:{action:'list'}});
   case 3:{const list=result();expect(list.groups).toHaveLength(1);currentGroup=list.groups[0].id;return reply(protocol,{name:'workday_working_memory',args:{action:'fold',group:currentGroup,revision:list.revision,summary:'recorded local time'}});}
   case 4:expect(JSON.stringify(items)).not.toContain(readId);expect(JSON.stringify(items)).toContain('recorded local time');finalInput=items;return reply(protocol,undefined,'FIRST_FINAL');
   case 5:retryInput=items;return reply(protocol,undefined,'SECOND_FINAL');
   default:throw Error('Unexpected model call');
  }
 }));
 const request=await send(f,'合成时间示例');expect(request.status,request.error).toBe('complete');
 const first=captures[0];expect(first.tools.map((t:any)=>(t.function??t).name)).toEqual(['workday_skill_read']);
 const retry=await f.service.call('chat.retry',{conversationId:f.conversation.id,userMessageId:request.userMessageId});
 await vi.waitFor(()=>expect(f.store.get<any>('requests',retry.requestId)?.status).not.toBe('running'),{timeout:5000});
 const retried=f.store.get<any>('requests',retry.requestId);expect(retried.status,retried.error).toBe('complete');expect(stage).toBe(5);expect(retryInput).toEqual(finalInput);
});
