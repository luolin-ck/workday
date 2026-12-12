import {transportFetch} from '../network';
import {AppError,modelUrl} from '../validation';

export class ImageApiError extends AppError {
 constructor(code:string,message:string,public retryable=false,public unknown=false){super(code,message);}
}
const invalid=()=>new ImageApiError('IMAGE_OUTPUT','生图服务未返回可用的 PNG 图片',true);
async function readBody(response:Response,signal:AbortSignal,max:number){
 const reader=response.body?.getReader();if(!reader)throw new ImageApiError('IMAGE_UNKNOWN','生图响应为空，结果不确定；不会自动重发',false,true);
 const chunks:Uint8Array[]=[];let size=0;const cancel=()=>{void reader.cancel().catch(()=>undefined);};signal.addEventListener('abort',cancel,{once:true});
 try{for(;;){signal.throwIfAborted();const part=await reader.read();signal.throwIfAborted();if(part.done)break;size+=part.value.length;if(size>max)throw new ImageApiError('IMAGE_UNKNOWN','生图响应超限，结果不确定；不会自动重发',false,true);chunks.push(part.value);}return Buffer.concat(chunks).toString('utf8');}
 finally{signal.removeEventListener('abort',cancel);await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}

/** One HTTP operation, with no transport retries and no response URL downloads. */
export async function generateImageApi(config:{baseUrl:string;secret:string},model:string,prompt:string,mode:'single'|'sheet',references:{name:string;bytes:Buffer}[],signal:AbortSignal,timeoutMs=180000):Promise<Buffer>{
 signal.throwIfAborted();const deadline=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]);
 const fields={model,prompt,n:1,size:mode==='sheet'?'1536x1024':'1024x1024',output_format:'png'};
 const headers:Record<string,string>=config.secret?{Authorization:'Bearer '+config.secret}:{};let body:BodyInit;
 if(references.length){const form=new FormData();for(const [key,value]of Object.entries(fields))form.append(key,String(value));for(const ref of references)form.append('image[]',new Blob([new Uint8Array(ref.bytes)],{type:ref.name.endsWith('.jpg')?'image/jpeg':'image/png'}),ref.name.split('/').at(-1));body=form;}
 else{headers['Content-Type']='application/json';body=JSON.stringify(fields);}
 try{
  const response=await transportFetch(config.baseUrl.replace(/\/$/,'')+'/images/'+(references.length?'edits':'generations'),{method:'POST',headers,body,signal:deadline},modelUrl);
  if(response.ok&&response.status!==200){await response.body?.cancel().catch(()=>undefined);throw new ImageApiError('IMAGE_UNKNOWN','生图服务尚未返回最终结果；不会自动重发',false,true);}
  const raw=await readBody(response,deadline,response.ok?45*1024*1024:8192);let data:any;try{data=JSON.parse(raw);}catch{if(response.ok)throw invalid();throw new ImageApiError('IMAGE_UNKNOWN','生图服务返回无效响应，结果不确定；不会自动重发',false,true);}
  const code=typeof data?.error?.code==='string'?data.error.code:'',type=typeof data?.error?.type==='string'?data.error.type:'';
  const detail=typeof data?.error?.message==='string'?data.error.message.slice(0,8192):'';
  const blocked=/quota|billing|balance|budget|credit|moderation|content[ _-]?policy|safety|authentication|permission|余额|配额|内容审核|内容政策/i.test(code+' '+type+' '+detail);
  if(!response.ok||data?.error){
   const known=!!data?.error&&typeof data.error==='object';const uncertain=[408,502,504].includes(response.status)||(!known&&response.status>=500);
   const retryable=!blocked&&known&&([500,503].includes(response.status)||response.status===429&&/rate_limit/i.test(code));
   throw new ImageApiError(uncertain?'IMAGE_UNKNOWN':'IMAGE_REMOTE',uncertain?'生图结果不确定；不会自动重发':blocked?'生图请求被拒绝，请检查内容、账户权限或余额':`生图服务返回 HTTP ${response.status}`,retryable,uncertain);
  }
  if(!Array.isArray(data?.data)||data.data.length!==1||typeof data.data[0]?.b64_json!=='string')throw invalid();
  const encoded=data.data[0].b64_json;if(!encoded.length||encoded.length>45*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))throw invalid();
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.length>32*1024*1024||bytes.length<33||bytes.toString('base64')!==encoded||!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||bytes.toString('ascii',12,16)!=='IHDR'||bytes.readUInt32BE(16)<1||bytes.readUInt32BE(16)>8192||bytes.readUInt32BE(20)<1||bytes.readUInt32BE(20)>8192)throw invalid();
  return bytes;
 }catch(error){
  if(signal.aborted)throw new ImageApiError('CANCELLED','生图已停止；已发出的请求可能已计费',false,true);
  if(error instanceof ImageApiError)throw error;
  throw new ImageApiError('IMAGE_UNKNOWN','生图连接中断或等待超时，结果不确定；不会自动重发',false,true);
 }
}
