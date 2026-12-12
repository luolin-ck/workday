import {createHash} from 'node:crypto';
import {byteLength,canonical,isRecord,MODEL_LIMITS,validateToolBatch} from '../chat/model-validation';
import {requireThat} from '../validation';
import type {AgentCheckpoint,MemoryGroup,NativeItem,RuntimeTool,RuntimeToolCall,WorkingMemoryState} from './runtime-contracts';

export const memoryTool:RuntimeTool={
 name:'workday_working_memory',effect:'read',
 description:'List completed read-only evidence groups. Fold one group into a short assistant summary or expand it to restore its original evidence on the next turn. Supply the listed group ID and current revision for either edit. User instructions, Skill evidence, deliverables and writes stay outside these groups.',
 parameters:{type:'object',properties:{action:{type:'string',enum:['list','fold','expand']},group:{type:'string',maxLength:64},
  revision:{type:'integer',minimum:0},summary:{type:'string',minLength:1,maxLength:1200}},required:['action'],additionalProperties:false},
};

export const emptyMemory=():WorkingMemoryState=>({revision:0,groups:[],accepted:{}});
const digest=(items:NativeItem[])=>createHash('sha256').update(canonical(items)).digest('hex');

// Only host-owned read operations with durable, bounded text qualify. A newly added
// tool must opt in here after its source permissions and the lifetime of its output are reviewed.
const foldableReads=new Set(['workday_time','workday_tasks_list','workday_project_read','workday_knowledge','workday_dingtalk_read']);

function pairedCalls(items:NativeItem[],protocol:AgentCheckpoint['route']['protocol']):RuntimeToolCall[]|undefined {
 const calls:RuntimeToolCall[]=[],results:string[]=[];
 if(protocol==='responses'){
  let inResults=false;
  for(const item of items){
   if(item.type==='function_call_output'&&typeof item.call_id==='string'&&typeof item.output==='string'){inResults=true;results.push(item.call_id);}
   else if(!inResults&&item.type==='function_call'&&typeof item.call_id==='string'&&typeof item.name==='string'&&typeof item.arguments==='string')calls.push({id:item.call_id,name:item.name,arguments:item.arguments});
   else if(item.type!=='reasoning'||inResults||calls.length)return;
  }
 }else{
  const [assistant,...outputs]=items;
  if(assistant?.role!=='assistant'||assistant.content||!Array.isArray(assistant.tool_calls))return;
  for(const fn of assistant.tool_calls){
   if(!isRecord(fn)||fn.type!=='function'||typeof fn.id!=='string'||!isRecord(fn.function)||typeof fn.function.name!=='string'||typeof fn.function.arguments!=='string')return;
   calls.push({id:fn.id,name:fn.function.name,arguments:fn.function.arguments});
  }
  for(const item of outputs){if(item.role!=='tool'||typeof item.tool_call_id!=='string'||typeof item.content!=='string')return;results.push(item.tool_call_id);}
 }
 if(!calls.length||calls.length!==results.length||new Set(results).size!==results.length||calls.some((call,i)=>call.id!==results[i]||!foldableReads.has(call.name)))return;
 return calls;
}
function verifiedItems(state:AgentCheckpoint,group:MemoryGroup) {
 if(!Number.isSafeInteger(group.start)||group.start<0||!Number.isSafeInteger(group.count)||group.count<2||group.count>MODEL_LIMITS.historyItems||group.start+group.count>state.nativeHistory.length)return;
 const items=state.nativeHistory.slice(group.start,group.start+group.count);
 if(digest(items)!==group.id||!pairedCalls(items,state.route.protocol))return;
 return items;
}

export function recordEvidence(state:AgentCheckpoint,scope:string,start:number,tools:RuntimeTool[],results:string[]){
 const memory=state.workingMemory;
 if(!memory||memory.groups.length>=200||tools.some(tool=>tool.effect!=='read'||tool.interactiveGeneration||!foldableReads.has(tool.name)))return;
 // Keep capability-backed page references, artifact identities, media and grant evidence intact.
 if(results.some(result=>/data:(?:image|application|audio|video)\/|"(?:artifactId|sha256|loadReceipt|candidateHash|pageId|resultRef|evidenceRef|image_url)"\s*:/i.test(result)))return;
 const items=state.nativeHistory.slice(start),calls=pairedCalls(items,state.route.protocol);
 if(!calls||calls.length!==tools.length||calls.some((call,i)=>call.name!==tools[i].name))return;
 memory.groups.push({id:digest(items),scope,start,count:items.length,names:calls.map(call=>call.name)});
 memory.revision++;
}

