import {existsSync} from 'node:fs';
import path from 'node:path';
import type {Conversation,Source,ModelRef} from '../../shared/types';
import type {Store} from '../storage/store';
import {requireThat} from '../validation';
import {handbookView,type ClaimRecord,type PredictionRecord,type SourceRecord} from './handbook';

export function evaluationReference(store: Store, claimId: string, version: number) {
  const view=handbookView(store), claim=view.claims.find(c=>c.id===claimId);
  requireThat(claim && claim.version===version && claim.status==='candidate' && claim.origin==='observed','候选或证据已更新，请刷新','CONFLICT');
  const evidence=view.sources.filter(s=>claim.sourceIds.includes(s.id)).map(s=>({id:s.id,at:s.createdAt,group:s.caseId,role:s.role,quote:s.quote})).sort((a,b)=>a.id.localeCompare(b.id));
  return {id:claim.id,at:claim.updatedAt,groups:[...claim.caseIds].sort(),
    text:JSON.stringify({scenario:claim.scenario,kind:claim.kind,next:claim.text,when:claim.trigger,skip:claim.skip,stop:claim.kind==='stop'?claim.text:null}),
    evidence};
}
export function endTrial(store:Store,id:string,version:number) {
  const row=store.get<ClaimRecord>('handbookClaims',id);
  requireThat(row&&row.version===version&&row.trial,'试用已结束或判断已更新','CONFLICT');
  const {trial,...rest}=row;
  store.put('handbookClaims',{...rest,version:version+1,updatedAt:new Date().toISOString()});
  return true;
}
export function enableTrial(store:Store, claimId:string, version:number, conversationId:string, bundle:any) {
  const reference=evaluationReference(store,claimId,version);
  requireThat(bundle && bundle.lock?.config?.synthetic===false && bundle.lock.config.versions?.personal===claimId+'@'+version,'需要该判断当前版本的真实盲测材料');
  const memory=bundle.lock.config.memory?.D;
  requireThat(Array.isArray(memory)&&memory.length===1&&JSON.stringify(memory[0])===JSON.stringify(reference),'冻结的个人手册与当前可读证据不一致');
  const built=path.join(__dirname,'handbook-eval.cjs');
  const evaluator=require(existsSync(built)?built:path.join(__dirname,'../../../scripts/evaluation/handbook.cjs')) as {score:(lock:unknown,key:unknown,review:unknown,gray?:unknown)=>{stage:string}};
  const result=evaluator.score(bundle.lock,bundle.key,bundle.review,bundle.gray);
  requireThat(['pilot-ready','pilot-only','expansion-review'].includes(result.stage),'盲评或灰度尚未放行本次试用');
  const view=handbookView(store), claim=store.get<ClaimRecord>('handbookClaims',claimId)!;
  const chat=store.get<Conversation>('conversations',conversationId);
  requireThat(chat&&!chat.archived&&!chat.componentMode&&chat.projectId===claim.projectId,'请选择同项目的普通对话');
  const model=chat.model??store.get<{model:ModelRef|null}>('settings','default')?.model;
  const source=model&&store.get<Source>('sources',model.sourceId), frozen=bundle.lock.config.route;
  requireThat(source?.enabled&&model&&frozen?.sourceId===source.id&&frozen.sourceVersion===source.configVersion&&frozen.modelId===model.modelId&&bundle.lock.config.model===model.modelId,'冻结的模型和试用对话绑定不一致');
  const route={sourceId:source.id,sourceVersion:source.configVersion,modelId:model.modelId};
  const predictions=view.predictions as PredictionRecord[];
  const prompted=predictions.filter(p=>p.claimId===claimId&&p.prompted);
  const choices=predictions.filter(p=>p.claimId===claimId&&!p.restored&&!p.prompted&&p.decisionMessageId&&
    !(claim.revisions??[]).some(r=>r.baseVersion>=p.claimVersion));
  const independentFamilies=new Set<string>();
  for(const p of choices){
    const observed=view.sources.find(s=>s.messageId===p.decisionMessageId&&s.role==='user');
    if(!observed || !p.trainingCaseIds || p.trainingCaseIds.includes(observed.caseId) || claim.excludedCaseIds.includes(observed.caseId) || observed.createdAt<=p.createdAt)continue;
    requireThat(p.outcome!=='missed','仍有未处理的真实反例');
    const family=store.get<SourceRecord>('handbookSources',observed.id)?.family;
    const decisionAt=store.get<import('../../shared/types').Message>('messages',observed.messageId.split(':input:')[0])?.createdAt??observed.createdAt;
    const exposed=prompted.some(other=>other.createdAt<=decisionAt&&(
      other.conversationId===p.conversationId||other.caseId===observed.caseId||!!family&&view.sources.some(s=>s.caseId===other.caseId&&store.get<SourceRecord>('handbookSources',s.id)?.family===family)));
    if(p.outcome==='matched'&&!exposed&&family&&p.trainingFamilies?.length&&!p.trainingFamilies.includes(family))independentFamilies.add(family);
  }
  requireThat(independentFamilies.size>=2,'至少需要两个独立交付物中未受提示的吻合选择');
  store.put('handbookClaims',{...claim,version:version+1,updatedAt:new Date().toISOString(),trial:{conversationId,version:version+1,route,fingerprint:bundle.lock.fingerprint}});
  return true;
}
