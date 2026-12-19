import {randomUUID} from 'node:crypto';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {McpServer} from '../../shared/types';
import {hasPrivateMcpLink} from '../../shared/mcp-address';
import {n8nEndpoint,type N8nScope,type N8nTarget,type N8nBinding,type N8nRef,type N8nReceipt} from '../../shared/n8n';
import {AppError,requireThat} from '../validation';
import {published,readStatus,searchFlows,startFlow} from './n8n-protocol';

interface Bound {
 target:N8nTarget;pin:N8nBinding;
 review?:{ticket:string;input:string;expires:number};
 receipt?:N8nReceipt;uncertain?:boolean;
}
type Guard={secret:(id:string)=>string;scope:(s:N8nScope)=>void;server:(id:string)=>McpServer;local:(id:string)=>boolean;connect:(s:McpServer)=>Promise<Client>};
const stale='绑定已过期或被替换，请重新查看';
const busy='正在处理该对话的 n8n 请求，请勿重复操作';

// Session-only bindings. No model, grant, scheduler, backup or conversation
// history receives a capability, input, tool output or approval.
export class N8nWorkflows {
 private bindings=new Map<string,Bound>();
 private active=new Set<string>();
 constructor(private guard:Guard){}
 private target(t:N8nTarget){
  this.guard.scope(t);
  const server=this.guard.server(t.serverId);
  requireThat(n8nEndpoint(server)&&!server.ownerPluginId&&!server.configurationReason,'仅支持独立的 n8n 实例级 MCP 连接','PERMISSION');
  requireThat(server.enabled&&server.version===t.serverVersion,'连接已暂停或配置已变化，请重新选择','CONFLICT');
  requireThat(server.credentialConfigured&&this.guard.local(server.id),'请先在 MCP 设置中配置本机凭据','CREDENTIAL');
  return server;
 }
 private async remote<T>(t:N8nTarget,task:(client:Client,check:(payload?:unknown)=>void)=>Promise<T>){
  requireThat(!this.active.has(t.conversationId),busy,'CONFLICT');
  this.active.add(t.conversationId);
  try{
   const server=this.target(t);
   const secret=this.guard.secret(server.id);
   requireThat(secret.trim(),'实例缺少本机凭据','CREDENTIAL');
   const check=(payload?:unknown)=>{
    this.target(t);
    if(payload)requireThat(!JSON.stringify(payload).includes(secret)&&!hasPrivateMcpLink(JSON.stringify(payload)),'实例回执疑似含凭据，已拦截','PERMISSION');
   };
   const client=await this.guard.connect(server);
   return await task(client,check);
  }catch(error){
   if(error instanceof AppError)throw error;
   throw new AppError('REMOTE','无法核验 n8n 响应，请检查连接、认证和协议。未自动重试。');
  }finally{this.active.delete(t.conversationId)}
 }
 search(t:N8nTarget&{query:string}){
  return this.remote(t,async(client,check)=>{
   const list=await searchFlows(client,t.query,check);
   check(list);return list;
  });
 }
 bind(t:N8nTarget&{workflowId:string;previous:string|null}){
  const {workflowId,previous,...target}=t;
  const prior=this.bindings.get(t.conversationId);
  if(prior)this.canStart(prior);
  requireThat((this.bindings.get(t.conversationId)?.pin.id??null)===previous,stale,'CONFLICT');
  requireThat(previous||this.bindings.size<64,'临时绑定达到上限，请先解除其他绑定');
  return this.remote(target,async(client,check)=>{
   const endpoint=new URL(this.target(target).url).href;
   const pin={id:randomUUID(),serverId:target.serverId,serverVersion:target.serverVersion,endpoint,...await published(client,workflowId,check)};
   check(pin);
   requireThat((this.bindings.get(t.conversationId)?.pin.id??null)===previous,stale,'CONFLICT');
   this.bindings.set(t.conversationId,{target,pin});
   return pin;
  });
 }
 current(s:N8nScope){
  this.guard.scope(s);
  const b=this.bindings.get(s.conversationId);
  if(!b||b.target.projectId!==s.projectId){
   if(b)this.bindings.delete(s.conversationId);
   return null;
  }
  return {pin:b.pin,receipt:b.receipt,uncertain:b.uncertain};
 }
 private canStart(b:Bound){
  requireThat(!b.uncertain,'上次启动结果未知，请在 n8n 查证后解除绑定','CONFLICT');
  requireThat(!b.receipt||!['started','new','running','waiting'].includes(b.receipt.status),'上次执行尚未结束，请先查询状态','CONFLICT');
 }
 private bound(r:N8nRef){
  this.guard.scope(r);
  const b=this.bindings.get(r.conversationId);
  requireThat(b&&b.pin.id===r.bindingId&&b.target.projectId===r.projectId,stale,'CONFLICT');
  return b;
 }
 release(r:N8nRef){
  this.bound(r);
  requireThat(!this.active.has(r.conversationId),busy,'CONFLICT');
  this.bindings.delete(r.conversationId);return true;
 }
 preview(r:N8nRef&{input:string}){
  const b=this.bound(r);this.target(b.target);this.canStart(b);
  requireThat(!this.active.has(r.conversationId),busy,'CONFLICT');
  const ticket=randomUUID(),input=r.input;
  b.review={ticket,input,expires:Date.now()+120000};
  const timer=setTimeout(()=>{if(b.review?.ticket===ticket)delete b.review},120000);
  timer.unref();
  return {ticket,input};
 }
 cancel(r:N8nRef&{ticket:string}){
  const b=this.bound(r);
  if(b.review?.ticket===r.ticket)delete b.review;
  return true;
 }
 async run(r:N8nRef&{ticket:string;confirmed:true}){
  const b=this.bound(r),review=b.review;
  requireThat(r.confirmed&&review&&review.ticket===r.ticket,'请重新预览并确认本次输入','PERMISSION');
  delete b.review;
  requireThat(review.expires>Date.now(),'确认已过期，请重新预览','PERMISSION');
  return this.remote(b.target,async(client,check)=>{
   const latest=await published(client,b.pin.workflowId,check);
   requireThat(this.bound(r)===b&&latest.digest===b.pin.digest&&review.expires>Date.now(),
     '发布版本、依赖或确认状态已变化，请重新绑定并预览','CONFLICT');
   delete b.receipt;
   b.uncertain=true;
   const receipt=await startFlow(client,b.pin.workflowId,b.pin.trigger,review.input,check).catch(e=>{
    if(e instanceof AppError&&e.code==='DECLINED')delete b.uncertain;
    throw e;
   });
   try{check(receipt)}catch{throw new AppError('UNKNOWN','启动结果未知，请在 n8n 核实，勿重复执行')}
   delete b.uncertain;
   b.receipt=receipt;
   return receipt;
  });
 }
 status(r:N8nRef){
  const b=this.bound(r),previous=b.receipt;
  requireThat(previous,'没有可查询的执行编号');
  return this.remote(b.target,async(client,check)=>{
   const receipt=await readStatus(client,b.pin.workflowId,previous.executionId,check);
   check();b.receipt=receipt;return receipt;
  });
 }
}
