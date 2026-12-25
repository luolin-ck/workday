import {spawn} from 'node:child_process';
import type {FileHandle} from 'node:fs/promises';
import path from 'node:path';
import {AppError,requireThat} from '../validation';
import {CHAT_LIMITS} from '../../shared/chat-context';

type MediaKind='image'|'pdf';
type Media={mime:'application/pdf'|'image/png'|'image/jpeg';text?:string;dataUrl?:string;nextOffset?:number|null};
const invalid='附件转换程序返回无效结果';
function cancelled(signal?:AbortSignal){
 if(signal?.aborted)throw new AppError('CANCELLED','附件读取已取消');
}
function parseMedia(output:string,status:number,kind:MediaKind,offset:number):Media{
 let result;
 try{result=JSON.parse(output);}catch{throw new AppError('UNAVAILABLE',invalid);}
 if(result?.ok===false){
  switch(result.code){
   case 'NO_TEXT':throw new AppError('FILE','PDF 没有可提取文字，暂不支持扫描件 OCR');
   case 'ENCRYPTED':throw new AppError('FILE','加密 PDF 无法读取，请先导出未加密版本');
   case 'INVALID':throw new AppError('FILE','附件内容损坏或格式不匹配');
   case 'LIMIT':throw new AppError('LIMIT','图片像素或转换结果超出处理范围');
   case 'OFFSET':throw new AppError('INVALID','附件读取位置无效，请使用 nextOffset');
  }
 }
 requireThat(status===0&&result?.ok===true,invalid,'UNAVAILABLE');
 const {mime,text,nextOffset,data}=result;
 if(kind==='pdf'){
  requireThat(mime==='application/pdf'&&Object.keys(result).length===4&&typeof text==='string'&&
   text.length<=12000&&(text.length>0||offset>0&&nextOffset===null)&&Buffer.from(text).toString('utf8')===text&&
   (nextOffset===null||Number.isSafeInteger(nextOffset)&&nextOffset===offset+text.length),invalid,'UNAVAILABLE');
  return {mime,text,nextOffset};
 }
 requireThat((mime==='image/png'||mime==='image/jpeg')&&Object.keys(result).length===3&&
  typeof data==='string'&&data.length<=Math.ceil(CHAT_LIMITS.imageBytes/3)*4,invalid,'UNAVAILABLE');
 const bytes=Buffer.from(data,'base64');
 const signature=mime==='image/png'?Buffer.from([137,80,78,71,13,10,26,10]):Buffer.from([255,216,255]);
 requireThat(bytes.length<=CHAT_LIMITS.imageBytes&&bytes.subarray(0,signature.length).equals(signature)&&
  bytes.toString('base64')===data,invalid,'UNAVAILABLE');
 return {mime,dataUrl:'data:'+mime+';base64,'+data};
}

export async function localMedia(handle:FileHandle,kind:MediaKind,offset:number,signal?:AbortSignal):Promise<Media>{
 cancelled(signal);
 requireThat(process.platform==='darwin','附件转换目前仅支持 macOS','UNAVAILABLE');
 const before=await handle.stat();
 cancelled(signal);
 requireThat(before.isFile()&&Number.isSafeInteger(before.size)&&before.size>0,'附件不是有效的普通文件','FILE');
 requireThat(Number.isSafeInteger(offset)&&offset>=0&&(kind==='pdf'||kind==='image'&&offset===0),'附件读取位置无效','INVALID');
 const args=['--local',kind,String(before.size),String(offset)];
 // Pass the verified descriptor only. The helper never reopens a path or receives the whole file via IPC.
 const response=await new Promise<{output:string;status:number}>((resolve,reject)=>{
  const child=spawn(path.resolve(__dirname,'../../../native/chat-attachments'),args,{
   stdio:['ignore','pipe','ignore',handle.fd],env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}
  });
  let output='',size=0,failure:AppError|undefined,killTimer:ReturnType<typeof setTimeout>|undefined;
  const stop=(error:AppError)=>{
   if(failure)return;
   failure=error;
   child.kill('SIGTERM');
   killTimer=setTimeout(()=>child.kill('SIGKILL'),500);
  };
  const abort=()=>stop(new AppError('CANCELLED','附件读取已取消'));
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>stop(new AppError('UNAVAILABLE','附件转换超时')),20000);
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('error',()=>stop(new AppError('UNAVAILABLE','无法读取附件转换结果')));
  child.stdout?.on('data',(chunk:string)=>{
   size+=Buffer.byteLength(chunk);
   if(size>(kind==='pdf'?128*1024:6*1024*1024))stop(new AppError('LIMIT','附件转换结果过大'));
   else output+=chunk;
  });
  child.once('error',()=>{failure??=new AppError('UNAVAILABLE','附件转换程序不可用');});
  child.once('close',code=>{
   clearTimeout(timer);clearTimeout(killTimer);
   signal?.removeEventListener('abort',abort);
   if(failure)reject(failure);
   else if(code!==0&&code!==1)reject(new AppError('UNAVAILABLE','附件转换未完成'));
   else resolve({output,status:code});
  });
  if(signal?.aborted)abort();
 }).catch(error=>{throw error instanceof AppError?error:new AppError('UNAVAILABLE','附件转换程序不可用');});
 const after=await handle.stat();
 cancelled(signal);
 requireThat(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&
  before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'附件读取时发生变化，请重新选择','CONFLICT');
 return parseMedia(response.output,response.status,kind,offset);
}
