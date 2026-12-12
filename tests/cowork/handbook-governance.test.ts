import {expect, it} from 'vitest';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {fixture, identity, done} from '../fixtures/chat-service';
import type {MethodFinding} from '../../src/shared/handbook';
import type {Message} from '../../src/shared/types';
import {emptyContext} from '../../src/shared/types';
import {recordFindings, handbookView} from '../../src/main/cowork/handbook';
import {applicableMethods, projectMethods, resolvePredictions} from '../../src/main/cowork/handbook-routing';

const sample:Omit<MethodFinding,'evidence'>={caseTitle:'指标核对',deliverable:'pilot.csv',scenario:'指标分析',kind:'action',text:'先校准分母',trigger:'指标下降',skip:'分母已核实',origin:'declared',scope:'project',alternatives:['直接分渠道'],reason:null,outcome:null};
type F=Awaited<ReturnType<typeof fixture>>;
async function seed(f:F,fields:Partial<typeof sample>={},chat=f.chat,quote='以后在 pilot.csv 指标下降时先校准分母；分母已核实时直接分渠道'){
 const m:Message={id:randomUUID(),requestId:randomUUID(),conversationId:chat.id,role:'user',status:'complete',content:quote,createdAt:new Date().toISOString()};
 const finding={...sample,...(fields.origin==='observed'?{}:{text:quote}),...fields,evidence:[{messageId:m.id,quote}]};
 await f.store.transaction(()=>{f.store.put('messages',m);recordFindings(f.store,chat.projectId,chat.id,[finding,finding]);});
 return {m,finding};
}
const task=(f:F,text:string)=>({conversationId:f.chat.id,projectId:f.chat.projectId,requestId:randomUUID(),userMessageId:randomUUID(),text});

it('deduplicates a replay, retains independent support, and stops a rejected attribution from returning',async()=>{
 const f=await fixture(),a=await seed(f);
 const b=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 const other=await seed(f,{},b);
 const view=()=>handbookView(f.store);
 expect(view().claims).toHaveLength(1);expect(view().cases).toHaveLength(1);expect(view().sources).toHaveLength(2);
 const source=view().sources.find(s=>s.messageId===a.m.id)!;
 await f.service.call('knowledge.withdrawSource',{sourceId:source.id,expectedVersion:source.version});
 expect(view().sources.map(s=>s.messageId)).toEqual([other.m.id]);
 const claim=view().claims[0];
 await f.service.call('knowledge.reviseClaim',{claimId:claim.id,expectedVersion:claim.version,action:'reject'});
 await expect(f.service.call('knowledge.reviseClaim',{claimId:claim.id,expectedVersion:claim.version,action:'adopt'})).rejects.toThrow('刷新');
 await f.store.transaction(()=>recordFindings(f.store,null,f.chat.id,[a.finding]));
 expect(view().claims[0].status).toBe('rejected');
 expect(applicableMethods(f.store,task(f,'指标下降'))).toEqual([]);
});

it('keeps historical handbook instructions out of later author turns and honors exclusions and withdrawal',async()=>{
 const f=await fixture();await seed(f);
 expect(applicableMethods(f.store,task(f,'指标下降，分母已核实'))).toEqual([]);
 expect(applicableMethods(f.store,task(f,'这次改用别的方法，指标下降'))).toEqual([]);
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'指标下降，请分析',context:emptyContext()});
 await done(f,sent);
 expect(f.host.nativeTurns.some(t=>t.instructions.includes('先校准分母'))).toBe(false);
 const v=handbookView(f.store);expect(v.predictions).toEqual([]);
 expect(JSON.stringify(f.store.get<any>('requests',sent.requestId).snapshot)).not.toContain('先校准分母');
 await f.service.call('knowledge.reviseClaim',{claimId:v.claims[0].id,expectedVersion:v.claims[0].version,action:'exception',caseId:v.cases[0].id});
 expect(applicableMethods(f.store,task(f,'pilot.csv 指标下降'))).toEqual([]);
 const s=v.sources[0];await f.service.call('knowledge.withdrawSource',{sourceId:s.id,expectedVersion:s.version});
 expect(handbookView(f.store)).toEqual({claims:[],cases:[],sources:[],predictions:[]});
});

