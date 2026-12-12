import {expect,it,vi} from 'vitest';
import {runAgentLoop} from '../../src/main/cowork/agent-loop';
import type {AgentCheckpoint, AgentLoopOptions, ModelTurnInput, ModelTurnResult, RuntimeTool, RuntimeToolCall} from '../../src/main/cowork/runtime-contracts';
import {AppError} from '../../src/main/validation';

const read: RuntimeTool = {name:'workday_tasks_list',description:'fixture',effect:'read',parameters:{type:'object',properties:{},additionalProperties:false}};
const memory='workday_working_memory';
const protocols=['responses','chat-completions'] as const;
type Protocol=typeof protocols[number];
function options(protocol:Protocol,extra:Partial<AgentLoopOptions>):AgentLoopOptions {
 return {route:{sourceId:'source',sourceVersion:1,modelId:'model',protocol},baseUrl:'https://fixture.invalid',secret:'',instructions:'fixture',messages:[{role:'user',content:[{type:'text',text:'original user requirement'}]}],
  tools:[read],workingMemory:true,signal:new AbortController().signal,budget:{maxModelCalls:15,maxToolCalls:15,maxAgentRounds:15,maxDurationMs:60000},usage:{modelCalls:0,toolCalls:0},operationScope:'work:author',deadline:Date.now()+60000,
  persist:async()=>{},authorize:()=>{},executeTool:vi.fn(async()=>'sensitive specific source text'),...extra};
}
const call=(name:string,id:string,args:Record<string,unknown>={}):RuntimeToolCall=>({id,name,arguments:JSON.stringify(args)});
function turn(protocol:Protocol,calls:RuntimeToolCall[]=[]):ModelTurnResult {
 const text=calls.length?'':'done';
 const nativeOutput=protocol==='responses'?calls.length?calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:c.arguments})):[{role:'assistant',content:text}]:
  [{role:'assistant',content:text,...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}}))}:{})}];
 return {text,calls,nativeOutput};
}
function last(input:ModelTurnInput){const item=input.nativeHistory.at(-1)!;return JSON.parse(String(item.output??item.content));}
function steps(protocol:Protocol,after:(input:ModelTurnInput,step:number,group:string)=>ModelTurnResult,observed?:ModelTurnInput[]) {
 let step=0, group='';
 return async(input:ModelTurnInput)=>{
  observed?.push(structuredClone({...input,signal:undefined} as unknown as ModelTurnInput));
  step++;
  if(step===1){expect(input.tools.map(t=>t.name)).toContain(memory);return turn(protocol,[call(read.name,'read-1')]);}
  if(step===2)return turn(protocol,[call(memory,'list',{action:'list'})]);
  if(step===3){const listing=last(input);group=listing.groups[0].id;return turn(protocol,[call(memory,'fold',{action:'fold',revision:listing.revision,group,summary:'read calendar evidence'})]);}
  return after(input,step,group);
 };
}
for(const protocol of protocols){
 it('folds and restores an entire '+protocol+' batch without changing original evidence',async()=>{
  const o=options(protocol,{runModel:steps(protocol,(input,step,group)=>{
   expect(JSON.stringify(input.nativeHistory)).toContain('original user requirement');
   if(step===4){expect(JSON.stringify(input.nativeHistory)).not.toContain('sensitive specific source text');expect(JSON.stringify(input.nativeHistory)).toContain('read calendar evidence');
    return turn(protocol,[call(memory,'expand',{action:'expand',revision:last(input).revision,group})]);}
   expect(JSON.stringify(input.nativeHistory)).toContain('sensitive specific source text');return turn(protocol);
  })});
  const result=await runAgentLoop(o);
  expect(o.executeTool).toHaveBeenCalledOnce();
  expect(JSON.stringify(result.state.nativeHistory)).toContain('sensitive specific source text');
 });
 it('reverts only an explicitly rejected '+protocol+' edit, without issuing another request',async()=>{
  let cp!:AgentCheckpoint;const inputs:ModelTurnInput[]=[];
  const o=options(protocol,{persist:async s=>{cp=s;},runModel:steps(protocol,()=>{throw new AppError('MODEL_INPUT_REJECTED','invalid input');},inputs)});
  await expect(runAgentLoop(o)).rejects.toMatchObject({code:'MODEL_INPUT_REJECTED'});
  expect(inputs).toHaveLength(4);
  await runAgentLoop(options(protocol,{checkpoint:cp,usage:o.usage,runModel:async input=>{
   expect(JSON.stringify(input.nativeHistory)).toContain('sensitive specific source text');return turn(protocol);
  }}));
 });
}
it('withholds memory until the host explicitly opens the Skill gate',async()=>{
 const o=options('responses',{prepare:async()=>({tools:[read],instructions:'gate closed'}),runModel:async input=>{expect(input.tools.map(t=>t.name)).not.toContain(memory);return turn('responses');}});
 await runAgentLoop(o);
});
it('passes an oversized tool result through the scoped host pager before truncation',async()=>{
 let n=0;const pager=vi.fn(async()=>'fixture-page-reference');
 const o=options('responses',{workingMemory:false,pageToolResult:pager,executeTool:async()=>'x'.repeat(160000),runModel:async input=>{
  if(++n===1)return turn('responses',[call(read.name,'large')]);expect(input.nativeHistory.at(-1)?.output).toEqual('fixture-page-reference');return turn('responses');
 }});
 await runAgentLoop(o);expect(pager).toHaveBeenCalledOnce();
});

