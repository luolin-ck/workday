import {createHash,randomUUID} from 'node:crypto';
import {maxReplyActivities,publicModelActivity} from '../../shared/chat-stream';
import type {AgentCheckpoint,AgentLoopOptions,AgentLoopResult,RuntimeTool,RuntimeToolCall,ToolReceipt} from './runtime-contracts';
import {appendToolResults,runModelTurn,toNativeMessages} from '../chat/model-adapter';
import {boundedString,byteLength,canonical,ensureFreshCallIds,MODEL_LIMITS,toolRegistry,validateToolBatch} from '../chat/model-validation';
import {AppError,requireThat} from '../validation';
import {WorkTimeLimit} from './work-duration';
import {askTool,retryLink,waitingReceipt,WorkInputRequired} from './work-question';
import {editMemory,emptyMemory,invalidateMemoryEdit,memoryTool,projectMemory,recordEvidence,verifyPendingExpansions} from './working-memory';

function operationKey(scope:string,call:RuntimeToolCall,args:Record<string,unknown>,tool:RuntimeTool){
 const {effect}=tool;
 // Consecutive clicks on the same control can be distinct actions (e.g. Next page).
 return createHash('sha256').update(canonical({scope,name:call.name,args,effect,...(effect==='read'||tool.interactiveGeneration||tool.requiresUserInput?{callId:call.id}:{})})).digest('hex');
}
function routeEqual(a:AgentCheckpoint['route'],b:AgentCheckpoint['route']){return a.sourceId===b.sourceId&&a.sourceVersion===b.sourceVersion&&a.modelId===b.modelId&&a.protocol===b.protocol;}
function waitWithSignal<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 signal.throwIfAborted();return new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}

