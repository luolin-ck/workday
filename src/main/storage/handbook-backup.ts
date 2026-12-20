import {articleContent,librarySnapshot,supportedArticle,topicKey,validateArticle,type ArticleRecord} from '../knowledge/articles';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {id,projectId,text,requireThat} from '../validation';
import type {Store,Table} from './store';
import {distillationContent,hasDistillationEvidence} from '../cowork/knowledge-distillation';
import {handbookView,type ClaimRecord,type SourceRecord,type PredictionRecord} from '../cowork/handbook';
import type {HandbookCase} from '../../shared/handbook';

export const handbookTables = ['handbookCases','handbookClaims','handbookSources','handbookPredictions'] as const;
const stamp=z.string().datetime({offset:true}), version=z.number().int().positive(), count=z.number().int().nonnegative();
const base={id,projectId,version,createdAt:stamp,updatedAt:stamp};
const ids=z.array(id).max(100000);
const hash=z.string().regex(/^[0-9a-f]{64}$/);
const action=z.enum(['adopt','project','exception','reject','global']);
export const handbookSchemas={
 knowledgeArticles:articleContent.extend({...base,routeHash:hash,members:z.array(z.object({id,version}).strict()).min(1).max(100000)}).strict(),
 distillations:distillationContent.extend({...base,conversationId:id,routeHash:hash,superseded:z.literal(true).optional()}).strict(),
 handbookCases:z.object({...base,title:text(200),deliverable:text(200),conversationIds:ids,captionSourceIds:ids.optional(),assignments:z.array(z.object({conversationId:id,deliverableHash:hash}).strict()).optional()}).strict(),
 handbookSources:z.object({...base,caseId:id,conversationId:id,messageId:text(100).min(1),role:z.enum(['user','assistant']),quote:text(1000),withdrawn:z.boolean(),span:z.tuple([count,count]),digest:hash,family:hash.optional()}).strict(),
 handbookClaims:z.object({...base,signature:hash,scenario:text(200),text:text(1000),kind:z.enum(['action','reason','sequence','exception','stop']),trigger:text(1000),skip:text(500),origin:z.enum(['declared','observed','assistant','policy']),scope:z.enum(['case','project','global']),status:z.enum(['candidate','active','rejected','policy']),caseIds:ids,sourceIds:ids,excludedCaseIds:ids,reason:text(1000).nullable(),alternatives:z.array(text(200)).max(8),outcome:text(1000).nullable(),supports:z.array(z.object({caseId:id,sourceIds:ids.min(1),principalId:id.optional(),options:z.array(z.object({action:text(200),proposer:z.enum(['user','assistant','unknown']),sourceId:id}).strict()).max(8).optional()}).strict()).max(100000),trial:z.object({conversationId:id,version,fingerprint:hash,route:z.object({sourceId:id,sourceVersion:version,modelId:text(200)}).strict().optional()}).strict().optional(),shared:z.object({text:text(600).min(1),trigger:text(160).min(2)}).strict().optional(),revisions:z.array(z.object({action,baseVersion:version,caseId:id.nullable(),at:stamp}).strict()).optional()}).strict(),
 handbookPredictions:z.object({...base,caseId:id.nullable(),claimId:id,claimVersion:version,conversationId:id,requestId:id,userMessageId:id,restored:z.boolean().optional(),trainingCaseIds:ids.optional(),trainingFamilies:z.array(hash).optional(),decisionMessageId:text(100).min(1).optional(),prompted:z.boolean(),outcome:z.enum(['pending','matched','missed','unknown'])}).strict()
};

// A full backup keeps ordinary chat history. Its handbook projection exports only available
// derived material. Empty tombstones preserve source withdrawal and denied attribution on restore.
export function filterHandbookBackup(store:Store, rows:Record<Table,any[]>) {
 const {checked,records}=librarySnapshot(store);
 // Only exported articles need superseded notes. Legacy backups cannot represent that flag.
 const published=new Set(records.flatMap(row=>row.members.map(member=>member.id)));
 rows.distillations=checked.filter(note=>!note.superseded||published.has(note.id));
 rows.knowledgeArticles=records;
 const view=handbookView(store);
 const visible=new Set(view.sources.map(s=>s.id));
 rows.handbookSources=(rows.handbookSources as SourceRecord[]).filter(s=>visible.has(s.id)||s.withdrawn);
 rows.handbookClaims=(rows.handbookClaims as ClaimRecord[]).flatMap<ClaimRecord>(row=>{
  const supports=row.supports.filter(g=>g.sourceIds.every(id=>visible.has(id)));
  if(supports.length)return [{...row,trial:undefined,supports}];
  return row.status==='rejected'?[{...row,supports:[],shared:undefined,text:'',scenario:'',trigger:'',skip:'',reason:null,outcome:null,alternatives:[]}]:[];
 });
 const keptCases=new Set([...rows.handbookSources.map(s=>s.caseId),...rows.handbookClaims.flatMap(c=>c.excludedCaseIds)]);
 const current=new Map(view.cases.map(c=>[c.id,c]));
 rows.handbookCases=rows.handbookCases.filter(c=>keptCases.has(c.id)).map(c=>{
  const show=current.get(c.id);
  if(!show)return {id:c.id,version:c.version,projectId:c.projectId,createdAt:c.createdAt,updatedAt:c.updatedAt,title:'',deliverable:'',conversationIds:[]};
  const {decisions,...persisted}=show;
  return {...persisted,assignments:c.assignments?.filter((a:{conversationId:string})=>show.conversationIds.includes(a.conversationId))};
 });
 const predictions=new Map(view.predictions.map(p=>[p.id,p]));
 rows.handbookPredictions=(rows.handbookPredictions as PredictionRecord[]).filter(p=>predictions.has(p.id)).map(p=>({...p,outcome:predictions.get(p.id)!.outcome,caseId:p.caseId&&keptCases.has(p.caseId)?p.caseId:null}));
}

