import {BUILTIN_HARNESS_IDS,type HarnessDefinition,type HarnessRef} from './cowork';

export interface WorkflowEntry {
  ref:HarnessRef;
  name:string;
  source:NonNullable<HarnessDefinition['source']>;
  dependencies:string[];
  blocked:string|null;
  confirm:boolean;
  routeHash:string;
  caution?:string;
}

// Only public identifiers and locally written descriptions. No template or executable payload.
export const workflowSources=[
  {key:'n8n',platform:'n8n',name:'AI agent chat',dependencies:'n8n ≥ 1.50.0、OpenAI 凭据、SerpAPI 密钥',tags:'AI 智能体 对话 聊天 搜索'},
  {key:'dify',platform:'Dify',name:'Chatflow Basic: Chatbot',dependencies:'Dify、OpenAI 插件、API 授权、对话模型',tags:'AI 对话 聊天 机器人'}
] as const;
export type WorkflowSourceKey=typeof workflowSources[number]['key'];

export interface WorkflowRequest {
  kind:'find'|'load'|'task';
  terms:string[];
  builtin?:string;
}
const tasks=new Map([
  ['拆成待办，逐项执行并验收',['标准执行',BUILTIN_HARNESS_IDS.standard]],
  ['拆分待办并逐项执行验收',['标准执行',BUILTIN_HARNESS_IDS.standard]],
  ['让两个模型分别作答、互相评审再汇总',['对抗评审',BUILTIN_HARNESS_IDS.adversarial]],
  ['用两个模型交叉评审并汇总',['对抗评审',BUILTIN_HARNESS_IDS.adversarial]]
]);
const normalize=(s:string)=>s.trim().normalize('NFC').toLowerCase();

// Parse only a submitted directive or a complete, narrow task heading. Never
// derive instructions from descriptions, attachments, replies or task body.
export function workflowRequest(input:string):WorkflowRequest|null{
  const text=input.trim().replace(/^(?:请\s*)?(?:帮我\s*)?/u,'');
  const command=/^(查找|搜索|列出|加载|使用)(?:对话)?工作流\s*[：:]?\s*([^\r\n]{0,100})$/u.exec(text);
  if(command&&!/[\p{Cc}\p{Cf}？?]|(?:吗|么|呢)[。！!]?$/u.test(text)){
    const name=command[2].replace(/[。！!]$/u,'').trim().replace(/^(?:「(.+)」|《(.+)》|“(.+)”|"(.+)")$/u,'$1$2$3$4');
    return {kind:/^(加载|使用)$/u.test(command[1])?'load':'find',terms:name?[name]:[]};
  }
  if(/(?:不要|不用|别|无需|禁止|不想|不使用|不需要)[^。\n]{0,12}(?:工作流|流程)/u.test(text))return null;
  const heading=text.split(/[：:\n]/u,1)[0].trim().replace(/[。！!]$/u,'');
  const builtin=tasks.get(heading);
  if(builtin)return {kind:'task',terms:[builtin[0]],builtin:builtin[1]};
  const match=/^(整理|生成|撰写|编写|汇总|制作)(?:一份)?(会议纪要|周报|日报|月报|项目周报|项目总结|工作总结|需求文档|测试报告|读书笔记|行动清单)$/u.exec(heading);
  return match?{kind:'task',terms:[match[1]+match[2],match[2]]}:null;
}

export function matchWorkflows(request:WorkflowRequest,items:WorkflowEntry[],protectedChoice:boolean){
  const terms=request.terms.map(normalize);
  const matches=(value:string)=>!terms.length||terms.some(term=>normalize(value).includes(term));
  const exact=(entry:WorkflowEntry)=>terms.includes(normalize(entry.name))||terms.includes(normalize(entry.ref.id));
  const native=items.filter(i=>matches(i.name)||terms.includes(normalize(i.ref.id)));
  const external=workflowSources.filter(e=>matches([e.platform,e.name,e.tags].join(' ')));
  const candidates=native.filter(exact);
  const only=candidates.length===1?candidates[0]:undefined;
  const auto=request.kind!=='find'&&!protectedChoice&&only&&!only.confirm&&!only.blocked&&
    (only.source==='builtin'||only.source==='user')&&(!request.builtin||only.ref.id===request.builtin)&&
    !external.some(e=>terms.includes(normalize(e.name))||terms.includes(normalize(e.platform)))?only:undefined;
  return {native,external,auto};
}