it('invalidates a pending fold before sending a newly accepted user supplement',async()=>{
 let supplement=false;
 const result=await runAgentLoop(options('responses',{
  persist:async cp=>{if(cp.workingMemory?.pending)supplement=true;},
  takeInput:async()=>supplement?[{id:'input-2',message:{role:'user',content:[{type:'text',text:'new user constraint'}]}}]:[],
  runModel:steps('responses',input=>{const history=JSON.stringify(input.nativeHistory);
   expect(history).toContain('new user constraint');expect(history).toContain('sensitive specific source text');return turn('responses');
  })
 }));
 expect(result.state.acceptedInputIds).toEqual(['input-2']);expect(result.state.workingMemory?.accepted).toEqual({});
});
it('preserves a pending edit on an ambiguous disconnect and restores the same candidate on manual resume',async()=>{
 let cp!:AgentCheckpoint;
 const first=options('responses',{persist:async s=>{cp=s;},runModel:steps('responses',()=>{throw new AppError('REMOTE','connection lost');})});
 await expect(runAgentLoop(first)).rejects.toMatchObject({code:'REMOTE'});
 expect(Object.values(cp.workingMemory!.pending!)).toEqual(['read calendar evidence']);
 const result=await runAgentLoop(options('responses',{checkpoint:cp,usage:first.usage,runModel:async input=>{
  expect(JSON.stringify(input.nativeHistory)).not.toContain('sensitive specific source text');return turn('responses');
 }}));
 expect(Object.values(result.state.workingMemory!.accepted)).toEqual(['read calendar evidence']);
});
it('refuses original bytes when permission changes between an expand and its next model request',async()=>{
 let attempts=0,readChecks=0,cp!:AgentCheckpoint;
 const o=options('responses',{persist:async state=>{cp=state;},authorizeTool:async c=>{
  if(c.name===read.name&&++readChecks===3)throw new AppError('PERMISSION','revoked');
 },runModel:steps('responses',(input,_step,group)=>{attempts++;return turn('responses',[call(memory,'expand',{action:'expand',revision:last(input).revision,group})]);})});
 await expect(runAgentLoop(o)).rejects.toMatchObject({code:'PERMISSION'});expect(attempts).toBe(1);
 expect(cp.workingMemory?.pending).toBeUndefined();expect(Object.values(cp.workingMemory!.accepted)).toEqual(['read calendar evidence']);
});
it('reuses the saved role view in a new work without granting reads of the old source',async()=>{
 const first=await runAgentLoop(options('responses',{runModel:steps('responses',()=>turn('responses'))}));const saved=first.state;
 const group=saved.workingMemory!.groups[0];
 let calls=0;
 await runAgentLoop(options('responses',{initialHistory:saved.nativeHistory,initialWorkingMemory:saved.workingMemory,operationScope:'a-new-work:author',
  runModel:async input=>{expect(JSON.stringify(input.nativeHistory)).not.toContain('sensitive specific source text');
   if(++calls===1)return turn('responses',[call(memory,'wrong-work',{action:'expand',revision:saved.workingMemory!.revision,group:group.id})]);
   expect(last(input)).toMatchObject({ok:false});return turn('responses');
  }}));
});
it('does not fold Skill, review, writes, page references or media',async()=>{
 const names=['workday_skill_read','workday_artifact_write','workday_media_generate','workday_browser','workday_artifact_read','workday_read_result_page','workday_tasks_list'];
 const tools=names.map(name=>({...read,name,effect:name==='workday_artifact_write'?'artifact' as const:'read' as const}));
 let step=0;
 const result=await runAgentLoop(options('responses',{tools,messages:[{role:'user',content:[{type:'text',text:'review candidate hash'}]}],
  executeTool:async c=>c.name==='workday_tasks_list'?'{"sha256":"artifact-identity"}':'protected',
  runModel:async input=>{
   if(step<names.length){const name=names[step++];return turn('responses',[call(name,'p'+step)]);}
   if(step++===names.length)return turn('responses',[call(memory,'list',{action:'list'})]);
   expect(last(input).groups).toEqual([]);expect(JSON.stringify(input.nativeHistory)).toContain('review candidate hash');return turn('responses');
  }}));
 expect(result.state.workingMemory?.groups).toHaveLength(0);
});
it('a paged side effect remains settled across a failed pager and an explicit resume',async()=>{
 let cp!:AgentCheckpoint,round=0;
 const write={...read,name:'write',effect:'artifact' as const};
 const first=options('responses',{tools:[write],workingMemory:false,persist:async state=>{cp=state;},pageToolResult:async()=>{throw Error('disk full');},
  runModel:async()=>{if(++round===1)return turn('responses',[call('write','w1')]);throw Error('disconnected');}});
 await expect(runAgentLoop(first)).rejects.toThrow('disconnected');
 expect(cp.receipts[0]).toMatchObject({status:'complete'});expect(cp.receipts[0].result).toContain('RESULT_UNAVAILABLE');
 let step=0;
 const resumed=options('responses',{checkpoint:cp,tools:[write],workingMemory:false,runModel:async()=>++step===1?turn('responses',[call('write','w2')]):turn('responses')});
 await runAgentLoop(resumed);expect(first.executeTool).toHaveBeenCalledOnce();expect(resumed.executeTool).not.toHaveBeenCalled();
});

