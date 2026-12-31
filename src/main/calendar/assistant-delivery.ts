import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {DeliveryCommand,DeliveryDraft,DeliveryView} from '../../shared/assistant-delivery';
import type {Conversation,Message,Project,Schedule,ScheduleRun} from '../../shared/types';
import {credential} from '../cowork/knowledge-memory';
import type {Store} from '../storage/store';
import {id,parse,requireThat} from '../validation';

const control=/[\p{Cc}\p{Cf}]/u;
const safeText=(value:string)=>{
 const text=value.normalize('NFKC');
 return !control.test(text.replace(/\n/g,''))&&!credential.test(text)&&
  !/(?:[a-z]+:\/\/|github_pat_|authorization\s*:|@\s*(?:所有人|全体|大家|all\b|everyone\b|here\b))/i.test(text);
};
const name=z.string().trim().max(100).refine(v=>!control.test(v)&&safeText(v));
const version={runId:id,expectedVersion:z.number().int().nonnegative().safe()};
export const deliveryCommandSchema=z.union([
 z.object({kind:z.literal('get'),runId:id}).strict(),
 z.object({kind:z.literal('save'),...version,organization:name,account:name,group:name,
  text:z.string().trim().min(1).max(2000).refine(safeText,'请移除凭据、链接或全员提醒')}).strict(),
 z.object({kind:z.literal('confirm'),...version,ticket:id}).strict(),
 z.object({kind:z.enum(['cancel','check','markSent','markUnsent']),...version}).strict()
]);

