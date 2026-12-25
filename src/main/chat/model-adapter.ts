import type {ModelProtocol} from '../../shared/cowork';
import type {TokenUsage} from '../../shared/types';
import type {ModelTurnInput,ModelTurnResult,NativeItem,ResponseFallback,RuntimeToolCall,VisibleMessage} from '../cowork/runtime-contracts';
import {fetchResponses,providerError} from '../network';
import {AppError,modelUrl,requireThat} from '../validation';
import {boundedString,byteLength,canonical,ensureFreshCallIds,isRecord,MODEL_LIMITS,toolRegistry,validateToolBatch} from './model-validation';
import {consumeModelBody,modelRequest,ModelStreamInterrupted,type ModelRequest} from './model-stream';
import {runLocalCodexTurn} from './local-codex';
import {maxActivityText} from '../../shared/chat-stream';

// Only an explicit input/history validation failure can invalidate a proposed
// work view. A timeout, quota error or unsupported tool declaration is ambiguous.
export function rejectsModelHistory(status:number,payload:unknown):boolean {
 if(![400,422].includes(status)||!isRecord(payload)||!isRecord(payload.error))return false;
 const {code,param,type}=payload.error;
 if(code==='context_length_exceeded'||code==='invalid_messages'||code==='invalid_chat_history')return true;
 return typeof param==='string'&&/^(?:input|messages)(?:$|[.\[])/.test(param)&&
  (type==='invalid_request_error'||code==='invalid_value'||code==='invalid_type');
}
function rejectedResponse(prefix:string,payload:Record<string,unknown>,input:ModelTurnInput){
 const error=providerError(prefix,payload,input.secret);
 if(input.workingMemoryCandidate&&rejectsModelHistory(400,payload))error.code='MODEL_INPUT_REJECTED';
 return error;
}

export function toNativeMessages(protocol:ModelProtocol,messages:VisibleMessage[]):NativeItem[]{
 return messages.map(message=>{
  requireThat(message.role==='user'||message.role==='assistant','可见消息角色无效');
  if(protocol==='responses'&&message.role==='assistant'&&message.content.every(part=>part.type==='text'))return {role:message.role,content:message.content.map(part=>part.type==='text'?part.text:'').join('\n')};
  const content=message.content.map(part=>part.type==='text'?{type:protocol==='responses'?'input_text':'text',text:part.text}:protocol==='responses'?{type:'input_image',image_url:part.url}:{type:'image_url',image_url:{url:part.url}});
  return {role:message.role,content};
 });
}
export function appendToolResults(protocol:ModelProtocol,calls:RuntimeToolCall[],results:string[]):NativeItem[]{
 requireThat(calls.length===results.length,'工具结果配对不完整','MODEL_PROTOCOL');const ids=new Set<string>();
 return calls.map((call,index)=>{requireThat(!ids.has(call.id),'工具结果 ID 重复','MODEL_PROTOCOL');ids.add(call.id);boundedString(results[index],MODEL_LIMITS.toolResultBytes,'工具结果超过上限');return protocol==='responses'?{type:'function_call_output',call_id:call.id,output:results[index]}:{role:'tool',tool_call_id:call.id,content:results[index]};});
}
function parseJson(text:string):Record<string,unknown>{let value:unknown;try{value=JSON.parse(text);}catch{throw new AppError('MODEL_PROTOCOL','模型响应不是完整 JSON');}requireThat(isRecord(value),'模型响应结构无效','MODEL_PROTOCOL');return value;}
function optionalId(value:unknown){return typeof value==='string'&&/^[\w.:-]{1,200}$/.test(value)?value:undefined;}
function usage(value:unknown,protocol:ModelProtocol):TokenUsage|undefined{
 if(!isRecord(value))return undefined;const result:TokenUsage={};const set=(key:keyof TokenUsage,raw:unknown)=>{if(typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=0)result[key]=raw;};
 set('inputTokens',protocol==='responses'?value.input_tokens:value.prompt_tokens);set('outputTokens',protocol==='responses'?value.output_tokens:value.completion_tokens);set('totalTokens',value.total_tokens);
 const details=protocol==='responses'?value.input_tokens_details:value.prompt_tokens_details;if(isRecord(details)){set('cachedInputTokens',details.cached_tokens);set('cacheWriteTokens',details.cache_write_tokens);}return Object.keys(result).length?result:undefined;
}
function comparableResponseItem(value:Record<string,unknown>){
 const result=structuredClone(value);if(result.status==='completed')delete result.status;return result;
}
function finalResponses(value:Record<string,unknown>,input:ModelTurnInput,commentary:Map<number,string>):ModelTurnResult{
 if(value.error)throw rejectedResponse('模型响应失败',value,input);
 requireThat(value.status==='completed'&&Array.isArray(value.output),'模型响应未完整结束','MODEL_PROTOCOL');const output=value.output;
 requireThat(output.length<=MODEL_LIMITS.historyItems,'模型输出项超过上限','LIMIT');let text='';const calls:RuntimeToolCall[]=[];const itemIds=new Set<string>();
 const nativeOutput=output.map((raw,index):NativeItem=>{
  requireThat(isRecord(raw),'模型输出项无效','MODEL_PROTOCOL');const id=optionalId(raw.id);if(raw.id!==undefined){requireThat(id&&!itemIds.has(id),'模型输出项 ID 无效或重复','MODEL_PROTOCOL');itemIds.add(id);}
  requireThat(raw.role===undefined||raw.role==='assistant','模型输出角色无效','MODEL_PROTOCOL');requireThat(raw.status===undefined||raw.status==='completed','模型输出项未完成','MODEL_PROTOCOL');
  const identity=id?{id}:{};
  if(raw.type==='function_call'){
   const call={id:raw.call_id as string,name:raw.name as string,arguments:raw.arguments as string};calls.push(call);
   return {type:'function_call',...identity,call_id:call.id,name:call.name,arguments:call.arguments,...(raw.status?{status:raw.status}:{})};
  }
  if(raw.type==='message'){
   let message='';
   requireThat(raw.role==='assistant'&&Array.isArray(raw.content),'模型消息结构无效','MODEL_PROTOCOL');const content=raw.content.map(part=>{
    requireThat(isRecord(part),'模型内容项无效','MODEL_PROTOCOL');
    if(part.type==='output_text'){const value=boundedString(part.text,MODEL_LIMITS.textBytes,'模型文字超过上限');message+=value;if(part.annotations!==undefined)requireThat(Array.isArray(part.annotations)&&part.annotations.every(isRecord),'模型引用标注结构无效','MODEL_PROTOCOL');return {type:'output_text',text:value,...(part.annotations!==undefined?{annotations:part.annotations}:{})};}
    requireThat(part.type==='refusal','模型输出内容类型不受支持','MODEL_PROTOCOL');const refusal=boundedString(part.refusal,MODEL_LIMITS.textBytes,'模型拒绝文字超过上限');message+=refusal;return {type:'refusal',refusal};
   });
   requireThat(raw.phase===undefined||raw.phase==='commentary'||raw.phase==='final_answer','模型消息 phase 无效','MODEL_PROTOCOL');
   // Replay the complete native item on subsequent turns. Only its public
   // progress belongs in the activity feed, separate from the final Markdown.
   if(raw.phase==='commentary')commentary.set(index,message);
   else text+=message;
   return {type:'message',...identity,role:'assistant',content,...(raw.status?{status:raw.status}:{}),...(raw.phase?{phase:raw.phase}:{})};
  }
  requireThat(raw.type==='reasoning','模型返回了未注册的输出类型','MODEL_PROTOCOL');
  const summary=raw.summary===undefined?[]:raw.summary;requireThat(Array.isArray(summary),'模型续接项无效','MODEL_PROTOCOL');const safeSummary=summary.map(part=>{requireThat(isRecord(part)&&part.type==='summary_text','模型推理摘要类型无效','MODEL_PROTOCOL');return {type:'summary_text',text:boundedString(part.text,MODEL_LIMITS.textBytes,'模型续接项超过上限')};});
  const continuation:NativeItem={type:'reasoning',...identity,summary:safeSummary};if(raw.encrypted_content!==undefined&&raw.encrypted_content!==null)continuation.encrypted_content=boundedString(raw.encrypted_content,MODEL_LIMITS.responseBytes,'模型续接项超过上限');return continuation;
 });
 boundedString(text+[...commentary.values()].join(''),MODEL_LIMITS.textBytes,'模型文字超过上限');validateToolBatch(calls,input.tools);return {text,calls,nativeOutput,usage:usage(value.usage,'responses'),providerRequestId:optionalId(value.id)};
}
function finalChat(value:Record<string,unknown>,input:ModelTurnInput):ModelTurnResult{
 if(value.error)throw rejectedResponse('模型响应失败',value,input);
 requireThat(Array.isArray(value.choices)&&value.choices.length===1&&isRecord(value.choices[0]),'模型必须返回单一完整候选','MODEL_PROTOCOL');const choice=value.choices[0];
 requireThat(choice.finish_reason==='stop'||choice.finish_reason==='tool_calls','模型响应未完整结束','MODEL_PROTOCOL');const raw=choice.message;requireThat(isRecord(raw)&&raw.role==='assistant','模型输出角色无效','MODEL_PROTOCOL');
 const text=raw.content===null||raw.content===undefined?'':boundedString(raw.content,MODEL_LIMITS.textBytes,'模型文字超过上限');const rawCalls=raw.tool_calls??[];requireThat(Array.isArray(rawCalls),'模型工具列表无效','MODEL_PROTOCOL');
 const calls=rawCalls.map(value=>{requireThat(isRecord(value)&&value.type==='function'&&isRecord(value.function),'模型工具调用无效','MODEL_PROTOCOL');return {id:value.id as string,name:value.function.name as string,arguments:value.function.arguments as string};});validateToolBatch(calls,input.tools);
 requireThat(choice.finish_reason==='tool_calls'?calls.length>0:calls.length===0,'模型工具调用结束标志无效','MODEL_PROTOCOL');
 const message:NativeItem={role:'assistant',content:raw.content===null?null:text};if(calls.length)message.tool_calls=calls.map(call=>({id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}));
 // Compatible providers may require private reasoning text on the next tool turn.
 for(const field of ['reasoning_content','reasoning'])if(raw[field]!==undefined&&raw[field]!==null)message[field]=boundedString(raw[field],MODEL_LIMITS.responseBytes,'模型续接项超过上限');
 if(typeof raw.refusal==='string')message.refusal=boundedString(raw.refusal,MODEL_LIMITS.textBytes,'模型拒绝文字超过上限');
 return {text:text||(typeof message.refusal==='string'?message.refusal:''),calls,nativeOutput:[message],usage:usage(value.usage,'chat-completions'),providerRequestId:optionalId(value.id)};
}
async function streamResponses(response:Response,input:ModelTurnInput,request:ModelRequest,commentary:Map<number,string>){
 const {signal}=request;
 let final:Record<string,unknown>|undefined,visible='',responseId:string|undefined;const items=new Map<number,Record<string,unknown>>(),done=new Map<number,Record<string,unknown>>();
 // Some gateways send indexed deltas without preceding output_item.added
 // events. Keep those fragments until the completed response tells us their
 // phase. Ordinary declared items and legacy unindexed deltas still stream.
 const deferred=new Map<number,{text:string;sentAt:number}>();
 let deferAnswer=false;
 await consumeModelBody(response,request,async(data,event)=>{
  signal.throwIfAborted();if(data==='[DONE]'){requireThat(final,'模型流结束前缺少 completed','MODEL_PROTOCOL');return;}requireThat(!final,'模型流在完成后仍返回内容','MODEL_PROTOCOL');const value=parseJson(data),type=value.type??event;
  if(type==='error'||type==='response.failed'||type==='response.incomplete')throw rejectedResponse('模型流未完成',isRecord(value.response)?value.response:value,input);
  const rid=optionalId(value.response_id);if(rid){requireThat(!responseId||rid===responseId,'模型流混入其他响应','MODEL_PROTOCOL');responseId=rid;}
  if(type==='response.completed'||type==='response.refusal.delta'||type==='response.refusal.done'||
    (type==='response.output_item.added'||type==='response.output_item.done')&&isRecord(value.item)&&value.item.type==='function_call')
   request.canContinue=false;
  if(type==='response.output_text.delta'){
   const delta=boundedString(value.delta,MODEL_LIMITS.textBytes,'模型文字分片无效');
   const index=Number(value.output_index),item=items.get(index);
   if(value.output_index!==undefined&&!item)deferAnswer=true;
   const isProgress=item?.type==='message'&&item.phase==='commentary';
   if(isProgress||deferAnswer){
    requireThat(Number.isSafeInteger(index)&&index>=0&&index<MODEL_LIMITS.historyItems,'模型输出索引无效','MODEL_PROTOCOL');
    const fragment=deferred.get(index)??{text:'',sentAt:0};
    fragment.text=boundedString(fragment.text+delta,MODEL_LIMITS.textBytes,'模型文字超过上限');
    deferred.set(index,fragment);
    if(isProgress&&fragment.text.length<=maxActivityText&&Date.now()-fragment.sentAt>=100){
     fragment.sentAt=Date.now();
     await input.onActivity?.({kind:'commentary',id:'message-'+index,text:fragment.text,status:'running'});
    }
    return;
   }
   visible+=delta;boundedString(visible,MODEL_LIMITS.textBytes,'模型文字超过上限');await input.onDelta?.(delta);return;
  }
  if(type==='response.output_item.added'||type==='response.output_item.done'){
   requireThat(Number.isSafeInteger(value.output_index)&&Number(value.output_index)>=0&&Number(value.output_index)<MODEL_LIMITS.historyItems&&isRecord(value.item),'模型输出索引无效','MODEL_PROTOCOL');const index=Number(value.output_index),item=value.item;
   requireThat(item.role===undefined||item.role==='assistant','模型输出角色无效','MODEL_PROTOCOL');
   if(type==='response.output_item.added'){requireThat(!items.has(index),'模型流重复输出项','MODEL_PROTOCOL');items.set(index,structuredClone(item));}
   else{requireThat(!done.has(index),'模型流重复完成项','MODEL_PROTOCOL');const previous=items.get(index);if(previous?.type==='function_call')requireThat(previous.call_id===item.call_id&&previous.name===item.name&&previous.arguments===item.arguments,'模型工具分片与完成项不一致','MODEL_PROTOCOL');done.set(index,item);}return;
  }
  if(type==='response.function_call_arguments.delta'||type==='response.function_call_arguments.done'){
   const item=items.get(Number(value.output_index));requireThat(item?.type==='function_call'&&!done.has(Number(value.output_index)),'模型工具分片没有对应调用','MODEL_PROTOCOL');if(value.item_id!==undefined)requireThat(value.item_id===item.id,'模型工具分片身份不一致','MODEL_PROTOCOL');
   if(type==='response.function_call_arguments.delta')item.arguments=String(item.arguments??'')+boundedString(value.delta,MODEL_LIMITS.argumentBytes,'模型工具分片无效');else requireThat(item.arguments===value.arguments,'模型工具参数完成项不一致','MODEL_PROTOCOL');boundedString(item.arguments,MODEL_LIMITS.argumentBytes,'模型工具参数超过上限');return;
  }
  if(type==='response.completed'){requireThat(isRecord(value.response),'模型完成响应无效','MODEL_PROTOCOL');final=value.response;if(responseId)requireThat(final.id===responseId,'模型完成响应身份不一致','MODEL_PROTOCOL');}
 });
 if(!final)throw new ModelStreamInterrupted('MODEL_PROTOCOL','模型流缺少完整 completed 事件');
 const result=finalResponses(final,input,commentary);
 let delayed='';
 for(const [index,{text}] of deferred){
  if(commentary.has(index))requireThat(commentary.get(index)===text,'进度分片与最终输出不一致','MODEL_PROTOCOL');
  else{
   requireThat(result.nativeOutput[index]?.type==='message','模型流丢失输出项','MODEL_PROTOCOL');
   delayed+=text;
  }
 }
 for(const [index,item] of items){const actual=result.nativeOutput[index];requireThat(actual&&actual.type===item.type,'模型流丢失输出项','MODEL_PROTOCOL');if(item.type==='function_call')requireThat(actual.call_id===item.call_id&&actual.name===item.name&&actual.arguments===item.arguments,'模型工具分片与最终输出不一致','MODEL_PROTOCOL');}
 for(const [index,item] of done){requireThat(canonical(comparableResponseItem(item))===canonical(comparableResponseItem((final.output as unknown[])[index] as Record<string,unknown>)),'模型完成项与最终输出不一致','MODEL_PROTOCOL');}
 requireThat(!visible&&!delayed||result.text===visible+delayed,'模型文字分片与最终输出不一致','MODEL_PROTOCOL');
 return {result,streamed:visible.length,reply:final};
}
async function streamChat(response:Response,input:ModelTurnInput,request:ModelRequest){
 const {signal}=request;
 let ended=false,finish:unknown=null,text='',id:unknown,tokenUsage:unknown;const calls=new Map<number,{id:string;type:string;function:{name:string;arguments:string}}>();const privateContent:Record<string,string>={};
 await consumeModelBody(response,request,async(data)=>{
  signal.throwIfAborted();requireThat(!ended,'模型流在结束后仍返回数据','MODEL_PROTOCOL');if(data==='[DONE]'){request.canContinue=false;ended=true;return;}const value=parseJson(data);if(value.error)throw rejectedResponse('模型流失败',value,input);if(value.id!==undefined){requireThat(id===undefined||id===value.id,'模型流混入其他响应','MODEL_PROTOCOL');id=value.id;}if(value.usage)tokenUsage=value.usage;
  requireThat(Array.isArray(value.choices)&&value.choices.length<=1,'模型流候选无效','MODEL_PROTOCOL');if(!value.choices.length)return;const choice=value.choices[0];requireThat(isRecord(choice)&&(choice.index===undefined||choice.index===0)&&isRecord(choice.delta),'模型流候选无效','MODEL_PROTOCOL');const delta=choice.delta;
  requireThat(delta.role===undefined||delta.role==='assistant','模型输出角色无效','MODEL_PROTOCOL');requireThat(!finish||(!delta.content&&!delta.tool_calls&&!delta.reasoning_content&&!delta.reasoning),'模型流完成后仍输出内容','MODEL_PROTOCOL');
  if((Array.isArray(delta.tool_calls)&&delta.tool_calls.length)||delta.refusal||choice.finish_reason!=null)request.canContinue=false;
  if(delta.content!==undefined&&delta.content!==null){const part=boundedString(delta.content,MODEL_LIMITS.textBytes,'模型文字分片无效');text+=part;boundedString(text,MODEL_LIMITS.textBytes,'模型文字超过上限');await input.onDelta?.(part);}
  for(const field of ['reasoning_content','reasoning','refusal'])if(delta[field]!==undefined&&delta[field]!==null){privateContent[field]=(privateContent[field]??'')+boundedString(delta[field],MODEL_LIMITS.responseBytes,'模型续接项无效');boundedString(privateContent[field],MODEL_LIMITS.responseBytes,'模型续接项超过上限');}
  if(delta.tool_calls!==undefined){requireThat(Array.isArray(delta.tool_calls),'模型工具分片无效','MODEL_PROTOCOL');for(const raw of delta.tool_calls){requireThat(isRecord(raw)&&Number.isSafeInteger(raw.index)&&Number(raw.index)>=0&&Number(raw.index)<MODEL_LIMITS.calls,'模型工具索引无效','MODEL_PROTOCOL');const index=Number(raw.index);let call=calls.get(index);if(!call){call={id:'',type:'function',function:{name:'',arguments:''}};calls.set(index,call);}if(raw.type!==undefined)requireThat(raw.type==='function','模型工具类型无效','MODEL_PROTOCOL');if(raw.id!==undefined){const next=boundedString(raw.id,200,'模型工具 ID 无效');requireThat(!call.id||call.id===next,'模型工具 ID 不一致','MODEL_PROTOCOL');call.id=next;}if(raw.function!==undefined){requireThat(isRecord(raw.function),'模型函数分片无效','MODEL_PROTOCOL');if(raw.function.name!==undefined)call.function.name+=boundedString(raw.function.name,64,'模型工具名称无效');if(raw.function.arguments!==undefined)call.function.arguments+=boundedString(raw.function.arguments,MODEL_LIMITS.argumentBytes,'模型工具分片无效');boundedString(call.function.arguments,MODEL_LIMITS.argumentBytes,'模型工具参数超过上限');}}}
  if(choice.finish_reason!==null&&choice.finish_reason!==undefined){requireThat(!finish,'模型结束标记重复','MODEL_PROTOCOL');finish=choice.finish_reason;}
 });
 if(!ended||!finish)throw new ModelStreamInterrupted('MODEL_PROTOCOL','模型流未完整结束');
 const indices=[...calls.keys()].sort((a,b)=>a-b);requireThat(indices.every((value,index)=>value===index),'模型工具索引不连续','MODEL_PROTOCOL');
 return finalChat({id,usage:tokenUsage,choices:[{finish_reason:finish,message:{role:'assistant',content:text,...privateContent,...(calls.size?{tool_calls:indices.map(index=>calls.get(index))}:{})}}]},input);
}
// Only structured HTTP rejections of parameters we actually sent can restart
// a request. Never replay a successful HTTP response, even if its stream fails.
function chainRejection(status:number,payload:unknown,previous:string|undefined):'expired'|ResponseFallback|undefined{
 if(![400,404,410,422].includes(status)||!isRecord(payload))return;
 const fields=isRecord(payload.error)?payload.error:payload;
 const {code,param,type}=fields;
 if(type!=null&&type!=='invalid_request_error'&&type!=='bad_request_error')return;
 if(param!=null&&param!=='store'&&!(previous&&param==='previous_response_id'))return;
 // Some compatible endpoints give only a short diagnostic. Match a whole
 // known rejection and never override a conflicting machine-readable code.
 const raw=fields.message??fields.detail??fields.error;
 const message=typeof raw==='string'&&(code==null||code==='invalid_request_error')?raw.trim():'';
 if(previous&&param!=='store'){
  if(code==='previous_response_not_found'||code==='previous_response_expired'||code==='invalid_previous_response_id')return 'expired';
  if(param==='previous_response_id'&&(code==='not_found'||code==='expired'))return 'expired';
  if(/^Previous response with id ['"]?([\w.:-]+)['"]? not found\.?$/i.exec(message)?.[1]===previous)return 'expired';
 }
 if(status!==400&&status!==422)return;
 const parameterError=code==='unsupported_parameter'||code==='unknown_parameter';
 const diagnostic=typeof raw==='string'&&(parameterError||code==='unsupported_value')?raw.trim():message;
 if(param!=='previous_response_id'&&/^Store must be (?:set to )?false\.?$/i.test(diagnostic))return 'local';
 if(param&&code==='unsupported_value')return 'local';
 if(param&&parameterError)return param==='store'?'omit-store':'local';
 const field=/^(?:Unsupported|Unknown) parameter: ['"]?(store|previous_response_id)['"]?\.?$/i.exec(diagnostic)?.[1].toLowerCase();
 if(field&&(!param||param===field)&&(field==='store'||previous))return field==='store'?'omit-store':'local';
}

async function startHttpTurn(input:ModelTurnInput,request:ModelRequest,body:Record<string,unknown>,native:NativeItem[]){
 const responses=input.route.protocol==='responses';
 const url=input.baseUrl.replace(/\/+$/,'')+(responses?'/responses':'/chat/completions');
 const headers={'Content-Type':'application/json',Accept:input.onDelta?'text/event-stream':'application/json',...(input.secret?{Authorization:'Bearer '+input.secret}:{})};
 let chain=responses?input.responseChain:undefined;
 let omitStore=responses&&input.omitResponseStore;
 const offset=chain?.appendFrom;
 let suffix=offset!==undefined&&Number.isSafeInteger(offset)&&offset>0&&offset<native.length&&optionalId(chain?.previousResponseId)
  ?{previous_response_id:chain?.previousResponseId,input:native.slice(offset)}:undefined;
 // At most one restart without the expired id and one downgrade without storage.
 for(;;){
  const serialized=JSON.stringify(chain?{...body,store:true,...suffix}:omitStore?{...body,store:undefined}:body);
  requireThat(byteLength(serialized)<=MODEL_LIMITS.contextBytes,'模型上下文超过上限，请开始新的工作','CONTEXT_LIMIT');
  let fallback:ReturnType<typeof chainRejection>;
  try{
   const response=await fetchResponses(url,{method:'POST',headers,body:serialized,signal:request.signal},modelUrl,(status,payload)=>{
    if(chain)fallback=chainRejection(status,payload,suffix?.previous_response_id);
    return !!input.workingMemoryCandidate&&rejectsModelHistory(status,payload);
   });
   return {response,chain};
  }catch(error){
   request.signal.throwIfAborted();
   if(!fallback||!chain)throw error;
   suffix=undefined;
   if(fallback!=='expired'){
    omitStore=fallback==='omit-store';
    chain.onUnsupported(fallback);
    chain=undefined;
   }
  }
 }
}

/** Run a single round on the selected source. */
export async function runModelTurn(input:ModelTurnInput):Promise<ModelTurnResult>{
 input.signal.throwIfAborted();toolRegistry(input.tools);const protocol=input.route.protocol;
 const native=input.nativeHistory.length?input.nativeHistory:toNativeMessages(protocol,input.messages);requireThat(native.length<=MODEL_LIMITS.historyItems,'模型上下文项超过上限','LIMIT');
 if(protocol==='codex-cli')return runLocalCodexTurn({...input,nativeHistory:native});
 requireThat(protocol==='responses'||protocol==='chat-completions','模型协议无效');
 const stream=!!input.onDelta,definitions=input.tools.map(tool=>({name:tool.name,description:tool.description,parameters:tool.parameters,strict:false}));
 const body=protocol==='responses'?{model:input.route.modelId,input:native,instructions:input.instructions,...(definitions.length?{tools:definitions.map(tool=>({type:'function',...tool}))}:{}),stream,store:false,include:['reasoning.encrypted_content']}:{model:input.route.modelId,messages:[...(input.instructions?[{role:'system',content:input.instructions}]:[]),...native],...(definitions.length?{tools:definitions.map(tool=>({type:'function',function:tool}))}:{}),store:false,stream,...(stream?{stream_options:{include_usage:true}}:{})};
 if(input.outputLimit!==undefined){
  requireThat(Number.isSafeInteger(input.outputLimit)&&input.outputLimit>0&&input.outputLimit<=65536,'输出预算无效');
  Object.assign(body,protocol==='responses'?{max_output_tokens:input.outputLimit}:{max_completion_tokens:input.outputLimit});
 }
 if(input.reasoningEffort)Object.assign(body,protocol==='responses'?{reasoning:{effort:input.reasoningEffort}}:{reasoning_effort:input.reasoningEffort});
 if(input.tools.some(tool=>tool.interactiveGeneration))Object.assign(body,{parallel_tool_calls:false});
 const request=modelRequest(input.signal),{signal}=request;
 try{
  const {response,chain}=await startHttpTurn(input,request,body,native);
  signal.throwIfAborted();
  request.received();
  const isStream=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='text/event-stream';
  request.canContinue=isStream&&stream;
  const commentary=new Map<number,string>();
  let result:ModelTurnResult,streamed=0,reply:Record<string,unknown>|undefined;
  if(isStream&&protocol==='responses'){
   ({result,streamed,reply}=await streamResponses(response,input,request,commentary));
  }else if(isStream){
   result=await streamChat(response,input,request);
   streamed=result.text.length;
  }else{
   reply=parseJson(await consumeModelBody(response,request));
   result=protocol==='responses'?finalResponses(reply,input,commentary):finalChat(reply,input);
  }
  signal.throwIfAborted();ensureFreshCallIds(result.calls,native);
  for(const [index,text] of commentary){
   signal.throwIfAborted();
   if(text.trim())await input.onActivity?.({kind:'commentary',id:'message-'+index,text:text.slice(0,maxActivityText),status:'complete'});
  }
  signal.throwIfAborted();
  if(result.text.length>streamed)await input.onDelta?.(result.text.slice(streamed));
  if(chain){
   // Stateless gateways can return a plausible ID while ignoring store.
   // Keep sending the full context unless storage was acknowledged.
   const responseId=reply?.store===true?optionalId(reply.id):undefined;
   if(responseId)result.responseId=responseId;
   else chain.onUnsupported('local');
  }
  result.providerRequestId=optionalId(response.headers.get('x-request-id'))??result.providerRequestId;
  return result;
 }catch(error){
  input.signal.throwIfAborted();
  const failure=signal.aborted?signal.reason:error;
  if(failure instanceof ModelStreamInterrupted&&!request.canContinue)throw new AppError(failure.code,failure.message);
  if(failure instanceof AppError)throw failure;
  throw new AppError('REMOTE','模型连接失败，请检查所选模型源');
 }finally{request.clear();}
}
