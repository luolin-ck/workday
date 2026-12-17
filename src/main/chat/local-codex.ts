import {appVersion} from '../version';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {Model,TokenUsage} from '../../shared/types';
import {LOCAL_CODEX_DEFAULT_MODEL} from '../../shared/local-codex-source';
import {AppError,requireThat} from '../validation';
import type {ModelTurnInput,ModelTurnResult,NativeItem,RuntimeToolCall} from '../cowork/runtime-contracts';
import {codexPublicActivity} from './codex-public-activity';
import {htmlOutput,htmlOutputInstructions,htmlOutputSchema} from './local-codex-html';
import {parseToolRecovery,toolRecoveryFormat} from './local-codex-recovery';
import {CodexProcess,localCodexExecutablePath,type Frame} from './codex-process';
import {boundedString,canonical,checkJsonDepth,ensureFreshCallIds,isRecord,MODEL_LIMITS,toolRegistry,validateToolBatch} from './model-validation';

// Preserve the CLI's provider and credentials. WorkDay owns the tool loop and its permissions.
const toolNamespace='workday';
const settings=[
 'approval_policy="never"','sandbox_mode="read-only"','web_search="disabled"','project_doc_max_bytes=0',
 'notify=[]','check_for_update_on_startup=false','analytics.enabled=false','skills.bundled.enabled=false','skills.include_instructions=false',
 'tools.update_plan.enabled=false','tools.experimental_request_user_input.enabled=false',
 'orchestrator.skills.enabled=false','orchestrator.mcp.enabled=false','cloud.skills.enabled=false',
 'include_environment_context=false','include_permissions_instructions=false','include_collaboration_mode_instructions=false',
 'features.code_mode.enabled=false','features.code_mode.direct_only_tool_namespaces=["workday"]',
 ...['shell_tool','unified_exec','apps','plugins','hooks','multi_agent','multi_agent_v2','browser_use','computer_use',
  'in_app_browser','skill_search','workspace_dependencies','memories','code_mode_host','image_generation',
  'enable_request_compression','remote_plugin','artifact','skill_mcp_dependency_install','mentions_v2'].map(f=>'features.'+f+'=false'),
];

async function withCli<T>(signal:AbortSignal,work:(peer:CodexProcess,cwd:string)=>Promise<T>):Promise<T>{
 signal.throwIfAborted();
 const executable=await localCodexExecutablePath();
 const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'workday-codex-session-'));
 let peer:CodexProcess|undefined;
 const abort=()=>peer?.terminate();
 try{
  signal.throwIfAborted();
  const cliPath=[path.dirname(executable),process.env.PATH,'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'].filter(Boolean).join(path.delimiter);
  peer=new CodexProcess(spawn(executable,['app-server','--listen','stdio://',...settings.flatMap(s=>['-c',s])],{cwd,stdio:'pipe',env:{...process.env,PATH:cliPath}}));
  signal.addEventListener('abort',abort,{once:true});
  await peer.request('initialize',{clientInfo:{name:'workday',version:appVersion},capabilities:{experimentalApi:true}});
  peer.send({method:'initialized',params:{}});
  return await work(peer,cwd);
 }catch(error){
  if(signal.aborted&&signal.reason?.name==='TimeoutError')throw new AppError('TIMEOUT','本地 Codex CLI 响应超时，请检查 CLI 登录和网络连接');
  signal.throwIfAborted();throw error;
 }
 finally{
  signal.removeEventListener('abort',abort);
  // A dynamic tool request remains pending until WorkDay validates and settles its own round.
  // End the ephemeral CLI process before handing the call back to the host.
  if(peer){peer.terminate();await peer.close();}
  await fs.rm(cwd,{recursive:true,force:true});
 }
}

export async function listLocalCodexModels():Promise<Model[]>{
 return withCli(AbortSignal.timeout(30000),async peer=>{
  const login=await peer.request('account/read',{refreshToken:false});
  requireThat(login&&(!login.requiresOpenaiAuth||login.account),'请先在终端运行 codex login。若通过 WorkDay 安装，请在 WorkDay 数据目录中运行 ./codex-cli/codex login。','UNAVAILABLE');
  const catalog=await peer.request('model/list',{limit:100,includeHidden:false});
  requireThat(Array.isArray(catalog?.data),'Codex CLI 模型目录无效','MODEL_PROTOCOL');
  return catalog.data.filter((m:any)=>!m?.hidden).map((m:any)=>{
   const id=boundedString(m?.model??m?.id,200,'Codex CLI 模型 ID 无效');
   requireThat(id.trim(),'Codex CLI 模型 ID 为空','MODEL_PROTOCOL');
   return {id,name:typeof m.displayName==='string'&&m.displayName.trim()?m.displayName.slice(0,200):id,supportsTools:true};
  });
 });
}

