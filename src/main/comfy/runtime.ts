import {spawn,type ChildProcess} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {ContextSelection} from '../../shared/types';
import type {HarnessRef} from '../../shared/cowork';
import type {ComfyNetwork,ComfyViewport} from '../../shared/comfy';
import {AppError,requireThat} from '../validation';
import {ComfyFlows} from './flows';
import {readComfyImage,readComfyResponse,runComfy} from './runner';
import {COMFY_URL} from './canvas-policy';
import {installComfy,linkedRuntime} from './install';

export interface ComfyCloud {
 readonly active:boolean;
 open(network:Exclude<ComfyNetwork,{mode:'local'}>):Promise<void>;
 dispose():void;
}
export interface ComfyCanvas {
 open():Promise<void>;
 viewport(bounds:ComfyViewport|null):void;
 exportGraph():Promise<unknown>;
 importGraph(graph:ReturnType<ComfyFlows['get']>['graph']):Promise<void>;
}
export function checkComfyContext(c:ContextSelection){
 requireThat(!c.date&&!c.calendarTasks&&!c.taskIds.length&&!c.knowledgeRefs.length&&!c.skillRef&&!c.mcpRefs.length&&
  !c.pluginRefs?.length&&!c.attachmentRefs?.length&&!c.conversationRefs?.length,
  'ComfyUI 仅支持本次提示词，请移除附件和其他上下文','PERMISSION');
}

async function available(signal:AbortSignal,warming=false){
 try{
  // Node exposes ECONNREFUSED separately from a timeout. Only a refused
  // connection permits starting a new local server on this port.
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(1200)]);
  const response=await fetch(COMFY_URL+'/system_stats',{redirect:'error',signal:deadline});
  const body=await readComfyResponse(response,deadline,'/system_stats');
  signal.throwIfAborted();
  const stats=JSON.parse(body.toString('utf8')) as {system?:{comfyui_version?:unknown};devices?:unknown};
  requireThat(typeof stats?.system?.comfyui_version==='string'&&Array.isArray(stats.devices),'本机 8188 端口被其他服务占用');
  return true;
 }catch(error){
  signal.throwIfAborted();
  if(warming&&error instanceof Error&&error.name==='TimeoutError')return false;
  if(error instanceof AppError)throw error;
  if((error as {cause?:{code?:string}})?.cause?.code==='ECONNREFUSED')return false;
  throw new AppError('COMFY','无法确认本机 8188 端口的 ComfyUI 服务，请检查后重试');
 }
}

type Startup={controller:AbortController;ready:Promise<void>;waiters:number};
const png=Buffer.from('89504e470d0a1a0a','hex');

// The local runtime link is created explicitly during installation. It is never
// accepted from a workflow, renderer command, project directory or data backup.
export class ComfyRuntime {
 readonly flows:ComfyFlows;
 canvas?:ComfyCanvas;
 cloud?:ComfyCloud;
 private child?:ChildProcess;
 private installing?:Promise<void>;
 private showStarter=false;
 private connecting?:Startup;
 private importing=false;
 private readonly shutdown=new AbortController();
 constructor(private directory:string){this.flows=new ComfyFlows(directory);}

 // The pinned PyTorch wheels require macOS 14 (Darwin 23) on Apple silicon.
 get canInstall(){return process.platform==='darwin'&&process.arch==='arm64'&&parseInt(os.release(),10)>=23;}

 async install(){
  requireThat(this.canInstall,'安装需要 Apple 芯片和 macOS 14 或更高版本，请连接本机 ComfyUI 服务','COMFY');
  const signal=this.shutdown.signal;
  signal.throwIfAborted();
  if(await available(signal))return;
  return this.installing??=installComfy(this.directory,signal).then(created=>{
   if(created)this.showStarter=true;
  }).finally(()=>{this.installing=undefined;});
 }

