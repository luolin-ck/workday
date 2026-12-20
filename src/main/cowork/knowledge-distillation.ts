import type {ArticleRecord} from '../knowledge/articles';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Conversation,Entity,Message,Project} from '../../shared/types';
import type {Store} from '../storage/store';
import {requireThat} from '../validation';
import {original,withdrawnMessages} from './handbook';
import type {WorkRecord} from './work-coordinator';
import type {ModelRoute} from './runtime-contracts';
import {acknowledgment,credential,excerpt,redaction,reportedSpeech,type MethodTranscript} from './knowledge-memory';

const passage=z.object({messageId:z.string().min(1).max(100),quote:z.string().trim().min(2).max(1000)}).strict();
export const distillationContent=z.object({
 kind:z.enum(['projectExperience','workflow']),
 title:z.string().trim().min(1).max(200),
 steps:z.array(z.object({text:z.string().trim().min(1).max(1000),evidence:z.array(passage).min(1).max(6)}).strict()).min(1).max(12)
}).strict();
type Content=z.infer<typeof distillationContent>;
// Private working notes only. Article authors receive the checked points, never the passages.
export interface DistillationRecord extends Entity, Content {
 projectId:string|null;
 conversationId:string;
 routeHash:string;
 superseded?:true;
}
type ChatSource=MethodTranscript['sources'][number];
type Source=Omit<ChatSource,'role'>&{role:ChatSource['role']|'tool'};
type Reader=Pick<Store,'get'|'list'>;

function projectResult(message:Message){
 const call=message.toolCalls?.[0];
 if(message.role!=='tool'||message.status!=='complete'||message.toolCalls?.length!==1||
    !call||call.id!==message.toolCallId||call.status!=='success'||!call.result||call.result!==message.content)return;
 if(call.kind==='workday'&&call.name==='workday_artifact_validate')return excerpt(call.result,3000);
 if(call.kind==='project'&&['workday_project','workday_project_read'].includes(call.name)){
  try{if(JSON.parse(call.arguments).operation==='list')return excerpt(call.result,3000);}catch{}
 }
}

export function withProjectResults(store:Store,sources:ChatSource[],conversationId:string,projectId:string|null,route:ModelRoute):Source[]{
 if(!projectId)return sources;
 const works=new Map(store.list<WorkRecord>('workSessions').filter(w=>w.conversationId===conversationId&&w.projectId===projectId).map(w=>[w.assistantMessageId,w]));
 const messages=store.list<Message>('messages').filter(m=>m.conversationId===conversationId&&m.role==='tool');
 const output:Source[]=[];
 for(const source of sources){
  const work=source.role==='assistant'&&works.get(source.messageId);
  if(work){
   const receipts=Object.values(work.runtime.agents).filter(a=>a.route.sourceId===route.sourceId&&a.route.sourceVersion===route.sourceVersion&&a.route.modelId===route.modelId&&a.route.protocol===route.protocol)
    .flatMap(a=>a.receipts.filter(r=>r.status==='complete'));
   let budget=6000;
   for(const m of messages){
    if(budget<=0||m.requestId!==work.requestId)continue;
    const result=projectResult(m);
    if(!result||!receipts.some(r=>r.callId===m.toolCallId&&r.name===m.toolCalls![0].name&&r.result===m.content))continue;
    const text=result.slice(0,budget);budget-=text.length;
    output.push({messageId:m.id,role:'tool',text,current:source.current});
   }
  }
  output.push(source);
 }
 return output;
}


