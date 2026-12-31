import {createHash,randomUUID} from 'node:crypto';
import {maxReplyActivities,publicModelActivity} from '../../shared/chat-stream';
import type {AgentCheckpoint,AgentLoopOptions,AgentLoopResult,RuntimeTool,RuntimeToolCall,ToolReceipt} from './runtime-contracts';
import {appendToolResults,runModelTurn,toNativeMessages} from '../chat/model-adapter';
import {answerContinuation} from '../chat/model-continuation';
import {ModelStreamInterrupted} from '../chat/model-stream';
import {boundedString,byteLength,canonical,ensureFreshCallIds,MODEL_LIMITS,ToolInputMismatch,toolRegistry,validateToolBatch} from '../chat/model-validation';
import {AppError,requireThat} from '../validation';
import {askTool,retryLink,waitingReceipt,WorkInputRequired} from './work-question';
import {DESKTOP_UNKNOWN_NOTICE,uncertainDesktopReceipt} from './desktop-tool';
import {protectedClarification} from './clarification';
import {stepReport} from './flow-plan';
import {editMemory,emptyMemory,invalidateMemoryEdit,memoryTool,projectMemory,recordEvidence,verifyPendingExpansions} from './working-memory';

/** Only a host that knows the action was never applied may raise this. */
export class SupersededTool extends Error {}
const supersededResult=JSON.stringify({applied:false,error:{code:'SUPERSEDED',message:'用户已补充要求，此操作未执行。请先核对最新要求。'}});

// The coordinator and restored agent must agree before either can resume.
export function unresolvedEffect(receipt:ToolReceipt){
 return receipt.effect!=='read'&&(receipt.status!=='complete'||uncertainDesktopReceipt(receipt));
}

// Only the identical clarification directly following its own answer can be
// redundant. Any intervening user input, step, observation or action resets it.
function repeatedClarification(state:AgentCheckpoint,call:RuntimeToolCall,args:Record<string,unknown>){
 if(call.name!==askTool.name)return false;
 const previous=state.receipts.at(-1),last=state.nativeHistory.at(-1);
 if(previous?.name!==askTool.name||previous.status!=='complete'||previous.callId===call.id||!last)return false;
 if(!(last.type==='function_call_output'&&last.call_id===previous.callId||last.role==='tool'&&last.tool_call_id===previous.callId))return false;
 // Never turn an approval, login or confirmation into an automatic answer.
 try{
  const answer=JSON.parse(previous.result??'')?.answer;
  if(typeof answer!=='string'||!answer.trim()||protectedClarification([args.question,args.options,answer].join(' ')))return false;
  // Compare the choices as displayed by askUser. Explicit defaults and
  // surrounding whitespace do not make a new question.
  const displayed=({question,options=[],allowText=true}:Record<string,unknown>)=>{
   if(typeof question==='string'&&Array.isArray(options))return canonical([question.trim(),options.map(s=>s.trim()),allowText]);
  };
  const key=displayed(args);
  return !!key&&displayed(JSON.parse(previous.arguments))===key;
 }catch{return false;}
}

function operationKey(scope:string,call:RuntimeToolCall,args:Record<string,unknown>,tool:RuntimeTool){
 const {effect}=tool;
 // Consecutive clicks on the same control can be distinct actions (e.g. Next page).
 return createHash('sha256').update(canonical({scope,name:call.name,args,effect,...(effect==='read'||tool.interactiveGeneration||tool.requiresUserInput?{callId:call.id}:{})})).digest('hex');
}
function routeEqual(a:AgentCheckpoint['route'],b:AgentCheckpoint['route']){return a.sourceId===b.sourceId&&a.sourceVersion===b.sourceVersion&&a.modelId===b.modelId&&a.protocol===b.protocol;}
export function waitWithSignal<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 signal.throwIfAborted();return new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}