it('allows only the separately authorized shared wording into a different project and rechecks source access',async()=>{
 const f=await fixture();await seed(f);
 const p={...identity(),name:'Second',description:'',directory:null,archived:false};
 await f.store.transaction(()=>f.store.put('projects',p));
 const chat=await f.service.call('conversations.create',{projectId:p.id,date:null,model:f.model});
 const input={...task(f,'分析共同指标'),conversationId:chat.id,projectId:p.id};
 expect(await projectMethods(f.store,input,()=>true)).toBe('');
 const c=handbookView(f.store).claims[0];
 await expect(f.service.call('knowledge.reviseClaim',{claimId:c.id,expectedVersion:c.version,action:'global'})).rejects.toThrow('另写');
 await f.service.call('knowledge.reviseClaim',{claimId:c.id,expectedVersion:c.version,action:'global',sharedText:'核对计量单位',sharedTrigger:'共同指标'});
 const context=await projectMethods(f.store,input,()=>true);
 expect(context).toContain('核对计量单位');expect(context).not.toContain('先校准分母');expect(context).not.toContain('pilot.csv');
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,archived:true}));
 expect(await projectMethods(f.store,input,()=>true)).toBe('');
 expect(handbookView(f.store).claims).toEqual([]);
 const backup=await f.service.backup();expect(backup.rows.handbookClaims).toEqual([]);
});

it('keeps an observed choice in shadow on another task and scores only a later explicit decision',async()=>{
 const f=await fixture();await seed(f,{origin:'observed',scope:'case'});
 const trigger=task(f,'新的项目交付任务，指标下降');
 expect(await projectMethods(f.store,trigger,()=>true)).toBe('');
 let v=handbookView(f.store);expect(v.predictions).toHaveLength(1);
 expect(v.predictions[0]).toMatchObject({outcome:'pending',prompted:false});
 const m:Message={id:randomUUID(),requestId:randomUUID(),conversationId:f.chat.id,role:'user',content:'本次直接分渠道',status:'complete',createdAt:new Date(Date.now()+1000).toISOString()};
 await f.store.transaction(()=>{f.store.put('messages',m);const findings:MethodFinding[]=[{...sample,deliverable:'next.csv',origin:'observed',text:'直接分渠道',evidence:[{messageId:m.id,quote:m.content}]}];resolvePredictions(f.store,f.chat.id,findings);recordFindings(f.store,null,f.chat.id,findings);});
 expect(handbookView(f.store).predictions[0].outcome).toBe('missed');expect(handbookView(f.store).claims[0].status).toBe('candidate');
});

it('restores handbook evidence and opt-out, accepts an older backup, and refuses detached citations',async()=>{
 const f=await fixture();await seed(f);await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const backup=await f.service.backup();expect(backup.version).toBe(6);
 expect(backup.rows.settings).toContainEqual({id:'knowledge-memory',enabled:false});
 await (f.service as any).validateBackup(structuredClone(backup));
 f.backup(path.join(f.dir,'handbook.json'));
 await f.service.call('data.backup',{});
 const preview=await f.service.call('data.validate',{});
 const restored=await f.service.call('data.restoreCopy',{token:preview!.token});
 const copy=await Store.open(path.join(restored.path,'workday.sqlite'));
 try{
  expect(handbookView(copy).claims.map(c=>c.text)).toEqual(handbookView(f.store).claims.map(c=>c.text));
  expect(copy.get('settings','knowledge-memory')).toEqual({id:'knowledge-memory',enabled:false});
 }finally{copy.close();}
 const tampered=structuredClone(backup);tampered.rows.handbookSources[0].quote='伪造原话';
 const {createHash}=await import('node:crypto');
 const sign=(b:any)=>{const {sha256,...body}=b;return createHash('sha256').update(JSON.stringify(body)).digest('hex');};
 tampered.sha256=sign(tampered);
 await expect((f.service as any).validateBackup(tampered)).rejects.toThrow('手册');
 const old=structuredClone(backup);old.version=4;
 for(const key of ['handbookCases','handbookSources','handbookClaims','handbookPredictions','distillations'])delete (old.rows as any)[key];
 old.sha256=sign(old);await (f.service as any).validateBackup(old);expect(old.rows.handbookClaims).toEqual([]);
});