function supportedContent(output:string,sources:Map<string,Source>):Content[]{
 let raw:unknown;
 try{raw=JSON.parse(output.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1'));}catch{throw new Error('知识整理未返回有效 JSON，可重试');}
 const parsed=z.array(distillationContent).max(12).safeParse(raw);
 requireThat(parsed.success,'知识整理格式无效，可重试');
 requireThat(new Set(parsed.data.map(d=>d.kind+':'+d.title)).size===parsed.data.length,'同一主题的材料需要合并，可重试');
 const accepted=parsed.data.filter(draft=>{
  if(credential.test(JSON.stringify(draft))||JSON.stringify(draft).includes(redaction))return false;
  return draft.steps.every(step=>{
   const quotes=step.evidence.map(e=>e.quote);
   const numericTokens=step.text.normalize('NFKC').match(/\d+(?:[:：.]\d+)*/g)??[];
   const numbers=new Set(quotes.join(' ').normalize('NFKC').match(/\d+(?:[:：.]\d+)*/g)??[]);
   return numericTokens.every(n=>numbers.has(n))&&step.evidence.every(e=>{
    const source=sources.get(e.messageId);
    if(!source||!source.text.includes(e.quote))return false;
    if(source.role==='tool')return draft.kind==='projectExperience';
    return source.role==='user'&&!reportedSpeech(source.text,e.quote)&&
     !acknowledgment.test(e.quote)&&!(/^(?:再试(?:一下|一次)?|重试|继续试试)[。！! ]*$/u.test(e.quote));
   });
  });
 });
 requireThat(!parsed.data.length||accepted.length,'未能核实经验材料，保留上一版');
 return accepted;
}

// Bound each model call while carrying forward an evidence-checked synthesis from earlier turns.
export async function synthesizeConversation(sources:Source[],run:(input:string)=>Promise<string>,projectAssigned=true){
 const seen=new Map<string,Source>();
 let previous:Content[]=[],batch:Source[]=[],size=0;
 const flush=async()=>{
  const result=await run(JSON.stringify({projectAssigned,sources:batch,previous}));
  for(const s of batch){
   const before=seen.get(s.messageId);
   seen.set(s.messageId,before?{...s,text:before.text+s.text}:s);
  }
  previous=supportedContent(result,seen).filter(d=>projectAssigned||d.kind==='workflow');
  batch=[];size=0;
 };
 for(const source of sources){
  for(let i=0;i<source.text.length;i+=12000){
   const part={...source,text:source.text.slice(i,i+12000)};
   if(size+part.text.length>24000&&batch.length)await flush();
   batch.push(part);size+=part.text.length;
  }
 }
 if(batch.length)await flush();
 return previous;
}

export function replaceDistillations(store:Store,projectId:string|null,conversationId:string,routeHash:string,contents:Content[]){
 const existing=store.list<DistillationRecord>('distillations').filter(d=>d.conversationId===conversationId&&d.routeHash===routeHash&&d.projectId===projectId);
 const published=new Set(store.list<ArticleRecord>('knowledgeArticles').flatMap(article=>article.members.map(m=>m.id)));
 const now=new Date().toISOString();
 let changed=false;
 for(const content of contents){
  const index=existing.findIndex(d=>!d.superseded&&d.kind===content.kind&&d.title===content.title&&JSON.stringify(d.steps)===JSON.stringify(content.steps));
  if(index>=0){existing.splice(index,1);continue;}
  changed=true;
  store.put('distillations',{id:randomUUID(),version:1,createdAt:now,updatedAt:now,
   projectId,conversationId,routeHash,...content});
 }
 // Keep the previous checked edition readable during a rewrite, including after a failed request.
 // A withdrawal or archive still immediately hides it through hasDistillationEvidence.
 for(const old of existing){
  if(published.has(old.id)&&(changed||old.superseded&&contents.length))store.put('distillations',{...old,superseded:true});
  else store.remove('distillations',old.id);
 }
}

export function hasDistillationEvidence(store:Reader,row:DistillationRecord,withdrawn:Set<string>,works?:readonly WorkRecord[]){
 const chat=store.get<Conversation>('conversations',row.conversationId);
 if(!chat||chat.archived||row.projectId!==chat.projectId||row.kind==='projectExperience'&&!row.projectId||
    row.projectId&&store.get<Project>('projects',row.projectId)?.archived!==false)return false;
 return row.steps.every(step=>step.evidence.every(e=>{
  if(withdrawn.has(e.messageId)||e.quote.includes(redaction))return false;
  const requestId=store.get<Message>('messages',e.messageId.split(':input:')[0])?.requestId;
  if(requestId&&store.get('settings','handbook-optout:'+requestId))return false;
  const source=original(store,row.conversationId,e.messageId,row.projectId,works);
  if(source)return source.role==='user'&&source.text.includes(e.quote)&&!reportedSpeech(source.text,e.quote)&&!acknowledgment.test(e.quote);
  if(row.kind!=='projectExperience')return false;
  const message=store.get<Message>('messages',e.messageId);
  if(!message||message.conversationId!==row.conversationId||!projectResult(message)?.includes(e.quote))return false;
  const work=(works??store.list<WorkRecord>('workSessions')).find(w=>w.requestId===message.requestId&&w.conversationId===row.conversationId&&w.projectId===row.projectId&&w.status==='completed');
  return !!work&&![work.userMessageId,work.assistantMessageId,...work.inbox.filter(i=>i.applied).map(i=>work.assistantMessageId+':input:'+i.id)].some(id=>withdrawn.has(id));
 }));
}
// Reprocessing a chat must not make an older preference newer than a later correction.
export function evidenceTime(store:Store,note:DistillationRecord){
 let latest='';
 for(const step of note.steps)for(const ref of step.evidence){
  const [id,input]=ref.messageId.split(':input:');
  const message=store.get<Message>('messages',id);
  const workId=input&&message&&store.get<{workId:string}>('requests',message.requestId)?.workId;
  const time=(workId&&store.get<WorkRecord>('workSessions',workId)?.inbox.find(i=>i.id===input)?.createdAt)||message?.createdAt;
  if(time&&time>latest)latest=time;
 }
 return latest||note.updatedAt;
}

export function knowledgeMaterials(store:Store,snapshot?:readonly WorkRecord[]):DistillationRecord[]{
 const records=store.list<DistillationRecord>('distillations');
 if(!records.length)return [];
 const withdrawn=withdrawnMessages(store);
 const works=snapshot??store.list<WorkRecord>('workSessions');
 return records.filter(row=>hasDistillationEvidence(store,row,withdrawn,works));
}
