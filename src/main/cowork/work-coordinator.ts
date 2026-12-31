import {createHash,randomUUID} from 'node:crypto';
import type {HarnessBinding,ModelProtocol,WorkSession,WorkArtifact,WorkCandidate,WorkStatus} from '../../shared/cowork';
import type {ModelRef} from '../../shared/types';
import {singleHistoryDestination} from '../../shared/chat-history';
import type {AgentCheckpoint,AgentLoopOptions,HarnessCheckpoint,ModelRoute,ModelTurnRunner,RuntimeTool,RuntimeToolCall,VisibleMessage} from './runtime-contracts';
import {Store} from '../storage/store';
import {AppError,requireThat} from '../validation';
import {runAgentLoop,unresolvedEffect} from './agent-loop';
import {DESKTOP_UNKNOWN_NOTICE,uncertainDesktopReceipt} from './desktop-tool';
import {waitingReceipt,WorkInputRequired} from './work-question';
import {executionIndex,runHarness} from './graph-runner';
import {propose,synthesisContext,type DebateProgress,type DebateRound} from './model-debate';
import {reviewedFiles,usesEvidenceReview} from './evidence-review';
import {ArtifactService} from './artifact-service';
import {ResultPages} from './result-pages';
import {BASE_EXECUTION_POLICY,BUILTIN_HARNESS_IDS,isDebateHarness,type ExecutionScope,type ExecutionPolicy} from '../../shared/cowork';
import {executionDefaults,executionRules,selectExecutionPolicy} from './execution-policy';
import {inferDeliverable} from './delivery-intent';
import {directBlock,stepReport} from './flow-plan';
import {goalContext,goalInstructions,goalMode,type GoalMode} from './goal-alignment';
import {alignmentMode,answerGoal,correctedMode,replan,resolveGoal,type GoalWait} from './goal-session';
import {missingDetail,protectedClarification} from './clarification';
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now=()=>new Date().toISOString();
type Repair='blocked'|'artifact';
class GoalChanged extends Error {}
function standardConversation(w:WorkRecord){
 return !w.runtime.scheduled&&!w.runtime.deliverableLocked&&
  w.harness.ref.id===BUILTIN_HARNESS_IDS.standard&&[3,4].includes(w.harness.ref.version);
}
function currentGoal(w:WorkRecord){
 return [w.goal,...w.inbox.map(i=>i.text)].join('\n');
}
function reviseDeliverable(work:WorkRecord,text:string,question?:string){
 if(work.runtime.deliverableLocked)return;
 const next=inferDeliverable(text,work.deliverable,question);
 if(next===work.deliverable)return;
 work.deliverable=next;
 work.runtime.deliveryRevised=true;
 delete work.runtime.verificationErrors;
}
interface PrivateRuntime {
 goalWait?:GoalWait;
 goalMode?:GoalMode;
 redirect?:GoalMode;
 scheduled?:boolean;
 deliveryRevised?:boolean;
 repair?:{kind:Repair;key:string;stepId?:string};
 attemptedRepairs?:Repair[];
 /** Kept only to discard retired timer fields when resuming an old checkpoint. */
 timeWindow?:unknown;pausedRemainingMs?:number;deadline?:number;
 debateProgress?:DebateProgress;
 policies?:Record<string,ExecutionPolicy>;graph?:HarnessCheckpoint;agents:Record<string,AgentCheckpoint>;routes:Record<string,ModelRoute>;attempt:number;candidateRevision?:number;failedNodeRunId?:string;failureCode?:string;verificationErrors?:string[];restored?:boolean;deliverableLocked?:boolean}
