import {createHash} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {builtinHarnesses,harnessHash,validateHarness} from '../../src/main/cowork/harness-validator';
import {runHarness} from '../../src/main/cowork/graph-runner';
import type {HarnessGraph,WorkCandidate} from '../../src/shared/cowork';
import type {HarnessRunOptions} from '../../src/main/cowork/runtime-contracts';
const agent={id:'author',type:'agent' as const,label:'Author',instructions:'Create a candidate.',model:null};
const review={id:'reviewer',type:'review' as const,label:'Review',instructions:'Review the candidate.',model:null};
const candidate=(text='candidate'):WorkCandidate=>({text,hash:createHash('sha256').update(text).digest('hex'),artifacts:[]});
function options(graph:HarnessGraph,extra:Partial<HarnessRunOptions>={}):HarnessRunOptions{return {binding:{ref:{id:'fixture',version:1,hash:harnessHash(graph)},name:'Fixture',graph},goal:'Fixture goal',signal:new AbortController().signal,persist:vi.fn(async()=>{}),authorize:vi.fn(()=>{}),runAgent:vi.fn(async i=>i.node.type==='review'?candidate(JSON.stringify({candidateHash:i.candidate?.hash,verdict:'pass',findings:[]})):candidate()),verify:vi.fn(async()=>({valid:true,errors:[]})),...extra};}
it('has stable, valid builtins and content-based immutable hashes',()=>{
 const a=builtinHarnesses();expect(a.map(h=>h.name)).toEqual(['标准执行','迭代改进','对抗评审']);expect(a).toEqual(builtinHarnesses());
 expect(a[0].versions[0].hash).toBe('6a9766dcdbaf33a210fac0c08acd5170adaad9e3169d9fb30d6b926b5ef7fb88');
 expect(a[0].versions.at(-1)?.graph.nodes.map(n=>n.type)).toEqual(['plan','agent','verify']);
 for(const h of a){expect(h.id).toMatch(/^[a-f0-9-]{36}$/);for(const v of h.versions)expect(validateHarness(v.graph)).toEqual({valid:true,issues:[],hash:v.hash});}
});
const plan={id:'plan',type:'plan' as const,label:'流程规划'},verify={id:'verify',type:'verify' as const,label:'验收'};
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
