import {createServer, type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {fetchResponses,providerError} from '../network';
import {AppError, modelUrl, requireThat} from '../validation';
import type {TokenUsage} from '../../shared/types';
import type {CodexTurn} from './codex-app-server';
import {filterTools, validateResponseEvent} from './codex-app-server-policy';

const MAX_REQUEST = 32*1024*1024;
const MAX_FRAME = 2*1024*1024;
const cancelled = () => new AppError('CANCELLED','已停止');

function reportUsage(raw:any, total:TokenUsage, send:CodexTurn['onUsage']) {
  if(!raw || !send)return;
  const usage={inputTokens:raw.input_tokens,outputTokens:raw.output_tokens,totalTokens:raw.total_tokens,
    cachedInputTokens:raw.input_tokens_details?.cached_tokens,cacheWriteTokens:raw.input_tokens_details?.cache_write_tokens};
  let changed=false;
  for(const k of Object.keys(usage) as (keyof TokenUsage)[]){
    const n=usage[k]; if(!Number.isSafeInteger(n) || n<0)continue;
    const sum=(total[k]??0)+n;if(!Number.isSafeInteger(sum))continue;
    total[k]=sum;changed=true;
  }
  if(changed)send({...total});
}

export async function forwardResponseEvents(upstream:Response, downstream:ServerResponse, enabled:boolean, signal:AbortSignal, onUsage:(raw:any)=>void, secret?:string) {
  requireThat(upstream.body,'模型源没有返回 Responses 事件流','REMOTE');
  requireThat(upstream.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream'),'模型源不支持 Responses 流式接口','REMOTE');
  downstream.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
  const reader=upstream.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='', ended=false;
  const abort=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',abort,{once:true});
  async function frame(block:string){
    const data=block.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n');
    if(!data || data==='[DONE]')return;
    requireThat(!ended && data.length<=MAX_FRAME,'Responses 流的顺序或大小无效','REMOTE');
    const event:unknown=JSON.parse(data);
    validateResponseEvent(event,enabled);
    if(event.type==='error' || event.type==='response.failed' || event.type==='response.incomplete')throw providerError('模型源未能完成本轮 Responses 请求',event.response??event,secret);
    if(event.type==='response.completed'){ended=true;onUsage(event.response?.usage);}
    // Re-encode using the validated JSON type. An upstream SSE event header must never override it.
    const accepted=downstream.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
    if(!accepted)await once(downstream,'drain',{signal});
  }
  try{
    for(;;){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
      let boundary:RegExpExecArray|null;
      while((boundary=/\r?\n\r?\n/.exec(buffer))){
        await frame(buffer.slice(0,boundary.index));
        buffer=buffer.slice(boundary.index+boundary[0].length);
      }
      requireThat(buffer.length<=MAX_FRAME,'模型源的 Responses 事件过大','LIMIT');
      if(done || ended)break;
    }
    if(!ended && buffer.trim())await frame(buffer);
    requireThat(ended,'模型源提前结束，未收到 response.completed','REMOTE');
    downstream.end();
  }finally{
    signal.removeEventListener('abort',abort);
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

/** Keep the source credential in WorkDay and enforce the same tool boundary on both wire directions. */
export async function openCodexGateway(turn:CodexTurn, selectInput:(items:Record<string,any>[])=>Record<string,any>[]) {
  const token=randomBytes(32).toString('hex');
  const source=modelUrl(turn.baseUrl).href.replace(/\/+$/,'');
  const shutdown=new AbortController(), usage:TokenUsage={};
  let failure:AppError|undefined;
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST' || req.url!=='/v1/responses' || req.headers.authorization!=='Bearer '+token) {
      res.writeHead(403);res.end();return;
    }
    const disconnected=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)disconnected.abort();});
    const signal=AbortSignal.any([turn.signal,shutdown.signal,disconnected.signal]);
    try{
      requireThat(!req.headers['content-encoding'] || req.headers['content-encoding']==='identity','Codex 请求使用了未协商的压缩格式','REMOTE');
      const bytes:Buffer[]=[];let size=0;
      for await(const part of req){size+=part.length;requireThat(size<=MAX_REQUEST,'Codex 请求过大','LIMIT');bytes.push(part);}
      const body=JSON.parse(Buffer.concat(bytes).toString('utf8'));
      requireThat(body && Array.isArray(body.input) && body.stream===true,'Codex 请求不是 Responses 流','REMOTE');
      // Source context is authoritative in WorkDay. The CLI also supplies host-only instructions,
      // environment notices and installation metadata, and may truncate its additional context.
      const providerBody={
        model:turn.model,instructions:turn.instructions,input:selectInput(body.input),
        tools:filterTools(Array.isArray(body.tools)?body.tools:[],turn.toolsEnabled),
        tool_choice:typeof body.tool_choice==='string'?body.tool_choice:'auto',parallel_tool_calls:body.parallel_tool_calls,
        reasoning:body.reasoning,include:body.include,store:false,stream:true,
      };
      const upstream=await fetchResponses(source+'/responses',{method:'POST',headers:{'Content-Type':'application/json','Accept':'text/event-stream',...(turn.secret?{Authorization:'Bearer '+turn.secret}:{})},body:JSON.stringify(providerBody),signal},modelUrl);
      await forwardResponseEvents(upstream,res,turn.toolsEnabled,signal,raw=>reportUsage(raw,usage,turn.onUsage),turn.secret);
    }catch(e){
      if(signal.aborted){res.destroy();return;}
      failure=e instanceof AppError?e:new AppError('REMOTE','无法读取所选模型源的 Responses 流，请检查地址、连接和接口格式');
      if(!res.headersSent){res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:failure.message}}));}
      else res.destroy();
    }
  });
  server.requestTimeout=30000;
  const ready=once(server,'listening');
  server.listen(0,'127.0.0.1');
  try{await ready;}catch{throw new AppError('UNAVAILABLE','无法启动本机 Codex 对话连接');}
  const address=server.address();
  requireThat(address && typeof address!=='string','本机 Codex 地址无效','UNAVAILABLE');
  return {url:'http://127.0.0.1:'+address.port+'/v1',token,
    error:()=>turn.signal.aborted?cancelled():failure,
    async close(){shutdown.abort();const closed=once(server,'close');server.close();server.closeAllConnections();await closed;}
  };
}