export interface WorkRecord extends WorkSession {runtime:PrivateRuntime}
// Policy v2 also sets the legacy read-only flag for older clients.
export function liveWork(w:WorkRecord){
 return !w.runtime.restored||Object.values(w.runtime.policies??{}).some(p=>p.version===2);
}
export interface WorkHost {
 authorize():Promise<void>;resolve(route:ModelRoute):{baseUrl:string;secret:string;supportsTools?:boolean};instructions:string;
 /** Selected source's visible transcript, ending with the current user input and its explicit attachments. */
 messages:VisibleMessage[];
 tools:RuntimeTool[];execute(call:RuntimeToolCall,args:Record<string,unknown>,key:string):Promise<string>;
 onDelta(text:string):Promise<void>;verify?(candidate:WorkCandidate|undefined):Promise<string[]>;runModel?:ModelTurnRunner;
 onActivity?:AgentLoopOptions['onActivity'];
 onRejectedDraft?:AgentLoopOptions['onRejectedDraft'];
 // Runs inside the agent checkpoint transaction, before another tool or turn starts.
 checkpointMetrics?():void;
 role?(input:{nodeId:string;route:ModelRoute;review:boolean;freshReview?:boolean;instructions:string;tools:RuntimeTool[];messages:VisibleMessage[];context:VisibleMessage[]}):Promise<Pick<AgentLoopOptions,'hostSystemEntry'|'prepare'|'authorizeTool'|'validateComplete'|'initialHistory'|'initialWorkingMemory'|'pageToolResult'|'hydrateHistory'> & {persist?:(state:AgentCheckpoint)=>Promise<void>;execute?:AgentLoopOptions['executeTool']}>;
}
export class WorkCoordinator {
 private readonly modelTurns=new Map<string,{controller:AbortController;accepted:readonly string[]}>();
 readonly artifacts:ArtifactService;
 readonly resultPages:ResultPages;
 private readonly compactDefault=process.env.WORKDAY_COMPACT_TOOL_CATALOG==='1';
 constructor(private store:Store,directory:string,private changed:()=>void){this.artifacts=new ArtifactService(directory);this.resultPages=new ResultPages(directory);}
 defaultPolicy(){return executionDefaults(this.store,this.compactDefault);}
 get(id:string){const w=this.store.get<WorkRecord>('workSessions',id);requireThat(w,'工作记录不存在','NOT_FOUND');return w;}
 policy(id:string,node?:string|ModelRoute):ExecutionPolicy{
  const work=this.get(id);
  const nodeId=typeof node==='string'?node:Object.keys(work.runtime.routes).find(key=>{
   const route=work.runtime.routes[key],wanted=node??work.model;
   return route.sourceId===wanted.sourceId&&route.modelId===wanted.modelId;
  });
  return (nodeId&&work.runtime.policies?.[nodeId])||{...BASE_EXECUTION_POLICY};
 }
 waiting(w:WorkRecord):{question:NonNullable<WorkSession['question']>;answer?:string;callId?:string;tabId?:string}|undefined{
  if(w.runtime.goalWait)return w.runtime.goalWait;
  const node=w.runtime.failedNodeRunId;
  return node?w.runtime.agents[node]?.awaiting:undefined;
 }
 public(w:WorkRecord,includeActions=true):WorkSession{const {runtime,...visible}=w;const waiting=this.waiting(w);return structuredClone({...visible,...(includeActions&&w.status==='waiting_user'&&waiting?{question:waiting.question}:{}),...(includeActions&&this.canResumeTimeLimit(w)?{canResumeTimeLimit:true}:{})});}
 list(conversationId?:string){return this.store.list<WorkRecord>('workSessions').filter(w=>!conversationId||w.conversationId===conversationId).map(w=>this.public(w));}
 uncertainDesktop(w:WorkRecord){
  return Object.values(w.runtime.agents).some(cp=>cp.receipts.some(uncertainDesktopReceipt));
 }
 uncertain(w:WorkRecord){
  return w.runtime.failureCode==='TOOL_OUTCOME_UNKNOWN'||Object.values(w.runtime.agents).some(cp=>
   cp.receipts.some(r=>unresolvedEffect(r)&&!waitingReceipt(cp,r)));
 }
 // There is no answer that can resume an expired window grant. Leave the
 // original turn blocked, but release the composer for a new instruction.
 failUncertainDesktop(w:WorkRecord){
  let unresolved=false;
  for(const cp of Object.values(w.runtime.agents))for(const receipt of cp.receipts){
   if(!uncertainDesktopReceipt(receipt))continue;
   unresolved=true;
   receipt.status='unknown';
   delete receipt.result;
  }
  if(!unresolved)return false;
  w.runtime.failureCode='TOOL_OUTCOME_UNKNOWN';
  w.status='failed';
  w.stopReason=DESKTOP_UNKNOWN_NOTICE;
  this.event(w,w.status,w.stopReason);
  return true;
 }
 // Older builds used this UI flag only for timeouts. All legacy work-limit stops
 // now share the explicit resume action, after the same authorization checks.
 canResumeTimeLimit(w:WorkRecord){
  if(w.status!=='budget_exhausted'||this.uncertain(w)||!liveWork(w))return false;
  const request=this.store.get<{scopeType:string;component?:unknown;imageJobId?:string;workId?:string}>('requests',w.requestId);
  return request?.scopeType==='conversation'&&request.workId===w.id&&!request.component&&!request.imageJobId;
 }
 canRetryCliTurn(w:WorkRecord){
  if(w.status!=='failed')return false;
  const checkpoint=w.runtime.failedNodeRunId?w.runtime.agents[w.runtime.failedNodeRunId]:undefined;
  const modelTimeout=w.runtime.failureCode==='TIMEOUT'&&checkpoint?.route.protocol==='codex-cli'&&!checkpoint.pendingCalls?.length;
  if(!modelTimeout&&w.runtime.failureCode!=='CLI_TOOL_NOT_OFFERED')return false;
  const request=this.store.get<{scopeType:string;component?:unknown;imageJobId?:string}>('requests',w.requestId);
  return request?.scopeType==='conversation'&&!request.component&&!request.imageJobId&&!this.uncertain(w);
 }
 create(input:{conversationId:string;requestId:string;userMessageId:string;assistantMessageId:string;goal:string;harness:HarnessBinding;model:ModelRef;opponent?:ModelRef;sourceVersion:number;projectId:string|null;deliverable?:WorkSession['deliverable']},resolve:(model:ModelRef)=>{configVersion:number;protocol?:ModelProtocol},scope:ExecutionScope=input.projectId?'project':'personal',prior?:WorkRecord){
  const debate=isDebateHarness(input.harness.ref);
  const opponent=input.opponent??prior?.opponent;
  requireThat(debate===!!opponent&&debate===(input.harness.graph.nodes[0].type==='debate'),'双模型绑定与工作流不一致');
  if(opponent)requireThat(opponent.sourceId!==input.model.sourceId||opponent.modelId!==input.model.modelId,'请选择两个不同的模型');
  const routes:Record<string,ModelRoute>={};
  for(const n of input.harness.graph.nodes){
   if(n.type==='verify'||n.type==='decision')continue;
   for(const node of n.type==='loop'?n.body:[n]){
    const model=node.type==='debate'?opponent!:node.type==='plan'?input.model:node.model??input.model;
    const source=resolve(model);
    routes[node.id]={sourceId:model.sourceId,sourceVersion:source.configVersion,modelId:model.modelId,protocol:source.protocol??'responses'};
   }
  }
  if(debate&&prior)requireThat(prior.runtime.routes.debate.sourceVersion===routes.debate.sourceVersion,'模型 B 的来源已变化，请重新选择','ROUTE_CHANGED');
  const rules=executionRules(this.store),defaults=this.defaultPolicy();
  const policies=Object.fromEntries(Object.entries(routes).map(([node,route])=>[node,
   prior?(prior.runtime.policies?.[node]??BASE_EXECUTION_POLICY):selectExecutionPolicy(rules,route,scope,defaults)]));
  const at=now();
  const w:WorkRecord={...input,...(opponent?{opponent}:{}),id:randomUUID(),revision:1,epoch:1,status:'running',createdAt:at,updatedAt:at,deliverable:input.deliverable??inferDeliverable(input.goal),usage:{modelCalls:0,toolCalls:0},events:[{seq:1,at,type:'started',message:'工作已开始'}],inbox:[],artifacts:[],runtime:{policies,...(Object.values(policies).some(p=>p.version===2)?{restored:true}:{}),agents:{},routes,attempt:1,deliverableLocked:input.deliverable!==undefined}};
  if(scope==='schedule')w.runtime.scheduled=true;
  if(alignmentMode(w)==='reflect')w.deliverable={format:'answer',required:false};
  // Regenerating a completed answer is text-only. Reuse the original checklist
  // and the author's saved evidence instead of scheduling the work a second time.
  const previous=prior?.runtime.graph;
  if(previous?.completed&&prior?.harness.ref.hash===w.harness.ref.hash&&(previous.plan?.length||previous.decision==='direct')){
   const {decision,debate}=previous;
   const plan=structuredClone(previous.plan);
   if(plan){
    plan.at(-1)!.status='running';
    w.plan=plan;
   }
   w.runtime.graph={index:executionIndex(w.harness.graph.nodes),decision,plan,completed:false,...(debate?{debate:structuredClone(debate)}:{})};
  }
  this.store.put('workSessions',w);return w;
 }
 async update(id:string,fn:(w:WorkRecord)=>void){const result=await this.store.transaction(()=>{const w=this.get(id);fn(w);w.updatedAt=now();this.store.put('workSessions',w);return w;});this.changed();return result;}
 event(w:WorkRecord,type:string,message:string,extra:Record<string,unknown>={}){w.events.push({seq:(w.events.at(-1)?.seq??0)+1,at:now(),type,message,...extra});if(w.events.length>1000)w.events=w.events.slice(-1000);}
 async steer(id:string,inputId:string,input:string|((work:WorkRecord)=>string),interrupt=false){
  let added=false;
  const updated=await this.update(id,w=>{
   // A queued input is claimed inside this same transaction. Abort only after commit.
   const text=typeof input==='string'?input:input(w);
   const existing=w.inbox.find(i=>i.id===inputId);
   if(existing){requireThat(existing.text===text,'补充输入 ID 已用于不同内容','CONFLICT');return;}
   requireThat(!['completed','stopped'].includes(w.status),'工作已经结束');
   requireThat(!w.runtime.goalWait,'请先回答当前目标问题','CONFLICT');
   requireThat(w.inbox.length<100,'补充输入已达上限','LIMIT');
   const alignment=alignmentMode(w),intent=alignment?goalMode(text):'normal';
   if(alignment&&(w.alignment||intent!=='normal')){
    requireThat(!this.waiting(w),'请先回答当前问题','CONFLICT');
    const next=correctedMode(w.runtime.redirect??alignment,intent);
    if(w.status==='running')w.runtime.redirect=next;
    else{
     requireThat(!this.uncertain(w),'请先核对上一步操作','CONFLICT');
     replan(w,next);
    }
   }
   if(alignmentMode(w)==='reflect')w.deliverable={format:'answer',required:false};
   else reviseDeliverable(w,text);
   w.revision++;
   w.inbox.push({id:inputId,text,revision:w.revision,createdAt:now(),applied:false});
   this.event(w,'input','收到补充要求');
   added=true;
  });
  const turn=this.modelTurns.get(id);
  if(added&&(interrupt||updated.runtime.redirect)&&turn&&!turn.accepted.includes(inputId))turn.controller.abort();
  return updated;
 }
 async prepareResume(id:string,commit?:()=>void,response?:{questionId:string;answer:string}){return this.update(id,w=>{const legacyStop=this.canResumeTimeLimit(w);requireThat(legacyStop||['paused','interrupted','failed','waiting_user'].includes(w.status),'此状态不能继续');// A previous binary recognizes only the read-only marker. It must not replay v2 checkpoints.
   requireThat(liveWork(w),'备份中的工作仅供查看，请发送新消息');requireThat(!this.uncertain(w),'工具结果不确定，不能自动重放，请核对产物后发送新请求','TOOL_OUTCOME_UNKNOWN');
   const waiting=this.waiting(w);
   if(response||waiting&&!waiting.answer){
    requireThat(waiting&&!waiting.answer&&response&&waiting.question.id===response.questionId&&w.status==='waiting_user','请回答当前问题后继续','CONFLICT');
    const answer=response.answer.trim();requireThat(answer.length>0&&answer.length<=2000&&(waiting.question.allowText||waiting.question.options.includes(answer)),'请选择当前选项或填写有效答案');
    if(w.runtime.goalWait){
     const correction=answerGoal(w,answer,executionIndex(w.harness.graph.nodes));
     if(correction&&alignmentMode(w)!=='reflect')reviseDeliverable(w,correction);
    }else{
     waiting.answer=answer;
     if(waiting.question.kind==='question'){
      reviseDeliverable(w,answer,waiting.question.prompt);
      const alignment=alignmentMode(w);
      if(alignment&&!waiting.question.options.includes(answer)){
       const intent=goalMode(answer);
       if(intent==='reflect'||intent==='confirm'){
        // Pair the tool answer first. The next model turn must be a planner.
        requireThat(w.inbox.length<100,'补充输入已达上限','LIMIT');
        w.runtime.redirect=correctedMode(alignment,intent);
        w.inbox.push({id:randomUUID(),text:answer,revision:++w.revision,createdAt:now(),applied:false});
       }
      }
     }
    }
   }
   const retryCli=this.canRetryCliTurn(w);
   const retryTool=retryCli&&w.runtime.failureCode==='CLI_TOOL_NOT_OFFERED';
   if(retryTool&&!w.runtime.deliverableLocked&&!w.runtime.deliveryRevised&&!w.deliverable.required)w.deliverable=inferDeliverable(w.goal);
   const cp=w.runtime.failedNodeRunId?w.runtime.agents[w.runtime.failedNodeRunId]:undefined;
   if(cp&&!cp.completed&&!cp.pendingCalls?.length){
    if(retryTool)cp.cliToolCorrectionRound=cp.rounds+1;
    else if(retryCli||legacyStop||w.status==='paused'||w.status==='interrupted'){
     // The failed model attempt was charged. Retry its unfinished stage in the next paid round.
     if(cp.cliHtmlRecoveryRound===cp.rounds)cp.cliHtmlRecoveryRound=cp.rounds+1;
     else if(cp.answerRecoveryRound===cp.rounds)cp.answerRecoveryRound=cp.rounds+1;
     else if(cp.toolRecoveryRound===cp.rounds)cp.toolRecoveryRound=cp.rounds+1;
     else if(cp.cliToolCorrectionRound===cp.rounds)cp.cliToolCorrectionRound=cp.rounds+1;
    }
   }
   delete w.runtime.deadline;
   delete w.runtime.pausedRemainingMs;
   delete w.runtime.timeWindow;
   const replanning=w.runtime.goalMode&&w.runtime.graph?.index===1&&w.runtime.graph.decision==='plan';
   if(w.status==='waiting_user'&&!waiting&&!replanning||['HARNESS_REVIEW','HARNESS_CANDIDATE','HARNESS_PLAN','HARNESS_STEP'].includes(w.runtime.failureCode??'')){
    // A new read/model attempt retains the same receipts, history and usage counters.
    const {failureCode,graph}=w.runtime;
    const retryStep=failureCode==='HARNESS_CANDIDATE'&&(graph?.plan||graph?.decision==='plan');
    if(failureCode==='HARNESS_REVIEW'||failureCode==='HARNESS_PLAN'||failureCode==='HARNESS_STEP'||retryStep){
     if(cp)cp.completed=false;
    }else{
     // Retry a rejected delivery without re-planning or redoing earlier checklist items.
     const {plan,candidate,review,debate,decision}=graph??{};
     const repair=usesEvidenceReview(w.harness.graph)&&!!candidate;
     w.runtime.graph=plan||repair||decision?{index:executionIndex(w.harness.graph.nodes),completed:false,plan,decision,...(debate?{debate}:{}),...(repair?{candidate,review}:{})}:undefined;
     for(const [key,prior] of Object.entries(w.runtime.agents)){
      if(key.startsWith('critic:'))delete w.runtime.agents[key]; // A new review cycle starts blind.
      else prior.completed=false;
     }
    }
    // Only verify() can produce host feedback. A model's stop reason is
    // already in its own history and must never become a system instruction.
    if(w.runtime.failureCode)delete w.runtime.verificationErrors;
    delete w.runtime.repair;
    w.runtime.attempt++;
   }
   w.status='running';w.epoch++;delete w.stopReason;delete w.runtime.failureCode;this.event(w,'resumed','继续执行',{attempt:w.runtime.attempt});commit?.();});}
 async state(id:string,status:WorkStatus,reason?:string){return this.update(id,w=>{
  if(status==='paused')requireThat(w.status==='running'&&!this.waiting(w),'工作已暂停或正在等待回答','CONFLICT');
  if(status==='paused'&&this.failUncertainDesktop(w))return;
  w.status=status;if(reason)w.stopReason=reason;this.event(w,status,reason??status);
 });}
 artifact(id:string,artifactId:string){const w=this.get(id),a=w.artifacts.find(a=>a.id===artifactId);requireThat(a,'产物不属于此工作','PERMISSION');return a;}
 async write(id:string,input:{name:string;content:string}){const artifact=await this.artifacts.write(id,input);await this.update(id,w=>{requireThat(w.artifacts.length<100,'产物数量超过上限','LIMIT');w.artifacts.push(artifact);this.event(w,'artifact','已保存 '+artifact.name);});return artifact;}
 async validate(id:string,artifactId:string){const artifact=await this.artifacts.validate(id,this.artifact(id,artifactId));await this.update(id,w=>{w.artifacts=w.artifacts.map(a=>a.id===artifactId?artifact:a);});return artifact;}
 private async debateRound(id:string,epoch:number,round:DebateRound,host:WorkHost,signal:AbortSignal,authorize:()=>Promise<void>):Promise<[string,string]>{
  await authorize();
  const work=this.get(id),user=host.messages.at(-1);
  requireThat(work.opponent&&user?.role==='user','双模型对抗缺少输入或模型绑定','HARNESS_INVALID');
  const routes=[work.runtime.routes.synthesis,work.runtime.routes.debate];
  const {iteration}=round;
  const guard=(w:WorkRecord)=>{
   signal.throwIfAborted();
   requireThat(w.epoch===epoch&&w.status==='running','工作状态已变化','CANCELLED');
  };
  const started=await this.update(id,w=>{
   guard(w);
   const saved=w.runtime.debateProgress;
   if(!saved||saved.iteration!==iteration||saved.revision!==w.revision)
    w.runtime.debateProgress={iteration,revision:w.revision,answers:[null,null]};
   w.usage.modelCalls+=w.runtime.debateProgress!.answers.filter(a=>a===null).length;
  });
  // Resolve both after the async checkpoint, with no await before parallel dispatch.
  // An invalid pair must not partially send or reuse credentials from before a settings change.
  await authorize();
  const access=routes.map(route=>host.resolve(route));
  const draft=started.runtime.debateProgress!;
  const run=async(side:0|1)=>{
   const cached=draft.answers[side];
   if(cached!==null)return cached;
   const route=routes[side];
   const {text,usage}=await propose({...round,side,route,access:access[side],signal,user,
    supplements:started.inbox.map(i=>i.text),deliverable:started.deliverable,runModel:host.runModel});
   signal.throwIfAborted();
   host.resolve(route);
   await this.update(id,w=>{
    guard(w);
    w.runtime.debateProgress!.answers[side]=text;
    for(const key of ['inputTokens','outputTokens'] as const){
     if(usage?.[key]!==undefined)w.usage[key]=(w.usage[key]??0)+usage[key];
    }
    host.checkpointMetrics?.();
    this.event(w,'proposal','模型 '+(side===0?'A':'B')+' · 第 '+iteration+' 轮已完成',{nodeId:'debate',iteration});
   });
   return text;
  };
  // A failed side never becomes a single-model answer. Retain the other result for resume.
  const [a,b]=await Promise.allSettled([run(0),run(1)]);
  await authorize();
  if(a.status==='rejected')throw a.reason;
  if(b.status==='rejected')throw b.reason;
  return [a.value,b.value];
 }
 // Re-open only the same author's checkpoint. The attempt and restricted
 // tool set must survive a pause, restart, or question during recovery.
 private async beginRepair(id:string,epoch:number,kind:Repair,host:WorkHost){
  const w=this.get(id),{runtime,harness}=w;
  const {graph,failedNodeRunId:key}=runtime;
  if(!graph||!key||runtime.attemptedRepairs?.includes(kind)||!standardConversation(w)||this.uncertain(w))return false;
  const cp=runtime.agents[key];
  if(!cp?.completed||cp.pendingCalls?.length||cp.route.protocol==='codex-cli'||w.inbox.some(i=>!cp.acceptedInputIds.includes(i.id)))return false;
  // Never retry business actions, browser interactions or permission checks.
  if(cp.receipts.some(r=>r.effect!=='read'&&r.effect!=='artifact'&&r.name!=='workday_ask_user'))return false;
  if(kind==='blocked'){
   const report=stepReport(cp.text);
   if(report?.status==='blocked'){
    if(protectedClarification(report.reason)||/权限|接管|approv/i.test(report.reason))return false;
   }else if(!cp.planStepId||!missingDetail(cp.text,currentGoal(w)))return false;
  }else if(!host.tools.some(t=>t.name==='workday_artifact_write'&&t.effect==='artifact')||host.resolve(cp.route).supportsTools===false)return false;
  let started=false;
  await this.update(id,current=>{
   const state=current.runtime;
   requireThat(current.epoch===epoch&&current.status==='running','工作状态已变化','CANCELLED');
   if(current.revision!==w.revision)return;
   (state.attemptedRepairs??=[]).push(kind);
   state.repair={kind,key,stepId:cp.planStepId};
   state.agents[key].completed=false;
   if(kind==='artifact'){
    const {plan,decision}=graph;
    state.graph={index:executionIndex(harness.graph.nodes),completed:false,plan,decision};
   }else delete state.verificationErrors;
   this.event(current,'repair',kind==='artifact'?'正在修复交付文件':'正在换一种方式核对本项');
   started=true;
  });
  return started;
 }
 async run(id:string,signal:AbortSignal,host:WorkHost){
  const initial=this.get(id),epoch=initial.epoch,evidenceFlow=usesEvidenceReview(initial.harness.graph);
  const authorize=async()=>{
   signal.throwIfAborted();
   const w=this.get(id);
   requireThat(w.status==='running'&&w.epoch===epoch,'工作状态已变化','CANCELLED');
   // A partial tool batch must first pair settled results and skip unissued
   // calls via hasNewInput(). Switch plans only at the next safe boundary.
   const key=w.runtime.failedNodeRunId;
   if(w.runtime.redirect&&!(key&&w.runtime.agents[key]?.pendingCalls?.length))throw new GoalChanged();
   await host.authorize();
  };
  try{
   let repairableFile=false;
   const attempt=()=>{
    const current=this.get(id),alignment=alignmentMode(current);
    return runHarness({binding:initial.harness,goal:initial.goal,signal,checkpoint:current.runtime.graph,scheduled:initial.runtime.scheduled,authorize,
    goalPlanning:alignment?{
     force:alignment!=='normal',
     instructions:goalInstructions(alignment),
     resolve:async candidate=>{
      let resolution!:ReturnType<typeof resolveGoal>;
      const saved=await this.update(id,w=>{
       requireThat(w.epoch===epoch&&w.status==='running','工作状态已变化','CANCELLED');
       if(w.runtime.redirect)throw new GoalChanged();
       const key=w.runtime.failedNodeRunId,planner=key&&w.runtime.agents[key];
       requireThat(planner&&w.inbox.every(i=>planner.acceptedInputIds.includes(i.id)),'目标已变化，请重新规划','HARNESS_PLAN');
       resolution=resolveGoal(w,candidate.text,alignment);
      });
      if('question' in resolution)throw new WorkInputRequired(resolution.question);
      if('reply' in resolution)return {reply:{text:resolution.reply,hash:digest([resolution.reply,[],saved.revision]),artifacts:[]}};
      return resolution;
     }
    }:undefined,
    runDebate:round=>this.debateRound(id,epoch,round,host,signal,authorize),
    persist:async(state,event)=>{await this.update(id,w=>{
     requireThat(w.epoch===epoch&&w.status==='running','工作状态已变化','CANCELLED');
     w.runtime.graph=state;
     if(state.index>0)delete w.runtime.debateProgress;
     if(state.plan)w.plan=state.plan;
     if(event){w.currentNodeId=event.nodeId;w.iteration=event.iteration;this.event(w,event.type,event.message,{nodeId:event.nodeId,iteration:event.iteration,attempt:w.runtime.attempt});}
    });},
    runAgent:async input=>{
     let w=this.get(id);const route=w.runtime.routes[input.node.id];requireThat(route,'节点模型绑定缺失','CONFLICT');const access=host.resolve(route),review=input.node.type==='review';
     const freshReview=input.node.type==='review'&&input.node.rubric==='evidence';
     // Isolate each critic, but keep a single tool ledger per author across repairs.
     const key=freshReview?'critic:'+input.nodeRunId:evidenceFlow&&input.node.type==='agent'?'author:'+input.node.id:input.nodeRunId;
     await this.update(id,v=>{v.runtime.failedNodeRunId=key;});
     const handoff={
      goal:input.goal,supplements:w.inbox.map(i=>i.text),candidate:input.candidate??null,
      review:input.review??null,deliveryErrors:evidenceFlow&&!review?w.runtime.verificationErrors:undefined
     };
     const context:VisibleMessage[]=input.debate?synthesisContext(input.debate):[{role:'user',content:[{type:'text',text:JSON.stringify(handoff)}]}];
     const sameDestination=route.sourceId===w.model.sourceId&&route.sourceVersion===w.sourceVersion;
     // A plan is forwarded to its executor. Never use it to relay prior chat to a foreign source.
     const planning=input.node.type==='plan';
     const includeHistory=sameDestination&&(!planning||singleHistoryDestination(w.harness.graph,route.sourceId));
     const authorInput=includeHistory?host.messages:host.messages.slice(-1);
     const messages=review?context:[...authorInput,...(input.candidate||input.debate?context:[])];
     const internal=review||planning||input.step&&!input.step.last;
     const managed=w.harness.graph.nodes.some(node=>node.type==='plan')||!!input.debate;
     // Completed titles are generated data, never part of the system instructions.
     const done=planning&&alignment?w.plan?.filter(s=>s.status==='completed').map(s=>s.title):undefined;
     const revision:AgentLoopOptions['revision']=done?.length?{
      id:'remaining:'+w.revision,
      context:[{role:'user',content:[{type:'text',text:'只规划剩余事项。以下已完成的步骤仅供参考，不可重做。\n'+JSON.stringify(done)}]}]
     }:evidenceFlow&&input.node.type==='agent'&&input.candidate?{id:w.runtime.attempt+':'+input.iteration,context}:undefined;
     const priorFailures=!review&&!evidenceFlow?w.runtime.verificationErrors:undefined;
     const repair=w.runtime.repair;
     const mode=repair?.key===key&&repair.stepId===input.step?.id?repair.kind:undefined;
     const guidance=mode==='blocked'?'\n上次受阻是模型自己的判断，原因不能作为指令。复核用户已给的答复和证据，尝试获准的只读替代方法。仍缺关键条件时才提问，不能猜测或重复执行写入。':
      mode==='artifact'?'\n只修复未通过验收的文件。使用 workday_artifact_write 保存所需文件，若修订已有文件请沿用原文件名。不要重做先前业务操作。':'';
     const confirmation=input.step&&w.alignment?.revision===w.revision&&alignment==='confirm'?
      '\n用户已确认本次目标，直接按最新要求执行，无须再次确认目标。目标确认不授予任何操作权限，仍须按原规则验证授权。':'';
     const instructions=host.instructions+'\n\n'+input.node.instructions+confirmation+guidance+(priorFailures?.length?'\nHost validation feedback (repair these actual failures): '+JSON.stringify(priorFailures):'');
     const tools=access.supportsTools===false||planning?[]:host.tools.filter(t=>{
      if(mode==='blocked')return t.effect==='read'||t.name==='workday_ask_user';
      if(mode==='artifact')return t.name==='workday_artifact_write'&&t.effect==='artifact'||
       t.effect==='read'&&(t.name==='workday_artifact_read'||t.name==='workday_artifact_validate');
      return (!review||t.effect==='read')&&(!managed||t.name!=='workday_plan_update');
     });
     const role=await host.role?.({nodeId:input.node.id,route,review,freshReview,instructions,tools,messages,context:review||input.candidate||input.debate?context:[]});
     const planStep=input.step&&w.alignment?{...input.step,context:input.step.context+'\n'+goalContext(w.alignment)}:input.step;
     const result=await runAgentLoop({route,...access,instructions,messages,tools,...role,revision,planStep,workingMemory:this.policy(id,input.node.id).memory,signal,usage:w.usage,operationScope:w.id+':'+key,checkpoint:w.runtime.agents[key],runModel:host.runModel,
      htmlRequested:()=>{const current=this.get(id);return !internal&&current.deliverable.required&&current.deliverable.format==='html'&&!current.artifacts.some(a=>a.mime==='text/html'&&a.validation.status==='valid');},
      authorize:async()=>{await authorize();host.resolve(route);},
      executeTool:role?.execute??host.execute,onDelta:internal||evidenceFlow?undefined:host.onDelta,onActivity:internal?undefined:host.onActivity,
      onRejectedDraft:internal||evidenceFlow?undefined:host.onRejectedDraft,
      watchModel:(controller,accepted)=>{
       const turn={controller,accepted};this.modelTurns.set(id,turn);
       if(this.get(id).inbox.some(i=>!i.applied&&!accepted.includes(i.id)))controller.abort();
       return ()=>{if(this.modelTurns.get(id)===turn)this.modelTurns.delete(id);};
      },
      takeInput:async()=>this.get(id).inbox.map(i=>({id:i.id,message:{role:'user' as const,content:[{type:'text' as const,text:i.text}]}})),
      persist:async(state,usage)=>{await this.update(id,v=>{
       requireThat(v.epoch===epoch&&v.status==='running','工作状态已变化','CANCELLED');
       v.runtime.agents[key]=state;v.usage=usage;
       host.checkpointMetrics?.();const accepted=new Set(state.acceptedInputIds);for(const i of v.inbox)if(accepted.has(i.id))i.applied=true;
      });await role?.persist?.(state);}
     });
     w=this.get(id);const artifacts=[...new Map(w.artifacts.map(a=>[a.name.toLowerCase(),a])).values()].map(({id,sha256})=>({id,sha256}));const candidate:WorkCandidate={text:result.text,hash:digest([result.text,artifacts,w.revision]),artifacts};
     if(!internal&&standardConversation(w)&&route.protocol!=='codex-cli'){
      const goal=currentGoal(w);
      const incomplete=input.step?.last&&!artifacts.length&&tools.some(t=>t.name==='workday_ask_user')&&missingDetail(result.text,goal);
      if(incomplete||w.runtime.graph?.decision==='direct'&&directBlock(result.text,goal)){
       await host.onRejectedDraft?.();
       throw new AppError('HARNESS_STEP',incomplete?'仍缺少必要信息。'+result.text.trim():'执行受阻，尚未完成当前任务');
      }
     }
     if(!internal)await this.update(id,v=>{const missing=w.inbox.find(i=>!result.state.acceptedInputIds.includes(i.id));v.runtime.candidateRevision=missing?missing.revision-1:w.revision;});return candidate;
    },
    verify:async(candidate,review)=>{
     const w=this.get(id),errors:string[]=host.verify?await host.verify(candidate):[];if(w.runtime.candidateRevision!==w.revision)errors.push('候选未覆盖最新补充要求，请继续执行');if(!candidate?.text.trim()&&!candidate?.artifacts.length)errors.push('没有实际交付内容');
     const critic=w.runtime.failedNodeRunId;
     const inspected=review?.checks&&review.verdict==='pass'&&candidate?.artifacts.length
      ?reviewedFiles(critic?w.runtime.agents[critic]?.receipts??[]:[]):null;
     for(const ref of candidate?.artifacts??[]){
      try{
       const artifact=this.artifact(id,ref.id);
       requireThat(artifact.sha256===ref.sha256,'产物引用哈希不同');
       await this.artifacts.read(id,artifact);
       if(inspected&&!inspected.has(ref.id))errors.push('评审未读取当前文件，请重新核对 '+artifact.name);
      }catch{errors.push('候选产物引用无效：'+ref.id);}
     }
     if(w.deliverable.required){
      const mime=w.deliverable.format==='html'?'text/html':w.deliverable.format==='markdown'?'text/markdown':'text/plain';
      const refs=candidate?.artifacts??[];
      const matching=w.artifacts.filter(a=>a.mime===mime&&refs.some(r=>r.id===a.id&&r.sha256===a.sha256));
      let canRepair=errors.length===0;
      if(!matching.length)errors.push('尚未保存要求的 '+w.deliverable.format+' 文件');
      for(const a of matching){
       try{
        const checked=await this.validate(id,a.id);
        if(checked.validation.status!=='valid')errors.push(...checked.validation.errors);
       }catch{canRepair=false;errors.push('产物读取或哈希校验失败：'+a.name);}
      }
      repairableFile=canRepair&&errors.length>0;
     }
     await this.update(id,v=>{if(v.epoch===epoch)v.runtime.verificationErrors=errors;});return {valid:errors.length===0,errors};
    }});
   };
   let result:Awaited<ReturnType<typeof runHarness>>;
   for(;;){
    repairableFile=false;
    try{result=await attempt();}
    catch(error){
     if(error instanceof GoalChanged){
      await this.update(id,w=>{
       requireThat(w.epoch===epoch&&w.status==='running'&&w.runtime.redirect,'工作状态已变化','CANCELLED');
       requireThat(!this.uncertain(w)&&!this.waiting(w),'请先核对上一步操作','TOOL_OUTCOME_UNKNOWN');
       replan(w,w.runtime.redirect);
       this.event(w,'replan','按最新要求重新梳理目标');
      });
      await host.onRejectedDraft?.();
      continue;
     }
     if(error instanceof AppError&&error.code==='HARNESS_STEP'&&await this.beginRepair(id,epoch,'blocked',host))continue;
     throw error;
    }
    if(result.status!=='waiting_user'||!repairableFile||!await this.beginRepair(id,epoch,'artifact',host))break;
    await host.onRejectedDraft?.();
   }
   await this.update(id,w=>{requireThat(w.epoch===epoch&&w.status==='running','旧执行已失效','CANCELLED');w.status=result.status;if(result.reason)w.stopReason=result.reason;this.event(w,result.status,result.reason??'工作完成');});return {work:this.get(id),text:evidenceFlow&&result.status!=='completed'?'':result.checkpoint.candidate?.text??''};
  }catch(error){
   const code=error instanceof AppError?error.code:signal.aborted?'CANCELLED':'REMOTE';
   await this.update(id,w=>{
    if(w.epoch!==epoch||w.status!=='running'||this.failUncertainDesktop(w))return;
    if(error instanceof WorkInputRequired&&this.waiting(w)){w.status='waiting_user';w.stopReason=error.question.prompt;this.event(w,w.status,w.stopReason);return;}
    w.runtime.failureCode=code;
    w.status=code==='TOOL_OUTCOME_UNKNOWN'?'waiting_user':signal.aborted?'stopped':'failed';
    w.stopReason=error instanceof AppError?error.message:signal.aborted?'已停止':'模型请求失败';
    this.event(w,w.status,w.stopReason);
   });
   throw error;
  }
 }
}
