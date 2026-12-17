import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {AppService} from '../../src/main/service';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {emptyContext} from '../../src/shared/types';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {settledRequest} from '../fixtures/request-completion';
import type {ModelTurnInput,ModelTurnResult} from '../../src/main/cowork/runtime-contracts';

const clean:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const dispose of clean.splice(0))await dispose();});
const answer=(text:string):ModelTurnResult=>({text,calls:[],nativeOutput:[{role:'assistant',content:text}],usage:{inputTokens:1,outputTokens:2}});
const payload=(i:ModelTurnInput)=>JSON.stringify(i.nativeHistory);
async function fixture(branch:(input:ModelTurnInput,side:string,turn:number)=>Promise<ModelTurnResult>){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-debate-')),store=await Store.open(path.join(dir,'test.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>false,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();
 const calls:ModelTurnInput[]=[],counts:Record<string,number>={A:0,B:0};
 const service=new AppService(store,credentials,{} as any,dir,async input=>{
  calls.push(input);
  if(input.tools.length===1&&input.tools[0].name==='workday_skill_read'){
   const skillId=(input.tools[0].parameters.properties as any).skillId.enum[0];
   const args=JSON.stringify({skillId,path:'SKILL.md'}),id=randomUUID();
   return {...answer(''),calls:[{id,name:'workday_skill_read',arguments:args}],nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',id,function:{name:'workday_skill_read',arguments:args}}]}]};
  }
  // Regenerating a completed delivery is a text-only synthesis with no tools.
  if(input.tools.length||input.instructions.includes('对照用户目标和两份修订稿')){
   if(payload(input).includes('生成 Markdown')&&!input.nativeHistory.some(h=>h.role==='tool'&&JSON.stringify(h).includes('final.md'))){
    const name='workday_artifact_write',args=JSON.stringify({name:'final.md',content:'# 汇总报告\\n合并两种方案'}),id=randomUUID();
    return {...answer(''),calls:[{id,name,arguments:args}],nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',id,function:{name,arguments:args}}]}]};
   }
   return answer('合并后的最终报告');
  }
  const side=input.route.modelId;
  return branch(input,side,++counts[side]);
 },{globalSkillRoot:null,globalHarnessRoot:null});
 clean.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 await service.call('knowledge.setAutoMemory',{enabled:false});
 async function register(id:string){
  const s=await service.call('sources.save',{name:'测试'+id,baseUrl:'https://'+id+'.invalid/v1',protocol:id==='A'?'chat-completions':'responses',models:[{id,name:id,supportsTools:id==='A',toolPolicy:id==='B'?'disabled':'auto'}]});
  await service.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:[id]});
  return {sourceId:s.id,modelId:id};
 }
 const model=await register('A'),opponent=await register('B');
 const c=await service.call('conversations.create',{model,projectId:null,date:null});
 const h=await service.call('harness.get',{id:BUILTIN_HARNESS_IDS.adversarial}),version=h.versions.at(-1)!;
 const harness={id:h.id,version:version.version,hash:version.hash};
 const request={conversationId:c.id,model,opponent,context:emptyContext(),harness,text:'比较两种通勤方式，给出预算'};
 return {service,store,request,calls,counts};
}

