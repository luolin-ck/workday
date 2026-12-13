import {randomUUID} from 'node:crypto';
import {BrowserWindow,session} from 'electron';
import type {ComfyNetwork} from '../../shared/comfy';
import {AppError,requireThat} from '../validation';
import {allowedCloudRequest,cloudProxy,CLOUD_URL} from './canvas-policy';
import type {ComfyCloud} from './runtime';

type Online=Exclude<ComfyNetwork,{mode:'local'}>;

// No canvas bridge, local cookies, models, credentials or workflows in this window.
// Each visit gets a fresh in-memory session, including after a change of proxy.
export class ComfyCloudWindow implements ComfyCloud {
 private window?:BrowserWindow;
 private pending?:Promise<void>;
 private closed=false;
 get active(){return !!this.pending||!!this.window;}
 async open(network:Online){
  requireThat(!this.closed,'ComfyUI 已关闭','COMFY');
  if(this.pending)return this.pending;
  if(this.window&&!this.window.isDestroyed()){
   if(this.window.isMinimized())this.window.restore();
   this.window.show();this.window.focus();return;
  }
  this.pending=this.launch(network).finally(()=>{this.pending=undefined;});
  return this.pending;
 }
 private async launch(network:Online){
  const isolated=session.fromPartition('workday-comfy-cloud-'+randomUUID(),{cache:false});
  let active=true;
  const release=()=>{
   if(!active)return;
   active=false;
   void Promise.allSettled([isolated.closeAllConnections(),isolated.clearStorageData()]);
  };
  let win:BrowserWindow|undefined;
  let timer:NodeJS.Timeout|undefined;
  try{
   isolated.setPermissionRequestHandler((_wc,_permission,reply)=>reply(false));
   isolated.setPermissionCheckHandler(()=>false);
   isolated.setDevicePermissionHandler(()=>false);
   isolated.webRequest.onBeforeRequest((details,reply)=>{
    reply({cancel:!active||!allowedCloudRequest(details.url,details.resourceType)});
   });
   await isolated.setProxy(cloudProxy(network));
   if(this.closed){release();return;}
   win=new BrowserWindow({width:1260,height:840,minWidth:660,minHeight:620,show:false,title:'Comfy Cloud',
    webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}});
   this.window=win;
   win.once('closed',()=>{if(this.window===win)this.window=undefined;release();});
   const wc=win.webContents;
   wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
   wc.setWindowOpenHandler(()=>({action:'deny'}));
   wc.on('will-navigate',(event,url)=>{if(!allowedCloudRequest(url,'mainFrame'))event.preventDefault();});
   wc.on('will-redirect',(event,url,_inPlace,main)=>{if(main&&!allowedCloudRequest(url,'mainFrame'))event.preventDefault();});
   wc.on('will-attach-webview',event=>event.preventDefault());
   wc.once('render-process-gone',()=>win?.destroy());
   await Promise.race([win.loadURL(CLOUD_URL),new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Timeout')),30000);
   })]);
   if(!win.isDestroyed())win.show();
  }catch{
   const cancelled=win?.isDestroyed()||this.closed;
   if(win&&!win.isDestroyed())win.destroy();
   release();
   if(!cancelled)throw new AppError('COMFY',network.mode==='proxy'
    ?'未能打开 Comfy Cloud，请检查本机 HTTP 代理端口和网络连接。'
    :'未能打开 Comfy Cloud，请检查系统网络或稍后重试。');
  }finally{clearTimeout(timer);}
 }
 dispose(){
  this.closed=true;
  if(this.window&&!this.window.isDestroyed())this.window.destroy();
 }
}
