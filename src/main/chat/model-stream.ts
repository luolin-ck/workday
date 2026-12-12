import {AppError,requireThat} from '../validation';
import {byteLength,MODEL_LIMITS} from './model-validation';

/** Strict UTF-8, SSE line endings and multi-data records with bounded accumulation. */
export async function consumeModelBody(response:Response,signal:AbortSignal,onEvent?:(data:string,event:string)=>Promise<void>):Promise<string>{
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
  if(final)requireThat(!buffer.trim()&&data.length===0,'模型流事件未完整结束','MODEL_PROTOCOL');
 };
 try{
  for(;;){signal.throwIfAborted();const part=await reader.read();signal.throwIfAborted();if(part.done)break;bytes+=part.value.byteLength;requireThat(bytes<=MODEL_LIMITS.responseBytes,'模型响应超过上限','LIMIT');const chunk=decoder.decode(part.value,{stream:true});if(onEvent)await feed(chunk);else body+=chunk;}
  const last=decoder.decode();if(onEvent)await feed(last,true);else body+=last;return body;
 }catch(error){signal.throwIfAborted();if(error instanceof AppError)throw error;throw new AppError('MODEL_PROTOCOL','模型响应流中断或编码无效');}
 finally{signal.removeEventListener('abort',abort);await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
