import {randomUUID} from 'node:crypto';
import type {WorkAlignment,WorkPlanStep,WorkQuestion} from '../../shared/cowork';
import {AppError,requireThat} from '../validation';
import {validSavedPlan} from './flow-plan';
import {goalMode,parseGoalPlan,supportsAlignment,type GoalMode} from './goal-alignment';
import type {WorkRecord} from './work-coordinator';

export interface GoalWait {
 question:WorkQuestion;
 revision:number;
 plan?:WorkPlanStep[];
 retry?:true;
}

export function alignmentMode(w:WorkRecord):GoalMode|undefined{
 if(w.runtime.scheduled||w.runtime.deliverableLocked||!supportsAlignment(w.harness.ref))return;
 return w.runtime.goalMode??goalMode(w.goal);
}

export function correctedMode(mode:GoalMode,intent:GoalMode):GoalMode{
 if(intent==='reflect'||mode==='reflect')return 'reflect';
 if(intent==='confirm'||mode==='confirm')return 'confirm';
 return 'auto';
}

export function validGoalWait(w:WorkRecord){
 const {goalWait:wait,graph}=w.runtime;
 const mode=alignmentMode(w);
 if(!wait||!mode||graph?.decision!=='plan'||graph.index!==1||graph.completed||wait.revision!==w.revision)return false;
 if(wait.retry)return wait.question.kind==='goal_clarify'&&!wait.plan;
 if(w.alignment?.revision!==wait.revision)return false;
 return wait.question.kind==='goal_confirm'?mode==='confirm'&&validSavedPlan(wait.plan,false)
  :wait.question.kind==='goal_clarify'&&!wait.plan;
}

function waitFor(w:WorkRecord,kind:WorkQuestion['kind'],prompt:string,options:string[],extra:Pick<GoalWait,'plan'|'retry'>={}){
 const question={id:randomUUID(),kind,prompt,options,allowText:true};
 w.runtime.goalWait={question,revision:w.revision,...extra};
 return {question};
}

function reflection(a:WorkAlignment){
 return [a.summary,...a.constraints,a.assumption?'我暂时按「'+a.assumption+'」理解。':'',
  ...a.criteria.map(item=>'• '+item)].filter(Boolean).join('\n\n');
}

// The planner supplies content only. Branch choice, version, step identity and
// confirmation always belong to the host. Commit the wait before suspending.
type GoalResolution={question:WorkQuestion}|{reply:string}|{plan:WorkPlanStep[]};
export function resolveGoal(w:WorkRecord,text:string,mode:GoalMode):GoalResolution{
 let result:ReturnType<typeof parseGoalPlan>;
 try{result=parseGoalPlan(text,mode);}
 catch(error){
  if(!(error instanceof AppError)||error.code!=='HARNESS_PLAN'||mode!=='confirm'&&mode!=='reflect')throw error;
  return waitFor(w,'goal_clarify','未能整理出目标，尚未执行。',['重新梳理'],{retry:true});
 }
 if(result.alignment)w.alignment={...result.alignment,revision:w.revision};
 if(mode==='reflect'&&w.alignment)return {reply:reflection(w.alignment)};
 if(result.question)return waitFor(w,'goal_clarify',result.question.prompt,result.question.options);
 requireThat(result.plan,'缺少执行计划','HARNESS_PLAN');
 const done=w.plan?.filter(s=>s.status==='completed')??[];
 const plan=[...done,...result.plan.map((s,i)=>({...s,id:'step-'+(done.length+i+1)}))];
 requireThat(validSavedPlan(plan,false),'请只规划剩余事项，不要重复已完成的步骤','HARNESS_PLAN');
 if(mode==='confirm')return waitFor(w,'goal_confirm','确认本次目标后再执行',['按这个做'],{plan});
 return {plan};
}

export function replan(w:WorkRecord,mode:GoalMode){
 w.runtime.goalMode=mode;
 delete w.runtime.redirect;
 if(mode==='reflect')w.deliverable={format:'answer',required:false};
 delete w.runtime.goalWait;
 delete w.alignment;
 const completed=w.plan?.filter(s=>s.status==='completed');
 if(completed?.length)w.plan=completed;else delete w.plan;
 w.runtime.graph={index:1,decision:'plan',completed:false};
 delete w.runtime.candidateRevision;
 delete w.runtime.repair;
 delete w.runtime.verificationErrors;
 delete w.runtime.failedNodeRunId;
 delete w.runtime.failureCode;
 // Preserve successful tool receipts and model history. Discard actions
 // proposed for the superseded plan that have not yet been dispatched.
 for(const cp of Object.values(w.runtime.agents)){
  delete cp.planStepId;
  delete cp.pendingCalls;
  delete cp.pendingOutput;
  delete cp.pendingTools;
  delete cp.pendingHtmlDraft;
  cp.completed=false;
  cp.text='';
 }
}

export function answerGoal(w:WorkRecord,answer:string,authorIndex:number){
 const wait=w.runtime.goalWait;
 requireThat(wait&&validGoalWait(w),'目标已变化，请查看最新问题','CONFLICT');
 if(wait.question.kind==='goal_confirm'&&answer==='按这个做'){
  w.plan=wait.plan;
  w.runtime.graph={index:authorIndex,decision:'plan',plan:wait.plan,completed:false};
  delete w.runtime.goalWait;
  return;
 }
 const mode=alignmentMode(w)!;
 const retry=wait.retry&&answer==='重新梳理';
 if(!retry){
  requireThat(w.inbox.length<100,'补充输入已达上限','LIMIT');
  w.inbox.push({id:randomUUID(),text:answer,revision:++w.revision,createdAt:new Date().toISOString(),applied:false});
 }
 const intent=wait.question.options.includes(answer)?'normal':goalMode(answer);
 replan(w,correctedMode(mode,intent));
 return !retry?answer:undefined;
}
