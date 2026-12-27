import fs from 'node:fs/promises';
import {defaultShortcuts,shortcutError,type ShortcutBindings,type ShortcutState} from '../../shared/shortcuts';
import {atomicWrite} from '../storage/store';

type NativeShortcuts=Pick<Electron.GlobalShortcut,'register'|'unregister'>;

export function registerRegionShortcut(
 shortcuts:NativeShortcuts,trigger:()=>void,platform:NodeJS.Platform,isolatedDir:string|undefined,
 accelerator:string=defaultShortcuts.region
){
 let registered=false,disposed=false,recording=false;
 function ensure():ShortcutState['regionStatus']{
  // Isolated Electron sessions must never steal the installed app's shortcut.
  if(disposed||recording||isolatedDir||platform!=='darwin')return 'local';
  if(!registered){
   try{registered=shortcuts.register(accelerator,()=>{if(registered)trigger();});}
   catch{return 'unavailable';}
  }
  return registered?'global':'unavailable';
 }
 function release(){
  if(!registered)return;
  registered=false;
  shortcuts.unregister(accelerator);
 }
 return {
  initialStatus:ensure(),
  ensure,
  recording(active:boolean){
   if(disposed||active===recording)return;
   recording=active;
   if(active)release();
   else ensure();
  },
  dispose(){
   disposed=true;
   release();
  }
 };
}

export async function openShortcuts(
 file:string,shortcuts:NativeShortcuts,trigger:()=>void,platform:NodeJS.Platform,isolatedDir:string|undefined
){
 let bindings=defaultShortcuts;
 let readError:string|undefined;
 try{
  const saved=JSON.parse(await fs.readFile(file,'utf8'));
  // Older local files also bound scrolling separately. Drop only that key on read.
  if(saved && typeof saved==='object')delete saved.scroll;
  if(shortcutError(saved))readError='快捷键配置无效，已使用默认快捷键。';
  else bindings=saved;
 }catch(error){
  if((error as NodeJS.ErrnoException).code!=='ENOENT')readError='无法读取快捷键配置，已使用默认快捷键。';
 }
 const bind=(key:string)=>registerRegionShortcut(shortcuts,()=>{
  if(bindings.region===key)trigger();
 },platform,isolatedDir,key);
 let current=bind(bindings.region);
 let pending:ReturnType<typeof bind>|undefined;
 let saving=false;
 function get(error=readError):ShortcutState{
  return {bindings,regionStatus:current.ensure(),...(error?{error}:{})};
 }
 async function save(next:ShortcutBindings):Promise<ShortcutState>{
  const error=shortcutError(next);
  if(error)return get(error);
  if(saving)return get('正在保存快捷键，请稍后重试。');
  saving=true;
  try{
   // Keep the old key until both global registration and the disk write succeed.
   if(next.region!==bindings.region){
    pending=bind(next.region);
    if(pending.initialStatus==='unavailable')return get('截图快捷键已被占用或无法注册，请换一个组合。');
   }
   await atomicWrite(file,JSON.stringify(next));
   if(pending){
    current.dispose();
    current=pending;
    pending=undefined;
   }
   bindings=next;
   readError=undefined;
   return get();
  }catch{
   return get('快捷键保存失败，请检查磁盘空间和访问权限。');
  }finally{
   pending?.dispose();
   pending=undefined;
   saving=false;
  }
 }
 return {
  get,save,
  recording(active:boolean){current.recording(active);},
  dispose(){current.dispose();pending?.dispose();}
 };
}
