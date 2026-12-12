import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture} from '../fixtures/chat-service';
import {handbookView,recordFindings,type PredictionRecord} from '../../src/main/cowork/handbook';
import {applicableMethods,projectMethods,resolvePredictions} from '../../src/main/cowork/handbook-routing';
import type {MethodFinding} from '../../src/shared/handbook';
import type {Message} from '../../src/shared/types';

const rule={caseTitle:'月报复核',deliverable:'summary.csv',scenario:'数据复核',kind:'action' as const,text:'先校准分母',trigger:'指标下降',skip:'分母已核实',origin:'observed' as const,scope:'case' as const,alternatives:['直接分渠道'],reason:null,outcome:null};
async function sample(){
 const f=await fixture();
 const msg=(content:string,at=Date.now()):Message=>({id:randomUUID(),requestId:randomUUID(),conversationId:f.chat.id,content,status:'complete',role:'user',createdAt:new Date(at).toISOString()});
 const m=msg('summary.csv 指标下降时先校准分母，未采用直接分渠道。'),finding:MethodFinding={...rule,evidence:[{messageId:m.id,quote:m.content}]};
 await f.store.transaction(()=>{f.store.put('messages',m);recordFindings(f.store,null,f.chat.id,[finding]);});
 const task=(text:string)=>({conversationId:f.chat.id,projectId:null,requestId:randomUUID(),userMessageId:randomUUID(),text});
 async function predict(){const input=task('指标下降');await projectMethods(f.store,input,()=>true);return input.requestId;}
 const predictions=()=>f.store.list<PredictionRecord>('handbookPredictions');
 async function observe(content:string,earlier?:Message){
  const m=msg(content,Date.now()+1000);
  const evidence=[{messageId:m.id,quote:content},...(earlier?[{messageId:earlier.id,quote:earlier.content}]:[])];
  await f.store.transaction(()=>{f.store.put('messages',m);resolvePredictions(f.store,f.chat.id,[{...finding,text:'先校准分母',evidence}]);});
  return m;
 }
 return {f,msg,finding,task,predict,predictions,observe};
}
it('does not score a list of alternatives, negative mention, or a corroborating quote as an actual choice',async()=>{
 const s=await sample();
 for(const text of ['选项有先校准分母或直接分渠道。','我不会先校准分母。','我们再看看。']){
  const id=await s.predict(),old=s.msg('先校准分母',Date.now()+1000);
  await s.f.store.transaction(()=>s.f.store.put('messages',old));
  await s.observe(text,old);
  expect(s.predictions().find(p=>p.requestId===id)?.outcome).toBe('unknown');
 }
});
it('binds one observed decision only to the newest eligible prediction, using the actual chosen route',async()=>{
 const s=await sample(),old=await s.predict(),latest=await s.predict();
 const m=await s.observe('在 summary.csv 中我决定直接分渠道。');
 expect(s.predictions().find(p=>p.requestId===old)).toMatchObject({outcome:'unknown'});
 expect(s.predictions().find(p=>p.requestId===latest)).toMatchObject({outcome:'missed',decisionMessageId:m.id});
});
it('distinguishes affirmed, negated and missing trigger conditions',async()=>{
 const s=await sample();
 const route=(text:string)=>applicableMethods(s.f.store,s.task(text));
 expect(route('今天没有指标下降')).toEqual([]);
 expect(route('指标下降未发生')).toEqual([]);
 expect(route('假设指标下降，请列出可能原因')).toEqual([]);
 expect(route('指标下降，分母已核实')).toEqual([]);
 expect(route('指标下降，还不能说分母已核实')).toHaveLength(1);
 const claim=handbookView(s.f.store).claims[0];
 await s.f.service.call('knowledge.reviseClaim',{claimId:claim.id,expectedVersion:claim.version,action:'adopt'});
 const row=s.f.store.get<any>('handbookClaims',claim.id)!;
 await s.f.store.transaction(()=>s.f.store.put('handbookClaims',{...row,trigger:''}));
 expect(route('泛泛讨论数据复核')).toEqual([]);
});
it('freezes original deliverable families and leaves incomplete provenance unverified',async()=>{
 const s=await sample();
 await s.predict();
 const families=s.predictions()[0].trainingFamilies;
 expect(families).toHaveLength(1);
 const evidence=handbookView(s.f.store).sources[0],row=s.f.store.get<any>('handbookSources',evidence.id)!;
 await s.f.store.transaction(()=>s.f.store.put('handbookSources',{...row,family:undefined}));
 await s.predict();
 expect(s.predictions()[0].trainingFamilies).toEqual(families);
 expect(s.predictions()[1].trainingFamilies).toEqual([]);
});
it('issues a trial hint only for the frozen answering model and source revision',async()=>{
 const s=await sample(),claim=handbookView(s.f.store).claims[0];
 const route={sourceId:s.f.model.sourceId,sourceVersion:1,modelId:s.f.model.modelId};
 const row=s.f.store.get<any>('handbookClaims',claim.id)!;
 await s.f.store.transaction(()=>s.f.store.put('handbookClaims',{...row,trial:{conversationId:s.f.chat.id,version:claim.version,fingerprint:'synthetic',route}}));
 const task=s.task('指标下降');
 expect(applicableMethods(s.f.store,task)[0]?.hint).toBeUndefined();
 expect(applicableMethods(s.f.store,{...task,route:{...route,sourceVersion:2}})[0]?.hint).toBeUndefined();
 expect(applicableMethods(s.f.store,{...task,route})[0]?.hint?.next).toBe(claim.text);
 await projectMethods(s.f.store,task,()=>true);
 expect(s.predictions()[0].prompted).toBe(false);
 await projectMethods(s.f.store,{...task,route},()=>true);
 expect(s.predictions()).toMatchObject([{requestId:task.requestId,prompted:true}]);
});
