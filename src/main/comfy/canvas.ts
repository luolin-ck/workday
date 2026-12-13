import path from 'node:path';
import {MessageChannelMain,WebContentsView,session,type BrowserWindow} from 'electron';
import {AppError,requireThat} from '../validation';
import {allowedCanvasURL,COMFY_URL,comfyBounds} from './canvas-policy';
import type {ComfyCanvas} from './runtime';
import type {ComfyFlows} from './flows';
import type {ComfyViewport} from '../../shared/comfy';

export class WorkflowCanvas implements ComfyCanvas {
 private view?:WebContentsView;
 private pending?:Promise<void>;
 private closed=false;
 constructor(private owner:BrowserWindow){}
 async open(){
  requireThat(!this.closed,'画布已关闭');
  if(this.pending)return this.pending;
  if(this.view&&!this.view.webContents.isDestroyed())return;
  const isolated=session.fromPartition('persist:workday-comfy');
  isolated.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
  isolated.setPermissionCheckHandler(()=>false);
  isolated.webRequest.onBeforeRequest((details,reply)=>{
   const inline=/^(data:|blob:http:\/\/127\.0\.0\.1:8188\/)/.test(details.url)&&details.resourceType!=='mainFrame';
   reply({cancel:!inline&&!allowedCanvasURL(details.url)});
  });
  const view=this.view=new WebContentsView({webPreferences:{
   preload:path.join(__dirname,'canvas-import.js'),
   session:isolated,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,webviewTag:false
  }});
  view.setVisible(false);
  this.owner.contentView.addChildView(view);
  const wc=view.webContents;
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-navigate',event=>event.preventDefault());
  wc.on('will-redirect',(event,url)=>{if(!allowedCanvasURL(url))event.preventDefault();});
  wc.on('render-process-gone',()=>this.clear());
  this.pending=wc.loadURL(COMFY_URL+'/').catch(()=>{
   this.clear();
   throw new AppError('COMFY','画布加载失败，请检查本机 ComfyUI 服务后重试');
  }).finally(()=>{this.pending=undefined;});
  return this.pending;
 }
 async importGraph(graph:ReturnType<ComfyFlows['get']>['graph']){
  const wc=this.view?.webContents;
  requireThat(wc&&!wc.isDestroyed()&&allowedCanvasURL(wc.getURL()),'请先打开本地画布');
  const {port1,port2}=new MessageChannelMain();
  const answer=await new Promise<unknown>((resolve,reject)=>{
   const timer=setTimeout(()=>finish('loading'),30000);
   function disconnect(){finish('failed');}
   function finish(value:unknown){
    clearTimeout(timer);
    // Electron can emit close synchronously. Our own close is not a disconnect.
    port1.off('close',disconnect);
    resolve(value);
    port1.close();
   }
   port1.once('message',event=>finish(event.data));
   port1.once('close',disconnect);
   port1.start();
   try{wc.postMessage('workday:comfy-load',JSON.stringify(graph),[port2]);}
   catch{
    clearTimeout(timer);
    port1.off('close',disconnect);
    reject(new AppError('COMFY','画布不可用，请重新打开'));
    port1.close();port2.close();
   }
  });
  if(answer==='ok')return;
  if(answer&&typeof answer==='object'&&'missing' in answer&&typeof answer.missing==='number'){
   const missing=Object.values(graph)[answer.missing]?.class_type;
   if(missing)throw new AppError('COMFY','本机 ComfyUI 缺少节点「'+missing.slice(0,100)+'」，请检查节点配置');
  }
  if(answer==='auto')throw new AppError('COMFY','请先回到画布关闭自动运行，再打开工作流');
  if(answer==='dialog')throw new AppError('COMFY','请先回到画布处理已打开的弹窗，再打开工作流');
  if(answer==='loading')throw new AppError('COMFY','画布加载超时，请在画布中检查当前内容后再试');
  if(answer==='unsupported')throw new AppError('COMFY','当前 ComfyUI 前端不支持安全打开工作流，请检查版本');
  throw new AppError('COMFY','无法打开工作流，请检查画布、节点和本机 ComfyUI 版本');
 }
 viewport(rect:ComfyViewport|null){
  const view=this.view;
  if(!view||view.webContents.isDestroyed()||this.owner.isDestroyed())return;
  const [w,h]=this.owner.getContentSize();
  const bounds=rect&&comfyBounds(rect,this.owner.webContents.getZoomFactor(),w,h);
  if(bounds)view.setBounds(bounds);
  view.setVisible(!!bounds);
 }
 async exportGraph(){
  const wc=this.view?.webContents;
  requireThat(wc&&!wc.isDestroyed()&&allowedCanvasURL(wc.getURL()),'请先打开本地画布');
  // Fixed read-only export. No interpolated user input.
  const data=await wc.executeJavaScript(`(async()=>{
   const app=window.comfyAPI?.app?.app??window.app;
   if(!app?.graphToPrompt)return null;
   const prompt=await app.graphToPrompt();
   const json=JSON.stringify(prompt?.output);
   return json?.length<=2097152?json:null;
  })()`).catch(()=>null);
  requireThat(typeof data==='string','无法读取画布，请等待加载完成，或使用「导入 API」');
  return JSON.parse(data);
 }
 private clear(){
  const view=this.view;this.view=undefined;
  if(!view)return;
  if(!this.owner.isDestroyed())this.owner.contentView.removeChildView(view);
  if(!view.webContents.isDestroyed())view.webContents.close();
 }
 dispose(){this.closed=true;this.clear();}
}
