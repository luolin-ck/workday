import {hasPrivateMcpLink,MCP_ADDRESS_NOTICE} from '../../shared/mcp-address';
import {assertProposal} from '../mcp/address-policy';
import {checkSchema,matchesSchema} from '../mcp/mcp';
import {AppError,requireThat} from '../validation';
import type {NativeItem,RuntimeTool,RuntimeToolCall} from '../cowork/runtime-contracts';

/** Byte bounds also apply to opaque provider state; none of it is sent to renderer. */
export const MODEL_LIMITS={responseBytes:4*1024*1024,eventBytes:1024*1024,events:20000,textBytes:256*1024,contextBytes:24*1024*1024,historyItems:2000,calls:32,argumentBytes:64*1024,toolResultBytes:128*1024,tools:128,requestMs:120000} as const;
export const byteLength=(value:string)=>Buffer.byteLength(value,'utf8');
export const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
export function boundedString(value:unknown,max:number,label:string):string{requireThat(typeof value==='string'&&byteLength(value)<=max,label,'MODEL_PROTOCOL');return value;}
export function canonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(isRecord(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
 return JSON.stringify(value)??'null';
}
export function checkJsonDepth(value:unknown){
 const stack:{value:unknown;depth:number}[]=[{value,depth:0}];let count=0;
 while(stack.length){const item=stack.pop()!;requireThat(++count<=20000&&item.depth<=32,'JSON 结构超过上限','LIMIT');if(item.value&&typeof item.value==='object')for(const child of Object.values(item.value))stack.push({value:child,depth:item.depth+1});}
}
export function toolRegistry(tools:RuntimeTool[]){
 requireThat(Array.isArray(tools)&&tools.length<=MODEL_LIMITS.tools,'工具定义超过上限','LIMIT');const registry=new Map<string,RuntimeTool>();
 for(const tool of tools){requireThat(/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)&&!registry.has(tool.name),'工具名称无效或重复','INVALID');requireThat(['read','draft','artifact','external'].includes(tool.effect),'工具作用类型无效','INVALID');checkJsonDepth(tool.parameters);checkSchema(tool.parameters);registry.set(tool.name,tool);}
 return registry;
}
/** A proposal can be corrected before dispatch. Host authorization failures must not be retried. */
export class ToolInputMismatch extends AppError {
 constructor(message='工具参数与本轮声明不符，本批未执行。'){super('MODEL_PROTOCOL',message);}
}
/** Validate the complete batch before returning any executable argument object. */
export function validateToolBatch(calls:RuntimeToolCall[],tools:RuntimeTool[]):Record<string,unknown>[] {
 requireThat(Array.isArray(calls)&&calls.length<=MODEL_LIMITS.calls,'模型工具批次超过上限','LIMIT');const registry=toolRegistry(tools),ids=new Set<string>();
 const validated=calls.map(call=>{
  requireThat(isRecord(call)&&typeof call.id==='string'&&/^[\w.:-]{1,200}$/.test(call.id)&&!ids.has(call.id),'工具调用 ID 无效或重复','MODEL_PROTOCOL');ids.add(call.id);
  requireThat(typeof call.name==='string'&&call.name.length>0&&call.name.length<=200,'模型工具名称无效','MODEL_PROTOCOL');
  const tool=registry.get(call.name);requireThat(tool,'模型请求了未注册工具，本批未执行','TOOL_NOT_OFFERED');
  requireThat(!tool.interactiveGeneration||calls.length===1,'交互操作需要逐步核对结果，每次只能调用一个工具','MODEL_PROTOCOL');
  boundedString(call.arguments,MODEL_LIMITS.argumentBytes,'工具参数超过上限');
  let args:unknown;try{args=JSON.parse(call.arguments);}catch{throw new AppError('MODEL_PROTOCOL','模型工具参数不是完整 JSON');}
  requireThat(isRecord(args),'模型工具参数必须为对象','MODEL_PROTOCOL');checkJsonDepth(args);
  requireThat(!hasPrivateMcpLink(JSON.stringify(args)),MCP_ADDRESS_NOTICE,'SECURITY');
  if(call.name==='workday_component_propose')assertProposal(args);
  try{matchesSchema(tool.parameters,args);}
  catch(error){
   if(error instanceof AppError&&error.code==='SCOPE')throw new ToolInputMismatch();
   throw error;
  }
  return args;
 });
 // Give structural and security failures precedence over a correctable mix.
 if(calls.length>1&&calls.some(c=>registry.get(c.name)?.requiresUserInput))throw new ToolInputMismatch('提问需要单独调用，本批未执行。');
 return validated;
}
export function ensureFreshCallIds(calls:RuntimeToolCall[],history:NativeItem[]){
 const previous=new Set<string>();for(const item of history){if(item.type==='function_call'&&typeof item.call_id==='string')previous.add(item.call_id);if(item.role==='assistant'&&Array.isArray(item.tool_calls))for(const call of item.tool_calls)if(isRecord(call)&&typeof call.id==='string')previous.add(call.id);}
 for(const call of calls)requireThat(!previous.has(call.id),'模型复用了已结算的工具调用 ID','MODEL_PROTOCOL');
}
