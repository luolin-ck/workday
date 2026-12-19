import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {AppError,requireThat,strictUtf8} from '../validation';

// The selected path stays in the main process. This is the reference importer,
// independent of the chat attachment reader and its shorter text limit.
export async function readReferenceFile(file:string){
 requireThat(/\.(md|txt)$/i.test(file),'只支持 Markdown（.md）或纯文本（.txt）文件。');
 try{
  const handle=await fs.open(file,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();
   requireThat(stat.isFile(),'请选择普通文件。');
   requireThat(stat.size<=1024*1024,'资料文件最大 1 MiB，请拆分后再导入。');
   const buffer=Buffer.alloc(stat.size+1);
   let length=0;
   while(length<buffer.length){
    const {bytesRead}=await handle.read(buffer,length,buffer.length-length,null);
    if(!bytesRead)break;
    length+=bytesRead;
   }
   const after=await handle.stat();
   requireThat(length===stat.size&&after.size===stat.size&&after.mtimeMs===stat.mtimeMs&&after.ctimeMs===stat.ctimeMs,
    '读取期间文件已变化，请重新选择。','CONFLICT');
   const content=strictUtf8(buffer.subarray(0,length));
   requireThat(content.length<=1000000,'资料正文最多 100 万字符，请拆分后再导入。');
   return {name:path.basename(file),content};
  }finally{await handle.close();}
 }catch(error){
  if(error instanceof AppError)throw error;
  throw new AppError('FILE','无法读取资料文件，请检查文件是否存在及读取权限。');
 }
}
