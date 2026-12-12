import {createHash,randomUUID} from 'node:crypto';
import type {HandbookCase,MethodFinding,OrganizeCase} from '../../shared/handbook';
import type {Entity} from '../../shared/types';
import type {Store} from '../storage/store';
import {requireThat} from '../validation';
import {handbookView,type ClaimRecord,type PredictionRecord,type SourceRecord} from './handbook';

interface Assignment {conversationId:string;deliverableHash:string}
interface MovedSupport {
 caseId:string;sourceIds:string[];principalId?:string;
 options?:{action:string;proposer:'user'|'assistant'|'unknown';sourceId:string}[]
}
export interface OrganizedCase extends HandbookCase {assignments?:Assignment[];captionSourceIds?:string[]}
const unique=<T>(values:T[])=>[...new Set(values)];
function assignment(conversationId:string,name:string):Assignment{
 const normalized=name.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/gu,' ');
 return {conversationId,deliverableHash:createHash('sha256').update(normalized).digest('hex')};
}
function mergeAssignments(values:Assignment[]){
 return [...new Map(values.map(value=>[value.conversationId+':'+value.deliverableHash,value])).values()];
}
export function assignedCase(cases:OrganizedCase[],chatId:string,finding:MethodFinding){
 const key=assignment(chatId,finding.deliverable);
 return cases.find(c=>c.assignments?.some(a=>a.conversationId===chatId&&a.deliverableHash===key.deliverableHash));
}
function updated<T extends Entity>(row:T):T{
 return {...row,version:row.version+1,updatedAt:new Date().toISOString()};
}

// The service runs the case, source, claim and prediction changes in one Store transaction.
export function organizeCase(store:Store,p:OrganizeCase){
 const view=handbookView(store);
 function checked(id:string,version:number|undefined){
  const snapshot=view.cases.find(c=>c.id===id),row=store.get<OrganizedCase>('handbookCases',id);
  requireThat(snapshot&&row,'案例来源已不可用');
  requireThat(row.version===version,'案例已更新，请刷新后重试','CONFLICT');
  requireThat(row.conversationIds.every(chat=>snapshot.conversationIds.includes(chat)),'案例中有不可用的来源对话，无法调整归属');
  return row;
 }
 const source=checked(p.caseId,p.expectedVersion);
 const splitting=!p.targetCaseId;
 const mine=store.list<SourceRecord>('handbookSources').filter(s=>s.caseId===source.id);
 const moving=mine.filter(s=>!splitting||s.conversationId===p.conversationId);
 const movingIds=new Set(moving.map(s=>s.id));
 const chats=splitting?[p.conversationId!]:source.conversationIds;
 const aliases=mergeAssignments([...(source.assignments??[]).filter(a=>chats.includes(a.conversationId)),
  ...chats.map(chat=>assignment(chat,source.deliverable))]);
 let destination:OrganizedCase;
 if(splitting){
  requireThat(!p.targetVersion&&p.conversationId&&source.conversationIds.length>1&&source.conversationIds.includes(p.conversationId),'请选择多个来源对话中的一个进行拆分');
  const title=p.title?.trim(),deliverable=p.deliverable?.trim();
  requireThat(title&&deliverable&&title.length<=200&&deliverable.length<=200,'请填写 200 字以内的案例名称和交付物');
  const at=new Date().toISOString();
  destination={id:randomUUID(),version:1,createdAt:at,updatedAt:at,projectId:source.projectId,title,deliverable,conversationIds:chats,assignments:aliases};
 }else{
  requireThat(!p.conversationId&&!p.title&&!p.deliverable&&p.targetCaseId!==source.id,'请选择另一个案例合并');
  const target=checked(p.targetCaseId!,p.targetVersion);
  requireThat(source.projectId===target.projectId,'只能合并同一项目中的案例','SCOPE');
  destination={...updated(target),conversationIds:unique([...target.conversationIds,...chats]),assignments:mergeAssignments([...(target.assignments??[]),...aliases])};
 }
 const claims=store.list<ClaimRecord>('handbookClaims');
 // A historical support group is indivisible. Do not silently detach its other citations.
 for(const claim of claims)for(const group of claim.supports.filter(g=>g.caseId===source.id)){
  const count=group.sourceIds.filter(id=>movingIds.has(id)).length;
  requireThat(!count||count===group.sourceIds.length,'这一判断同时引用多个对话，无法按单个对话拆分');
 }

 const replacements=new Map<string,string>();
 const existing=store.list<SourceRecord>('handbookSources').filter(s=>s.caseId===destination.id);
 for(const s of moving){
  const same=existing.find(o=>o.messageId===s.messageId&&o.digest===s.digest&&o.span[0]===s.span[0]&&o.span[1]===s.span[1]&&o.withdrawn===s.withdrawn);
  if(same){replacements.set(s.id,same.id);store.remove('handbookSources',s.id);}
  else store.put('handbookSources',{...updated(s),caseId:destination.id});
 }
 const changedClaims=new Set<string>();
 const destinationSource=(id:string)=>replacements.get(id)??id;
 for(const claim of claims){
  const hasMoved=claim.supports.some(g=>g.caseId===source.id&&g.sourceIds.some(id=>movingIds.has(id)));
  const excluded=claim.excludedCaseIds.includes(source.id);
  if(!hasMoved&&!excluded)continue;
  const groups=claim.supports.map((g:MovedSupport)=>g.caseId===source.id&&g.sourceIds.some(id=>movingIds.has(id))?
   {...g,caseId:destination.id,sourceIds:unique(g.sourceIds.map(destinationSource)).sort(),
    ...(g.principalId?{principalId:destinationSource(g.principalId)}:{}),
    ...(g.options?{options:g.options.map(option=>({...option,sourceId:destinationSource(option.sourceId)}))}:{})}:g);
  const supports=[...new Map(groups.map(g=>[JSON.stringify([g.caseId,g.sourceIds]),g])).values()];
  const excludedCaseIds=excluded?unique([...claim.excludedCaseIds.filter(id=>splitting||id!==source.id),destination.id]):claim.excludedCaseIds;
  store.put('handbookClaims',{...updated(claim),supports,excludedCaseIds,trial:undefined});changedClaims.add(claim.id);
 }
 for(const prediction of store.list<PredictionRecord>('handbookPredictions')){
  const moved=prediction.caseId===source.id&&(!splitting||prediction.conversationId===p.conversationId);
  const affected=changedClaims.has(prediction.claimId)||prediction.caseId===source.id||prediction.caseId===destination.id;
  if(moved||(prediction.outcome==='pending'&&affected))store.put('handbookPredictions',{...updated(prediction),
   caseId:moved?destination.id:prediction.caseId,outcome:prediction.outcome==='pending'?'unknown':prediction.outcome});
 }
 if(splitting){
  const rest={...updated(source),conversationIds:source.conversationIds.filter(id=>id!==p.conversationId),
   assignments:source.assignments?.filter(a=>a.conversationId!==p.conversationId)};
  if(source.captionSourceIds?.some(id=>movingIds.has(id))){
   rest.title='任务案例';
   if(!view.sources.some(s=>s.caseId===source.id&&!movingIds.has(s.id)&&s.quote.includes(source.deliverable)))rest.deliverable='';
   rest.captionSourceIds=undefined;
   rest.assignments=mergeAssignments([...(rest.assignments??[]),...rest.conversationIds.map(chat=>assignment(chat,source.deliverable))]);
  }
  store.put('handbookCases',rest);
 }else store.remove('handbookCases',source.id);
 store.put('handbookCases',destination);
 return true;
}
