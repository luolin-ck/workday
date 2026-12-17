import {createHash} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {builtinHarnesses,harnessHash,validateHarness} from '../../src/main/cowork/harness-validator';
import {runHarness} from '../../src/main/cowork/graph-runner';
import {reviewedFiles} from '../../src/main/cowork/evidence-review';
import type {HarnessGraph,WorkCandidate} from '../../src/shared/cowork';
import type {HarnessRunOptions} from '../../src/main/cowork/runtime-contracts';
const agent={id:'author',type:'agent' as const,label:'Author',instructions:'Create a candidate.',model:null};
const review={id:'reviewer',type:'review' as const,label:'Review',instructions:'Review the candidate.',model:null};
const candidate=(text='candidate'):WorkCandidate=>({text,hash:createHash('sha256').update(text).digest('hex'),artifacts:[]});
function options(graph:HarnessGraph,extra:Partial<HarnessRunOptions>={}):HarnessRunOptions{return {binding:{ref:{id:'fixture',version:1,hash:harnessHash(graph)},name:'Fixture',graph},goal:'Fixture goal',signal:new AbortController().signal,persist:vi.fn(async()=>{}),authorize:vi.fn(()=>{}),runAgent:vi.fn(async i=>i.node.type==='review'?candidate(JSON.stringify({candidateHash:i.candidate?.hash,verdict:'pass',findings:[]})):candidate()),verify:vi.fn(async()=>({valid:true,errors:[]})),...extra};}
it('has stable, valid builtins and content-based immutable hashes',()=>{
 const a=builtinHarnesses();expect(a.map(h=>h.name)).toEqual(['标准执行','对抗评审']);expect(a).toEqual(builtinHarnesses());
 expect(a[1].versions[0].hash).toBe('464500aa5dcbd24bee14b78b1d3c369ea520634ee5f7e98261de39d0f6db1e34');
 expect(a[1].versions[1]).toMatchObject({version:2,graph:{nodes:[{type:'plan'},{type:'loop',mode:'at_most',iterations:2,body:[{type:'agent'},{type:'review',rubric:'evidence'}]},{type:'verify'}]}});
 expect(a[0].versions[0].hash).toBe('6a9766dcdbaf33a210fac0c08acd5170adaad9e3169d9fb30d6b926b5ef7fb88');
 expect(a[0].versions.at(-1)?.graph.nodes.map(n=>n.type)).toEqual(['plan','agent','verify']);
 for(const h of a){expect(h.id).toMatch(/^[a-f0-9-]{36}$/);for(const v of h.versions)expect(validateHarness(v.graph)).toEqual({valid:true,issues:[],hash:v.hash});}
});
const plan={id:'plan',type:'plan' as const,label:'流程规划'},verify={id:'verify',type:'verify' as const,label:'验收'};
const critic={...review,rubric:'evidence' as const};
const checks={
 requirements:{pass:true,evidence:'已按要求给出三组数据'},
 correctness:{pass:true,evidence:'第 2 行的合计与原始记录相符'},
 edgeCases:{pass:true,evidence:'空分组用横线表示'}
} as const;
const missing={...checks,edgeCases:{pass:false,evidence:'第三组为空却显示 0%',fix:'空组改为横线'}} as const;
const challenge=builtinHarnesses().find(h=>h.name==='对抗评审')!.versions[1].graph;
it('only permits evidence grading on review nodes',()=>{
 expect(validateHarness({nodes:[{...agent,rubric:'evidence'},verify]} as HarnessGraph).valid).toBe(false);
 expect(validateHarness(challenge).valid).toBe(true);
});
it('does not count failed reads, bare page links or another file’s page as current evidence',()=>{
 const receipt={name:'workday_artifact_read',key:'key',callId:'read',effect:'read' as const,status:'complete' as const,arguments:'{"artifactId":"current"}'};
 const failed={...receipt,result:'{"ok":false}'};
 const link={...receipt,result:'{"tool":"workday_result_read","ref":"current-page"}'};
 const page=(ref:string)=>({...receipt,name:'workday_result_read',arguments:JSON.stringify({ref}),result:JSON.stringify({ref,source:receipt.name,managedPage:true})});
 expect([...reviewedFiles([failed,link,page('other')])]).toEqual([]);
 expect([...reviewedFiles([link,page('current-page')])]).toEqual(['current']);
});
it('pauses even on unanimous review approval if the host reports a failure without details',async()=>{
 const o=options({nodes:[agent,critic,verify]},{verify:async()=>({valid:false,errors:[]}),
  runAgent:async i=>i.node.type==='agent'?candidate():candidate(JSON.stringify({candidateHash:i.candidate!.hash,checks}))});
 const result=await runHarness(o);
 expect(result.status).toBe('waiting_user');expect(result.reason).toContain('实际交付验证未通过');
});
it.each([
 {verdict:'pass',findings:[]},
 {checks:{...checks,correctness:undefined}},
 {checks:{...checks,requirements:{pass:true,evidence:'  '}}},
 {checks:{...missing,edgeCases:{pass:false,evidence:'空组',fix:''}}},
 {checks:missing,verdict:'pass'},
 {checks,candidateHash:'0'.repeat(64)}
])('fails closed on incomplete, inconsistent or stale evidence %#',async report=>{
 const o=options({nodes:[agent,critic,verify]},{runAgent:async i=>i.node.type==='agent'?candidate():candidate(JSON.stringify({candidateHash:i.candidate!.hash,...report}))});
 await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_REVIEW'});
 expect(o.verify).not.toHaveBeenCalled();
});
it('rejects contradictory legacy approval',async()=>{
 const o=options({nodes:[agent,review,verify]},{runAgent:async i=>i.node.type==='agent'?candidate():candidate(JSON.stringify({candidateHash:i.candidate!.hash,verdict:'pass',findings:[{message:'遗漏',evidence:'第三行'}]}))});
 await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_REVIEW'});
});
it.each([1,2,3])('grades all dimensions, repairs with evidence and stops after at most two rounds (%i)',async passAt=>{
 const events:string[]=[],authors:number[]=[],reviewers:number[]=[];
 const r=await runHarness(options(challenge,{persist:async(_,event)=>{if(event)events.push(event.message);},runAgent:async i=>{
  if(i.node.type==='plan')return candidate('{"steps":["制作表格"]}');
  if(i.node.type==='agent'){
   if(i.iteration>1)expect(i.review?.findings).toEqual([{message:expect.stringContaining('空组改为横线'),evidence:'第三组为空却显示 0%'}]);
   authors.push(i.iteration);return candidate('表格 '+i.iteration);
  }
  reviewers.push(i.iteration);expect(i.review).toBeUndefined();
  return candidate(JSON.stringify({candidateHash:i.candidate!.hash,checks:i.iteration>=passAt?checks:missing}));
 }}));
 expect(authors).toEqual(passAt===1?[1]:[1,2]);expect(reviewers).toEqual(authors);
 expect(events.some(e=>e.includes('2/3'))).toBe(passAt>1);
 if(passAt<=2){
  expect(r.status).toBe('completed');expect(r.checkpoint.review?.checks).toEqual(checks);
  expect(r.checkpoint.plan?.[0].status).toBe('completed');
 }else{
  expect(r.status).toBe('waiting_user');expect(r.reason).toContain('空组改为横线');
  expect(r.checkpoint.plan?.[0].status).toBe('running');
 }
});
it('does not trust a checkpoint verdict without the bound passing checks',async()=>{
 const saved={index:2,completed:false,candidate:candidate(),review:{candidateHash:candidate().hash,verdict:'pass' as const,findings:[]}};
 for(const report of [saved.review,{...saved.review,checks:missing}]){
  const o=options({nodes:[agent,critic,verify]},{checkpoint:{...saved,review:report}});
  await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_REVIEW'});
 }
});
it('permits only a single planning stage before any work',()=>{
 expect(validateHarness({nodes:[plan,agent,verify]}).valid).toBe(true);
 expect(validateHarness({nodes:[agent,plan,verify]}).valid).toBe(false);
 expect(validateHarness({nodes:[plan,{...plan,id:'more'},agent,verify]}).valid).toBe(false);
});
it('rejects a detached or out-of-order checklist before running a model or accepting a delivery',async()=>{
 for(const [graph,id] of [[{nodes:[agent,verify]},'step-1'],[{nodes:[plan,agent,verify]},'wrong']] as const){
  const o=options({nodes:[...graph.nodes]},{checkpoint:{index:1,completed:false,plan:[{id,title:'待办',status:'running'}]}});
  await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_INVALID'});
  expect(o.runAgent).not.toHaveBeenCalled();expect(o.verify).not.toHaveBeenCalled();
 }
});
it('resumes between steps using the saved checklist without asking for a new plan',async()=>{
 const controller=new AbortController(),graph={nodes:[plan,agent,verify]};
 let checkpoint:HarnessRunOptions['checkpoint'];
 await expect(runHarness(options(graph,{signal:controller.signal,runAgent:async i=>i.node.id==='plan'?candidate('{"steps":["核对来源","汇总"]}'):candidate('{"status":"completed","result":"来源已核对"}'),
  persist:async(saved,event)=>{if(event?.type==='step_completed'){checkpoint=saved;controller.abort();}}
 }))).rejects.toThrow();
 expect(checkpoint?.plan?.map(s=>s.status)).toEqual(['completed','pending']);
 const next=options(graph,{checkpoint});const r=await runHarness(next);
 expect(next.runAgent).toHaveBeenCalledTimes(1);
 expect(r.checkpoint.plan?.map(s=>s.status)).toEqual(['completed','completed']);
});
it('expands the first author once and leaves later loop reviews and verification intact',async()=>{
 const graph:HarnessGraph={nodes:[plan,{id:'loop',type:'loop',mode:'exact',iterations:2,label:'循环',body:[agent,review]},verify]};
 const calls:string[]=[];
 const result=await runHarness(options(graph,{runAgent:async input=>{
  calls.push(input.node.id);
  if(input.node.id==='plan')return candidate('{"steps":["整理依据","形成报告"]}');
  if(input.node.type==='review')return candidate(JSON.stringify({candidateHash:input.candidate!.hash,verdict:'pass',findings:[]}));
  return candidate(calls.length===2?'{"status":"completed","result":"已整理两条依据"}':'最终报告');
 }}));
 expect(calls).toEqual(['plan','author','author','reviewer','author','reviewer']);
 expect(result.checkpoint.plan?.map(s=>s.status)).toEqual(['completed','completed']);
});
it('rejects duplicate nodes and missing terminal verification',()=>{expect(validateHarness({nodes:[agent,agent]}).valid).toBe(false);});
it.each([['exact',3],['at_most',1]] as const)('actually executes %s loop %s times and retains author candidate',async(mode,count)=>{
 const graph:HarnessGraph={nodes:[{id:'loop',type:'loop',label:'Loop',mode,iterations:3,body:[agent,review]},{id:'verify',type:'verify',label:'Verify'}]};const o=options(graph);const r=await runHarness(o);expect(o.runAgent).toHaveBeenCalledTimes(count*2);expect(r.checkpoint.candidate).toEqual(candidate());expect(r.checkpoint.review?.candidateHash).toBe(candidate().hash);expect(o.verify).toHaveBeenCalled();expect(r.status).toBe('completed');
});
it('cannot complete from textual claims when host verification fails',async()=>{const o=options({nodes:[agent,{id:'verify',type:'verify',label:'Verify'}]},{verify:async()=>({valid:false,errors:['No actual artifact']})});const r=await runHarness(o);expect(r.status).toBe('waiting_user');expect(r.reason).toContain('No actual artifact');expect(r.checkpoint.completed).toBe(false);});
it('runs a review after an at-most loop without requiring that future review inside it',async()=>{
 const graph:HarnessGraph={nodes:[{id:'loop',type:'loop',label:'Loop',mode:'at_most',iterations:3,body:[agent]},review,{id:'verify',type:'verify',label:'Verify'}]};expect(validateHarness(graph).valid).toBe(true);const o=options(graph);const result=await runHarness(o);expect(result.status).toBe('completed');expect(o.runAgent).toHaveBeenCalledTimes(2);
});
it('rejects a loop whose last author follows its last review',()=>{
 const graph:HarnessGraph={nodes:[{...agent,id:'seed'},{id:'loop',type:'loop',label:'Loop',mode:'at_most',iterations:3,body:[review,agent]},{...review,id:'final-review'},{id:'verify',type:'verify',label:'Verify'}]};expect(validateHarness(graph).valid).toBe(false);
});
it('rejects stale review hashes and never replaces the author with review JSON',async()=>{
 const graph:HarnessGraph={nodes:[agent,review,{id:'verify',type:'verify',label:'Verify'}]};const verify=vi.fn(async()=>({valid:true,errors:[]})),o=options(graph,{verify,runAgent:async i=>i.node.type==='review'?candidate(JSON.stringify({candidateHash:'0'.repeat(64),verdict:'pass',findings:[]})):candidate()});await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_REVIEW'});expect(verify).not.toHaveBeenCalled();
});
it('isolates review input and does not inherit an author mutation of host candidate state',async()=>{
 const graph:HarnessGraph={nodes:[agent,review,{id:'verify',type:'verify',label:'Verify'}]};const inputs:unknown[]=[];const o=options(graph,{runAgent:async i=>{inputs.push(structuredClone(i));if(i.node.type==='review'){const hash=i.candidate!.hash;i.candidate!.text='changed';return candidate(JSON.stringify({candidateHash:hash,verdict:'pass',findings:[]}));}return candidate();}});const r=await runHarness(o);expect(r.checkpoint.candidate).toEqual(candidate());expect(inputs[1]).not.toHaveProperty('nativeHistory');expect(inputs[1]).not.toHaveProperty('review');expect((inputs[1] as {node:{instructions:string}}).node.instructions).toContain('只读');
});
it('runs exact loops through revise and leaves unmet at-most loops explicitly incomplete',async()=>{
 for(const mode of ['exact','at_most'] as const){const graph:HarnessGraph={nodes:[{id:'loop',type:'loop',label:'Loop',mode,iterations:3,body:[agent,review]},{id:'verify',type:'verify',label:'Verify'}]};let calls=0;const o=options(graph,{runAgent:async i=>{calls++;return i.node.type==='review'?candidate(JSON.stringify({candidateHash:i.candidate!.hash,verdict:'revise',findings:[{message:'Missing evidence',evidence:'fixture'}]})):candidate();}});const result=await runHarness(o);expect(calls).toBe(6);expect(result.status).toBe('waiting_user');expect(result.checkpoint.completed).toBe(false);}
});
it('persists a real execution position and resumes the remaining graph rather than rerunning completed nodes',async()=>{
 const graph:HarnessGraph={nodes:[{...agent,id:'first'},{...agent,id:'second'},{id:'verify',type:'verify',label:'Verify'}]};const controller=new AbortController();let saved!:import('../../src/main/cowork/runtime-contracts').HarnessCheckpoint;const first=options(graph,{signal:controller.signal,persist:async(s,event)=>{saved=structuredClone(s);if(event?.type==='node_completed'&&event.nodeId==='first')controller.abort();}});await expect(runHarness(first)).rejects.toThrow();expect(saved.index).toBe(1);const resume=options(graph,{checkpoint:saved});expect((await runHarness(resume)).status).toBe('completed');expect(resume.runAgent).toHaveBeenCalledTimes(1);expect((resume.runAgent as ReturnType<typeof vi.fn>).mock.calls[0][0].node.id).toBe('second');
});
it('does no agent work when checkpoint persistence fails, and rejects an unverified completed position',async()=>{
 const graph:HarnessGraph={nodes:[agent,{id:'verify',type:'verify',label:'Verify'}]};const o=options(graph,{persist:async()=>{throw Error('disk failure');}});await expect(runHarness(o)).rejects.toThrow('disk failure');expect(o.runAgent).not.toHaveBeenCalled();await expect(runHarness(options(graph,{checkpoint:{index:2,completed:false}}))).rejects.toThrow('验收');
});
it.each([
 {nodes:[review,{id:'verify',type:'verify',label:'Verify'}]},
 {nodes:[{id:'loop',type:'loop',label:'Loop',mode:'exact',iterations:0,body:[agent]},{id:'verify',type:'verify',label:'Verify'}]},
 {nodes:[{id:'loop',type:'loop',label:'Loop',mode:'exact',iterations:3,body:[]},{id:'verify',type:'verify',label:'Verify'}]},
 {nodes:[agent,{id:'verify',type:'verify',label:'Verify'},review]},
 {nodes:[{id:'loop',type:'loop',label:'Loop',mode:'exact',iterations:3,body:[{id:'nested',type:'loop',label:'Nested',mode:'exact',iterations:3,body:[agent]}]},{id:'verify',type:'verify',label:'Verify'}]}
])('rejects unsupported or unsafe graph structures %#',graph=>{expect(validateHarness(graph as HarnessGraph).valid).toBe(false);});