it('runs both models concurrently per round, exchanges only drafts, then synthesizes one verified answer',async()=>{
 const gate=()=>{
  let resolve!:()=>void;
  const promise=new Promise<void>(r=>{resolve=r;});
  return {promise,resolve};
 };
 const open=[0,0],gates=[gate(),gate()];
 const {service,store,request,calls}=await fixture(async(input,side,n)=>{
  if(++open[n-1]===2)gates[n-1].resolve();
  await gates[n-1].promise;
  return answer('private-'+side+n);
 });
 const sent=await service.call('chat.send',request);
 const result=await settledRequest(service,sent.requestId);
 expect(result.status,result.error).toBe('complete');
 expect(calls.map(i=>i.route.modelId)).toEqual(['A','B','A','B','A','A']);
 for(const input of calls.slice(0,4)){
  expect(input.tools).toEqual([]);
  expect(payload(input)).toContain(request.text);
  expect(input.instructions).not.toContain('private-');
 }
 for(const input of calls.slice(0,2))expect(payload(input)).not.toContain('private-');
 for(const input of calls.slice(2,4)){expect(payload(input)).toContain('private-A1');expect(payload(input)).toContain('private-B1');}
 for(const input of calls.slice(4)){expect(payload(input)).toContain('private-A2');expect(payload(input)).toContain('private-B2');}
 const msg=store.get<any>('messages',result.assistantMessageId);
 expect(msg.content).toBe('合并后的最终报告');
 expect(msg.metrics).toMatchObject({rounds:6,completedRounds:6,usage:{inputTokens:6,outputTokens:12}});
 expect(msg.metrics.activity.filter((a:any)=>a.sourceId===request.opponent.sourceId)).toHaveLength(2);
 const [work]=await service.call('work.list',{conversationId:request.conversationId});
 expect(work).toMatchObject({status:'completed',opponent:request.opponent,usage:{modelCalls:6,inputTokens:6,outputTokens:12}});
 expect(work.plan?.map(s=>s.status)).toEqual(['completed','completed','completed']);
 expect(JSON.stringify(work)).not.toContain('private-');
 const backup=await service.backup();
 expect(JSON.stringify(backup)).not.toContain('private-A1');
 await (service as any).validateBackup(backup);
});

it('rejects missing, identical and unregistered selections before submitting a turn',async()=>{
 const {service,request,calls}=await fixture(async()=>answer('x'));
 await expect(service.call('chat.send',{...request,opponent:undefined})).rejects.toThrow(/两个|模型 B/);
 await expect(service.call('chat.send',{...request,opponent:request.model})).rejects.toThrow(/不同|相同/);
 const s=(await service.call('state.get',{})).sources.find(s=>s.id===request.opponent.sourceId)!;
 await service.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:[]});
 await expect(service.call('chat.send',request)).rejects.toThrow(/登记|配置|对话模型/);
 expect(calls).toHaveLength(0);
 expect(await service.call('work.list',{conversationId:request.conversationId})).toHaveLength(0);
});

it('never merges a partial round and only retries the failed branch',async()=>{
 const {service,request,counts,calls}=await fixture(async(_,side,n)=>answer(side==='B'&&n===1?'  ':side+n));
 const {requestId}=await service.call('chat.send',request);
 expect((await settledRequest(service,requestId)).status).toBe('failed');
 expect(calls).toHaveLength(2);
 const [work]=await service.call('work.list',{conversationId:request.conversationId});
 expect(work.stopReason).toMatch(/模型 B/);
 await service.call('work.resume',{id:work.id});
 expect((await settledRequest(service,requestId)).status).toBe('complete');
 expect(counts).toEqual({A:2,B:3});
});

