import {AppError,requireThat} from '../validation';
import {byteLength,MODEL_LIMITS} from './model-validation';

/** Only an interrupted, unfinished text stream can trigger an automatic continuation. */
export class ModelStreamInterrupted extends AppError {}

export function modelRequest(parent:AbortSignal){
 const idle=new AbortController();
 const signal=AbortSignal.any([parent,idle.signal]);
 // One timer covers the initial fetch and is refreshed on headers and every
 // nonempty byte chunk, including data split across several UTF-8/SSE reads.
 const timer=setTimeout(()=>idle.abort(new ModelStreamInterrupted('REMOTE','模型请求超时')),MODEL_LIMITS.requestMs);
 return {signal,received:()=>timer.refresh(),clear:()=>clearTimeout(timer),canContinue:false};
}
export type ModelRequest=ReturnType<typeof modelRequest>;

/** Strict UTF-8, SSE line endings and multi-data records with bounded accumulation. */
export async function consumeModelBody(response:Response,request:ModelRequest,onEvent?:(data:string,event:string)=>Promise<void>):Promise<string>{
 const {signal}=request;
 requireThat(response.body,'模型响应为空','MODEL_PROTOCOL');const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let bytes=0,body='',buffer='',data:string[]=[],event='',eventBytes=0,eventCount=0;
 const abort=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener('abort',abort,{once:true});
 const line=async(value:string)=>{
  if(!value){if(data.length){requireThat(++eventCount<=MODEL_LIMITS.events,'模型事件数超过上限','LIMIT');await onEvent!(data.join('\n'),event);}data=[];event='';eventBytes=0;return;}
  eventBytes+=byteLength(value)+1;requireThat(eventBytes<=MODEL_LIMITS.eventBytes,'模型流事件超过上限','LIMIT');
  if(value.startsWith(':'))return;const colon=value.indexOf(':'),field=colon<0?value:value.slice(0,colon);let content=colon<0?'':value.slice(colon+1);if(content.startsWith(' '))content=content.slice(1);
  if(field==='data')data.push(content);else if(field==='event')event=content;
 };
 const feed=async(text:string,final=false)=>{
  buffer+=text;let start=0;
  for(let i=0;i<buffer.length;i++){const char=buffer[i];if(char!=='\n'&&char!=='\r')continue;if(char==='\r'&&i===buffer.length-1&&!final)break;await line(buffer.slice(start,i));if(char==='\r'&&buffer[i+1]==='\n')i++;start=i+1;}
  buffer=buffer.slice(start);requireThat(byteLength(buffer)+eventBytes<=MODEL_LIMITS.eventBytes,'模型流事件超过上限','LIMIT');
  if(final&&(buffer.trim()||data.length))throw new ModelStreamInterrupted('MODEL_PROTOCOL','模型流事件未完整结束');
 };
 try{
  for(;;){
   signal.throwIfAborted();
   const part=await reader.read().catch(()=>{throw new ModelStreamInterrupted('MODEL_PROTOCOL','模型响应流中断');});
   signal.throwIfAborted();
   if(part.done)break;
   if(!part.value.byteLength)continue;
   request.received();
   bytes+=part.value.byteLength;
   requireThat(bytes<=MODEL_LIMITS.responseBytes,'模型响应超过上限','LIMIT');
   const chunk=decoder.decode(part.value,{stream:true});
   if(onEvent)await feed(chunk);else body+=chunk;
  }
  request.clear();
  // Invalid bytes during a read are protocol errors. At EOF a pending UTF-8
  // sequence means the network cut off in the middle of the last character.
  let last:string;
  try{last=decoder.decode();}
  catch{throw new ModelStreamInterrupted('MODEL_PROTOCOL','模型响应流中断或编码无效');}
  if(onEvent)await feed(last,true);else body+=last;
  return body;
 }catch(error){signal.throwIfAborted();if(error instanceof AppError)throw error;throw new AppError('MODEL_PROTOCOL','模型响应流中断或编码无效');}
 finally{signal.removeEventListener('abort',abort);await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