function contentParts(content:unknown){
 if(typeof content==='string')return [{type:'text' as const,text:content}];
 requireThat(Array.isArray(content),'Codex CLI 消息内容无效','MODEL_PROTOCOL');
 return content.map(part=>{
  if(part?.type==='text'&&typeof part.text==='string')return {type:'text' as const,text:part.text};
  requireThat(part?.type==='image_url'&&typeof part.image_url?.url==='string','Codex CLI 消息附件无效','MODEL_PROTOCOL');
  return {type:'image' as const,url:part.image_url.url as string};
 });
}

// Replay WorkDay's validated chat-completions checkpoint as role-preserving Responses items.
// CLI threads remain ephemeral, so a retry or model switch cannot import another conversation.
function replayItem(item:NativeItem):NativeItem[]{
 if(item.role==='tool')return [{type:'function_call_output',call_id:item.tool_call_id,output:item.content}];
 requireThat(item.role==='user'||item.role==='assistant','Codex CLI 历史角色无效','MODEL_PROTOCOL');
 const parts=item.content==null?[]:contentParts(item.content);
 const messages:NativeItem[]=parts.length?[{type:'message',role:item.role,content:parts.map(p=>p.type==='image'
  ?{type:'input_image',image_url:p.url}:{type:item.role==='assistant'?'output_text':'input_text',text:p.text})}]:[];
 for(const call of Array.isArray(item.tool_calls)?item.tool_calls:[])messages.push({type:'function_call',call_id:call.id,name:call.function.name,arguments:call.function.arguments,...(call.namespace===toolNamespace?{namespace:toolNamespace}:{})});
 return messages;
}

function tokenUsage(raw:unknown):TokenUsage|undefined{
 if(!isRecord(raw))return;
 const usage:TokenUsage={};
 for(const key of ['inputTokens','outputTokens','totalTokens','cachedInputTokens','cacheWriteTokens'] as const){
  const value=raw[key==='cacheWriteTokens'?'cacheWriteInputTokens':key];
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)usage[key]=value;
 }
 if(Object.keys(usage).length)return usage;
}

function failedTurn(error:unknown,model:unknown):AppError{
 if(isRecord(error)){
  // Provider diagnostics can embed request bodies and secrets. Only classify known markers.
  const details=[error.message,error.additionalDetails].filter((v):v is string=>typeof v==='string').map(v=>v.slice(0,8192)).join(' ');
  if(/\bmodel_not_found\b/i.test(details)||/\bnot supported (?:when using Codex )?(?:with|for) (?:a |your )?ChatGPT account\b/i.test(details)){
   const name=typeof model==='string'&&/^(?:gpt-\d|o[1-9])[a-z\d.-]{0,60}$/i.test(model)?'「'+model+'」':'';
   return new AppError('REMOTE','当前 Codex 模型源无法使用模型'+name+'。请在「选择测试模型」中选择列表里的具体模型，测试通过后将它加入「对话模型」。');
  }
 }
 return new AppError('REMOTE','Codex CLI 生成失败，请检查本地登录和模型配置');
}

