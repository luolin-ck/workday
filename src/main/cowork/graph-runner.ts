import {isDebateHarness,type HarnessAgentNode,type HarnessNode,type WorkCandidate,type WorkPlanStep} from '../../shared/cowork';
import type {HarnessCheckpoint,HarnessRunOptions,HarnessRunResult,HarnessRuntimeEvent} from './runtime-contracts';
import {requireThat} from '../validation';
import {boundedString,MODEL_LIMITS} from '../chat/model-validation';
import {parseReview,restoreReview,reviewInstructions} from './evidence-review';
import {harnessHash,validateHarness} from './harness-validator';
import {checkStepResult,parsePlan,planningInstructions,stepInstructions,validSavedPlan} from './flow-plan';
import {needsPlanning} from './planning-decision';

function candidateValid(candidate:WorkCandidate){requireThat(candidate&&/^[a-f0-9]{64}$/.test(candidate.hash)&&Array.isArray(candidate.artifacts)&&candidate.artifacts.length<=100,'作者候选结构无效','HARNESS_CANDIDATE');boundedString(candidate.text,MODEL_LIMITS.textBytes,'作者候选超过上限');for(const ref of candidate.artifacts)requireThat(typeof ref.id==='string'&&ref.id.length>0&&ref.id.length<=200&&/^[a-f0-9]{64}$/.test(ref.sha256),'作者产物引用无效','HARNESS_CANDIDATE');}

function reviews(nodes:HarnessNode[]){
 return nodes.flatMap(node=>node.type==='loop'?node.body:node.type==='review'?[node]:[]).filter(node=>node.type==='review');
}

function debatePlan(state:HarnessCheckpoint):WorkPlanStep[]{
 const active=state.completed?3:state.index>0?2:state.debate?1:0;
 return ['两个模型独立作答','交换初稿，互评修订','汇总并验收交付'].map((title,i)=>({
  id:'step-'+(i+1),title,status:i<active?'completed':i===active?'running':'pending'
 }));
}

function checkPair(pair:[string,string]){
 requireThat(Array.isArray(pair)&&pair.length===2,'双模型输出不完整','HARNESS_INVALID');
 for(const text of pair)requireThat(boundedString(text,MODEL_LIMITS.textBytes,'模型输出超过上限').trim(),'未收到两份有效答复','HARNESS_INVALID');
}

function checkDebateState(state:HarnessCheckpoint){
 requireThat(!state.loop&&!state.review&&!!state.candidate===(state.index>=2),'双模型对抗进度无效','HARNESS_INVALID');
 if(state.debate!==undefined)checkPair(state.debate);
 else requireThat(state.index===0,'缺少双模型修订稿','HARNESS_INVALID');
 if(!state.debate&&!state.plan)return;
 const plan=state.plan,expected=debatePlan(state);
 requireThat(plan&&validSavedPlan(plan,state.completed)&&plan.length===expected.length&&
  plan.every((s,i)=>s.title===expected[i].title&&s.status===expected[i].status),'双模型计划进度与执行位置不一致','HARNESS_INVALID');
}

// A checklist belongs to the first author (possibly inside a loop), even
// when a decision precedes the planner. Retries must return to that author.
export function executionIndex(nodes:HarnessNode[]){
 return nodes.findIndex(node=>node.type==='agent'||node.type==='loop');
}

