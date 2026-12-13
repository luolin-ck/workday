import {appVersion} from '../version';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {CodexProcess,executablePath,type Frame} from './codex-process';
import {AppError, requireThat} from '../validation';
import type {TokenUsage} from '../../shared/types';
import {openCodexGateway} from './codex-app-server-gateway';
import {WORKDAY_TOOL, TOOL_DENIED} from './codex-app-server-policy';
import {prepareWorkDayInput} from './codex-app-server-input';

export type CodexInput = {type:'text';text:string}|{type:'image';url:string};
export interface CodexTurn {
  directory:string; conversationId:string; sourceId:string; sourceVersion:number;
  baseUrl:string; secret:string; model:string; threadId?:string; instructions:string;
  input:CodexInput[]; toolsEnabled:boolean; signal:AbortSignal;
  onThread:(threadId:string)=>Promise<void>; onTurn?:(turnId:string)=>Promise<void>; onDelta:(text:string)=>Promise<void>;
  onTool:(callId:string,name:string,args:Record<string,unknown>)=>Promise<string>;
  onUsage?:(usage:TokenUsage)=>void;
}

const tool = {
  type:'function',name:WORKDAY_TOOL,
  description:'Call one currently selected WorkDay capability by its exact name and a JSON object encoded as argumentsJson. Use only capabilities listed in the current WorkDay context.',
  inputSchema:{type:'object',properties:{name:{type:'string'},argumentsJson:{type:'string'}},required:['name','argumentsJson'],additionalProperties:false},
};
const cancelled = () => new AppError('CANCELLED','已停止');
const protocolError = () => new AppError('REMOTE','Codex 对话进程返回了无效的响应');
const textId = (id:unknown):id is string => typeof id==='string' && !!id && id.length<=250;
const isObject = (arg:unknown):arg is Record<string,any> => !!arg && typeof arg==='object' && !Array.isArray(arg);


function cliArgs(gateway:string) {
  const args=['app-server','--listen','stdio://'];
  for(const setting of [
    'model_provider="workday"','model_providers.workday.name="WorkDay"',
    'model_providers.workday.base_url='+JSON.stringify(gateway),'model_providers.workday.wire_api="responses"',
    'model_providers.workday.env_key="WORKDAY_GATEWAY_TOKEN"','model_providers.workday.requires_openai_auth=false',
    'model_providers.workday.supports_websockets=false','model_providers.workday.request_max_retries=0','model_providers.workday.stream_max_retries=0',
    'approval_policy="never"','sandbox_mode="read-only"','web_search="disabled"','project_doc_max_bytes=0',
    'check_for_update_on_startup=false','analytics.enabled=false','cli_auth_credentials_store="file"',
  ]) args.push('-c',setting);
  for(const feature of ['shell_tool','unified_exec','apps','plugins','hooks','multi_agent','browser_use','computer_use','in_app_browser',
    'skill_search','workspace_dependencies','memories','code_mode','code_mode_host','image_generation','enable_request_compression'])
    args.push('--disable',feature);
  return args;
}


async function handleTool(turn:CodexTurn,params:any,used:Set<string>) {
  requireThat(turn.toolsEnabled && params.tool===WORKDAY_TOOL && !params.namespace,TOOL_DENIED,'PERMISSION');
  const a=params.arguments;
  requireThat(isObject(a) && textId(params.callId) && !used.has(params.callId) && typeof a.name==='string'
    && a.name.length>0 && a.name.length<=300 && typeof a.argumentsJson==='string' && a.argumentsJson.length<=30000
    && Object.keys(a).every(k=>k==='name' || k==='argumentsJson'), 'WorkDay 工具调用参数无效或重复','PERMISSION');
  let decoded;try{decoded=JSON.parse(a.argumentsJson);}catch{throw new AppError('INVALID','WorkDay 工具参数不是合法 JSON');}
  requireThat(isObject(decoded),'WorkDay 工具参数需要 JSON 对象');
  used.add(params.callId);
  const value=await turn.onTool(params.callId,a.name,decoded);
  return {success:true,contentItems:[{type:'inputText',text:value}]};
}

