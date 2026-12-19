import {createHash} from 'node:crypto';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {ListToolsResultSchema,CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import type {N8nReceipt} from '../../shared/n8n';
import {AppError,requireThat} from '../validation';

export const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const workflowId=z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const label=z.string().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const node=z.object({type:z.string().regex(/^[a-zA-Z0-9_@./-]{1,180}$/),name:label,disabled:z.boolean().optional()});
const graph=z.object({nodes:z.array(node).min(1).max(250),connections:z.record(z.unknown())});
const details=z.object({workflow:z.object({
 id:workflowId,name:label,active:z.boolean(),isArchived:z.boolean(),canExecute:z.boolean(),
 versionId:workflowId,activeVersionId:workflowId.nullable(),
 availableInMCP:z.boolean().optional(),
 publicationStatus:z.object({status:z.string(),liveVersionId:workflowId.nullable()}).optional(),
 activeVersion:z.object({sameAsDraft:z.boolean(),versionId:workflowId.optional()}).nullable()
})});
const search=z.object({data:z.array(z.object({
 id:workflowId,name:label,active:z.boolean(),availableInMCP:z.boolean().optional()
})).max(20)});
const result=z.object({status:z.literal('started'),executionId:workflowId});
const status=z.object({execution:z.object({
 id:workflowId,workflowId,status:z.enum(['new','running','waiting','success','error','canceled','crashed'])
})});

const fields={
 search_workflows:['limit','query'],
 get_workflow_details:['workflowId'],
 execute_workflow:['workflowId','executionMode','inputs','triggerNodeName'],
 get_workflow_execution:['workflowId','executionId','includeData']
};
type Method=keyof typeof fields;
const incompatible='n8n 工具缺失或协议不兼容，请核对实例版本和权限';
const options={timeout:15000};

// Recognize only the small subset of the tool contracts we actually send.
// Do not dereference, compile or run schemas from an instance.
const descriptor=z.object({
 type:z.string().optional(),enum:z.array(z.unknown()).optional(),const:z.unknown().optional(),
 properties:z.record(z.unknown()).optional(),anyOf:z.array(z.unknown()).optional(),oneOf:z.array(z.unknown()).optional()
});
function compatible(key:string,raw:unknown):boolean{
 const parsed=descriptor.safeParse(raw);
 if(!parsed.success)return false;
 const field=parsed.data;
 if(key==='inputs'){
  return (field.anyOf??field.oneOf??[field]).some(option=>{
   const item=descriptor.safeParse(option);
   if(!item.success||item.data.type!=='object')return false;
   const p=item.data.properties;
   if(!p)return false;
   const type=descriptor.safeParse(p.type);
   return type.success&&(type.data.const==='chat'||!!type.data.enum?.includes('chat'))&&compatible('chatInput',p.chatInput);
  });
 }
 const type=field.type;
 if(key==='limit')return type==='number'||type==='integer';
 if(key==='includeData')return type==='boolean';
 if(key==='executionMode')return (!type||type==='string')&&(field.const==='production'||!!field.enum?.includes('production'));
 return type==='string';
}

// Request descriptors without SDK listTools() compiling schemas supplied by the
// remote host. Local shapes and fixed parameters are the only executable contract.
export async function inspect(client:Client,methods:Method[],check:()=>void){
 const found=new Map<Method,string>();
 let cursor:string|undefined;
 for(let page=0;page<5;page++){
  check();
  const list=await client.request({method:'tools/list',params:cursor?{cursor}:{}},ListToolsResultSchema,options);
  requireThat(list.tools.length<=256,incompatible);
  for(const tool of list.tools){
   const name=tool.name as Method;
   if(!methods.includes(name))continue;
   const schema=tool.inputSchema,props=schema.properties;
   requireThat(!found.has(name)&&props&&tool.execution?.taskSupport!=='required'&&fields[name].every(k=>Object.hasOwn(props,k)&&compatible(k,props[k]))&&
     (!schema.required||schema.required.every(k=>fields[name].includes(k)))&&
     JSON.stringify(schema).length<=64000,incompatible);
   found.set(name,fingerprint(schema));
  }
  cursor=list.nextCursor;
  if(!cursor)break;
 }
 requireThat(!cursor&&methods.every(m=>found.has(m)),incompatible);
 return methods.map(m=>found.get(m));
}

async function invoke(client:Client,name:Method,args:Record<string,unknown>,check:()=>void):Promise<unknown>{
 check();
 const response=await client.request({method:'tools/call',params:{name,arguments:args}},CallToolResultSchema,options);
 requireThat(!response.isError,'n8n 拒绝请求，请检查流程开放范围、权限与依赖','REMOTE');
 requireThat(Buffer.byteLength(JSON.stringify(response))<=1024*1024,'远端回执超过 1 MiB','LIMIT');
 if(response.structuredContent)return response.structuredContent;
 const [part]=response.content;
 requireThat(response.content.length===1&&part.type==='text',incompatible);
 return JSON.parse(part.text);
}
export async function searchFlows(client:Client,query:string,check:()=>void){
 await inspect(client,['search_workflows'],check);
 const r=search.safeParse(await invoke(client,'search_workflows',{limit:20,...(query?{query}:{})},check));
 requireThat(r.success&&new Set(r.data.data.map(i=>i.id)).size===r.data.data.length,'目录数据不兼容或流程 ID 重复');
 return r.data.data.map(({id,name,active,availableInMCP})=>({id,name,active,available:availableInMCP===true}));
}

export async function published(client:Client,id:string,check:()=>void){
 const contract=await inspect(client,['get_workflow_details','execute_workflow'],check);
 const body=await invoke(client,'get_workflow_details',{workflowId:id},check);
 const parsed=details.safeParse(body);
 requireThat(parsed.success,'缺少发布版本或权限信息，无法验证');
 const w=parsed.data.workflow;
 requireThat(w.id===id,'流程 ID 不匹配','CONFLICT');
 requireThat(w.canExecute&&w.availableInMCP!==false&&!w.isArchived,'没有执行权限、未开放或流程已归档','PERMISSION');
 const live=w.publicationStatus;
 requireThat(w.active&&w.activeVersionId&&w.activeVersion&&(!live||
   live.status==='published'&&live.liveVersionId===w.activeVersionId),'未发布或触发器尚未完全启用');
 const same=w.activeVersion.sameAsDraft;
 requireThat(!w.activeVersion.versionId||w.activeVersion.versionId===w.activeVersionId,'发布版本 ID 不匹配');
 requireThat(!same||w.activeVersionId===w.versionId,'发布版本与草稿不匹配');
 const raw=(body as {workflow:Record<string,unknown>}).workflow;
 const publishedGraph=same?raw:raw.activeVersion as Record<string,unknown>;
 const parsedGraph=graph.safeParse(publishedGraph);
 requireThat(parsedGraph.success,'无法核验发布版本的完整节点和依赖');
 const nodes=parsedGraph.data.nodes.filter(n=>!n.disabled);
 const chats=nodes.filter(n=>n.type==='@n8n/n8n-nodes-langchain.chatTrigger');
 requireThat(chats.length===1&&nodes.filter(n=>n.name===chats[0].name).length===1,'仅支持具有唯一可用 Chat Trigger 的已发布流程');
 const dependencies=[...new Set(nodes.map(n=>n.type))];
 const effects=new Set<string>();
 for(const type of dependencies){
  if(/http|webhook|request/i.test(type))effects.add('向其他服务发送数据');
  if(/mail|slack|telegram|discord|message/i.test(type))effects.add('发送消息或邮件');
  if(/agent|openai|model|anthropic/i.test(type))effects.add('调用模型并产生费用');
  if(/code|command|workflow|function/i.test(type))effects.add('执行代码或其他流程');
  if(/sql|database|sheets|notion|file|storage/i.test(type))effects.add('读写文件或数据库');
 }
 const digest=fingerprint([id,w.name,w.activeVersionId,contract,publishedGraph.nodes,publishedGraph.connections,publishedGraph.settings,raw.settings]);
 return {workflowId:id,name:w.name,version:w.activeVersionId,digest,trigger:chats[0].name,
   dependencies,effects:[...effects],hasDraft:!same};
}

export async function startFlow(client:Client,workflowId:string,triggerNodeName:string,chatInput:string,check:()=>void):Promise<N8nReceipt>{
 check();
 try{
  const value=await invoke(client,'execute_workflow',{workflowId,triggerNodeName,executionMode:'production',inputs:{type:'chat',chatInput}},check);
  if(z.object({status:z.literal('error'),executionId:z.null()}).safeParse(value).success)
   throw new AppError('DECLINED','n8n 未能启动，请在实例核实权限和依赖');
  return result.parse(value);
 }catch(e){
  if(e instanceof AppError&&e.code==='DECLINED')throw e;
  throw new AppError('UNKNOWN','启动结果未知，请先在 n8n 核实执行记录，切勿直接重试');
 }
}
export async function readStatus(client:Client,workflowId:string,executionId:string,check:()=>void):Promise<N8nReceipt>{
 await inspect(client,['get_workflow_execution'],check);
 const r=status.safeParse(await invoke(client,'get_workflow_execution',{workflowId,executionId,includeData:false},check));
 requireThat(r.success&&r.data.execution.id===executionId&&r.data.execution.workflowId===workflowId,'执行回执与流程不匹配或没有查看权限');
 return {executionId,status:r.data.execution.status};
}