/** A read-only reflection can end here. Executable plans still require author and verification. */
export async function runHarness(options:HarnessRunOptions):Promise<HarnessRunResult>{
 const binding=structuredClone(options.binding),validation=validateHarness(binding.graph);requireThat(validation.valid,'工作图无效：'+validation.issues.map(issue=>issue.message).join('；'),'HARNESS_INVALID');requireThat(binding.ref.hash===harnessHash(binding.graph),'固定工作图哈希不匹配','HARNESS_INVALID');
 const state:HarnessCheckpoint=options.checkpoint?structuredClone(options.checkpoint):{index:0,completed:false};const nodes=binding.graph.nodes;
 requireThat(Number.isInteger(state.index)&&state.index>=0&&state.index<=nodes.length,'工作图检查点无效','HARNESS_INVALID');if(state.candidate)candidateValid(state.candidate);
 const debate=nodes[0].type==='debate';
 requireThat(debate===isDebateHarness(binding.ref),'双模型对抗仅支持内置流程','HARNESS_INVALID');
 if(debate)checkDebateState(state);
 else requireThat(state.debate===undefined,'当前流程不支持双模型输出','HARNESS_INVALID');
 const reviewers=reviews(nodes);
 if(state.review){
  // Checkpoints between two different review nodes must use the last executed rubric.
  const done=reviews(nodes.slice(0,state.index));
  const current=nodes[state.index];
  if(state.loop&&current?.type==='loop'){
   if(state.loop.iteration>1)done.push(...reviews(current.body));
   done.push(...reviews(current.body.slice(0,state.loop.index)));
  }
  state.review=restoreReview(state.review,state.candidate,done.at(-1)?.rubric==='evidence');
 }
 const authorize=async()=>{options.signal.throwIfAborted();await options.authorize();options.signal.throwIfAborted();};
 const persist=async(event?:HarnessRuntimeEvent)=>{await options.persist(structuredClone(state),event);};
 const event=(type:HarnessRuntimeEvent['type'],nodeId:string,iteration:number,message:string):HarnessRuntimeEvent=>({type,nodeId,iteration,message});
 const runId=(id:string,iteration:number)=>`${binding.ref.id}:${binding.ref.version}:${id}:${iteration}`;
 const firstAuthor=executionIndex(nodes);
 const decided=nodes[0].type==='decision'&&state.index>0;
 const direct=state.decision==='direct'&&!options.scheduled&&state.index>=firstAuthor;
 requireThat(decided?state.decision==='plan'||direct:state.decision===undefined,'任务判断与执行位置不一致','HARNESS_INVALID');
 if(state.reflection){
  requireThat(options.goalPlanning&&state.completed&&state.index===nodes.length&&state.decision==='plan'&&state.candidate&&!state.plan,'目标复述进度无效','HARNESS_INVALID');
  return {status:'completed',checkpoint:state};
 }
 const planned=nodes[firstAuthor-1]?.type==='plan'&&state.index>=firstAuthor&&state.decision!=='direct';
 if(!debate)requireThat(planned?validSavedPlan(state.plan,state.completed):state.plan===undefined,'计划进度与执行位置不一致','HARNESS_INVALID');
 const runSteps=async(node:HarnessAgentNode)=>{
  const plan=state.plan!;
  for(let i=0;i<plan.length;i++){
   const step=plan[i],last=i===plan.length-1;
   if(step.status==='completed')continue;
   await authorize();
   if(step.status==='pending'){
    step.status='running';
    await persist(event('step_started',node.id,1,'开始第 '+(i+1)+' 项'));
   }
   await authorize();
   const result=await options.runAgent({
    node:{...node,instructions:node.instructions+'\n'+stepInstructions(i,plan.length)},
    nodeRunId:runId(node.id,1),iteration:1,goal:options.goal,
    step:{id:step.id,last,context:JSON.stringify({plan,current:step.id})}
   });
   await authorize();candidateValid(result);checkStepResult(result.text,last);
   // The final item is committed together with the host's verification, never on a model claim.
   if(last){state.candidate=structuredClone(result);delete state.review;return;}
   step.status='completed';
   await persist(event('step_completed',node.id,1,'完成第 '+(i+1)+' 项'));
  }
 };
 const runAgent=async(node:HarnessAgentNode,iteration:number)=>{
  await authorize();if(node.type==='review')requireThat(state.candidate,'独立评审没有作者候选','HARNESS_REVIEW');
  const boundNode=structuredClone(node);
  if(node.type==='review')boundNode.instructions+='\n'+reviewInstructions(node);
  await persist(event('node_started',node.id,iteration,debate?'模型 A 正在汇总两份修订稿':node.type==='review'?'独立评审开始':'作者执行开始'));await authorize();
  if(!debate&&state.plan&&!state.candidate&&state.index===firstAuthor&&iteration===1&&(!state.loop||state.loop.index===0))return runSteps(boundNode);
  const result=await options.runAgent({node:boundNode,nodeRunId:runId(node.id,iteration),iteration,goal:options.goal,...(state.debate?{debate:structuredClone(state.debate)}:{}),...(state.candidate?{candidate:structuredClone(state.candidate)}:{}),...(node.type==='agent'&&state.review?{review:structuredClone(state.review)}:{})});
  await authorize();candidateValid(result);
  if(node.type==='review')state.review=parseReview(result.text,state.candidate!,node.rubric);else{state.candidate=structuredClone(result);delete state.review;}
 };
 const completedEvent=(node:HarnessAgentNode,iteration:number)=>{
  const report=state.review;
  if(node.type!=='review'||!report?.checks)return event('node_completed',node.id,iteration,'节点完成');
  const count=Object.values(report.checks).length;
  const result=report.verdict==='pass'?'':'，退回修改';
  return event('node_completed',node.id,iteration,'第 '+iteration+' 轮评审 · '+(count-report.findings.length)+'/'+count+' 项通过'+result);
 };
 const verification=async(nodeId:string,iteration:number,requireReview=reviewers.length>0)=>{
  await authorize();await persist(event('verification',nodeId,iteration,'验证当前候选与实际交付'));await authorize();
  const errors:string[]=[];
  if(!state.candidate)errors.push('尚无作者候选');
  if(requireReview){
   if(!state.review||state.review.candidateHash!==state.candidate?.hash)errors.push('当前候选尚未通过独立评审');
   else if(state.review.verdict!=='pass'){
    errors.push(...state.review.findings.slice(0,3).map(f=>f.message.slice(0,200)+'（'+f.evidence.slice(0,160)+'）'));
   }
  }
  const actual=await options.verify(state.candidate?structuredClone(state.candidate):undefined,state.review?structuredClone(state.review):undefined);
  await authorize();
  if(!actual.valid){
   const failures=actual.errors.filter(e=>e.trim()).slice(0,20).map(e=>e.slice(0,2000));
   errors.push(...(failures.length?failures:['实际交付验证未通过']));
  }
  return {valid:errors.length===0,errors};
 };
 await authorize();if(state.completed){requireThat(state.index===nodes.length,'完成检查点位置无效','HARNESS_INVALID');return {status:'completed',checkpoint:state};}requireThat(state.index<nodes.length,'工作图检查点未经过验收','HARNESS_INVALID');
 while(state.index<nodes.length){
  const node=nodes[state.index];
  if(node.type==='decision'){
   await authorize();
   const plan=options.scheduled||options.goalPlanning?.force||needsPlanning(options.goal);
   state.decision=plan?'plan':'direct';
   state.index=plan?state.index+1:firstAuthor;
   await persist(event('node_completed',node.id,1,plan?'先规划再执行':'直接执行'));
   continue;
  }
  if(node.type==='debate'){
   requireThat(options.runDebate,'双模型对抗不可用','HARNESS_INVALID');
   await authorize();
   // Commit both outputs atomically. At index 0 a saved pair is the first round.
   const previous=state.debate,iteration=previous?2:1;
   state.plan=debatePlan(state);
   await persist(event(previous?'step_started':'node_started',node.id,iteration,previous?'交换初稿，双方互评修订':'两个模型正在并行作答'));
   await authorize();
   const pair=await options.runDebate(previous?{iteration:2,previous:structuredClone(previous)}:{iteration:1});
   await authorize();checkPair(pair);
   state.debate=structuredClone(pair);
   if(previous)state.index++;
   state.plan=debatePlan(state);
   await persist(event(previous?'node_completed':'step_completed',node.id,iteration,previous?'已收到两份修订稿':'已收到两份初稿'));
   continue;
  }
  if(node.type==='plan'){
   await authorize();await persist(event('node_started',node.id,1,'正在规划步骤'));await authorize();
   const result=await options.runAgent({node:{...node,instructions:options.goalPlanning?.instructions??planningInstructions},nodeRunId:runId(node.id,1),iteration:1,goal:options.goal});
   await authorize();candidateValid(result);
   const resolved=options.goalPlanning?await options.goalPlanning.resolve(result):{plan:parsePlan(result.text)};
   await authorize();
   if('reply' in resolved){
    candidateValid(resolved.reply);
    state.candidate=resolved.reply;state.index=nodes.length;state.completed=true;state.reflection=true;
    await persist(event('node_completed',node.id,1,'已说明目标，未执行操作'));
    break;
   }
   state.plan=resolved.plan;state.index++;
   await persist(event('node_completed',node.id,1,'已规划 '+state.plan.length+' 项待办'));continue;
  }
  if(node.type==='agent'||node.type==='review'){requireThat(!state.loop,'循环检查点与节点不匹配','HARNESS_INVALID');await runAgent(node,1);state.index++;await persist(completedEvent(node,1));continue;}
  if(node.type==='loop'){
   if(!state.loop){state.loop={nodeId:node.id,iteration:1,index:0};await persist(event('loop_started',node.id,1,'循环开始'));}
   const loop=state.loop;requireThat(loop.nodeId===node.id&&Number.isInteger(loop.iteration)&&loop.iteration>=1&&loop.iteration<=node.iterations&&Number.isInteger(loop.index)&&loop.index>=0&&loop.index<=node.body.length,'循环检查点无效','HARNESS_INVALID');
   for(;;){
    while(loop.index<node.body.length){const child=node.body[loop.index];await runAgent(child,loop.iteration);loop.index++;await persist(completedEvent(child,loop.iteration));}
    const checked=node.mode==='at_most'?await verification(node.id,loop.iteration,node.body.some(child=>child.type==='review')):undefined;
    if(checked?.valid||loop.iteration===node.iterations){
     if(node.mode==='at_most'&&!checked?.valid){await persist(event('loop_completed',node.id,loop.iteration,'达到最多轮数，尚未通过验收'));return {status:'waiting_user',checkpoint:state,reason:'第 '+loop.iteration+' 轮未通过，已暂停。'+(checked?.errors.join('；')||'目标尚未达标')};}
     const iteration=loop.iteration;delete state.loop;state.index++;await persist(event('loop_completed',node.id,iteration,'循环完成'));break;
    }
    loop.iteration++;loop.index=0;await persist(event('loop_started',node.id,loop.iteration,'下一轮开始'));
   }
   continue;
  }
  requireThat(!state.loop,'验收检查点仍有未完成循环','HARNESS_INVALID');await persist(event('node_started',node.id,1,'交付验收开始'));const checked=await verification(node.id,1);
  if(!checked.valid){await persist(event('node_completed',node.id,1,'验收未通过'));return {status:'waiting_user',checkpoint:state,reason:checked.errors.join('；')||'实际交付验证未通过'};}
  if(state.plan){
   requireThat(state.plan.at(-1)?.status==='running'&&state.plan.slice(0,-1).every(s=>s.status==='completed'),'计划仍有未完成的步骤','HARNESS_INVALID');
   state.plan.at(-1)!.status='completed';
  }
  state.index++;state.completed=true;await persist(event('node_completed',node.id,1,'交付验收通过'));
 }
 return {status:'completed',checkpoint:state};
}