export function validateHandbookRefs(rows: Record<Table,any[]>) {
 const index=(table:Table)=>new Map<string,any>(rows[table].map(row=>[row.id,row]));
 const indexes=new Map<Table,Map<string,any>>();
 const reader:Pick<Store,'get'|'list'>={list:<T>(table:Table)=>rows[table] as T[],get:<T>(table:Table,id:string)=>{
  if(!indexes.has(table))indexes.set(table,index(table));return indexes.get(table)!.get(id) as T|undefined;
 }};
 const withdrawn=new Set<string>(rows.handbookSources.filter(s=>s.withdrawn).map(s=>s.messageId));
 for(const row of rows.distillations)requireThat(hasDistillationEvidence(reader,row,withdrawn),'知识沉淀的原话、项目范围或结果来源不一致');
 const materials=index('distillations'),manual=index('knowledge'),topics=new Set<string>();
 for(const article of rows.knowledgeArticles as ArticleRecord[]){
  const key=JSON.stringify([article.projectId,article.routeHash,topicKey(article)]);
  requireThat(!topics.has(key)&&!manual.has(article.id)&&supportedArticle(article,materials),'知识文章的主题、版本或项目范围无效');
  validateArticle(article,article.members.map(member=>materials.get(member.id)));
  topics.add(key);
 }
 const cases=index('handbookCases'),sources=index('handbookSources'),claims=index('handbookClaims'),chats=index('conversations'),messages=index('messages'),projects=index('projects');
 for(const c of cases.values()) requireThat((c.projectId===null||projects.has(c.projectId))&&c.conversationIds.every((id:string)=>chats.get(id)?.projectId===c.projectId)&&(!c.assignments||c.assignments.every((a:any)=>c.conversationIds.includes(a.conversationId))),'案例项目引用损坏');
 for(const s of sources.values()){
  const m=messages.get(s.messageId.split(':input:')[0]);
  requireThat(cases.get(s.caseId)?.projectId===s.projectId&&m&&m.conversationId===s.conversationId,'手册来源引用损坏');
  if(s.withdrawn)requireThat(s.quote==='','已撤回来源仍含引语');
  else {
   requireThat(chats.get(s.conversationId)?.projectId===s.projectId&&!chats.get(s.conversationId)?.archived,'手册来源范围失效');
   const [reply,input,extra]=s.messageId.split(':input:');
   const work=input?rows.workSessions.find(w=>w.conversationId===s.conversationId&&w.projectId===s.projectId&&w.assistantMessageId===reply):null;
   const value=input?work?.inbox.find((i:any)=>i.id===input&&i.applied)?.text:m.content;
   requireThat(!extra&&m.status==='complete'&&s.role===(input?'user':m.role)&&(!input||m.role==='assistant')&&
    typeof value==='string'&&s.quote.length>0&&s.span[1]>s.span[0]&&Array.from(value).slice(s.span[0],s.span[1]).join('')===s.quote&&
    createHash('sha256').update(value).digest('hex')===s.digest,'手册引语与原消息不一致');
  }
 }
 for(const c of claims.values()) {
  // A local trial always requires a fresh decision on this installation.
  delete c.trial;
  requireThat(c.origin!=='policy'||c.status==='policy'||c.status==='rejected','制度归因无效');
  requireThat(c.status!=='active'||c.origin==='declared'||c.revisions?.some((r:any)=>r.action==='adopt'||r.action==='global'),'手册缺少明确采纳');
  for(const g of c.supports){
   const principal=sources.get(g.principalId??g.sourceIds[0]);
   requireThat(principal,'手册缺少主要来源');
   if(c.origin==='declared')requireThat(principal.role==='user'&&principal.quote.trim()===c.text.trim(),'手册声明未在用户原话中找到');
   if(c.origin==='observed')requireThat(principal.role==='user','手册选择者归因错误');
   if(c.origin==='assistant')requireThat(principal.role==='assistant','手册建议提出者归因错误');
  }
  requireThat(c.scope!=='global'||c.status==='rejected'&&!c.supports.length||(c.shared&&c.revisions?.some((r:any)=>r.action==='global')),'跨项目修订缺失');
  for(const g of c.supports)requireThat(cases.get(g.caseId)?.projectId===c.projectId&&g.sourceIds.every((id:string)=>sources.get(id)?.caseId===g.caseId&&!sources.get(id).withdrawn)&&(!g.principalId||g.sourceIds.includes(g.principalId))&&(!g.options||g.options.every((o:any)=>g.sourceIds.includes(o.sourceId)&&(o.proposer==='unknown'||o.proposer===sources.get(o.sourceId)?.role))),'手册判断证据损坏');
  requireThat(c.supports.length||c.status==='rejected','判断缺少依据');
 }
 for(const p of rows.handbookPredictions)p.restored=true;
 for(const p of rows.handbookPredictions)requireThat(claims.has(p.claimId)&&chats.get(p.conversationId)?.projectId===p.projectId&&messages.get(p.userMessageId)?.conversationId===p.conversationId&&(!p.caseId||cases.has(p.caseId)),'影子记录引用损坏');
}