export async function runLocalCodexTurn(input:ModelTurnInput):Promise<ModelTurnResult>{
 requireThat(!(input.htmlRecovery&&input.toolRecovery),'Codex CLI 恢复模式冲突','MODEL_PROTOCOL');
 const tools=input.htmlRecovery?[]:input.tools;
 const offered=toolRegistry(tools);
 const recovery=input.htmlRecovery?{schema:htmlOutputSchema,instructions:htmlOutputInstructions}
  :input.toolRecovery?toolRecoveryFormat(tools):undefined;
 const native=input.nativeHistory.length?[...input.nativeHistory]:input.messages.map(m=>({role:m.role,content:m.content.map(p=>p.type==='text'?p:{type:'image_url',image_url:{url:p.url}})}));
 requireThat(native.length<=MODEL_LIMITS.historyItems&&Buffer.byteLength(JSON.stringify([native,input.instructions,input.tools]))<=MODEL_LIMITS.contextBytes,'Codex CLI 上下文超过上限','CONTEXT_LIMIT');
 const last=native.at(-1);
 const current=last?.role==='user'?contentParts(native.pop()!.content):[{type:'text',text:'Continue with the WorkDay tool results above.'}];
 const progress=input.onActivity?(native.some(item=>item.role==='tool')
  ?' The user already saw earlier steps. Publish a progress update only for a new verified fact; continue without repeating a plan or preamble.'
  :' A brief update is useful for multi-step work. On a tool correction, continue silently without repeating a plan.'):'';
 // The caller can cancel a turn or time out a connection test. A structured draft can be silent until its first byte.
 return withCli(input.signal,async(peer,cwd)=>{
  const config=await peer.request('config/read',{includeLayers:false,cwd});
  requireThat(isRecord(config?.config),'无法读取 Codex CLI 配置','MODEL_PROTOCOL');
  const configured=config.config.mcp_servers??{};
  requireThat(isRecord(configured),'Codex CLI 的 MCP 配置无效','MODEL_PROTOCOL');
  const mcpServers=Object.fromEntries(Object.keys(configured).map(name=>[name,{enabled:false}]));
  const thread=await peer.request('thread/start',{
   cwd,ephemeral:true,experimentalRawEvents:true,approvalPolicy:'never',sandbox:'read-only',selectedCapabilityRoots:[],environments:[],
   ...(input.route.modelId!==LOCAL_CODEX_DEFAULT_MODEL.id?{model:input.route.modelId}:{}),
   allowProviderModelFallback:false,baseInstructions:input.instructions||'You are the WorkDay assistant.',
   developerInstructions:recovery?.instructions??('Call only the declared functions in the workday namespace directly with their JSON arguments. The Codex code execution host and its native tools are unavailable. Shell commands and tool names in skill documents are examples. If a tool is unavailable, choose an authorized alternative or continue with verified evidence. Do not ask the user to retry a tool selection.'+
    (offered.has('workday_mcp_discover')?' Use workday.workday_mcp_discover to find authorized MCP tools before requesting them.':'')+
    (offered.has('workday_ask_user')?' Only when essential input or a decision is missing, call workday.workday_ask_user and wait for its answer.':'')+progress),
   config:{mcp_servers:mcpServers},dynamicTools:!recovery&&tools.length?[{type:'namespace',name:toolNamespace,description:'WorkDay tools for this request. Call these named functions directly.',tools:tools.map(t=>({type:'function',name:t.name,description:t.description,inputSchema:t.parameters,deferLoading:false}))}]:[],
  });
  const threadId=thread?.thread?.id;requireThat(typeof threadId==='string'&&threadId,'Codex CLI 会话启动失败','REMOTE');
  if(native.length)await peer.request('thread/inject_items',{threadId,items:native.flatMap(replayItem)});
  const early:Frame[]=[];
  const activity=recovery?undefined:input.onActivity;
  const publicEvent=codexPublicActivity(activity);
  const start=await peer.request('turn/start',{threadId,input:current,...(recovery?{outputSchema:recovery.schema}:{}),...(activity&&config.config.model_reasoning_summary==null?{summary:'auto'}:{}),...(input.reasoningEffort?{effort:input.reasoningEffort}:{})},early);
  const turnId=start?.turn?.id;requireThat(typeof turnId==='string'&&turnId,'Codex CLI 轮次启动失败','REMOTE');
  let text='',usage:TokenUsage|undefined;
  // Some CLI versions emit a whole message at completion, or stream only a
  // prefix. Reconcile each item independently so repeated prose is preserved.
  const messageText=new Map<string,string>();
  const appendMessage=async(id:string,delta:string)=>{
   if(!delta)return;
   text=boundedString(text+delta,MODEL_LIMITS.textBytes,'Codex CLI 回复超过上限');
   messageText.set(id,(messageText.get(id)??'')+delta);
   if(!recovery)await input.onDelta?.(delta);
  };
  let terminalError:unknown;
  const calls:RuntimeToolCall[]=[];
  const dispatches=new Map<string,{name:string;args:unknown}>();
  let validatedArgs:Record<string,unknown>[]|undefined;
  const result=(calls:RuntimeToolCall[],reply=text):ModelTurnResult=>({text:reply,calls,usage,nativeOutput:[{role:'assistant',content:reply||null,...(calls.length?{tool_calls:calls.map(c=>({type:'function',namespace:toolNamespace,id:c.id,function:{name:c.name,arguments:c.arguments}}))}:{})}]});
  const unavailable=(nativeExec=false)=>new AppError('CLI_TOOL_NOT_OFFERED',
   (nativeExec?'Codex 选用了本轮未开放的内置代码工具 exec。':'Codex 选用了本轮未开放的工具。')+
   '这批调用没有执行。');
  for(;;){
   input.signal.throwIfAborted();
   if(validatedArgs&&dispatches.size){
    // Serial CLI execution can withhold later dispatches until the first is answered.
    // Pair every dispatch already received, and let WorkDay authorize the whole verified batch.
    for(const [id,dispatch] of dispatches){
     const index=calls.findIndex(call=>call.id===id&&call.name===dispatch.name);
     requireThat(index>=0&&canonical(validatedArgs[index])===canonical(dispatch.args),'Codex CLI 工具分发与模型调用不一致，本批未执行','MODEL_PROTOCOL');
    }
    return result(calls);
   }
   const frame=early.shift()??await peer.read(),p=frame.params;
   if(frame.id!=null){
    if(frame.method!=='item/tool/call'||p?.threadId!==threadId||p.turnId!==turnId){peer.deny(frame.id);continue;}
    if(recovery)throw unavailable();
    requireThat(p.namespace===toolNamespace&&offered.has(p.tool)&&typeof p.callId==='string'&&!dispatches.has(p.callId)&&dispatches.size<MODEL_LIMITS.calls,'Codex CLI 分发的工具与本轮声明不一致，本批未执行','MODEL_PROTOCOL');
    checkJsonDepth(p.arguments);
    dispatches.set(p.callId,{name:p.tool,args:p.arguments});
    continue;
   }
   if(p?.threadId!==threadId)continue;
   if(frame.method==='turn/completed'&&p.turn?.id===turnId){
    if(p.turn.status==='interrupted')throw new AppError('CANCELLED','已停止');
    if(p.turn.status!=='completed')throw failedTurn(p.turn.error??terminalError,thread.model??(input.route.modelId===LOCAL_CODEX_DEFAULT_MODEL.id?config.config.model:input.route.modelId));
    requireThat(!calls.length&&!dispatches.size,'Codex CLI 未确认本轮工具分发，本批未执行','MODEL_PROTOCOL');
    requireThat(text.trim(),'Codex CLI 未返回回复','MODEL_PROTOCOL');
    if(input.htmlRecovery)return htmlOutput(text,usage);
    if(input.toolRecovery){
     const selection=parseToolRecovery(text,tools);
     ensureFreshCallIds(selection.calls,native);
     return result(selection.calls,selection.text);
    }
    return result([]);
   }
   if(p.turnId!==turnId)continue;
   if(await publicEvent(frame))continue;
   if(frame.method==='error'&&p.willRetry===false)terminalError=p.error;
   if(frame.method==='thread/tokenUsage/updated')usage=tokenUsage(p.tokenUsage?.total);
   if(frame.method==='rawResponseItem/completed'&&typeof p.item?.type==='string'&&p.item.type.endsWith('_call')){
    if(input.htmlRecovery)throw unavailable();
    if(input.toolRecovery||p.item.type!=='function_call'||p.item.namespace!==toolNamespace||!offered.has(p.item.name))
     throw unavailable(p.item.type==='custom_tool_call'&&p.item.name==='exec'&&(p.item.namespace==null||p.item.namespace==='functions'));
    requireThat(!validatedArgs,'Codex CLI 在批次结束后追加了工具，本批未执行','MODEL_PROTOCOL');
    calls.push({id:p.item.call_id,name:p.item.name,arguments:p.item.arguments});
    requireThat(calls.length<=MODEL_LIMITS.calls,'Codex CLI 工具批次过大','LIMIT');
   }
   if(frame.method==='rawResponse/completed'&&calls.length){
    validatedArgs=validateToolBatch(calls,tools);ensureFreshCallIds(calls,native);
    usage=tokenUsage(p.usage)??usage;
   }
   if(frame.method==='item/agentMessage/delta'){
    await appendMessage(p.itemId??'',boundedString(p.delta,MODEL_LIMITS.textBytes,'Codex CLI 回复分片无效'));
   }
   if(frame.method==='item/completed'&&p.item?.type==='agentMessage'&&(p.item.phase==null||p.item.phase==='final_answer')){
    const id=p.item.id??'';
    const final=boundedString(p.item.text,MODEL_LIMITS.textBytes,'Codex CLI 回复无效');
    const prior=messageText.get(id)??'';
    requireThat(final.startsWith(prior),'Codex CLI 回复分片与完成项不一致','MODEL_PROTOCOL');
    await appendMessage(id,final.slice(prior.length));
   }
  }
 });
}
