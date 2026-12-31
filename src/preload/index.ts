import {contextBridge,ipcRenderer,webUtils} from 'electron';
import type {WorkDayBridge} from '../shared/api';
// Page zoom resizes the viewport even when the native window hasn't moved.
if(typeof process!=='undefined'&&process.platform==='darwin'){
 let ratio=0;
 const syncTitlebar=()=>{
  if(ratio===window.devicePixelRatio)return;
  ratio=window.devicePixelRatio;
  ipcRenderer.send('workday:titlebar-scale');
 };
 window.addEventListener('DOMContentLoaded',syncTitlebar,{once:true});
 window.addEventListener('resize',syncTitlebar);
}

// Capture native File objects in the isolated world. The page never receives a
// clipboard reader or a path-based file import capability.
let paste:{files:File[];expires:number;target:HTMLTextAreaElement}|undefined;
const denied=()=>({ok:false as const,error:{code:'PASTE',message:'请在消息输入框中重新粘贴附件。'}});
window.addEventListener('paste',(event:ClipboardEvent)=>{
 paste=undefined;
 const target=event.target;
 if(!event.isTrusted||!(target instanceof HTMLTextAreaElement)||target!==document.activeElement||!target.matches('[data-composer-paste]')||target.disabled||target.readOnly)return;
 const files=Array.from(event.clipboardData?.files??[]);
 if(files.length)paste={files,expires:Date.now()+1000,target};
},true);
const bridge:WorkDayBridge={
 meetings:{
  command:command=>ipcRenderer.invoke('workday:meeting-command',command),
  onActivity(listener){
   const callback=(_event:unknown,revision:number,active:import('../shared/meeting-records').MeetingActive)=>listener(revision,active);
   ipcRenderer.on('workday:meeting-activity',callback);
   return ()=>ipcRenderer.removeListener('workday:meeting-activity',callback);
  },
  subscribe(listener){
   const callback=(_event:unknown,state:import('../shared/meeting-records').MeetingState)=>listener(state);
   ipcRenderer.on('workday:meeting-state',callback);
   return ()=>ipcRenderer.removeListener('workday:meeting-state',callback);
  },
  onOpen(listener){
   const callback=(_event:unknown,meeting:import('../shared/types').Meeting)=>listener(meeting);
   ipcRenderer.on('workday:meeting-open',callback);
   ipcRenderer.send('workday:meeting-ready');
   return ()=>ipcRenderer.removeListener('workday:meeting-open',callback);
  }
 },
 desktop:typeof process!=='undefined'&&process.platform==='darwin'?{
  setOwner:owner=>ipcRenderer.invoke('workday:desktop','owner',owner),
  reference:owner=>ipcRenderer.invoke('workday:desktop','reference',owner),
  respond:(id,allow,crop,mode)=>ipcRenderer.invoke('workday:desktop','respond',id,allow,crop,mode),
  subscribe(listener){
   const handler=(_event:unknown,state:import('../shared/desktop').DesktopState|null)=>listener(state);
   ipcRenderer.on('workday:desktop-state',handler);
   return ()=>ipcRenderer.removeListener('workday:desktop-state',handler);
  }
 }:undefined,
 shortcuts:{
  get:()=>ipcRenderer.invoke('workday:shortcuts','get'),
  save:bindings=>ipcRenderer.invoke('workday:shortcuts','save',bindings),
  recording:active=>ipcRenderer.invoke('workday:shortcuts','recording',active)
 },
 updates:{
  state:()=>ipcRenderer.invoke('workday:update','state'),
  checkOnEntry:()=>ipcRenderer.invoke('workday:update','check-on-entry'),
  check:()=>ipcRenderer.invoke('workday:update','check'),
  install:()=>ipcRenderer.invoke('workday:update','install'),
  subscribe(listener){
   const handler=(_event:unknown,state:import('../shared/updates').UpdateState)=>listener(state);
   const check=()=>window.dispatchEvent(new Event('workday:check-updates'));
   ipcRenderer.on('workday:update-state',handler);
   ipcRenderer.on('workday:check-updates',check);
   ipcRenderer.send('workday:update-ready');
   return ()=>{
    ipcRenderer.removeListener('workday:update-state',handler);
    ipcRenderer.removeListener('workday:check-updates',check);
   };
  }
 },
 draft:command=>ipcRenderer.invoke('workday:composer-draft',command),
 screenshotShortcut:()=>ipcRenderer.invoke('workday:shot:shortcut'),
 screenshot:request=>ipcRenderer.invoke('workday:shot:start',request),
 browser:(scope,command)=>ipcRenderer.invoke('workday:browser',scope,command),
 onBrowser(listener){const callback=(_event:unknown,state:import('../shared/browser').BrowserState)=>listener(state);ipcRenderer.on('workday:browser-state',callback);return ()=>ipcRenderer.removeListener('workday:browser-state',callback);},
 notify:input=>ipcRenderer.invoke('workday:feedback',input),
 onNavigateToday(listener){const callback=()=>listener();ipcRenderer.on('workday:navigate-today',callback);ipcRenderer.send('workday:navigation-ready');return ()=>ipcRenderer.removeListener('workday:navigate-today',callback);},
 onNewMeeting(listener){const callback=(_event:unknown,date:string)=>listener(date);ipcRenderer.on('workday:new-meeting',callback);return ()=>ipcRenderer.removeListener('workday:new-meeting',callback);},
 async pasteAttachments(owner){
  const current=paste;paste=undefined;
  if(!current||current.expires<Date.now()||current.target!==document.activeElement)return denied();
  // Keep this tiny preload dependency-free: sandboxed Electron cannot require
  // application modules. Mirror the validated main-process input limits here.
  if(current.files.length>6)return {ok:false,error:{code:'LIMIT',message:'每条消息最多 6 个附件，请先移除部分附件。'}};
  try{
   // Only the isolated preload can resolve an OS File from the trusted paste.
   // The renderer cannot submit a path or obtain the original location.
   const entries=current.files.map(file=>({file,localPath:webUtils.getPathForFile(file)}));
   const inline=entries.filter(entry=>!entry.localPath);
   if(inline.some(({file})=>file.size>10*1024*1024))return {ok:false,error:{code:'LIMIT',message:'剪贴板数据超过 10 MiB，请保存为文件后添加。'}};
   if(inline.reduce((n,{file})=>n+file.size,0)>24*1024*1024)return {ok:false,error:{code:'LIMIT',message:'一次粘贴的剪贴板数据最多 24 MiB，请保存为文件后添加。'}};
   const files=[];
   for(const {file,localPath} of entries){
    if(localPath){files.push({name:file.name,localPath,size:file.size,lastModified:file.lastModified});continue;}
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(bytes.length!==file.size)return denied();
    files.push({name:file.name||'粘贴图片.png',bytes});
   }
   return await ipcRenderer.invoke('workday:paste',owner,files);
  }catch{return {ok:false,error:{code:'FILE',message:'无法读取粘贴的附件，请重新复制后重试。'}};}
 },
 call:(operation,payload)=>ipcRenderer.invoke('workday:call',operation,payload),
 subscribe(listener){const callback=(_event:unknown,payload:any)=>listener(payload);ipcRenderer.on('workday:event',callback);return ()=>ipcRenderer.removeListener('workday:event',callback);}
};
contextBridge.exposeInMainWorld('workday',bridge);
