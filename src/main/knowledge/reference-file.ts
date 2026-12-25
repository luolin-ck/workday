import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {AppError,requireThat} from '../validation';

function decode(decoder:TextDecoder,bytes?:Uint8Array){
 let text:string;
 try{text=decoder.decode(bytes,{stream:bytes!==undefined});}
 catch{throw new AppError('INVALID','文件不是有效 UTF-8');}
 requireThat(!/[\x00-\x08\x0e-\x1f]/.test(text),'文件包含二进制内容');
 return text;
}

// Both import entry points keep the selected path in the main process.
export async function readReferenceFile(file:string){
 requireThat(/\.(md|txt)$/i.test(file),'只支持 Markdown（.md）或纯文本（.txt）文件。');
 try{
  const handle=await fs.open(file,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();
   requireThat(stat.isFile()&&Number.isSafeInteger(stat.size),'请选择普通文件。');
   // One decoder carries incomplete UTF-8 sequences between reads. The stored
   // record remains a single string, without an extra file-sized byte buffer.
   const decoder=new TextDecoder('utf-8',{fatal:true});
   const buffer=Buffer.alloc(64*1024);
   let length=0,content='';
   while(length<stat.size){
    const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,stat.size-length),length);
    if(!bytesRead)break;
    content+=decode(decoder,buffer.subarray(0,bytesRead));
    length+=bytesRead;
   }
   const after=await handle.stat();
   requireThat(length===stat.size&&after.size===stat.size&&after.mtimeMs===stat.mtimeMs&&after.ctimeMs===stat.ctimeMs,
    '读取期间文件已变化，请重新选择。','CONFLICT');
   content+=decode(decoder);
   requireThat(/\S/.test(content),'资料正文为空，请选择有内容的文件。');
   return {name:path.basename(file),content};
  }finally{await handle.close();}
 }catch(error){
  if(error instanceof AppError)throw error;
  throw new AppError('FILE','无法读取资料文件，请检查文件是否存在及读取权限。');
 }
}
