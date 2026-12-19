import {createHash} from 'node:crypto';
import type {HarnessDefinition,HarnessGraph,HarnessRef} from '../../shared/cowork';
import type {ModelRef,Source} from '../../shared/types';
import type {WorkflowEntry,WorkflowSourceKey} from '../../shared/workflow-discovery';
import {toolsAllowed} from '../../shared/model-capability';
import {isOfficialOpenAI} from '../../shared/openai-source';
import {requireThat} from '../validation';
import {validateHarness} from './harness-validator';

export const workflowUrls:Record<WorkflowSourceKey,string>={
  n8n:'https://n8n.io/workflows/1954-ai-agent-chat/',
  dify:'https://marketplace.dify.ai/template/langgenius/db1972b0-b019-47dd-a2a6-cb3736bb5bab'
};
type Environment={
  model:ModelRef|null;
  sources:Source[];
  credential:(id:string)=>'missing'|'legacy'|'local';
};
const unsafe=/[\p{Cc}\p{Cf}]/gu;
const label=(value:string)=>value.replace(unsafe,'�').slice(0,100);

// Mirror the coordinator's plan/agent/reviewer routes. Inspect configuration only,
// without reading secrets, probing a provider, granting tools or running a trial.
function dependencies(graph:HarnessGraph,env:Environment){
  const names=new Set<string>(['工具调用']);
  const routes=new Set<string>();
  let blocked:string|null=null,confirm=false;
  function usableCredential(source:Source){
    if(source.protocol==='codex-cli')return true;
    const status=env.credential(source.id);
    return status!=='legacy'&&(!isOfficialOpenAI(source.baseUrl)||status==='local');
  }
  function record(source:Source,id:string){
    routes.add(JSON.stringify([source.id,source.configVersion,source.protocol??'responses',id]));
  }
  function check(ref:ModelRef|null){
    if(!ref){names.add('对话模型');blocked??='请先选择对话模型';return;}
    const source=env.sources.find(s=>s.id===ref.sourceId);
    const model=source?.models.find(m=>m.id===ref.modelId);
    if(!source||!model){names.add(label(ref.modelId));blocked??='找不到依赖的模型';return;}
    record(source,model.id);
    names.add(label(source.name)+' / '+label(model.name));
    if(ref.sourceId!==env.model?.sourceId)confirm=true;
    if(!source.enabled||model.supportsChat===false)blocked??='模型源已停用或不支持聊天';
    else if(!toolsAllowed(model,source.configVersion))blocked??='模型已停用或不支持工具调用';
    else if(!usableCredential(source))blocked??='模型凭据未就绪';
  }
  const debate=graph.nodes.some(node=>node.type==='debate');
  if(debate){
    names.add('两个不同的对话模型（发送时选择）');
    const available=env.sources.flatMap(s=>s.enabled&&usableCredential(s)?s.models.filter(m=>m.supportsChat!==false&&s.chatModelIds?.includes(m.id)).map(m=>({s,m})):[]);
    for(const {s,m} of available)record(s,m.id);
    if(available.length<2||!available.some(({s,m})=>toolsAllowed(m,s.configVersion)))blocked='请先配置两个可用对话模型，模型 A 需要工具调用';
  }else{
    if(!env.model)check(null);
    for(const node of graph.nodes){
      for(const role of node.type==='loop'?node.body:[node]){
        if(role.type==='plan')check(env.model);
        if(role.type==='agent'||role.type==='review')check(role.model??env.model);
      }
    }
  }
  const routeHash=createHash('sha256').update(JSON.stringify([...routes].sort())).digest('hex');
  return {dependencies:[...names],blocked,confirm,routeHash};
}

export function workflowCatalog(items:HarnessDefinition[],env:Environment,pin?:HarnessRef):WorkflowEntry[]{
  const entries:WorkflowEntry[]=[];
  for(const item of items){
    if(!item.source||item.archived||(pin&&item.id!==pin.id))continue;
    const published=pin?item.versions.find(v=>v.version===pin.version&&v.hash===pin.hash):item.versions.at(-1);
    if(!published)continue;
    const {version,hash,graph}=published;
    const validation=validateHarness(graph);
    if(!validation.valid||validation.hash!==hash||(!item.builtin&&graph.nodes.some(n=>n.type==='debate')))continue;
    const info=dependencies(graph,env);
    const name=label(item.name);
    const caution=[
      item.source==='project'||item.source==='global'?'请先在工作流详情核对文件指令':'',
      item.draft?'有未发布草稿，仅加载已发布版本':'',
      name!==item.name?'名称含特殊字符，请核对 ID':'',
      info.confirm?'任务内容将交给其他模型源':''
    ].filter(Boolean).join('。');
    entries.push({ref:{id:item.id,version,hash},name,source:item.source,...info,confirm:!!caution,caution});
  }
  requireThat(!pin||entries.length===1,'工作流版本已变化或不可用，请重新查找','CONFLICT');
  return entries;
}