function debateOptions(extra:Partial<HarnessRunOptions>={}):HarnessRunOptions{
 const definition=builtinHarnesses()[1],version=definition.versions.at(-1)!;
 return options(version.graph,{
  binding:{ref:{id:definition.id,version:version.version,hash:version.hash},name:definition.name,graph:version.graph},
  runDebate:vi.fn(async ({iteration})=>['A'+iteration,'B'+iteration] as [string,string]),
  ...extra
 });
}
it('binds debate exclusively to the immutable v3 graph and keeps the old evidence version intact',async()=>{
 const o=debateOptions(),{graph,ref}=o.binding;
 expect(ref.version).toBe(3);
 expect(graph.nodes.map(n=>n.type)).toEqual(['debate','agent','verify']);
 expect(graph.nodes[0]).toMatchObject({iterations:2});
 expect(builtinHarnesses()[1].versions[1].hash).toBe('f8ac769ec392464d4542f573a005f626e987896bb6fb481a7e75eaeb7c395a7f');
 expect(validateHarness({nodes:[graph.nodes[0],agent,verify]}).valid).toBe(false);
 o.binding.ref.id='custom';
 await expect(runHarness(o)).rejects.toMatchObject({code:'HARNESS_INVALID'});
 expect(o.runDebate).not.toHaveBeenCalled();
});
it('moves both first drafts into round two and both revisions into a single checked delivery',async()=>{
 const states:string[]=[],events:string[]=[];
 const o=debateOptions({
  persist:async(state,event)=>{states.push(state.plan?.map(s=>s.status).join('/')??'');events.push(event?.message??'');},
  verify:vi.fn(async()=>({valid:false,errors:['没有文件']}))
 });
 const result=await runHarness(o);
 expect(o.runDebate).toHaveBeenCalledTimes(2);
 expect(o.runDebate).toHaveBeenNthCalledWith(1,{iteration:1});
 expect(o.runDebate).toHaveBeenNthCalledWith(2,{iteration:2,previous:['A1','B1']});
 expect(o.runAgent).toHaveBeenCalledTimes(1);
 expect(o.runAgent).toHaveBeenCalledWith(expect.objectContaining({node:expect.objectContaining({id:'synthesis'}),debate:['A2','B2']}));
 expect(o.verify).toHaveBeenCalledWith(candidate(),undefined);
 expect(result.status).toBe('waiting_user');
 expect([...new Set(states)]).toEqual(['running/pending/pending','completed/running/pending','completed/completed/running']);
 expect(events.join('')).not.toMatch(/A1|B1|A2|B2/);
});
it.each([1,2])('resumes after round %i without repeating already committed model calls',async round=>{
 const controller=new AbortController();
 let checkpoint:HarnessRunOptions['checkpoint'];
 const o=debateOptions({signal:controller.signal,persist:async state=>{
  if(state.debate?.[0]==='A'+round){checkpoint=state;controller.abort();}
 }});
 await expect(runHarness(o)).rejects.toThrow();
 expect(checkpoint?.index).toBe(round-1);
 const resumed=debateOptions({checkpoint});
 const result=await runHarness(resumed);
 expect(resumed.runDebate).toHaveBeenCalledTimes(2-round);
 expect(resumed.runAgent).toHaveBeenCalledTimes(1);
 expect(result.checkpoint.plan?.map(s=>s.status)).toEqual(['completed','completed','completed']);
 expect(result.status).toBe('completed');
});
it('rejects incomplete pairs, skipped rounds and missing dispatchers before synthesis',async()=>{
 const complete=(await runHarness(debateOptions())).checkpoint;
 const broken=debateOptions({runDebate:async()=>['valid',' ']});
 const skipped=debateOptions({checkpoint:{...complete,completed:false,index:1,debate:undefined}});
 for(const o of [broken,skipped,debateOptions({runDebate:undefined})]){
  await expect(runHarness(o)).rejects.toThrow();
  expect(o.runAgent).not.toHaveBeenCalled();expect(o.verify).not.toHaveBeenCalled();
 }
});
