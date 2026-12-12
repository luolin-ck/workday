import {maxActivityText as maxText,maxReplyActivities} from '../../shared/chat-stream';
import type {ModelActivity} from '../../shared/types';
import type {Frame} from './codex-process';

type PublicItem={kind:ModelActivity['kind'];text:string;parts?:Map<number,string>;sentAt:number;done:boolean};

/** Only typed public app-server events cross into the chat activity stream. */
export function codexPublicActivity(notify?: (item:ModelActivity)=>Promise<void>|void){
 const items=new Map<string,PublicItem>();
 const commentary=new Set<string>();
 let sawCompaction=false;
 function item(id:unknown,kind:PublicItem['kind']){
  if(typeof id!=='string'||!id||id.length>200)return;
  let current=items.get(id);
  if(!current&&items.size<maxReplyActivities){current={kind,text:'',sentAt:0,done:false};items.set(id,current);}
  return current?.kind===kind&&!current.done?current:undefined;
 }
 async function publish(id:string,current:PublicItem,complete:boolean){
  if(complete)current.done=true;
  if(!notify||(!current.text&&current.kind!=='compaction'))return;
  const now=Date.now();
  if(!complete&&current.sentAt&&now-current.sentAt<100)return;
  current.sentAt=now;
  const status=complete?'complete':'running';
  await notify(current.kind==='compaction'?{id,kind:'compaction',status}:{id,kind:current.kind,status,text:current.text});
 }
 return async function handle(frame:Frame):Promise<boolean>{
  const {method,params:p}=frame;
  const started=method==='item/started',complete=method==='item/completed';
  const eventItem=(started||complete)?p.item:undefined;
  if(eventItem?.type==='agentMessage'&&eventItem.phase==='commentary'){
   if(typeof eventItem.id!=='string'||eventItem.id.length>200)return true;
   commentary.add(eventItem.id);
   const current=item(eventItem.id,'commentary');
   if(current){
    if(typeof eventItem.text==='string'&&eventItem.text)current.text=eventItem.text.slice(0,maxText);
    await publish(eventItem.id,current,complete);
   }
   return true;
  }
  if(method==='item/agentMessage/delta'&&commentary.has(p.itemId)){
   const current=item(p.itemId,'commentary');
   if(current&&typeof p.delta==='string'){
    current.text=(current.text+p.delta.slice(0,maxText)).slice(0,maxText);
    await publish(p.itemId,current,false);
   }
   return true;
  }
  if(method==='item/reasoning/summaryTextDelta'||(eventItem?.type==='reasoning'&&complete)){
   const id=eventItem?.id??p.itemId,current=item(id,'summary');
   if(!current)return true;
   if(complete){
    if(Array.isArray(eventItem.summary)&&eventItem.summary.length){
     current.text=eventItem.summary.slice(0,32).filter((s:unknown)=>typeof s==='string').map((s:string)=>s.slice(0,maxText)).join('\n\n').slice(0,maxText);
    }
   }else{
    const index=p.summaryIndex;
    if(typeof p.delta!=='string'||!Number.isInteger(index)||index<0||index>=32)return true;
    const parts=current.parts??=new Map();
    parts.set(index,((parts.get(index)??'')+p.delta.slice(0,maxText)).slice(0,maxText));
    current.text=[...parts].sort(([a],[b])=>a-b).map(([,part])=>part).join('\n\n').slice(0,maxText);
   }
   await publish(id,current,complete);
   return true;
  }
  if(eventItem?.type==='contextCompaction'){
   const current=item(eventItem.id,'compaction');
   if(current){sawCompaction=true;await publish(eventItem.id,current,complete);}
   return true;
  }
  if(method==='thread/compacted'&&!sawCompaction){
   const id='legacy-compaction',current=item(id,'compaction');
   if(current){sawCompaction=true;await publish(id,current,true);}
   return true;
  }
  return false;
 };
}