 // The canvas, a scheduled run and a conversation can all share a cold start.
 // Releasing one caller must not cancel the other callers' startup.
 async connect(signal=this.shutdown.signal){
  requireThat(!this.shutdown.signal.aborted,'ComfyUI 已关闭');
  signal.throwIfAborted();
  if(!this.connecting){
   const controller=new AbortController();
   this.connecting={controller,ready:this.start(controller.signal),waiters:0};
  }
  const startup=this.connecting;
  startup.waiters++;
  let stop!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{
   stop=()=>reject(signal.reason);
   signal.addEventListener('abort',stop,{once:true});
  });
  try{
   await Promise.race([startup.ready,cancelled]);
   signal.throwIfAborted();
   this.shutdown.signal.throwIfAborted();
  }finally{
   signal.removeEventListener('abort',stop);
   if(--startup.waiters===0){
    this.connecting=undefined;
    if(signal.aborted)startup.controller.abort();
   }
  }
 }

 private async start(signal:AbortSignal){
  if(this.installing)await this.installing;
  if(await available(signal))return;
  signal.throwIfAborted();
  const root=await linkedRuntime(this.directory);
  requireThat(root,'请先在「工作流 → 画布」安装或连接本机 ComfyUI','COMFY_SETUP');
  const cwd=path.join(root,'ComfyUI'),python=path.join(root,'.venv/bin/python'),cache=path.join(root,'cache');
  await Promise.all([fs.access(python),fs.access(path.join(cwd,'main.py'))]).catch(()=>{throw new AppError('COMFY','本机 ComfyUI 安装不完整，请检查运行目录');});
  signal.throwIfAborted();
  const launched=!this.child;
  if(!this.child){
   const child=spawn(python,['main.py','--listen','127.0.0.1','--port','8188','--disable-auto-launch','--disable-all-custom-nodes','--offline','--disable-product-tips','--disable-metadata'],{
    cwd,stdio:'ignore',env:{HOME:process.env.HOME,LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:process.env.TMPDIR,
     HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',XDG_CACHE_HOME:cache,HF_HOME:path.join(cache,'huggingface'),TORCH_HOME:path.join(cache,'torch'),PYTHONNOUSERSITE:'1',PYTORCH_ENABLE_MPS_FALLBACK:'1'}
   });
   this.child=child;
   const ended=()=>{if(this.child===child)this.child=undefined;};
   child.once('error',ended);child.once('exit',ended);
  }
  const child=this.child;
  const deadline=AbortSignal.timeout(140000);
  const waiting=AbortSignal.any([signal,deadline]);
  try{
   while(this.child===child){
    await delay(500,undefined,{signal:waiting});
    if(this.child!==child)break;
    const ready=await available(waiting,true);
    if(ready&&this.child===child)return;
   }
   throw new AppError('COMFY','ComfyUI 启动失败，请检查本机安装和 8188 端口');
  }catch(error){
   if(launched&&this.child===child)this.stopChild();
   if(deadline.aborted)throw new AppError('COMFY','启动 ComfyUI 超时，请检查本机安装后重试');
   throw error;
  }
 }

 async load(ref?:HarnessRef){
  const canvas=this.canvas;
  requireThat(canvas,'请在 WorkDay 桌面版中打开画布');
  requireThat(!this.importing,'正在打开另一个工作流，请稍候');
  this.importing=true;
  try{
   // Check before starting a server, then recheck the pinned bytes after a cold start.
   if(ref)this.flows.get(ref);
   await this.connect();
   // The upstream default needs three model files. Open a temporary starter on a fresh install only.
   if(!ref&&this.showStarter)ref=this.flows.list().find(flow=>flow.builtin)?.ref;
   this.showStarter=false;
   await canvas.open();
   requireThat(this.canvas===canvas&&!this.shutdown.signal.aborted,'画布已关闭');
   if(ref)await canvas.importGraph(this.flows.get(ref).graph);
  }finally{this.importing=false;}
 }

 async execute(workflow:ReturnType<ComfyFlows['get']>,prompt:string,user:AbortSignal){
  const signal=AbortSignal.any([user,this.shutdown.signal]);
  await this.connect(signal);
  signal.throwIfAborted();
  const result=await runComfy(COMFY_URL,workflow,prompt,signal);
  const images:Buffer[]=[];
  // Preview files can expire before /view. Keep each remaining PNG in order,
  // and never repeat an already accepted generation to recover a missing file.
  for(const image of result.images){
   try{
    const data=await readComfyImage(COMFY_URL,image,signal);
    if(data.subarray(0,png.length).equals(png))images.push(data);
   }catch(error){
    signal.throwIfAborted();
    if(!(error instanceof AppError))throw error;
   }
  }
  signal.throwIfAborted();
  const missing=result.images.length-images.length;
  if(!missing)return {text:result.text,images};
  requireThat(images.length,'工作流已执行，但未能读取图片。请在本机 ComfyUI 查看结果，并确认 SaveImage 输出 PNG','IMAGE');
  const warning=missing+' 张图片未能读取，请在本机 ComfyUI 查看结果。';
  return {text:result.text+'\n'+warning,images};
 }

 private stopChild(){
  const child=this.child;
  this.child=undefined;
  if(child){child.kill('SIGTERM');child.unref();}
 }
 async dispose(){
  this.shutdown.abort();
  this.cloud?.dispose();
  this.connecting?.controller.abort();
  this.stopChild();
  await this.installing?.catch(()=>{});
 }
}