// Take only cited highlights from the committed report. Never use later conversation turns.
function highlights(content:string){
 const section=content.split(/^### (?:AI 摘要|优先查看)$/m)[1]?.split(/^### /m)[0]??'';
 const lines:string[]=[];
 for(const line of section.split('\n')){
  const match=line.match(/^- (.+)（[TGW]\d+(?:、[TGW]\d+)*）$/);
  if(!match)continue;
  const text=match[1].replace(/\\([\\\x60*_~<>{}[\]()#!|])/g,'$1')
   .replace(/\[([^\]]*)\]\([^)]+\)/g,'$1').replace(/^P[012] · /,'').trim();
  if(!text||!safeText(text)||/[@＠]|\b[TGW]\d+\b|\b[a-f0-9]{8,}\b|(?:^|[\s:：])(?:~?\/|[a-z]:\\)/i.test(text))continue;
  lines.push(/[。！？.!?]$/.test(text)?text:text+'。');
  if(lines.length===3)break;
 }
 return lines.join('\n').slice(0,2000);
}

type Labels=Omit<DeliveryDraft,'text'>;
export interface DeliveryTarget extends Labels {
 organizationId:string;
 accountId:string;
 targetId:string;
}
export interface DeliveryAttempt extends DeliveryTarget {
 intentId:string;
 text:string;
}
/** Main-process injection only. Resolve a unique group, pin identity at send, and independently read it back. */
export interface DeliveryAdapter {
 readonly channel:string;
 resolve(labels:Labels,signal:AbortSignal):Promise<DeliveryTarget|null>;
 send(action:DeliveryAttempt,signal:AbortSignal):Promise<void>;
 lookup(action:DeliveryAttempt,signal:AbortSignal):Promise<DeliveryAttempt&{receiptId:string}|null>;
}
const identifier=z.string().min(1).max(160).refine(s=>s.trim()===s&&!control.test(s)&&safeText(s));
const identity=z.object({organization:name,account:name,group:name,organizationId:identifier,accountId:identifier,targetId:identifier}).strict();
function sameTarget(a:DeliveryTarget,b:DeliveryTarget){
 return a.organization===b.organization&&a.account===b.account&&a.group===b.group&&
  a.organizationId===b.organizationId&&a.accountId===b.accountId&&a.targetId===b.targetId;
}
const prefix='assistant-delivery:';
interface RecordRow {
 id:string;
 projectId:string;
 scheduleId:string;
 source:string;
 view:DeliveryView;
 action?:DeliveryAttempt;
}
interface Context {
 row:RecordRow;
 active:boolean;
 scheduleVersion:number;
}
interface Approval {
 scheduleId:string;
 binding:string;
 channel:string;
 action:DeliveryAttempt;
 ticket:string;
 expires:number;
}
function binding({row,scheduleVersion}:Context){
 return createHash('sha256').update(JSON.stringify([row.source,row.scheduleId,row.projectId,scheduleVersion,row.view])).digest('hex');
}
const locked=(view:DeliveryView)=>['sending','unknown','sent'].includes(view.status);
const unresolved='可能已发出，请核对';
const stale='交付或草稿已更新，请重新核对';
const draftReason='仅保存在本机，可复制后手动发送';
// A non-cooperative transport must not hold the job open or advance it after cancellation.
async function interruptible<T>(signal:AbortSignal,work:()=>Promise<T>){
 signal.throwIfAborted();
 let abort:()=>void;
 const cancelled=new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);});
 signal.addEventListener('abort',abort!,{once:true});
 try{return await Promise.race([work(),cancelled]);}
 finally{signal.removeEventListener('abort',abort!);}
}
export class AssistantDeliveryEngine {
 private readonly approvals=new Map<string,Approval>();
 private readonly jobs=new Map<string,{scheduleId:string;controller:AbortController}>();
 constructor(private readonly store:Store,private readonly adapter?:DeliveryAdapter,private readonly now:()=>number=Date.now){}
 private read(runId:string,expectedVersion?:number):Context{
  const run=this.store.get<ScheduleRun>('runs',runId);
  requireThat(run?.status==='success'&&run.conversationId&&run.delivery,'请先完成晨报');
  const schedule=this.store.get<Schedule>('schedules',run.scheduleId);
  const chat=this.store.get<Conversation>('conversations',run.conversationId);
  const project=schedule?.projectId&&this.store.get<Project>('projects',schedule.projectId);
  requireThat(schedule?.assistant&&project&&!project.archived&&chat&&!chat.archived&&chat.projectId===project.id,'项目或交付不可用');
  const message=run.delivery.messageId&&this.store.get<Message>('messages',run.delivery.messageId);
  requireThat(!run.delivery.messageId||message&&message.conversationId===chat.id&&message.role==='assistant'&&message.status==='complete','交付原文不可用');
  const source=createHash('sha256').update(JSON.stringify([runId,run.delivery,chat.id,message&&message.content])).digest('hex');
  const id=prefix+runId;
  const saved=this.store.get<RecordRow>('settings',id);
  requireThat(!saved||saved.projectId===project.id&&saved.scheduleId===schedule.id,'草稿已失效');
  const row=saved&&(saved.source===source||locked(saved.view))?saved:{id,projectId:project.id,scheduleId:schedule.id,source,view:{
   runId,version:saved?saved.view.version+1:0,organization:'',account:'',group:'',
   text:message?highlights(message.content):'',status:'draft',reason:draftReason
  }} satisfies RecordRow;
  requireThat(expectedVersion===undefined||row.view.version===expectedVersion,stale);
  const active=!!(message&&schedule.previewedAt&&schedule.enabled&&schedule.status==='active'&&
   schedule.assistantEpoch&&schedule.assistantEpoch===run.assistantEpoch&&!run.delivery.partial&&row.source===source);
  return {row,active,scheduleVersion:schedule.version};
 }
 private write(row:RecordRow,patch:Partial<DeliveryView>,action?:DeliveryAttempt){
  const view={...row.view,...patch,version:row.view.version+1};
  this.store.put('settings',{...row,view,action});
  return view;
 }
 private approval(context:Context){
  const {runId}=context.row.view;
  const current=this.approvals.get(runId);
  if(!current)return;
  if(context.active&&current.expires>this.now()&&current.channel===this.adapter?.channel&&current.binding===binding(context))return current;
  this.approvals.delete(runId);
 }
 private display(context:Context):DeliveryView{
  const ready=this.approval(context),{view}=context.row;
  if(!ready)return view;
  return {...view,status:'ready',channel:ready.channel,targetId:ready.action.targetId,ticket:ready.ticket,
   expiresAt:new Date(ready.expires).toISOString(),reason:'请核对群、账号和正文'};
 }
 private async resolve({organization,account,group}:Labels,signal:AbortSignal){
  if(!organization||!account||!group||!this.adapter)return;
  try{
   const result=await interruptible(signal,()=>this.adapter!.resolve({organization,account,group},signal));
   const target=identity.parse(result);
   if(target.organization===organization&&target.account===account&&target.group===group)return target;
  }catch{/* Unverifiable identities stay local. Never show transport errors or tokens. */}
 }
 private async save(command:Extract<DeliveryCommand,{kind:'save'}>,signal:AbortSignal){
  const {runId,expectedVersion,organization,account,group,text}=command;
  this.approvals.delete(runId);
  const saved=await this.store.transaction(()=>{
   const context=this.read(runId,expectedVersion);
   requireThat(!locked(context.row.view),'请核对原消息');
   this.write(context.row,{organization,account,group,text,status:'draft',reason:draftReason,
    manual:undefined,channel:undefined,targetId:undefined,receiptId:undefined});
   return this.read(runId);
  });
  const {view}=saved.row;
  const adapter=this.adapter;
  if(!saved.active||!adapter||!identifier.safeParse(adapter.channel).success||
     typeof adapter.lookup!=='function'||typeof adapter.send!=='function')return view;
  const channel=adapter.channel;
  const target=await this.resolve(view,signal);
  if(!target||signal.aborted||adapter.channel!==channel)return view;
  const current=this.read(runId,view.version);
  requireThat(current.active&&binding(current)===binding(saved),stale);
  this.approvals.set(runId,{scheduleId:saved.row.scheduleId,binding:binding(current),channel,ticket:randomUUID(),
   expires:this.now()+120000,action:{...target,text,intentId:randomUUID()}});
  return this.display(current);
 }
 private records(){
  return this.store.list<RecordRow>('settings').filter(item=>item.id.startsWith(prefix));
 }
 private async verify(action:DeliveryAttempt,signal:AbortSignal){
  const result=await interruptible(signal,()=>this.adapter!.lookup({...action},signal));
  if(result&&result.intentId===action.intentId&&sameTarget(result,action)&&result.text===action.text&&
     identifier.safeParse(result.receiptId).success)return result.receiptId;
 }
 private async conclude(view:DeliveryView,receiptId?:string,unsent=false){
  return this.store.transaction(()=>{
   const row=this.store.get<RecordRow>('settings',prefix+view.runId)!;
   if(row.view.version!==view.version)return row.view;
   if(unsent)return this.write(row,{status:'notSent',reason:'已停止，未发送'});
   return this.write(row,receiptId?{status:'sent',receiptId,reason:'已核实送达'}:{status:'unknown',reason:unresolved},row.action);
  });
 }
 private async confirm(context:Context,ticket:string,signal:AbortSignal){
  const approval=this.approval(context);
  requireThat(approval&&ticket===approval.ticket,'确认已失效，请重新保存');
  const {channel,action}=approval,{runId,version}=context.row.view;
  let claim:DeliveryView;
  try{
   const target=await this.resolve(action,signal);
   requireThat(target&&sameTarget(target,action),'账号或群已变化，请重新核对');
   claim=await this.store.transaction(()=>{
    const current=this.read(runId,version);
    requireThat(!signal.aborted&&this.approval(current)===approval,stale);
    requireThat(!this.records().some(item=>['sending','unknown'].includes(item.view.status)&&
     item.action?.targetId===action.targetId&&item.action.organizationId===action.organizationId&&
     item.action.text===action.text),'同一条消息仍待核对');
    // Commit a single durable claim before handing over the text. A crash may require a manual check.
    this.approvals.delete(runId);
    return this.write(current.row,{status:'sending',reason:'正在发送',targetId:action.targetId,channel},action);
   });
  }finally{
   if(this.approvals.get(runId)===approval)this.approvals.delete(runId);
  }
  let dispatched=false,receiptId:string|undefined;
  try{
   const current=this.read(runId,claim.version);
   requireThat(current.active&&current.scheduleVersion===context.scheduleVersion&&channel===this.adapter?.channel&&
    this.now()<approval.expires,stale);
   await interruptible(signal,()=>{
    dispatched=true;
    return this.adapter!.send({...action},signal);
   });
   if(this.adapter?.channel===channel&&!signal.aborted)receiptId=await this.verify(action,signal);
  }catch{/* Once dispatched, no retry without positive proof or human review. */}
  return this.conclude(claim,receiptId,!dispatched);
 }
 private async check(row:RecordRow,signal:AbortSignal){
  const {view,action}=row;
  requireThat(view.status==='unknown'&&action,'无待核对消息');
  let receiptId:string|undefined;
  if(this.adapter?.channel===view.channel&&this.adapter){
   const current=await this.resolve(action,signal);
   if(current&&sameTarget(current,action)&&this.adapter.channel===view.channel){
    try{receiptId=await this.verify(action,signal);}catch{/* An unsuccessful check is never proof of non-delivery. */}
   }
  }
  return this.conclude(view,receiptId);
 }
 async execute(input:DeliveryCommand):Promise<DeliveryView>{
  const command=parse(deliveryCommandSchema,input),{runId}=command;
  if(command.kind==='get'){
   const current=this.read(runId);
   if(this.store.get<RecordRow>('settings',current.row.id)?.source===current.row.source)return this.display(current);
   // Pin the displayed revision before editing. Otherwise an unsaved draft could survive a retry.
   return this.store.transaction(()=>{
    const next=this.read(runId);
    this.store.put('settings',next.row);
    return this.display(next);
   });
  }
  const context=this.read(runId,command.expectedVersion);
  if(command.kind==='cancel'||command.kind==='markSent'||command.kind==='markUnsent'){
   const {kind}=command;
   if(kind==='cancel'&&!locked(context.row.view)){
    this.approvals.delete(runId);
    this.jobs.get(runId)?.controller.abort();
   }
   return this.store.transaction(()=>{
    const {row}=this.read(runId,command.expectedVersion);
    if(kind==='cancel'){
     requireThat(!locked(row.view),'已交给应用，无法撤回');
     return this.write(row,{status:'cancelled',reason:'已取消'});
    }
    requireThat(row.view.status==='unknown','无待核对消息');
    return this.write(row,{manual:true,status:kind==='markSent'?'sent':'notSent',
     reason:kind==='markSent'?'已人工确认发出':'已人工确认未发出'},row.action);
   });
  }
  requireThat(!this.jobs.has(runId),'正在处理，请勿重复操作');
  const controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
  this.jobs.set(runId,{scheduleId:context.row.scheduleId,controller});
  try{
   if(command.kind==='save')return await this.save(command,signal);
   if(command.kind==='confirm')return await this.confirm(context,command.ticket,signal);
   return await this.check(context.row,signal);
  }finally{this.jobs.delete(runId);}
 }
 stop(scheduleId?:string){
  for(const [id,approval] of this.approvals)if(!scheduleId||approval.scheduleId===scheduleId)this.approvals.delete(id);
  for(const job of this.jobs.values())if(!scheduleId||job.scheduleId===scheduleId)job.controller.abort();
 }
 async recover(){
  this.stop();
  await this.store.transaction(()=>{
   for(const row of this.records())if(row.view.status==='sending')this.write(row,{status:'unknown',reason:unresolved},row.action);
  });
 }
}
