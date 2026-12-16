import type {HarnessAgentNode,ReviewReport,WorkCandidate} from '../../shared/cowork';
import type {HarnessCheckpoint,HarnessRunOptions,HarnessRunResult,HarnessRuntimeEvent} from './runtime-contracts';
import {AppError,requireThat} from '../validation';
import {boundedString,MODEL_LIMITS} from '../chat/model-validation';
import {reviewReportSchema} from './cowork-schemas';
import {harnessHash,validateHarness} from './harness-validator';
import {checkStepResult,parsePlan,planningInstructions,stepInstructions,validSavedPlan} from './flow-plan';

function candidateValid(candidate:WorkCandidate){requireThat(candidate&&/^[a-f0-9]{64}$/.test(candidate.hash)&&Array.isArray(candidate.artifacts)&&candidate.artifacts.length<=100,'作者候选结构无效','HARNESS_CANDIDATE');boundedString(candidate.text,MODEL_LIMITS.textBytes,'作者候选超过上限');for(const ref of candidate.artifacts)requireThat(typeof ref.id==='string'&&ref.id.length>0&&ref.id.length<=200&&/^[a-f0-9]{64}$/.test(ref.sha256),'作者产物引用无效','HARNESS_CANDIDATE');}
function parseReview(text:string,candidate:WorkCandidate):ReviewReport{
 let value:unknown;try{value=JSON.parse(text);}catch{throw new AppError('HARNESS_REVIEW','评审必须返回结构化 JSON 报告');}
 const parsed=reviewReportSchema.safeParse(value);requireThat(parsed.success,'评审报告结构无效','HARNESS_REVIEW');const report=parsed.data;
 requireThat(report.candidateHash===candidate.hash,'评审报告绑定了过期或不同候选','HARNESS_REVIEW');requireThat(report.verdict!=='revise'||report.findings.length>0,'修改建议必须有可核查问题','HARNESS_REVIEW');return report;
}

