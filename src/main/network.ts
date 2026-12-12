import {remoteUrl,modelUrl,AppError} from './validation';
export async function transportFetch(url:string,init:RequestInit,validate:(url:string)=>URL){validate(url);const options:RequestInit={...init,redirect:'error',credentials:'omit'};return await(process.versions.electron?require('electron').net.fetch(url,options):fetch(url,options)) as Response;}
export async function safeFetch(url:string,init:RequestInit={},validate:((url:string)=>URL)=remoteUrl){const response=await transportFetch(url,init,validate);if(!response.ok)throw new AppError('REMOTE',`远端返回 HTTP ${response.status}`);return response;}


const missingErrorDetail='服务未提供可用的错误详情';
export function providerError(prefix:string,payload:any,secret?:string){
 const error=payload?.error,fields=error&&typeof error==='object'&&!Array.isArray(error)?error:payload;
 let reason=typeof error==='string'?error:typeof fields?.message==='string'?fields.message:typeof payload?.message==='string'?payload.message:'';
 if(!reason.trim()||/<(?:!doctype|html|head|body|script)\b/i.test(reason))reason=missingErrorDetail;
 const codes=['code','type'].map(key=>fields?.[key]).filter((value):value is string=>typeof value==='string'&&/^[\w.:-]{1,80}$/.test(value)&&!reason.includes(value));
 let message=`${prefix}：${reason}${codes.length?'（'+[...new Set(codes)].join(' / ')+'）':''}`;
 // Redact before truncating: a credential must not survive as a cut-off prefix.
 if(secret)message=message.split(secret).join('[已隐藏]');
 message=message
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[已隐藏]')
  .replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [已隐藏]')
  .replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,'凭证=[已隐藏]')
  .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,'[已隐藏]')
  .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[已隐藏]')
  .replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').replace(/\s+/g,' ').trim();
 return new AppError('REMOTE',message.length>1000?message.slice(0,999)+'…':message);
}
async function readProviderError(response:Response,signal?:AbortSignal|null){
 signal?.throwIfAborted();if(!response.body)return null;
 const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
 const abort=()=>{void reader.cancel().catch(()=>undefined);};signal?.addEventListener('abort',abort,{once:true});
 try{
  for(;;){signal?.throwIfAborted();const part=await reader.read();signal?.throwIfAborted();if(part.done)break;bytes+=part.value.byteLength;if(bytes>8192)return null;text+=decoder.decode(part.value,{stream:true});}
  text+=decoder.decode();const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if(type&&type!=='text/plain'&&!/^application\/(?:[\w.+-]+\+)?json$/.test(type))return null;
  try{return JSON.parse(text);}catch{return type==='text/plain'&&text.trim()&&!/^\s*[\[<{]/.test(text)?{message:text}:null;}
 }catch{signal?.throwIfAborted();return null;}
 finally{signal?.removeEventListener('abort',abort);await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}

/** Responses requests are never replayed or rewritten after a provider error. */
export async function fetchResponses(url:string,init:RequestInit,validate:(url:string)=>URL=modelUrl,inputRejected?:(status:number,payload:unknown)=>boolean){
 init.signal?.throwIfAborted();
 const response=await transportFetch(url,init,validate);
 if(response.ok)return response;
 const details=await readProviderError(response,init.signal);
 init.signal?.throwIfAborted();
 const secret=new Headers(init.headers).get('authorization')?.replace(/^Bearer\s+/i,'');
 const error=providerError('远端返回 HTTP '+response.status,details,secret);
 if(inputRejected?.(response.status,details))error.code='MODEL_INPUT_REJECTED';
 throw error;
}