it('offers a fold while the canonical checkpoint is still below its item limit and keeps original messages',async()=>{
 const prior=Array.from({length:1510},(_,i)=>({role:'user',content:'retained-'+i}));let step=0;
 const o=options('responses',{initialHistory:prior,runModel:async input=>{
  if(++step===1)return turn('responses',[call(read.name,'evidence')]);
  if(step===2){expect(input.instructions).toContain('approaching its storage limit');return turn('responses',[call(memory,'list-near-limit',{action:'list'})]);}
  if(step===3){const list=last(input);return turn('responses',[call(memory,'compact-near-limit',{action:'fold',group:list.groups[0].id,revision:list.revision,summary:'previously verified evidence'})]);}
  expect(JSON.stringify(input.nativeHistory)).not.toContain('sensitive specific source text');expect(input.nativeHistory).toContainEqual(prior[0]);return turn('responses');
 }});
 const result=await runAgentLoop(o);expect(result.state.nativeHistory).toContainEqual(prior.at(-1));
 expect(JSON.stringify(result.state.nativeHistory)).toContain('sensitive specific source text');
});
it('hydrates the private model input without persisting a transient page',async()=>{
 let n=0;const snapshots:AgentCheckpoint[]=[];
 const result=await runAgentLoop(options('responses',{persist:async s=>{snapshots.push(s);},hydrateHistory:async history=>{
  if(history.length>1)history.push({role:'assistant',content:'transient authorized page'});return history;
 },runModel:async input=>{if(++n===1)return turn('responses',[call(read.name,'read-evidence')]);expect(JSON.stringify(input.nativeHistory)).toContain('transient authorized page');return turn('responses');}}));
 expect(JSON.stringify([...snapshots,result.state])).not.toContain('transient authorized page');
});

for(const protocol of protocols){
 it('uses the last accepted summary after a later expansion is rejected over '+protocol,async()=>{
  let saved!:AgentCheckpoint;
  const first=options(protocol,{persist:async state=>{saved=state;},runModel:steps(protocol,(input,step,group)=>{
   if(step===4)return turn(protocol,[call(memory,'open-back',{action:'expand',revision:last(input).revision,group})]);
   expect(JSON.stringify(input.nativeHistory)).toContain('sensitive specific source text');
   throw new AppError('MODEL_INPUT_REJECTED','invalid input');
  })});
  await expect(runAgentLoop(first)).rejects.toMatchObject({code:'MODEL_INPUT_REJECTED'});
  await runAgentLoop(options(protocol,{checkpoint:saved,usage:first.usage,runModel:async input=>{
   const native=JSON.stringify(input.nativeHistory);expect(native).not.toContain('sensitive specific source text');expect(native).toContain('read calendar evidence');return turn(protocol);
  }}));
 });
 it('a malformed '+protocol+' native batch cannot become a foldable group',async()=>{
  let step=0;const o=options(protocol,{runModel:async input=>{
   if(++step===1){const calls=[call(read.name,'source')],bad=turn(protocol,calls);
    if(protocol==='responses')bad.nativeOutput[0].call_id='orphan-id';
    else bad.nativeOutput=[{role:'assistant',tool_calls:[{id:'orphan-id',type:'function',function:{name:read.name,arguments:'{}'}}]}];
    return bad;
   }
   if(step===2)return turn(protocol,[call(memory,'list',{action:'list'})]);
   expect(last(input).groups).toEqual([]);return turn(protocol);
  }});
  await runAgentLoop(o);
 });
}
it('rejects a stale revision without dropping or replacing the current evidence',async()=>{
 let step=0;
 const o=options('responses',{runModel:async input=>{
  if(++step===1)return turn('responses',[call(read.name,'read')]);
  if(step===2)return turn('responses',[call(memory,'list',{action:'list'})]);
  if(step===3){const listing=last(input);return turn('responses',[call(memory,'bad',{action:'fold',revision:listing.revision-1,group:listing.groups[0].id,summary:'discard this'})]);}
  expect(last(input)).toMatchObject({ok:false,code:'STALE_REVISION'});expect(JSON.stringify(input.nativeHistory)).toContain('sensitive specific source text');return turn('responses');
 }});
 const {state}=await runAgentLoop(o);expect(state.workingMemory!.accepted).toEqual({});
});