/** Serial structured graph. Each saved node and loop iteration performs real work. */
export async function runHarness(options:HarnessRunOptions):Promise<HarnessRunResult>{
 const binding=structuredClone(options.binding),validation=validateHarness(binding.graph);requireThat(validation.valid,'工作图无效：'+validation.issues.map(issue=>issue.message).join('；'),'HARNESS_INVALID');requireThat(binding.ref.hash===harnessHash(binding.graph),'固定工作图哈希不匹配','HARNESS_INVALID');
 const state:HarnessCheckpoint=options.checkpoint?structuredClone(options.checkpoint):{index:0,completed:false};const nodes=binding.graph.nodes;
 requireThat(Number.isInteger(state.index)&&state.index>=0&&state.index<=nodes.length,'工作图检查点无效','HARNESS_INVALID');if(state.candidate)candidateValid(state.candidate);
 const needsReview=nodes.some(node=>node.type==='review'||node.type==='loop'&&node.body.some(child=>child.type==='review'));
 const authorize=async()=>{options.signal.throwIfAborted();await options.authorize();options.signal.throwIfAborted();};
 const persist=async(event?:HarnessRuntimeEvent)=>{await options.persist(structuredClone(state),event);};
 const event=(type:HarnessRuntimeEvent['type'],nodeId:string,iteration:number,message:string):HarnessRuntimeEvent=>({type,nodeId,iteration,message});
 const runId=(id:string,iteration:number)=>`${binding.ref.id}:${binding.ref.version}:${id}:${iteration}`;
 const planned=nodes[0].type==='plan'&&state.index>0;
 requireThat(planned?validSavedPlan(state.plan,state.completed):state.plan===undefined,'计划进度与执行位置不一致','HARNESS_INVALID');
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
  const boundNode=structuredClone(node);if(node.type==='review')boundNode.instructions+='\n你是独立只读评审。只评估提供的当前候选和证据，不获得作者私有历史或写入权限。只返回 JSON：{"candidateHash":"当前候选 hash","verdict":"pass 或 revise","findings":[{"message":"问题","evidence":"可核查证据"}]}。不要改写作者候选。';
  await persist(event('node_started',node.id,iteration,node.type==='review'?'独立评审开始':'作者执行开始'));await authorize();
  if(state.plan&&state.index===1&&iteration===1&&(!state.loop||state.loop.index===0))return runSteps(boundNode);
  const result=await options.runAgent({node:boundNode,nodeRunId:runId(node.id,iteration),iteration,goal:options.goal,...(state.candidate?{candidate:structuredClone(state.candidate)}:{}),...(node.type==='agent'&&state.review?{review:structuredClone(state.review)}:{})});
  await authorize();candidateValid(result);
  if(node.type==='review')state.review=parseReview(result.text,state.candidate!);else{state.candidate=structuredClone(result);delete state.review;}
 };
 const verification=async(nodeId:string,iteration:number,requireReview=needsReview)=>{
  await authorize();await persist(event('verification',nodeId,iteration,'验证当前候选与实际交付'));await authorize();
  const errors:string[]=[];if(!state.candidate)errors.push('尚无作者候选');if(requireReview&&(!state.review||state.review.candidateHash!==state.candidate?.hash||state.review.verdict!=='pass'))errors.push('当前候选尚未通过独立评审');
  const actual=await options.verify(state.candidate?structuredClone(state.candidate):undefined,state.review?structuredClone(state.review):undefined);await authorize();if(!actual.valid)errors.push(...actual.errors.slice(0,20).map(error=>error.slice(0,2000)));return {valid:errors.length===0,errors};
 };
 await authorize();if(state.completed){requireThat(state.index===nodes.length,'完成检查点位置无效','HARNESS_INVALID');return {status:'completed',checkpoint:state};}requireThat(state.index<nodes.length,'工作图检查点未经过验收','HARNESS_INVALID');
 while(state.index<nodes.length){
  const node=nodes[state.index];
  if(node.type==='plan'){
   await authorize();await persist(event('node_started',node.id,1,'正在规划步骤'));await authorize();
   const result=await options.runAgent({node:{...node,instructions:planningInstructions},nodeRunId:runId(node.id,1),iteration:1,goal:options.goal});
   await authorize();candidateValid(result);state.plan=parsePlan(result.text);state.index++;
   await persist(event('node_completed',node.id,1,'已规划 '+state.plan.length+' 项待办'));continue;
  }
  if(node.type==='agent'||node.type==='review'){requireThat(!state.loop,'循环检查点与节点不匹配','HARNESS_INVALID');await runAgent(node,1);state.index++;await persist(event('node_completed',node.id,1,'节点完成'));continue;}
  if(node.type==='loop'){
   if(!state.loop){state.loop={nodeId:node.id,iteration:1,index:0};await persist(event('loop_started',node.id,1,'循环开始'));}
   const loop=state.loop;requireThat(loop.nodeId===node.id&&Number.isInteger(loop.iteration)&&loop.iteration>=1&&loop.iteration<=node.iterations&&Number.isInteger(loop.index)&&loop.index>=0&&loop.index<=node.body.length,'循环检查点无效','HARNESS_INVALID');
   for(;;){
    while(loop.index<node.body.length){const child=node.body[loop.index];await runAgent(child,loop.iteration);loop.index++;await persist(event('node_completed',child.id,loop.iteration,'节点完成'));}
    const checked=node.mode==='at_most'?await verification(node.id,loop.iteration,node.body.some(child=>child.type==='review')):undefined;
    if(checked?.valid||loop.iteration===node.iterations){
     if(node.mode==='at_most'&&!checked?.valid){await persist(event('loop_completed',node.id,loop.iteration,'达到最多轮数，尚未通过验收'));return {status:'waiting_user',checkpoint:state,reason:checked?.errors.join('；')||'已达到最大轮次，目标尚未达标'};}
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