export async function runCodexTurn(turn:CodexTurn):Promise<void> {
  if(turn.signal.aborted)throw cancelled();
  // Namespacing the store by host conversation and source prevents an untrusted/restored ID from addressing a different session.
  const binding=createHash('sha256').update(JSON.stringify([turn.conversationId,turn.sourceId,turn.sourceVersion])).digest('hex');
  const root=path.join(turn.directory,'codex-chat',binding);
  const state=path.join(root,'state'),workspace=path.join(root,'workspace'),temporary=path.join(root,'tmp');
  for(const dir of [state,workspace,temporary]) await fs.mkdir(dir,{recursive:true,mode:0o700});
  const executable=await executablePath();
  const workdayInput=prepareWorkDayInput(binding,turn.input);
  const gateway=await openCodexGateway(turn,workdayInput.select);
  let peer:CodexProcess|undefined,threadId:string|undefined,turnId:string|undefined;
  const abort=()=>peer?.interrupt(threadId,turnId);
  const timeout=setTimeout(()=>peer?.timeout(),20*60*1000);
  try{
    if(turn.signal.aborted)throw cancelled();
    const child=spawn(executable,cliArgs(gateway.url),{cwd:workspace,stdio:'pipe',env:{
      PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:root,CODEX_HOME:state,TMPDIR:temporary,LANG:'en_US.UTF-8',
      XDG_CONFIG_HOME:path.join(root,'config'),XDG_CACHE_HOME:path.join(root,'cache'),WORKDAY_GATEWAY_TOKEN:gateway.token,
      HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',ALL_PROXY:'http://127.0.0.1:9',NO_PROXY:'127.0.0.1,localhost',
    }});
    peer=new CodexProcess(child);
    turn.signal.addEventListener('abort',abort,{once:true});
    await peer.request('initialize',{clientInfo:{name:'workday',version:appVersion},capabilities:{experimentalApi:true}});
    peer.send({method:'initialized',params:{}});
    if(turn.signal.aborted)throw cancelled();
    const settings={cwd:workspace,model:turn.model,modelProvider:'workday',approvalPolicy:'never',sandbox:'read-only',
      baseInstructions:'You are the WorkDay assistant. Follow the current WorkDay context. Use only the WorkDay capabilities explicitly authorized for this turn.'};
    const result=turn.threadId
      ? await peer.request('thread/resume',{...settings,threadId:turn.threadId,excludeTurns:true})
      : await peer.request('thread/start',{...settings,dynamicTools:[tool],selectedCapabilityRoots:[],allowProviderModelFallback:false});
    threadId=result?.thread?.id;
    if(!textId(threadId) || (turn.threadId && turn.threadId!==threadId))throw protocolError();
    await turn.onThread(threadId);
    if(turn.signal.aborted)throw cancelled();
    const early:Frame[]=[];
    const started=await peer.request('turn/start',{threadId,input:workdayInput.marked},early);
    turnId=started?.turn?.id;
    if(!textId(turnId))throw protocolError();
    await turn.onTurn?.(turnId);
    if(turn.signal.aborted)abort();
    const used=new Set<string>();
    for(;;){
      const frame=early.shift()??await peer.read();
      if(!frame.method)continue;
      const p=frame.params??{};
      if(frame.id!=null){
        if(frame.method!=='item/tool/call' || p.threadId!==threadId || p.turnId!==turnId || turn.signal.aborted){peer.deny(frame.id);continue;}
        const response=await handleTool(turn,p,used);
        if(turn.signal.aborted)throw cancelled();
        peer.send({id:frame.id,result:response});
        continue;
      }
      if(p.threadId!==threadId)continue;
      if(frame.method==='turn/completed' && p.turn?.id===turnId){
        if(turn.signal.aborted || p.turn.status==='interrupted')throw cancelled();
        if(p.turn.status!=='completed')throw new AppError('REMOTE','Codex 本轮生成失败，请检查模型源的 Responses 支持');
        return;
      }
      if(p.turnId===turnId && frame.method==='item/agentMessage/delta' && !turn.signal.aborted){
        requireThat(typeof p.delta==='string','Codex 回复事件格式无效','REMOTE');
        await turn.onDelta(p.delta);
      }
    }
  }catch(e){throw gateway.error()??e;}
  finally{
    clearTimeout(timeout);
    turn.signal.removeEventListener('abort',abort);
    await Promise.all([peer?.close(),gateway.close()]);
  }
}