it('binds scheduled debate to both selected models and pauses on opponent changes',async()=>{
 const {service,request}=await fixture(async(_,side,n)=>answer(side+n));
 const {model,opponent,harness,context}=request;
 const schedule=await service.call('schedules.save',{name:'测试',projectId:null,prompt:request.text,model,opponent,harness,context,spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'},enabled:true});
 expect(schedule).toMatchObject({opponent,opponentVersion:1,enabled:true});
 await (service as any).validateBackup(await service.backup());
 const source=(await service.call('state.get',{})).sources.find(s=>s.id===opponent.sourceId)!;
 await service.call('sources.toggle',{id:source.id,enabled:false,expectedVersion:source.version});
 expect((await service.call('state.get',{})).schedules[0].enabled).toBe(false);
});

it('keeps chat history out of the two branches, delivers a single saved file and reuses the pair for queued turns',async()=>{
 const {service,request,calls,counts}=await fixture(async(_,side,n)=>answer('draft-'+side+n));
 const prior=await service.call('chat.send',{conversationId:request.conversationId,model:request.model,text:'only-in-history',context:emptyContext()});
 expect((await settledRequest(service,prior.requestId)).status).toBe('complete');
 calls.length=0;
 const {requestId}=await service.call('chat.send',{...request,text:'生成 Markdown 报告'});
 const work=(await service.call('work.list',{conversationId:request.conversationId})).find(w=>w.requestId===requestId)!;
 await service.call('chat.enqueue',{workId:work.id,inputId:randomUUID(),text:'补充汇总内容'});
 const result=await settledRequest(service,requestId);
 expect(result.status,result.error).toBe('complete');
 const done=await service.call('work.get',{id:work.id});
 expect(done.artifacts).toMatchObject([{name:'final.md',validation:{status:'valid'}}]);
 await vi.waitFor(async()=>{
  const work=await service.call('work.list',{conversationId:request.conversationId});
  expect(work.filter(w=>w.opponent&&w.status==='completed')).toHaveLength(2);
 },{timeout:4000});
 expect(counts).toEqual({A:4,B:4});
 for(const input of calls.filter(c=>!c.tools.length))expect(payload(input)).not.toContain('only-in-history');
 expect(calls.some(c=>c.route.modelId==='B'&&c.tools.length)).toBe(false);
});

it('allows neither tool calls nor a fabricated success from the second branch',async()=>{
 const {service,request,calls}=await fixture(async(_,side)=>side==='A'?answer('第一份草稿'):{
  ...answer('已保存'),calls:[{id:'invalid',name:'workday_artifact_write',arguments:'{}'}]
 });
 const {requestId}=await service.call('chat.send',request);
 expect((await settledRequest(service,requestId)).status).toBe('failed');
 const [work]=await service.call('work.list',{conversationId:request.conversationId});
 expect(work.artifacts).toEqual([]);
 expect(work.usage.toolCalls).toBe(0);
 expect(calls).toHaveLength(2);
});

it('cancels both in-flight proposals promptly even if a transport ignores the abort signal',async()=>{
 let release!:()=>void;
 const stuck=new Promise<void>(resolve=>{release=resolve;});
 const {service,request,calls}=await fixture(async()=>{await stuck;return answer('late reply');});
 await service.call('chat.send',request);
 await vi.waitFor(()=>expect(calls).toHaveLength(2));
 const [work]=await service.call('work.list',{conversationId:request.conversationId});
 const stop=service.call('work.stop',{id:work.id});
 let settled=false;
 try{
  void stop.then(()=>{settled=true;},()=>{settled=true;});
  await vi.waitFor(()=>expect(settled).toBe(true),{timeout:750});
  expect(calls.every(c=>c.signal.aborted)).toBe(true);
 }finally{
  release();
  await stop;
 }
 const ended=await service.call('work.get',{id:work.id});
 expect(ended.status).toBe('stopped');
 expect(ended.events.some(e=>e.type==='proposal')).toBe(false);
 expect(calls).toHaveLength(2);
});

it('resumes at the interrupted peer revision, then only regenerates final delivery',async()=>{
 const {service,request,calls,counts}=await fixture(async(_,side,n)=>answer(side==='A'&&n===2?'':'saved-'+side+n));
 const sent=await service.call('chat.send',request);
 expect((await settledRequest(service,sent.requestId)).status).toBe('failed');
 const [work]=await service.call('work.list',{conversationId:request.conversationId});
 await service.call('work.resume',{id:work.id});
 expect((await settledRequest(service,sent.requestId)).status).toBe('complete');
 expect(counts).toEqual({A:3,B:2});
 const retry=await service.call('chat.retry',{conversationId:request.conversationId,userMessageId:sent.userMessageId});
 const result=await settledRequest(service,retry.requestId);
 expect(result.status,result.error).toBe('complete');
 expect(counts).toEqual({A:3,B:2});
 expect(payload(calls.at(-1)!)).toContain('saved-A3');
 expect(payload(calls.at(-1)!)).toContain('saved-B2');
});

it('runs a saved schedule with both selected models without an interactive prompt',async()=>{
 const {service,request,counts}=await fixture(async(_,side,n)=>answer(side+n));
 const {model,opponent,harness,context}=request;
 const schedule=await service.call('schedules.save',{name:'双模型定时交付',projectId:null,prompt:request.text,model,opponent,harness,context,spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'}});
 await service.call('schedules.run',{id:schedule.id,triggerId:randomUUID()});
 await vi.waitFor(async()=>expect((await service.call('schedules.runs',{id:schedule.id}))[0]?.status).toBe('success'));
 expect(counts).toEqual({A:2,B:2});
});
