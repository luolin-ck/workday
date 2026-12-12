import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,identity} from '../fixtures/chat-service';
import {handbookView,recordFindings} from '../../src/main/cowork/handbook';
import type {HandbookCase,MethodFinding} from '../../src/shared/handbook';
import type {Conversation,Message} from '../../src/shared/types';

type Fixture=Awaited<ReturnType<typeof fixture>>;
async function seed(f:Fixture,chat:Conversation,file:string){
 const quote=file+' 先核对输入行数。';
 const message:Message={id:randomUUID(),conversationId:chat.id,requestId:randomUUID(),role:'user',status:'complete',content:quote,createdAt:new Date().toISOString()};
 const finding:MethodFinding={caseTitle:'核对 '+file,deliverable:file,scenario:'数据检查',kind:'action',text:'先核对输入行数',trigger:'行数',skip:'',
  origin:'observed',scope:'case',alternatives:[],reason:null,outcome:null,evidence:[{messageId:message.id,quote}]};
 await f.store.transaction(()=>{f.store.put('messages',message);recordFindings(f.store,chat.projectId,chat.id,[finding]);});
 return finding;
}
const pair=(a:HandbookCase,b:HandbookCase)=>({caseId:a.id,expectedVersion:a.version,targetCaseId:b.id,targetVersion:b.version});

it('merges and splits actual cases while preserving source links, exclusions, frozen predictions and manual filing on replay',async()=>{
 const f=await fixture(),other=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 await seed(f,f.chat,'first.csv');const original=await seed(f,other,'second.csv');
 const read=()=>handbookView(f.store);
 const [a,b]=read().cases,claim=read().claims[0],ids=read().sources.map(s=>s.id).sort();
 await f.service.call('knowledge.reviseClaim',{claimId:claim.id,expectedVersion:claim.version,action:'exception',caseId:b.id});
 const pred={...identity(),claimId:claim.id,claimVersion:read().claims[0].version,caseId:b.id,projectId:null,requestId:randomUUID(),userMessageId:randomUUID(),conversationId:other.id,outcome:'pending',prompted:false};
 await f.store.transaction(()=>f.store.put('handbookPredictions',pred));
 await f.service.call('knowledge.organizeCase',pair(b,a));
 expect(read().cases).toMatchObject([{id:a.id,deliverable:'first.csv'}]);
 expect(read().sources.map(s=>s.id).sort()).toEqual(ids);
 expect(read().sources.every(s=>s.caseId===a.id)).toBe(true);
 expect(read().claims[0]).toMatchObject({caseIds:[a.id],excludedCaseIds:[a.id]});
 expect(read().predictions).toMatchObject([{id:pred.id,outcome:'unknown',caseId:a.id}]);
 await f.store.transaction(()=>recordFindings(f.store,null,other.id,[original]));
 expect(read().cases).toHaveLength(1);
 const merged=read().cases[0];
 await f.service.call('knowledge.organizeCase',{caseId:a.id,expectedVersion:merged.version,conversationId:other.id,title:'第二份校验',deliverable:'新名称.csv'});
 const split=read().cases.find(c=>c.id!==a.id)!;
 expect(split).toMatchObject({title:'第二份校验',deliverable:'新名称.csv',conversationIds:[other.id]});
 expect(read().cases.find(c=>c.id===a.id)?.conversationIds).toEqual([f.chat.id]);
 expect(read().claims[0].excludedCaseIds.sort()).toEqual([a.id,split.id].sort());
 expect(read().sources.find(s=>s.messageId===original.evidence[0].messageId)?.caseId).toBe(split.id);
 await f.store.transaction(()=>recordFindings(f.store,null,other.id,[original]));
 expect(read().cases).toHaveLength(2);expect(read().sources.map(s=>s.id).sort()).toEqual(ids);
});

it('rejects stale versions, incompatible scopes and splitting a single-chat case without changing its evidence',async()=>{
 const f=await fixture();
 await seed(f,f.chat,'first.csv');await seed(f,f.chat,'second.csv');
 const p={...identity(),name:'另一项目',description:'',directory:null,archived:false};
 await f.store.transaction(()=>f.store.put('projects',p));
 const other=await f.service.call('conversations.create',{projectId:p.id,date:null,model:f.model});await seed(f,other,'outside.csv');
 const before=handbookView(f.store),[a,b,c]=before.cases;
 await expect(f.service.call('knowledge.organizeCase',{...pair(a,b),targetVersion:b.version+1})).rejects.toThrow('刷新');
 await expect(f.service.call('knowledge.organizeCase',pair(a,c))).rejects.toThrow('同一项目');
 await expect(f.service.call('knowledge.organizeCase',{caseId:a.id,expectedVersion:a.version,conversationId:f.chat.id,title:'拆分',deliverable:'other.csv'})).rejects.toThrow('对话');
 expect(handbookView(f.store)).toEqual(before);
});
