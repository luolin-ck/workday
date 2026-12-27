import {spawn} from 'node:child_process';
import path from 'node:path';
import {z} from 'zod';
import {AppError, requireThat} from '../validation';
import type {SelectedWindow} from './host';

const identity = z.object({
  pid:z.number().int().positive(),windowId:z.number().int().positive(),instance:z.string().min(1),
  bundleId:z.string().min(1).max(512),app:z.string().max(512),title:z.string().max(4096)
}).strict();
const errors:Record<string,string>={
  cancel:'已取消选择窗口。',picker:'无法打开 macOS 窗口选择器。',version:'引用应用窗口需要 macOS 15.2 或更高版本。',
  capture:'无法获取该窗口画面，请检查窗口状态或屏幕录制权限。',target:'请选择当前桌面上的普通应用窗口。'
};
// Keep the user's SCContentFilter in the native child for this session only.
export async function pickWindow(signal:AbortSignal):Promise<SelectedWindow> {
  signal.throwIfAborted();
  const file=path.resolve(__dirname,'../../../native/desktop-window');
  const child=spawn(file,[],{stdio:['pipe','pipe','ignore']});
  let closed=false, line='';
  type Reply={target?:unknown;valid?:boolean;image?:unknown;error?:string};
  let pending:((value:Reply|null)=>void)|undefined;
  function close() {
    if(closed)return;
    closed=true;
    signal.removeEventListener('abort',close);
    pending?.(null);
    child.stdin.end();
    if(child.exitCode===null)child.kill();
  }
  signal.addEventListener('abort',close,{once:true});
  child.once('error',close);
  child.once('close',close);
  child.stdin.on('error',close);
  child.stdout.on('error',close);
  child.stdout.setEncoding('utf8').on('data',(chunk:string)=>{
    if(closed)return;
    line+=chunk;
    if(line.length>12*1024*1024 || !pending)return close();
    if(!line.endsWith('\n'))return;
    try {
      const result=JSON.parse(line);
      line='';
      pending(result);
    } catch { close(); }
  });
  function request(command?:'capture'|'validate') {
    requireThat(!closed && !pending,'窗口会话已结束。','PERMISSION');
    return new Promise<Reply>((resolve,reject)=>{
      const timeout=setTimeout(close,command?10_000:90_000);
      pending=value=>{
        clearTimeout(timeout);
        pending=undefined;
        if (!value || value.error) reject(new AppError('PERMISSION',errors[value?.error??'']??'窗口会话已结束。'));
        else resolve(value);
      };
      if(command)child.stdin.write(command+'\n');
    });
  }
  try {
    const target=identity.safeParse((await request()).target);
    requireThat(target.success && target.data.pid!==process.pid,'请选择其他应用的窗口。','PERMISSION');
    return {
      target:target.data,close,
      async validate(current){current.throwIfAborted();return (await request('validate')).valid===true;},
      async capture(current){
        current.throwIfAborted();
        const {image}=await request('capture');
        requireThat(typeof image==='string' && image.startsWith('data:image/png;base64,'),'窗口画面不可用。');
        return image;
      }
    };
  } catch(error){close();throw error;}
}