/** No business services: the host owns authorization, transactions and tools. */
export async function runAgentLoop(options:AgentLoopOptions):Promise<AgentLoopResult>{
 const {usage,budget}=options;toolRegistry(options.tools);
 requireThat(Number.isFinite(options.deadline),'工作截止时间无效');
 const state:AgentCheckpoint=options.checkpoint?structuredClone(options.checkpoint):{route:structuredClone(options.route),nativeHistory:options.initialHistory?structuredClone(options.initialHistory):toNativeMessages(options.route.protocol,options.messages),text:'',rounds:0,receipts:[],completed:false,acceptedInputIds:[]};
 if(options.hostSystemEntry)state.hostSystemEntry=structuredClone(options.hostSystemEntry);
 if(options.workingMemory&&!state.workingMemory){
  state.workingMemory=options.initialHistory&&options.initialWorkingMemory?structuredClone(options.initialWorkingMemory):emptyMemory();
  delete state.workingMemory.pending;
 }
 requireThat(routeEqual(state.route,options.route),'模型源、版本或协议已改变，请建立新的工作段','ROUTE_CHANGED');
 requireThat(Number.isInteger(state.rounds)&&state.rounds>=0&&Array.isArray(state.receipts)&&Array.isArray(state.acceptedInputIds)&&new Set(state.acceptedInputIds).size===state.acceptedInputIds.length,'工作检查点无效');
 for(const value of [usage.modelCalls,usage.toolCalls])requireThat(Number.isInteger(value)&&value>=0,'工作用量无效');
 const deadline=options.currentDeadline??(()=>options.deadline),deadlineController=new AbortController();
 let deadlineTimer:ReturnType<typeof setTimeout>|undefined;
 const checkDeadline=()=>{
  const remaining=deadline()-Date.now();
  if(remaining<=0){deadlineController.abort();return;}
  deadlineTimer=setTimeout(checkDeadline,Math.min(2147483647,remaining));deadlineTimer.unref?.();
 };
 checkDeadline();
 const signal=AbortSignal.any([options.signal,deadlineController.signal]);
 try{
 const boundary=()=>{options.signal.throwIfAborted();if(Date.now()>=deadline()||signal.aborted)throw new WorkTimeLimit();};
 const authorize=async()=>{boundary();await options.authorize();boundary();};
 const prepare=async()=>{
  const current=options.prepare?await options.prepare(state):{instructions:options.instructions,tools:options.tools,allowWorkingMemory:true};
  if(options.workingMemory)requireThat(!current.tools.some(tool=>tool.name===memoryTool.name),'工作记忆工具名称冲突','CONFLICT');
  if(!options.workingMemory||!current.allowWorkingMemory||!current.tools.length||current.tools.length>=MODEL_LIMITS.tools)return current;
  return {...current,tools:[...current.tools,memoryTool]};
 };
 let checkpointBytes=0;
 const persist=async()=>{
  requireThat(state.nativeHistory.length<=MODEL_LIMITS.historyItems&&state.receipts.length<=200&&state.acceptedInputIds.length<=256,'工作检查点超过上限','CONTEXT_LIMIT');
  checkpointBytes=byteLength(JSON.stringify(state));
  requireThat(checkpointBytes<=MODEL_LIMITS.contextBytes,'工作上下文超过上限，请开始新的工作','CONTEXT_LIMIT');
  await options.persist(structuredClone(state),structuredClone(usage));
 };
 const unknown=()=>new AppError('TOOL_OUTCOME_UNKNOWN','上次工具调用结果未知，已停止自动重发，请先核实结果');
 const checkUnknown=async(receipts:ToolReceipt[])=>{let unresolved=false;for(const receipt of receipts){if(waitingReceipt(state,receipt))continue;requireThat(/^[a-f0-9]{64}$/.test(receipt.key)&&['executing','complete','unknown'].includes(receipt.status),'工具回执结构无效','TOOL_OUTCOME_UNKNOWN');if(receipt.status==='complete')boundedString(receipt.result,MODEL_LIMITS.toolResultBytes,'已完成工具回执缺少有效结果');if(receipt.effect!=='read'&&(receipt.status==='executing'||receipt.status==='unknown')){receipt.status='unknown';unresolved=true;}}if(unresolved){await persist();throw unknown();}};
 const acceptInput=async()=>{
  if(!options.takeInput)return;const inputs=await options.takeInput();boundary();requireThat(inputs.length<=256,'用户补充超过上限','CONTEXT_LIMIT');const seen=new Set(state.acceptedInputIds);
  for(const entry of inputs){requireThat(typeof entry.id==='string'&&entry.id.length>0&&entry.id.length<=200,'补充消息 ID 无效');if(seen.has(entry.id))continue;requireThat(entry.message.role==='user','补充消息角色无效');state.nativeHistory.push(...toNativeMessages(options.route.protocol,[entry.message]));state.acceptedInputIds.push(entry.id);seen.add(entry.id);state.completed=false;invalidateMemoryEdit(state);}
 };
 const completeBatch=async()=>{
  const calls=state.pendingCalls??[];requireThat(calls.length>0&&Array.isArray(state.pendingOutput),'待处理工具批次不完整','MODEL_PROTOCOL');requireThat(!options.prepare||state.pendingTools,'旧工具批次缺少阶段快照，请发送新请求','CONFLICT');const offered=state.pendingTools??options.tools,registry=toolRegistry(offered),args=validateToolBatch(calls,offered);
  const entries=calls.map((call,index)=>{const tool=registry.get(call.name)!;return {call,args:args[index],tool,key:operationKey(options.operationScope,call,args[index],tool)};});
  ensureFreshCallIds(calls,state.nativeHistory);await checkUnknown(state.receipts);
  const newKeys=new Set(entries.filter(entry=>!state.receipts.some(r=>r.key===entry.key&&(r.status==='complete'||waitingReceipt(state,r)))).map(entry=>entry.key));
  requireThat(usage.toolCalls+newKeys.size<=budget.maxToolCalls,'工具调用批次超过工作剩余预算','BUDGET_EXHAUSTED');
  const results:string[]=[];
  for(const entry of entries){
   await authorize();const current=await prepare(),allowed=toolRegistry(current.tools).get(entry.call.name);requireThat(allowed&&canonical(allowed)===canonical(entry.tool),'工具授权或阶段已变化','PERMISSION');await options.authorizeTool?.(entry.call,entry.args);const existing=state.receipts.find(receipt=>receipt.key===entry.key);
   if(existing?.status==='complete'){requireThat(typeof existing.result==='string','工具回执缺少已完成结果','TOOL_OUTCOME_UNKNOWN');results.push(existing.result);continue;}
   const waiting=existing&&waitingReceipt(state,existing)?state.awaiting:undefined;
   if(waiting&&!waiting.answer)throw new WorkInputRequired(waiting.question,waiting.tabId);
   if(existing&&!waiting&&existing.effect!=='read')throw unknown();
   const receipt:ToolReceipt={key:entry.key,callId:entry.call.id,name:entry.call.name,arguments:entry.call.arguments,effect:entry.tool.effect,status:'executing',...(state.pendingHtmlDraft?{origin:'structured_html'}:{})};
   if(existing)state.receipts.splice(state.receipts.indexOf(existing),1,receipt);else state.receipts.push(receipt);if(!waiting)usage.toolCalls++;
   await persist();await authorize();let result:string;
   try{result=await waitWithSignal(Promise.resolve().then(()=>{boundary();
    if(waiting?.question.kind==='question')return JSON.stringify({answer:waiting.answer});
    if(waiting?.question.kind==='browser_login'&&waiting.answer!==retryLink)return JSON.stringify({status:'skipped',textShared:false});
    return entry.call.name===memoryTool.name&&options.workingMemory
    ?editMemory(state,options.operationScope,entry.args,current.tools,options.authorizeTool)
    :options.executeTool(entry.call,entry.args,entry.key,signal);}),signal);}
   catch(error){
    if(error instanceof WorkInputRequired&&calls.length===1&&((entry.call.name===askTool.name&&error.question.kind==='question')||(entry.call.name==='workday_read_link'&&error.question.kind==='browser_login'&&error.tabId))){
     receipt.status='waiting_user';state.awaiting={question:error.question,callId:entry.call.id,tabId:error.tabId};await persist();throw error;
    }
    // An exception after dispatch cannot prove a write did not happen. A known
    // business failure must be returned by the host as a structured tool result.
    if(entry.tool.effect!=='read'){receipt.status='unknown';await persist();boundary();throw unknown();}
    boundary();result=JSON.stringify({ok:false,error:{code:'TOOL_FAILED',message:'工具读取失败，请调整请求后重试'}});
   }
   // A paging failure happens after dispatch. Persist a settled receipt even for a
   // completed write so an explicit resume can never repeat it to recover the output.
   if(options.pageToolResult&&typeof result==='string'&&entry.call.name!==memoryTool.name){
    try{result=await options.pageToolResult(result,entry.call,entry.tool,signal);}
    catch{result=JSON.stringify({ok:false,error:{code:'RESULT_UNAVAILABLE',message:'工具已返回，但结果未能保存'}});}
   }
   if(typeof result!=='string'||byteLength(result)>MODEL_LIMITS.toolResultBytes)result=JSON.stringify({ok:false,error:{code:'RESULT_LIMIT',message:'工具已返回，但结果超过可用大小上限'}});
   receipt.status='complete';receipt.result=result;delete state.awaiting;await persist();results.push(result);boundary();
  }
  if(state.pendingHtmlDraft){
   // A structured draft uses the same durable write receipt as a native tool call.
   // Only a confirmed write can end the author step. Harness verification then checks the file.
   let saved=false;
   try{const artifact=JSON.parse(results[0]).artifact;saved=typeof artifact?.id==='string'&&artifact.mime==='text/html';}catch{}
   if(!saved)state.text='HTML 草稿已生成，但文件未能保存。';
   state.nativeHistory.push({role:'assistant',content:state.text});
   state.completed=true;
   delete state.pendingHtmlDraft;
  }else{
   const start=state.nativeHistory.length;
   state.nativeHistory.push(...state.pendingOutput!,...appendToolResults(options.route.protocol,calls,results));
   if(options.workingMemory)recordEvidence(state,options.operationScope,start,entries.map(entry=>entry.tool),results);
  }
  delete state.pendingCalls;delete state.pendingOutput;delete state.pendingTools;await persist();
 };
 await authorize();await checkUnknown(state.receipts);
 if(state.pendingCalls?.length)await completeBatch();else requireThat(!state.pendingOutput,'待处理模型输出缺少调用','MODEL_PROTOCOL');
 let correctionHasPriorCommentary=false;
 for(;;){
  await authorize();await acceptInput();
  if(state.completed){await options.validateComplete?.(state);await persist();return {text:state.text,state,usage};}
  requireThat(usage.modelCalls<budget.maxModelCalls&&state.rounds<budget.maxAgentRounds,'模型调用已达到工作或节点预算','BUDGET_EXHAUSTED');
  state.rounds++;usage.modelCalls++;await persist();await authorize();
  const projection=await prepare();const offered=structuredClone(projection.tools);toolRegistry(offered);
  const memory=options.workingMemory?state.workingMemory:undefined,candidate=!!memory?.pending;
  const nearingLimit=state.nativeHistory.length>=MODEL_LIMITS.historyItems*.75||checkpointBytes>=MODEL_LIMITS.contextBytes*.75||state.receipts.length>=150;
  let instructions=memory?.groups.length&&nearingLimit&&offered.some(t=>t.name===memoryTool.name)
   ?projection.instructions+'\nThe authoritative checkpoint is approaching its storage limit. Use workday_working_memory to list and fold completed evidence before further reads. Finish the current deliverable within the remaining budget.':projection.instructions;
  if(candidate){
   try{await verifyPendingExpansions(state,options.operationScope,offered,options.authorizeTool);}
   catch(error){invalidateMemoryEdit(state);await persist();throw error;}
  }
  const canRecoverHtml=options.route.protocol==='codex-cli'&&offered.some(t=>t.name==='workday_artifact_write'&&t.effect==='artifact')&&options.htmlRequested?.()===true;
  const htmlRecovery=canRecoverHtml&&state.cliHtmlRecoveryRound===state.rounds;
  if(state.cliToolCorrectionRound===state.rounds)instructions+='\nThe previous tool selection is unavailable and was not executed. Follow only steps in Skill documents that the offered WorkDay functions can perform. Use the functions in the workday namespace directly. If an authorized source cannot be read, use available evidence or identify what is missing.'+
   (canRecoverHtml?' Save the requested HTML via workday.workday_artifact_write.':'');
  let modelHistory=structuredClone(memory?projectMemory(state):state.nativeHistory);
  if(options.hydrateHistory){modelHistory=await options.hydrateHistory(modelHistory,signal);await authorize();}
  const steering=new AbortController(),modelSignal=AbortSignal.any([signal,steering.signal]);
  const unwatch=options.watchModel?.(steering,state.acceptedInputIds);
  let result,modelActive=true;
  const itemIds=new Map<string,string>();
  const onActivity:AgentLoopOptions['onActivity']=options.onActivity?async value=>{
   if(!modelActive||modelSignal.aborted)return;
   boundary();
   const activity=publicModelActivity(value);if(!activity)return;
   if(activity.kind==='commentary'&&correctionHasPriorCommentary&&state.cliToolCorrectionRound===state.rounds)return;
   const key=activity.kind+'/'+activity.id;
   let id=itemIds.get(key);
   if(!id){if(itemIds.size>=maxReplyActivities)return;id=randomUUID();itemIds.set(key,id);}
   await options.onActivity!({...activity,id});boundary();
  }:undefined;
  try{if(steering.signal.aborted)continue;result=await waitWithSignal((options.runModel??runModelTurn)({route:options.route,baseUrl:options.baseUrl,secret:options.secret,instructions,messages:[],nativeHistory:modelHistory,tools:htmlRecovery?[]:offered,signal:modelSignal,...(htmlRecovery?{htmlRecovery:true}:{}),...(candidate?{workingMemoryCandidate:true}:{}),onActivity:htmlRecovery?undefined:onActivity,onDelta:!htmlRecovery&&options.onDelta?async text=>{if(!modelActive||modelSignal.aborted)return;boundary();await options.onDelta!(text);boundary();}:undefined}),modelSignal);if(steering.signal.aborted)continue;}
  catch(error){
   boundary();
   if(steering.signal.aborted)continue;
   if(error instanceof AppError&&error.code==='CLI_TOOL_NOT_OFFERED'&&options.route.protocol==='codex-cli'&&offered.length&&!htmlRecovery&&
    usage.toolCalls<budget.maxToolCalls&&usage.modelCalls<budget.maxModelCalls&&state.rounds<budget.maxAgentRounds){
    if(canRecoverHtml&&state.cliToolCorrectionRound!==undefined){
     state.cliHtmlRecoveryRound=state.rounds+1;await persist();continue;
    }
    if(state.cliToolCorrectionRound===state.rounds)throw error;
    correctionHasPriorCommentary=[...itemIds.keys()].some(key=>key.startsWith('commentary/'));
    state.cliToolCorrectionRound=state.rounds+1;await persist();continue;
   }
   if(candidate&&error instanceof AppError&&error.code==='MODEL_INPUT_REJECTED'){invalidateMemoryEdit(state,'MODEL_INPUT_REJECTED');await persist();}
   throw error;
  }
  finally{modelActive=false;unwatch?.();}
  await authorize();
  if(htmlRecovery)requireThat(!result.calls.length,'HTML 恢复轮返回了意外的工具调用','MODEL_PROTOCOL');
  if(result.htmlDraft){
   requireThat(htmlRecovery&&result.htmlDraft.name.toLowerCase().endsWith('.html'),'未请求此 HTML 草稿','MODEL_PROTOCOL');
   const call={id:randomUUID(),name:'workday_artifact_write',arguments:JSON.stringify(result.htmlDraft)};
   result={...result,calls:[call],nativeOutput:[]};
   state.pendingHtmlDraft=true;
  }
  validateToolBatch(result.calls,offered);ensureFreshCallIds(result.calls,state.nativeHistory);boundedString(result.text,MODEL_LIMITS.textBytes,'模型文字超过上限');
  if(memory?.pending){memory.accepted=memory.pending;delete memory.pending;}
  // The checkpoint candidate is the latest turn. Intermediate commentary stays
  // in nativeHistory/onDelta and must never prefix an independent review JSON.
  if(result.usage?.inputTokens!==undefined)usage.inputTokens=(usage.inputTokens??0)+result.usage.inputTokens;
  if(result.usage?.outputTokens!==undefined)usage.outputTokens=(usage.outputTokens??0)+result.usage.outputTokens;
  state.text=result.text;
  if(result.calls.length){state.pendingCalls=structuredClone(result.calls);state.pendingOutput=structuredClone(result.nativeOutput);state.pendingTools=offered;await persist();await completeBatch();}
  else{await options.validateComplete?.(state);state.nativeHistory.push(...structuredClone(result.nativeOutput));state.completed=true;await persist();}
 }
 }finally{clearTimeout(deadlineTimer);}
}
