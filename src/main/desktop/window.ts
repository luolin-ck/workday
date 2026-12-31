import {spawn} from 'node:child_process';
import path from 'node:path';
import {z} from 'zod';
import {AppError, requireThat} from '../validation';
import type {SelectedWindow} from './host';

const identity = z.object({
  pid:z.number().int().positive(),windowId:z.number().int().positive(),instance:z.string().min(1),
  bundleId:z.string().min(1).max(512),app:z.string().max(512),title:z.string().max(4096)
}).strict();
const offset=z.number().int().min(0).max(1600);
const lines=z.array(z.object({text:z.string().min(1).max(1024),x:offset,y:offset,
  width:offset.min(1),height:offset.min(1)}).strict()).max(400);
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
  type Reply={target?:unknown;valid?:boolean;image?:unknown;error?:string;interrupted?:boolean;field?:string;status?:string;marked?:boolean;lines?:unknown};
  let pending:((value:Reply|null)=>void)|undefined;
  let interrupted:(()=>void)|undefined;
  function close() {
    if(closed)return;
    closed=true;
    interrupted=undefined;
    line='';
    signal.removeEventListener('abort',close);
    pending?.(null);
    child.stdin.end();
    if(child.exitCode===null)child.kill();
  }
  signal.addEventListener('abort',close,{once:true});
  function lost(){
    const onStop=interrupted;
    close();
    onStop?.();
  }
  child.once('error',lost);
  child.once('close',lost);
  child.stdin.on('error',lost);
  child.stdout.on('error',lost);
  child.stdout.setEncoding('utf8').on('data',(chunk:string)=>{
    if(closed)return;
    line+=chunk;
    if(line.length>12*1024*1024)return lost();
    while(!closed&&line.includes('\n')){
      const end=line.indexOf('\n');
      try {
        const result:Reply=JSON.parse(line.slice(0,end));
        line=line.slice(end+1);
        if(result.interrupted||!pending)return lost();
        pending(result);
      } catch { return lost(); }
    }
  });
  function request(command?:string) {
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
      async watch(onStop,current){
        current.throwIfAborted();
        if(onStop)interrupted=onStop;
        const reply=await request(onStop?'arm':'pause');
        requireThat(reply.valid===true,'窗口操作已中止。','PERMISSION');
        interrupted=onStop;
      },
      async mark(rect,current){
        current.throwIfAborted();
        return (await request(JSON.stringify({op:'mark',rect}))).marked===true;
      },
      async readText(image,current){
        current.throwIfAborted();
        const reply=await request(JSON.stringify({op:'readText',image}));
        return lines.parse(reply.lines);
      },
      async searchField(current){
        current.throwIfAborted();
        const {field}=await request('search-field');
        return typeof field==='string'&&field.length<=100?field:undefined;
      },
      async insertSearch(id,text,current){
        current.throwIfAborted();
        const {status}=await request(JSON.stringify({op:'search',id,text}));
        return status==='refused'||status==='verified'?status:'unknown';
      },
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
