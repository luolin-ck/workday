import {expect,it,vi} from 'vitest';
import {runAgentLoop} from '../../src/main/cowork/agent-loop';
import {AppError} from '../../src/main/validation';
import type {AgentCheckpoint,AgentLoopOptions,ModelTurnResult,RuntimeTool} from '../../src/main/cowork/runtime-contracts';
const tool:RuntimeTool={name:'write',description:'fixture',parameters:{type:'object',properties:{value:{type:'string'}},required:['value'],additionalProperties:false},effect:'artifact'};
const call=(id='c1',value='v')=>({id,name:'write',arguments:JSON.stringify({value})});
const turn=(calls:ReturnType<typeof call>[]=[]):ModelTurnResult=>({text:calls.length?'':'done',calls,nativeOutput:calls.length?calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:c.arguments})):[{type:'message',role:'assistant',content:[{type:'output_text',text:'done'}]}]});
it.each([true,false])('tries a correction, restricted choice and a final answer without looping (recovers=%s)',async recovers=>{
 const prompts:string[]=[];
 const o=options({route:{sourceId:'cli',sourceVersion:1,modelId:'default',protocol:'codex-cli'},runModel:async input=>{
  prompts.push(input.instructions);
  if(prompts.length===1||!recovers)throw new AppError('CLI_TOOL_NOT_OFFERED','本轮工具不可用');
  return prompts.length===2?turn([call()]):turn();
 }});
 if(recovers){expect((await runAgentLoop(o)).text).toBe('done');expect(o.executeTool).toHaveBeenCalledTimes(1);}
 else{await expect(runAgentLoop(o)).rejects.toThrow(/工具/);expect(o.executeTool).not.toHaveBeenCalled();}
 expect(prompts[1]).toContain('previous tool selection');
 expect(o.usage).toMatchObject({modelCalls:recovers?3:4,toolCalls:recovers?1:0});
});
it.each([true,false])('corrects unavailable tools based on the actual catalog (available=%s)',async available=>{
 let n=0;
 const o=options({route:cliRoute,tools:available?[tool]:[],usage:{modelCalls:0,toolCalls:6},
  runModel:async input=>{
   if(!n++)throw rejected();
   expect(input.tools).toEqual(available?[tool]:[]);
   if(!available)expect(input.toolRecovery).toBe(true);
   return turn();
  }});
 expect((await runAgentLoop(o)).text).toBe('done');expect(n).toBe(2);expect(o.executeTool).not.toHaveBeenCalled();
});
it('shows the first progress update once on tool correction and resumes progress after real tool execution',async()=>{
 const seen:string[]=[];let round=0;
 const o=options({route:{sourceId:'cli',sourceVersion:1,modelId:'fixture',protocol:'codex-cli'},
  onActivity:async activity=>{if(activity.kind==='commentary')seen.push(activity.text);},
  runModel:async input=>{
   round++;
   await input.onActivity?.({kind:'commentary',id:'progress',status:'complete',text:['Inspecting the image','I will inspect the image','Saved the preview'][round-1]});
   if(round===1)throw new AppError('CLI_TOOL_NOT_OFFERED','Fixture tool mismatch');
   return round===2?turn([call()]):turn();
  }});
 await runAgentLoop(o);
 expect(seen).toEqual(['Inspecting the image','Saved the preview']);
});
function options(extra:Partial<AgentLoopOptions>={}):AgentLoopOptions{return {route:{sourceId:'source',sourceVersion:1,modelId:'model',protocol:'responses'},baseUrl:'https://fixture.invalid/v1',secret:'',instructions:'fixture',messages:[{role:'user',content:[{type:'text',text:'goal'}]}],tools:[tool],signal:new AbortController().signal,usage:{modelCalls:0,toolCalls:0},operationScope:'work:node:revision',persist:vi.fn(async()=>{}),authorize:vi.fn(()=>{}),executeTool:vi.fn(async()=>'result'),runModel:vi.fn(async()=>turn()),...extra};}
const cliRoute={sourceId:'cli',sourceVersion:1,modelId:'fixture',protocol:'codex-cli' as const};
const read:RuntimeTool={name:'read_fixture',description:'Read fixture',effect:'read',parameters:{type:'object',properties:{}}};
const writer:RuntimeTool={name:'workday_artifact_write',description:'Save a file',effect:'artifact',parameters:{type:'object',properties:{name:{type:'string'},content:{type:'string'}},required:['name','content']}};
const rejected=()=>new AppError('CLI_TOOL_NOT_OFFERED','本轮工具不可用');
it('recovers a fresh allowed action after repeated CLI mismatches, without ever replaying the rejected batch',async()=>{
 let step=0;
 const saved:AgentCheckpoint[]=[];
 const o=options({route:cliRoute,tools:[tool,read],persist:async cp=>{saved.push(cp);},
  prepare:async()=>({instructions:'task',tools:step<3?[tool]:[read]}),
  runModel:async input=>{
   step++;
   if(step===1)return turn([call('original')]);
   if(step===2)throw rejected();
   if(step===3)return turn([call('unsafe','new'),{...call('blocked'),name:'unavailable'}]);
   expect(JSON.stringify(input.nativeHistory)).not.toMatch(/unsafe|blocked|unavailable/);
   if(step===4){
    expect(input.toolRecovery).toBe(true);
    expect(input.tools).toEqual([read]);
    return turn([{id:'fresh',name:read.name,arguments:'{}'}]);
   }
   expect(input.toolRecovery).toBeUndefined();
   return turn();
  }});
 const result=await runAgentLoop(o);
 expect(result.text).toBe('done');
 expect(vi.mocked(o.executeTool).mock.calls.map(([c])=>c.id)).toEqual(['original','fresh']);
 expect(saved.some(cp=>cp.rounds===3&&cp.toolRecoveryRound===4)).toBe(true);
 expect(JSON.stringify(saved)).not.toMatch(/unsafe|blocked|unavailable/);
 expect(result.usage).toMatchObject({modelCalls:5,toolCalls:2});
});
it('uses a final tool-free response if a restricted proposal still calls a native tool',async()=>{
 let n=0;
 const o=options({route:cliRoute,runModel:async input=>{
  if(++n<=3)throw rejected();
  expect(input.tools).toEqual([]);expect(input.toolRecovery).toBe(true);
  return turn();
 }});
 expect((await runAgentLoop(o)).text).toBe('done');
 expect(n).toBe(4);expect(o.executeTool).not.toHaveBeenCalled();
});
it('keeps the selection boundary on an answer-only round, even for a previously allowed name',async()=>{
 let n=0;
 const o=options({route:cliRoute,runModel:async()=>{if(++n<=3)throw rejected();return turn([call()]);}});
 await expect(runAgentLoop(o)).rejects.toThrow();
 expect(n).toBe(4);expect(o.executeTool).not.toHaveBeenCalled();
});
it('rechecks cancellation before launching an automatic correction',async()=>{
 const abort=new AbortController();
 const o=options({route:cliRoute,signal:abort.signal,persist:async cp=>{if(cp.cliToolCorrectionRound)abort.abort();},
  runModel:vi.fn(async()=>{throw rejected();})});
 await expect(runAgentLoop(o)).rejects.toMatchObject({name:'AbortError'});
 expect(o.runModel).toHaveBeenCalledOnce();expect(o.executeTool).not.toHaveBeenCalled();
});
it('uses the remaining allowed alternatives after a tool request fails its input schema before dispatch',async()=>{
 let round=0;
 const o=options({route:cliRoute,runModel:async input=>{
  if(++round===1)return turn([{...call('invalid'),arguments:'{"value":1}'}]);
  expect(JSON.stringify(input.nativeHistory)).not.toContain('invalid');
  if(round===2){expect(input.instructions).toContain('schema');return turn([call('valid')]);}
  return turn();
 }});
 expect((await runAgentLoop(o)).text).toBe('done');
 expect(vi.mocked(o.executeTool).mock.calls.map(([c])=>c.id)).toEqual(['valid']);
});
it('rejects malformed protocol data and real permission errors without treating either as a selection error',async()=>{
 for(const error of [new AppError('MODEL_PROTOCOL','mismatch'),new AppError('SCOPE','changed'),new AppError('PERMISSION','revoked')]){
  const o=options({route:cliRoute,runModel:vi.fn(async()=>{throw error;})});
  await expect(runAgentLoop(o)).rejects.toBe(error);
  expect(o.runModel).toHaveBeenCalledOnce();expect(o.executeTool).not.toHaveBeenCalled();
 }
});
it.each(['chat-completions','responses'] as const)('recovers from an unknown tool on %s before dispatching any member of the batch',async protocol=>{
 let n=0;
 const o=options({route:{...cliRoute,protocol},runModel:async input=>{
  if(++n===1)return turn([call('old'),{...call('untrusted'),name:'unavailable'}]);
  if(n===2){expect(input.instructions).toContain('previous tool selection');return turn([call('alternative')]);}
  return turn();
 }});
 expect((await runAgentLoop(o)).text).toBe('done');
 expect(vi.mocked(o.executeTool).mock.calls.map(([c])=>c.id)).toEqual(['alternative']);
});
it('recovers after two separate tool mismatches and saves a requested HTML draft through the authorized writer exactly once',async()=>{
 const states:AgentCheckpoint[]=[];let attempts=0;
 const o=options({route:cliRoute,tools:[read,writer],htmlRequested:()=>true,
  persist:async state=>{states.push(state);},
  runModel:async input=>{
   attempts++;
   if([1,3].includes(attempts))return turn([{id:'read'+attempts,name:read.name,arguments:'{}'}]);
   if(!input.htmlRecovery)throw rejected();
   expect(input.tools).toEqual([]);
   expect(input.nativeHistory.some(item=>item.role==='tool'&&item.content==='fixture evidence')).toBe(true);
   return {...turn(),text:'Preview saved',htmlDraft:{name:'preview.html',content:'<!doctype html><html><body>Fixture</body></html>'}};
  },executeTool:vi.fn(async c=>c.name===read.name?'fixture evidence':JSON.stringify({artifact:{id:'saved',mime:'text/html'}}))});
 const result=await runAgentLoop(o);
 expect(result.text).toBe('Preview saved');expect(result.usage).toMatchObject({modelCalls:5,toolCalls:3});
 expect(result.state.receipts.at(-1)).toMatchObject({name:writer.name,origin:'structured_html'});
 expect(JSON.stringify(result.state.nativeHistory)).not.toContain('doctype');
 const authorized=vi.mocked(o.executeTool).mock.calls.filter(([c])=>c.name===writer.name);
 expect(authorized).toHaveLength(1);expect(authorized[0][1]).toMatchObject({name:'preview.html'});
 const settled=states.find(s=>s.pendingCalls?.[0].name===writer.name&&s.receipts.at(-1)?.status==='complete'&&s.receipts.at(-1)?.name===writer.name);
 expect(settled).toBeDefined();
 const resumed=options({...o,checkpoint:settled,usage:{...result.usage},runModel:vi.fn(),executeTool:vi.fn()});
 expect((await runAgentLoop(resumed)).text).toBe('Preview saved');
 expect(resumed.runModel).not.toHaveBeenCalled();expect(resumed.executeTool).not.toHaveBeenCalled();
});
it('gives a later CLI step a fresh correction after an accepted tool',async()=>{
 let n=0;const o=options({route:cliRoute,tools:[read],runModel:async()=>{
  n++;if(n===1||n===3)throw rejected();return n===2?turn([{id:'read1',name:read.name,arguments:'{}'}]):turn();
 }});
 expect((await runAgentLoop(o)).text).toBe('done');expect(o.executeTool).toHaveBeenCalledTimes(1);
});
it('accepts a draft only on the requested recovery round and checks permission again before writing',async()=>{
 const draft={...turn(),htmlDraft:{name:'fixture.html',content:'fixture'}};
 const ordinary=options({route:cliRoute,tools:[writer],runModel:async()=>draft});
 await expect(runAgentLoop(ordinary)).rejects.toThrow();expect(ordinary.executeTool).not.toHaveBeenCalled();
 const o=options({route:cliRoute,tools:[writer],htmlRequested:()=>true,authorizeTool:()=>{throw Error('revoked');},
  runModel:async input=>{if(!input.htmlRecovery)throw rejected();return draft;}});
 await expect(runAgentLoop(o)).rejects.toThrow('revoked');expect(o.executeTool).not.toHaveBeenCalled();
});
it('persists before API and tool dispatch, pairs all calls and persists before next model',async()=>{
 const events:string[]=[],snapshots:AgentCheckpoint[]=[];const o=options({persist:async(s)=>{events.push('persist');snapshots.push(structuredClone(s));},runModel:vi.fn(async()=>{events.push('model');return events.filter(x=>x==='model').length===1?turn([call()]):turn();}),executeTool:vi.fn(async()=>{events.push('tool');return 'ok';})});
 const result=await runAgentLoop(o);expect(result.text).toBe('done');expect(result.usage).toMatchObject({modelCalls:2,toolCalls:1});expect(events.indexOf('persist')).toBeLessThan(events.indexOf('model'));expect(events[events.indexOf('tool')-1]).toBe('persist');
 expect(snapshots.some(s=>s.receipts[0]?.status==='executing')).toBe(true);expect(result.state.nativeHistory).toContainEqual({type:'function_call_output',call_id:'c1',output:'ok'});
});
it('does not make any API call if initial checkpoint commit fails',async()=>{const o=options({persist:async()=>{throw Error('disk unavailable');}});await expect(runAgentLoop(o)).rejects.toThrow('disk unavailable');expect(o.runModel).not.toHaveBeenCalled();});
it('validates the full batch before any effect',async()=>{
 for(const calls of [[call(),{...call('c2'),arguments:'{'}],[call(),call('c1','other')]]){const o=options({runModel:async()=>turn(calls)});await expect(runAgentLoop(o)).rejects.toThrow();expect(o.executeTool).not.toHaveBeenCalled();}
});
it('fresh read call IDs read again while repeated write intent reuses a receipt',async()=>{
 for(const effect of ['read','artifact'] as const){let count=0;const o=options({tools:[{...tool,effect}],runModel:async()=>++count<3?turn([call('c'+count)]):turn()});await runAgentLoop(o);expect(o.executeTool).toHaveBeenCalledTimes(effect==='read'?2:1);}
});
it('rejects reuse of a settled native call ID before another batch executes',async()=>{
 let count=0;const o=options({runModel:async()=>++count<3?turn([call('c1',String(count))]):turn()});await expect(runAgentLoop(o)).rejects.toThrow('ID');expect(o.executeTool).toHaveBeenCalledTimes(1);
});
it('resumes a half-settled batch from durable receipts without replaying its first write',async()=>{
 let saved!:AgentCheckpoint;const controller=new AbortController(),usage={modelCalls:0,toolCalls:0},effects:string[]=[];
 const first=options({usage,signal:controller.signal,runModel:async()=>turn([call('c1','one'),call('c2','two')]),executeTool:async c=>{effects.push(c.id);return 'result-'+c.id;},persist:async s=>{saved=structuredClone(s);if(s.receipts[0]?.status==='complete')controller.abort();}});
 await expect(runAgentLoop(first)).rejects.toThrow();expect(effects).toEqual(['c1']);expect(saved.pendingCalls).toHaveLength(2);
 const resumed=options({usage,checkpoint:saved,executeTool:async c=>{effects.push(c.id);return 'result-'+c.id;}});const result=await runAgentLoop(resumed);expect(effects).toEqual(['c1','c2']);expect(result.state.nativeHistory.filter(i=>i.type==='function_call_output')).toEqual([{type:'function_call_output',call_id:'c1',output:'result-c1'},{type:'function_call_output',call_id:'c2',output:'result-c2'}]);expect(usage).toMatchObject({modelCalls:2,toolCalls:2});
});
it('quarantines unknown side effects on failure and on restart without dispatching more work',async()=>{
 let saved!:AgentCheckpoint;const first=options({runModel:async()=>turn([call()]),executeTool:async()=>{throw Error('lost acknowledgement');},persist:async s=>{saved=structuredClone(s);}});await expect(runAgentLoop(first)).rejects.toMatchObject({code:'TOOL_OUTCOME_UNKNOWN'});expect(saved.receipts[0].status).toBe('unknown');
 for(const status of ['unknown','executing'] as const){const copy=structuredClone(saved);copy.receipts[0].status=status;const o=options({checkpoint:copy,persist:async s=>{saved=structuredClone(s);}});await expect(runAgentLoop(o)).rejects.toMatchObject({code:'TOOL_OUTCOME_UNKNOWN'});expect(o.executeTool).not.toHaveBeenCalled();expect(o.runModel).not.toHaveBeenCalled();expect(saved.receipts[0].status).toBe('unknown');}
});
it('quarantines only legacy desktop receipts that reported an unknown outcome inside a completed result',async()=>{
 const {state}=await runAgentLoop(options());
 state.completed=false;
 for(const [name,status,blocked] of [['workday_desktop','unknown',true],['workday_desktop','changed',false],['other','unknown',false]] as const){
  state.receipts=[{key:'a'.repeat(64),callId:'last',name,arguments:'{"action":"click"}',effect:'external',status:'complete',result:JSON.stringify({status})}];
  const resumed=options({checkpoint:state});
  if(blocked){
   await expect(runAgentLoop(resumed)).rejects.toMatchObject({code:'TOOL_OUTCOME_UNKNOWN'});
   expect(resumed.runModel).not.toHaveBeenCalled();
  }else expect((await runAgentLoop(resumed)).text).toBe('done');
  expect(resumed.executeTool).not.toHaveBeenCalled();
 }
});
it('accepts user input and its ID atomically, preserving each exactly once through restart',async()=>{
 let saved!:AgentCheckpoint;const entry={id:'input-1',message:{role:'user' as const,content:[{type:'text' as const,text:'steer'}]}};const takeInput=vi.fn(async()=>[entry]);const first=options({takeInput,persist:async s=>{saved=structuredClone(s);},runModel:async()=>{throw Error('request interrupted');}});await expect(runAgentLoop(first)).rejects.toThrow('request interrupted');expect(saved.acceptedInputIds).toEqual(['input-1']);
 const runModel=vi.fn(async()=>turn());const resumed=await runAgentLoop(options({checkpoint:saved,usage:first.usage,takeInput,runModel,messages:[{role:'user',content:[{type:'text',text:'must not reseed'}]}]}));expect(runModel).toHaveBeenCalledOnce();expect(resumed.state.nativeHistory.filter(i=>i.role==='user')).toHaveLength(2);expect(JSON.stringify(resumed.state.nativeHistory)).not.toContain('must not reseed');expect(JSON.stringify(resumed.state.nativeHistory).match(/steer/g)).toHaveLength(1);expect(resumed.state.acceptedInputIds).toEqual(['input-1']);
});
it('rejects route changes without mixing private native continuation between sources',async()=>{
 const first=await runAgentLoop(options());for(const change of [{sourceId:'other'},{sourceVersion:2},{modelId:'other'},{protocol:'chat-completions' as const}]){const o=options({checkpoint:first.state,route:{...first.state.route,...change}});await expect(runAgentLoop(o)).rejects.toMatchObject({code:'ROUTE_CHANGED'});expect(o.runModel).not.toHaveBeenCalled();}
});
it('finishes an extended tool chain past the previous round, model and tool limits and keeps counting',async()=>{
 const usage={modelCalls:0,toolCalls:0};
 const o=options({usage,runModel:async()=>usage.modelCalls<=35?
  turn(Array.from({length:6},(_,i)=>{const id=usage.modelCalls+'-'+i;return call(id,id);})):turn(),
  persist:async()=>{}});
 const reply=await runAgentLoop(o);
 expect(reply.text).toBe('done');
 expect(reply.state.receipts).toHaveLength(210);
 expect(usage).toEqual({modelCalls:36,toolCalls:210});
 expect((await runAgentLoop(options({usage}))).text).toBe('done');
 expect(usage.modelCalls).toBe(37);
});
it('steers repeated completed writes toward an alternative without repeating the side effect',async()=>{
 let round=0;
 const o=options({runModel:async input=>{
  if(++round<3)return turn([call('write-'+round)]);
  expect(input.instructions).toContain('reused completed results');
  expect(input.tools).toEqual([tool]);
  return turn();
 }});
 expect((await runAgentLoop(o)).text).toBe('done');
 expect(o.executeTool).toHaveBeenCalledOnce();
});
it('keeps manual cancellation responsive while a model is silent',async()=>{
 const controller=new AbortController();
 const o=options({signal:controller.signal,runModel:()=>new Promise(()=>{queueMicrotask(()=>controller.abort());})});
 await expect(runAgentLoop(o)).rejects.toMatchObject({name:'AbortError'});
 expect(o.executeTool).not.toHaveBeenCalled();
});
it('fails closed when intent persistence fails or authorization is revoked between tools',async()=>{
 const noCommit=options({runModel:async()=>turn([call()]),persist:async s=>{if(s.receipts.length)throw Error('intent commit failed');}});await expect(runAgentLoop(noCommit)).rejects.toThrow('intent commit failed');expect(noCommit.executeTool).not.toHaveBeenCalled();
 let revoked=false;const o=options({runModel:async()=>turn([call('c1','one'),call('c2','two')]),authorize:()=>{if(revoked)throw Error('revoked');},executeTool:vi.fn(async()=>{revoked=true;return 'written';})});await expect(runAgentLoop(o)).rejects.toThrow('revoked');expect(o.executeTool).toHaveBeenCalledOnce();
});
it('deduplicates identical write intent within a batch and preserves both call/result pairs',async()=>{
 let count=0;const o=options({runModel:async()=>++count===1?turn([call('c1'),call('c2')]):turn()});const result=await runAgentLoop(o);expect(o.executeTool).toHaveBeenCalledOnce();expect(result.state.nativeHistory.filter(i=>i.type==='function_call_output')).toHaveLength(2);expect(result.usage.toolCalls).toBe(1);
});
it('treats read failures as bounded tool results and blocks any new dispatch after stop',async()=>{
 let count=0;const o=options({tools:[{...tool,effect:'read'}],runModel:async()=>++count===1?turn([call()]):turn(),executeTool:async()=>{throw Error('private failure text');}});const result=await runAgentLoop(o);expect(result.state.receipts[0].status).toBe('complete');expect(result.state.receipts[0].result).toContain('TOOL_FAILED');expect(result.state.receipts[0].result).not.toContain('private failure');
 const controller=new AbortController();controller.abort();const stopped=options({signal:controller.signal});await expect(runAgentLoop(stopped)).rejects.toThrow();expect(stopped.persist).not.toHaveBeenCalled();expect(stopped.runModel).not.toHaveBeenCalled();
});
it('returns only the final candidate after tool commentary, including completed checkpoint resume',async()=>{
 const report=JSON.stringify({candidateHash:'a'.repeat(64),verdict:'pass',findings:[]});let rounds=0;const o=options({tools:[{...tool,effect:'read'}],runModel:async()=>++rounds===1?{...turn([call()]),text:'I will check the evidence.'}:{...turn(),text:report,nativeOutput:[{type:'message',role:'assistant',content:[{type:'output_text',text:report}]}]}});
 const completed=await runAgentLoop(o);expect(completed.text).toBe(report);expect(completed.state.text).toBe(report);const resume=options({checkpoint:completed.state});const same=await runAgentLoop(resume);expect(same.text).toBe(report);expect(resume.runModel).not.toHaveBeenCalled();
});
it('projects stage tools per request and rejects mixed bootstrap/business batches before any dispatch',async()=>{
 const loader={...tool,name:'load',effect:'read' as const};let loaded=false;
 const o=options({tools:[loader,tool],prepare:async()=>({instructions:'stage',tools:loaded?[loader,tool]:[loader]}),executeTool:vi.fn(async()=>{loaded=true;return 'loaded';}),runModel:async()=>turn([{...call('load'),name:'load'},call('business')])} as any);
 await expect(runAgentLoop(o)).rejects.toThrow();expect(o.executeTool).not.toHaveBeenCalled();
});
it('opens business tools only on the request after a completed load receipt and enforces completion',async()=>{
 const loader={...tool,name:'load',effect:'read' as const};let loaded=false,round=0;
 const o=options({tools:[loader,tool],prepare:async()=>({instructions:loaded?'ready':'load first',tools:loaded?[loader,tool]:[loader]}),validateComplete:async()=>{if(!loaded)throw Error('entry not loaded');},executeTool:async()=>{loaded=true;return 'loaded';},runModel:async(input:any)=>{round++;if(round===1){expect(input.tools.map((t:any)=>t.name)).toEqual(['load']);return turn([{...call('load'),name:'load'}]);}expect(input.nativeHistory).toContainEqual({type:'function_call_output',call_id:'load',output:'loaded'});expect(input.tools.map((t:any)=>t.name)).toEqual(['load','write']);return turn();}} as any);
 expect((await runAgentLoop(o)).usage.modelCalls).toBe(2);
 await expect(runAgentLoop(options({validateComplete:async()=>{throw Error('entry not loaded');}} as any))).rejects.toThrow('entry not loaded');
});
it('rechecks permission before replaying a completed receipt',async()=>{
 let count=0;const o=options({authorizeTool:async()=>{if(count>1)throw Error('disabled');},runModel:async()=>++count<3?turn([call('c'+count)]):turn()} as any);
 await expect(runAgentLoop(o)).rejects.toThrow('disabled');expect(o.executeTool).toHaveBeenCalledTimes(1);
});