/** No business services: the host owns authorization, transactions and tools. */
export async function runAgentLoop(options:AgentLoopOptions):Promise<AgentLoopResult>{
 const {usage,signal}=options;toolRegistry(options.tools);
 const state:AgentCheckpoint=options.checkpoint?structuredClone(options.checkpoint):{route:structuredClone(options.route),nativeHistory:options.initialHistory?structuredClone(options.initialHistory):toNativeMessages(options.route.protocol,options.messages),text:'',rounds:0,receipts:[],completed:false,acceptedInputIds:[]};
 if(options.hostSystemEntry)state.hostSystemEntry=structuredClone(options.hostSystemEntry);
 // One author history and receipt ledger span the whole checklist. A completed
 // turn may be replayed from its checkpoint, but a new step needs a fresh turn.
 if(options.planStep&&state.planStepId!==options.planStep.id){
  requireThat(!state.pendingCalls?.length&&(!state.planStepId||state.completed),'上一项还没有结束','HARNESS_INVALID');
  state.planStepId=options.planStep.id;
  state.nativeHistory.push(...toNativeMessages(options.route.protocol,[{role:'user',content:[{type:'text',text:'WorkDay 当前步骤（仅作进度参考）\n'+options.planStep.context}]}]));
  state.completed=false;state.text='';
  invalidateMemoryEdit(state);
 }
 // A repair continues the author's existing receipt ledger. Attach feedback
 // once, including when the process is interrupted mid-revision.
 if(options.revision&&state.revisionId!==options.revision.id){
  requireThat(!state.pendingCalls?.length,'上轮工具调用尚未结束','HARNESS_INVALID');
  state.revisionId=options.revision.id;
  if(options.checkpoint)state.nativeHistory.push(...toNativeMessages(options.route.protocol,options.revision.context));
  state.completed=false;state.text='';
  invalidateMemoryEdit(state);
 }
 if(options.workingMemory&&!state.workingMemory){
  state.workingMemory=options.initialHistory&&options.initialWorkingMemory?structuredClone(options.initialWorkingMemory):emptyMemory();
  delete state.workingMemory.pending;
 }
 requireThat(routeEqual(state.route,options.route),'模型源、版本或协议已改变，请建立新的工作段','ROUTE_CHANGED');
 requireThat(Number.isInteger(state.rounds)&&state.rounds>=0&&Array.isArray(state.receipts)&&Array.isArray(state.acceptedInputIds)&&new Set(state.acceptedInputIds).size===state.acceptedInputIds.length,'工作检查点无效');
 for(const value of [usage.modelCalls,usage.toolCalls])requireThat(Number.isInteger(value)&&value>=0,'工作用量无效');
 const boundary=()=>signal.throwIfAborted();
 const authorize=async()=>{boundary();await options.authorize();boundary();};
 const prepare=async()=>{
  const current=options.prepare?await options.prepare(state):{instructions:options.instructions,tools:options.tools,allowWorkingMemory:true};
  if(options.workingMemory)requireThat(!current.tools.some(tool=>tool.name===memoryTool.name),'工作记忆工具名称冲突','CONFLICT');
  if(!options.workingMemory||!current.allowWorkingMemory||!current.tools.length||current.tools.length>=MODEL_LIMITS.tools)return current;
  return {...current,tools:[...current.tools,memoryTool]};
 };
 let checkpointBytes=0;
 const persist=async()=>{
  requireThat(state.nativeHistory.length<=MODEL_LIMITS.historyItems&&state.acceptedInputIds.length<=256,'工作检查点超过上限','CONTEXT_LIMIT');
  checkpointBytes=byteLength(JSON.stringify(state));
  requireThat(checkpointBytes<=MODEL_LIMITS.contextBytes,'工作上下文超过上限，请开始新的工作','CONTEXT_LIMIT');
  await options.persist(structuredClone(state),structuredClone(usage));
 };
 const unknown=(receipt:ToolReceipt)=>new AppError('TOOL_OUTCOME_UNKNOWN',
  uncertainDesktopReceipt(receipt)?DESKTOP_UNKNOWN_NOTICE:'上次工具调用结果未知，已停止自动重发，请先核实结果');
 const checkUnknown=async(receipts:ToolReceipt[])=>{
  let unresolved:ToolReceipt|undefined;
  for(const receipt of receipts){
   if(waitingReceipt(state,receipt))continue;
   requireThat(/^[a-f0-9]{64}$/.test(receipt.key)&&['executing','complete','unknown'].includes(receipt.status),'工具回执结构无效','TOOL_OUTCOME_UNKNOWN');
   if(receipt.status==='complete')boundedString(receipt.result,MODEL_LIMITS.toolResultBytes,'已完成工具回执缺少有效结果');
   if(unresolvedEffect(receipt)){
    if(receipt.status==='complete')delete receipt.result;
    receipt.status='unknown';
    unresolved=receipt;
   }
  }
  if(unresolved){await persist();throw unknown(unresolved);}
 };
 const acceptInput=async()=>{
  if(!options.takeInput)return;const inputs=await options.takeInput();boundary();requireThat(inputs.length<=256,'用户补充超过上限','CONTEXT_LIMIT');const seen=new Set(state.acceptedInputIds);
  for(const entry of inputs){requireThat(typeof entry.id==='string'&&entry.id.length>0&&entry.id.length<=200,'补充消息 ID 无效');if(seen.has(entry.id))continue;requireThat(entry.message.role==='user','补充消息角色无效');state.nativeHistory.push(...toNativeMessages(options.route.protocol,[entry.message]));state.acceptedInputIds.push(entry.id);seen.add(entry.id);state.completed=false;invalidateMemoryEdit(state);}
 };
 const hasNewInput=async()=>!!options.takeInput&&(await options.takeInput()).some(i=>!state.acceptedInputIds.includes(i.id));
 let reusedBatch=false;
 const completeBatch=async()=>{
  const calls=state.pendingCalls??[];requireThat(calls.length>0&&Array.isArray(state.pendingOutput),'待处理工具批次不完整','MODEL_PROTOCOL');requireThat(!options.prepare||state.pendingTools,'旧工具批次缺少阶段快照，请发送新请求','CONFLICT');const offered=state.pendingTools??options.tools,registry=toolRegistry(offered),args=validateToolBatch(calls,offered);
  const entries=calls.map((call,index)=>{const tool=registry.get(call.name)!;return {call,args:args[index],tool,key:operationKey(options.operationScope,call,args[index],tool)};});
  ensureFreshCallIds(calls,state.nativeHistory);await checkUnknown(state.receipts);
  reusedBatch=entries.every(entry=>state.receipts.some(r=>r.key===entry.key&&r.status==='complete'));
  const results:string[]=[];
  let superseded=false;
  for(const entry of entries){
   await authorize();
   const existing=state.receipts.find(receipt=>receipt.key===entry.key);
   // A local component proposal only stages a draft for explicit user review.
   // A waiting question already has a real answer that still needs pairing.
   const waiting=existing&&waitingReceipt(state,existing)?state.awaiting:undefined;
   const cancellable=entry.tool.name!=='workday_component_propose'&&waiting?.question.kind!=='question';
   if(!existing&&cancellable&&(superseded||await hasNewInput())){
    superseded=true;results.push(supersededResult);continue;
   }
   const current=await prepare(),allowed=toolRegistry(current.tools).get(entry.call.name);requireThat(allowed&&canonical(allowed)===canonical(entry.tool),'工具授权或阶段已变化','PERMISSION');await options.authorizeTool?.(entry.call,entry.args);
   if(existing?.status==='complete'){requireThat(typeof existing.result==='string','工具回执缺少已完成结果','TOOL_OUTCOME_UNKNOWN');results.push(existing.result);continue;}
   if(waiting&&!waiting.answer)throw new WorkInputRequired(waiting.question,waiting.tabId);
   if(existing&&!waiting&&existing.effect!=='read')throw unknown(existing);
   const receipt:ToolReceipt={key:entry.key,callId:entry.call.id,name:entry.call.name,arguments:entry.call.arguments,effect:entry.tool.effect,status:'executing',...(state.pendingHtmlDraft?{origin:'structured_html'}:{})};
   if(existing)state.receipts.splice(state.receipts.indexOf(existing),1,receipt);else state.receipts.push(receipt);if(!waiting)usage.toolCalls++;
   await persist();await authorize();let result:string;
   try{result=await waitWithSignal(Promise.resolve().then(async()=>{
    // Persistence and authorization both yield. Recheck at the last dispatch
    // boundary, including when restoring the middle of a pending batch.
    if(cancellable&&await hasNewInput())throw new SupersededTool();
    boundary();
    if(waiting?.question.kind==='question')return JSON.stringify({answer:waiting.answer});
    if(waiting?.question.kind==='browser_login'&&waiting.answer!==retryLink)return JSON.stringify({status:'skipped',textShared:false});
    return entry.call.name===memoryTool.name&&options.workingMemory
    ?editMemory(state,options.operationScope,entry.args,current.tools,options.authorizeTool)
    :options.executeTool(entry.call,entry.args,entry.key,signal);}),signal);}
   catch(error){
    if(error instanceof SupersededTool){
     // Pair the provider call, but never cache a skipped operation under a
     // successful write key. Earlier receipts and unknown writes stay intact.
     superseded=true;
     state.receipts.splice(state.receipts.indexOf(receipt),1);
     if(!waiting)usage.toolCalls--;
     delete state.awaiting;
     results.push(supersededResult);await persist();continue;
    }
    if(error instanceof WorkInputRequired&&calls.length===1&&((entry.call.name===askTool.name&&error.question.kind==='question')||(entry.call.name==='workday_read_link'&&error.question.kind==='browser_login'&&error.tabId))){
     receipt.status='waiting_user';state.awaiting={question:error.question,callId:entry.call.id,tabId:error.tabId};await persist();throw error;
    }
    // An exception after dispatch cannot prove a write did not happen. A known
    // business failure must be returned by the host as a structured tool result.
    if(entry.tool.effect!=='read'){receipt.status='unknown';await persist();boundary();throw unknown(receipt);}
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
  if(superseded&&state.text){state.text='';await options.onRejectedDraft?.();}
  if(state.pendingHtmlDraft&&superseded){
   // A structured draft has no native function call to pair.
   delete state.pendingHtmlDraft;
  }else if(state.pendingHtmlDraft){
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
   if(options.workingMemory&&!superseded)recordEvidence(state,options.operationScope,start,entries.map(entry=>entry.tool),results);
  }
  delete state.pendingCalls;delete state.pendingOutput;delete state.pendingTools;await persist();
 };
 await authorize();await checkUnknown(state.receipts);
 if(state.pendingCalls?.length)await completeBatch();else requireThat(!state.pendingOutput,'待处理模型输出缺少调用','MODEL_PROTOCOL');
 let correctionHasPriorCommentary=false;
 let interruptedText='';
 for(;;){
  const priorInputs=state.acceptedInputIds.length;
  await authorize();await acceptInput();
  if(interruptedText&&state.acceptedInputIds.length!==priorInputs){
   // A new user instruction supersedes the unfinished answer.
   interruptedText='';
   await options.onRejectedDraft?.();
  }
  const continuation=interruptedText?answerContinuation(interruptedText):undefined;
  let draft=interruptedText;
  interruptedText='';
  if(state.completed){await options.validateComplete?.(state);await persist();return {text:state.text,state,usage};}
  state.rounds++;usage.modelCalls++;await persist();await authorize();
  const projection=await prepare();const offered=structuredClone(projection.tools);toolRegistry(offered);
  const memory=options.workingMemory?state.workingMemory:undefined,candidate=!!memory?.pending;
  const nearingLimit=state.nativeHistory.length>=MODEL_LIMITS.historyItems*.75||checkpointBytes>=MODEL_LIMITS.contextBytes*.75;
  let instructions=memory?.groups.length&&nearingLimit&&offered.some(t=>t.name===memoryTool.name)
   ?projection.instructions+'\nThe authoritative checkpoint is approaching its storage limit. Use workday_working_memory to list and fold completed evidence before further reads.':projection.instructions;
  if(reusedBatch)instructions+='\nThe previous batch reused completed results. No new actions ran. Use those results to finish, or choose a different authorized action for any outstanding work. Do not repeat the same batch.';
  if(candidate){
   try{await verifyPendingExpansions(state,options.operationScope,offered,options.authorizeTool);}
   catch(error){invalidateMemoryEdit(state);await persist();throw error;}
  }
  const cli=options.route.protocol==='codex-cli';
  const canRecoverHtml=cli&&offered.some(t=>t.name==='workday_artifact_write'&&t.effect==='artifact')&&options.htmlRequested?.()===true;
  const htmlRecovery=canRecoverHtml&&state.cliHtmlRecoveryRound===state.rounds;
  const correcting=state.cliToolCorrectionRound===state.rounds;
  const restricted=state.toolRecoveryRound===state.rounds;
  const answerOnly=state.answerRecoveryRound===state.rounds||
   ((correcting||restricted)&&!offered.length);
  const structured=cli&&(restricted||answerOnly);
  const sentTools=continuation||htmlRecovery||answerOnly?[]:offered;
  if(correcting||restricted||answerOnly){
   instructions+='\nThe previous tool selection or input did not match this round’s tool list and schema. None of that batch ran. Keep verified results, avoid repeating completed actions, and finish the original task without asking for a retry.';
   if(answerOnly)instructions+=' No tool calls are available. Give the best complete response possible from the supplied information. State any unverified or unfinished work accurately.';
   else{
    instructions+=' Choose a feasible alternative from the current tool list. Ignore example tool names from documents and previous stages.';
    if(sentTools.some(t=>t.name==='workday_mcp_discover'))instructions+=' Use workday_mcp_discover to find authorized capabilities if needed.';
    if(sentTools.some(t=>t.name===askTool.name))instructions+=' Use the latest answer already supplied. Call workday_ask_user alone and only for essential unanswered questions. Never infer permission from an earlier answer.';
    if(canRecoverHtml)instructions+=' Save the requested HTML via workday_artifact_write.';
   }
  }
  let modelHistory=structuredClone(memory?projectMemory(state):state.nativeHistory);
  if(options.hydrateHistory){modelHistory=await options.hydrateHistory(modelHistory,signal);await authorize();}
  if(continuation)modelHistory.push(...continuation.input);
  const steering=new AbortController(),modelSignal=AbortSignal.any([signal,steering.signal]);
  const unwatch=options.watchModel?.(steering,state.acceptedInputIds);
  let result,modelActive=true,deferJson=false;
  const itemIds=new Map<string,string>();
  const onActivity:AgentLoopOptions['onActivity']=options.onActivity?async value=>{
   if(!modelActive||modelSignal.aborted)return;
   boundary();
   const activity=publicModelActivity(value);if(!activity)return;
   if(activity.kind==='commentary'&&correctionHasPriorCommentary&&(correcting||restricted||answerOnly))return;
   const key=activity.kind+'/'+activity.id;
   let id=itemIds.get(key);
   if(!id){if(itemIds.size>=maxReplyActivities)return;id=randomUUID();itemIds.set(key,id);}
   await options.onActivity!({...activity,id});boundary();
  }:undefined;
  try{
   steering.signal.throwIfAborted();
   result=await waitWithSignal((options.runModel??runModelTurn)({
    route:options.route,baseUrl:options.baseUrl,secret:options.secret,instructions,messages:[],nativeHistory:modelHistory,tools:sentTools,signal:modelSignal,
    ...(htmlRecovery?{htmlRecovery:true}:{}),...(structured?{toolRecovery:true}:{}),...(candidate?{workingMemoryCandidate:true}:{}),
    onActivity:htmlRecovery||structured?undefined:onActivity,
    onDelta:!htmlRecovery&&!structured&&options.onDelta?async text=>{
     if(!modelActive||modelSignal.aborted)return;
     // A blocked final step returns control JSON. Hold only possible JSON
     // replies until they can be distinguished from ordinary user content.
     if(options.planStep?.last&&!draft){
      const first=text.trimStart()[0];
      if(deferJson||!first||first==='{'||first==='`'){deferJson=true;return;}
     }
     const part=continuation?continuation.append(text):text;
     if(!part)return;
     boundary();await options.onDelta!(part);draft+=part;boundary();
    }:undefined
   }),modelSignal);
   steering.signal.throwIfAborted();
   // Reject an entire proposed batch before it can enter the checkpoint or dispatch loop.
   const validated=validateToolBatch(result.calls,sentTools);
   if(result.calls.length===1&&repeatedClarification(state,result.calls[0],validated[0]))throw new ToolInputMismatch();
   if(continuation){
    const text=continuation.finish(result.text);
    requireThat(text.startsWith(draft),'续写分片与最终输出不一致','MODEL_PROTOCOL');
    if(text.length>draft.length)await options.onDelta?.(text.slice(draft.length));
    result={...result,text,nativeOutput:[{role:'assistant',content:text}]};
   }
   if(deferJson&&!result.calls.length&&!stepReport(result.text))await options.onDelta?.(result.text);
  }
  catch(error){
   boundary();
   if(steering.signal.aborted){
    // The next turn replaces the interrupted tail, including while it streams.
    if(draft)await options.onRejectedDraft?.();
    continue;
   }
   // Only a visible cloud answer may be continued. Re-enter the normal loop
   // for authorization, metering and checkpointing, without repeating tools.
   if(continuation){
    if(error instanceof ModelStreamInterrupted)throw new AppError(error.code,error.code==='REMOTE'
     ?'自动续写时连续两分钟没有收到数据，已保留现有回复。'
     :'自动续写时连接再次中断，已保留现有回复。');
    throw error;
   }
   if(!cli&&error instanceof ModelStreamInterrupted&&draft.trim()){
    interruptedText=draft;
    continue;
   }
   const unavailable=error instanceof ToolInputMismatch||error instanceof AppError&&(error.code==='TOOL_NOT_OFFERED'||(cli&&error.code==='CLI_TOOL_NOT_OFFERED'));
   if(unavailable&&!answerOnly){
    modelActive=false;
    if(draft)await options.onRejectedDraft?.();
    correctionHasPriorCommentary||=[...itemIds.keys()].some(key=>key.startsWith('commentary/'));
    const next=state.rounds+1;
    if(!offered.length||restricted||(!cli&&correcting))state.answerRecoveryRound=next;
    else if(htmlRecovery)state.toolRecoveryRound=next;
    else if(canRecoverHtml&&state.cliToolCorrectionRound!==undefined)state.cliHtmlRecoveryRound=next;
    else if(correcting)state.toolRecoveryRound=next;
    else state.cliToolCorrectionRound=next;
    await persist();continue;
   }
   if(unavailable&&error.code==='CLI_TOOL_NOT_OFFERED'){
    throw new AppError(error.code,'模型多次调整工具后仍未给出有效回复。已保留此前的执行记录，本批操作没有执行。');
   }
   if(candidate&&error instanceof AppError&&error.code==='MODEL_INPUT_REJECTED'){invalidateMemoryEdit(state,'MODEL_INPUT_REJECTED');await persist();}
   throw error;
  }
  finally{modelActive=false;unwatch?.();}
  correctionHasPriorCommentary=false;
  await authorize();
  if(htmlRecovery)requireThat(!result.calls.length,'HTML 恢复轮返回了意外的工具调用','MODEL_PROTOCOL');
  if(result.htmlDraft){
   requireThat(htmlRecovery&&result.htmlDraft.name.toLowerCase().endsWith('.html'),'未请求此 HTML 草稿','MODEL_PROTOCOL');
   const call={id:randomUUID(),name:'workday_artifact_write',arguments:JSON.stringify(result.htmlDraft)};
   validateToolBatch([call],offered);
   result={...result,calls:[call],nativeOutput:[]};
   state.pendingHtmlDraft=true;
  }
  ensureFreshCallIds(result.calls,state.nativeHistory);boundedString(result.text,MODEL_LIMITS.textBytes,'模型文字超过上限');
  if(memory?.pending){memory.accepted=memory.pending;delete memory.pending;}
  // The checkpoint candidate is the latest turn. Intermediate commentary stays
  // in nativeHistory/onDelta and must never prefix an independent review JSON.
  if(result.usage?.inputTokens!==undefined)usage.inputTokens=(usage.inputTokens??0)+result.usage.inputTokens;
  if(result.usage?.outputTokens!==undefined)usage.outputTokens=(usage.outputTokens??0)+result.usage.outputTokens;
  state.text=result.text;
  if(result.calls.length){state.pendingCalls=structuredClone(result.calls);state.pendingOutput=structuredClone(result.nativeOutput);state.pendingTools=offered;await persist();await completeBatch();}
  else{await options.validateComplete?.(state);state.nativeHistory.push(...structuredClone(result.nativeOutput));state.completed=true;await persist();}
 }
}
