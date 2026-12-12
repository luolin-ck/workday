import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,identity} from '../fixtures/chat-service';
import {recordFindings,handbookView,type PredictionRecord,type SourceRecord} from '../../src/main/cowork/handbook';
import {applicableMethods} from '../../src/main/cowork/handbook-routing';
import {enableTrial,endTrial,evaluationReference} from '../../src/main/cowork/handbook-trial';
import type {MethodFinding} from '../../src/shared/handbook';
import type {Message} from '../../src/shared/types';

it('requires a current blind result and independent, unprompted deliverables even if an operator split a case',async()=>{
 const f=await fixture();
 const decision:MethodFinding={caseTitle:'检查报告',deliverable:'base.csv',scenario:'报表整理',kind:'action',text:'先核对分母',trigger:'报表',skip:'',origin:'observed',scope:'case',alternatives:[],reason:null,outcome:null,evidence:[]};
 const training='base.csv，本次先核对分母';
 const first:Message={id:randomUUID(),requestId:randomUUID(),conversationId:f.chat.id,role:'user',content:training,status:'complete',createdAt:new Date().toISOString()};
 await f.store.transaction(()=>{f.store.put('messages',first);recordFindings(f.store,null,f.chat.id,[{...decision,evidence:[{messageId:first.id,quote:training}]}]);});
 const claim=handbookView(f.store).claims[0],ref=evaluationReference(f.store,claim.id,claim.version);
 const route={sourceId:f.model.sourceId,sourceVersion:1,modelId:f.model.modelId};
 const bundle={lock:{config:{synthetic:true,model:route.modelId,route,versions:{personal:claim.id+'@'+claim.version},memory:{D:[ref]}},fingerprint:'a'.repeat(64)},key:{},review:{}};
 await expect(f.store.transaction(()=>enableTrial(f.store,claim.id,claim.version,f.chat.id,bundle))).rejects.toThrow('真实盲测');
 bundle.lock.config.synthetic=false;
 // The standalone evaluation tests score complete blinded packets. This fixture isolates the local evidence gate.
 const evaluator=require('../../scripts/evaluation/handbook.cjs');
 const score=vi.spyOn(evaluator,'score').mockReturnValue({stage:'pending'});
 await expect(f.store.transaction(()=>enableTrial(f.store,claim.id,claim.version,f.chat.id,bundle))).rejects.toThrow('尚未放行');
 score.mockReturnValue({stage:'pilot-ready'});
 async function actual(file:string,prompted:boolean){
  const c=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
  const quote=file+' 我选择先核对分母',answer={...first,id:randomUUID(),requestId:randomUUID(),conversationId:c.id,content:quote};
  await f.store.transaction(()=>{
   f.store.put('messages',answer);
   recordFindings(f.store,null,c.id,[{...decision,scenario:'独立任务',deliverable:file,evidence:[{messageId:answer.id,quote}]}]);
   const evidence=f.store.list<SourceRecord>('handbookSources').find(s=>s.messageId===first.id)!;
   const origin=identity();
   const prediction:PredictionRecord={...origin,createdAt:'2020-01-01T00:00:00.000Z',projectId:null,caseId:null,claimId:claim.id,claimVersion:claim.version,conversationId:c.id,userMessageId:first.id,requestId:randomUUID(),outcome:'matched',prompted,
    trainingCaseIds:[...claim.caseIds],trainingFamilies:[evidence.family!],decisionMessageId:answer.id};
   f.store.put('handbookPredictions',prediction);
  });
 }
 const start=()=>f.store.transaction(()=>enableTrial(f.store,claim.id,claim.version,f.chat.id,bundle));
 await actual('next.csv',false);await actual('next.csv',false);await actual('other.csv',true);
 await expect(start()).rejects.toThrow('两个独立交付物');
 await actual('third.csv',false);expect(await start()).toBe(true);
 const active=handbookView(f.store).claims.find(c=>c.id===claim.id)!;
 const task={route,conversationId:f.chat.id,projectId:null,requestId:randomUUID(),userMessageId:randomUUID(),text:'新报表待整理'};
 expect(applicableMethods(f.store,task).find(h=>h.claim.id===claim.id)?.hint?.next).toBe('先核对分母');
 const other=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 expect(applicableMethods(f.store,{...task,conversationId:other.id}).find(h=>h.claim.id===claim.id)?.hint).toBeUndefined();
 await f.store.transaction(()=>endTrial(f.store,claim.id,active.version));
 expect(applicableMethods(f.store,task).find(h=>h.claim.id===claim.id)?.hint).toBeUndefined();
});