export function projectMemory(state:AgentCheckpoint):NativeItem[]{
 const memory=state.workingMemory;
 if(!memory)return state.nativeHistory;
 const folds=memory.pending??memory.accepted,history:NativeItem[]=[];
 let cursor=0;
 for(const group of memory.groups){
  const summary=folds[group.id];
  if(typeof summary!=='string'||!summary.trim()||byteLength(summary)>4800||group.start<cursor||!verifiedItems(state,group))continue;
  history.push(...state.nativeHistory.slice(cursor,group.start),{role:'assistant',content:'[Working memory '+group.id+': summary of completed tool evidence]\n'+summary});
  cursor=group.start+group.count;
 }
 return history.concat(state.nativeHistory.slice(cursor));
}

async function authorizeExpansion(state:AgentCheckpoint,group:MemoryGroup,scope:string,offered:RuntimeTool[],authorizeTool?:(call:RuntimeToolCall,args:Record<string,unknown>)=>Promise<void>){
 requireThat(group.scope===scope,'请在本次工作重新读取原资料','PERMISSION');
 const items=verifiedItems(state,group);
 requireThat(items,'历史证据已变化，请重新读取','CONFLICT');
 const calls=pairedCalls(items,state.route.protocol)!;
 const parameters=validateToolBatch(calls,offered);
 for(const [i,call] of calls.entries()){
  requireThat(offered.some(tool=>tool.name===call.name&&tool.effect==='read'),'原读取权限已变化','PERMISSION');
  await authorizeTool?.(call,parameters[i]!);
 }
}

export async function verifyPendingExpansions(state:AgentCheckpoint,scope:string,offered:RuntimeTool[],authorizeTool?:(call:RuntimeToolCall,args:Record<string,unknown>)=>Promise<void>){
 const memory=state.workingMemory;
 if(!memory?.pending)return;
 for(const group of memory.groups){
  if(group.id in memory.accepted&&!(group.id in memory.pending))await authorizeExpansion(state,group,scope,offered,authorizeTool);
 }
}

export async function editMemory(state:AgentCheckpoint,scope:string,args:Record<string,unknown>,offered:RuntimeTool[],authorizeTool?:(call:RuntimeToolCall,args:Record<string,unknown>)=>Promise<void>){
 const memory=state.workingMemory!;
 const view=memory.pending??memory.accepted;
 if(args.action==='list')return JSON.stringify({revision:memory.revision,groups:memory.groups.map(g=>({id:g.id,tools:g.names,folded:g.id in view,canExpandHere:g.scope===scope}))});
 if(args.revision!==memory.revision)return JSON.stringify({ok:false,code:'STALE_REVISION',revision:memory.revision});
 const group=memory.groups.find(g=>g.id===args.group);
 const items=group&&verifiedItems(state,group);
 if(!items||!group)return JSON.stringify({ok:false,code:'UNKNOWN_GROUP',revision:memory.revision});
 const next={...view};
 if(args.action==='fold'){
  if(typeof args.summary!=='string'||!args.summary.trim()||byteLength(args.summary)>4800)return JSON.stringify({ok:false,code:'INVALID_SUMMARY',revision:memory.revision});
  next[group.id]=args.summary.trim();
 }else{
  // Grant scope and evidence lifetime may be narrower than a conversation. Across
  // work boundaries the original read must be issued again against the current host.
  await authorizeExpansion(state,group,scope,offered,authorizeTool);
  delete next[group.id];
 }
 memory.pending=next;memory.revision++;delete memory.rejection;
 return JSON.stringify({ok:true,revision:memory.revision});
}

export function invalidateMemoryEdit(state:AgentCheckpoint,reason?:'MODEL_INPUT_REJECTED'){
 const memory=state.workingMemory;
 if(!memory)return;
 delete memory.pending;memory.revision++;
 if(reason)memory.rejection=reason;
}
