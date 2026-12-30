import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../../src/main/storage/store';
import {WorkCoordinator,type WorkHost} from '../../src/main/cowork/work-coordinator';
import {builtinHarnesses,harnessHash} from '../../src/main/cowork/harness-validator';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0))await fn();});
const plan='{"steps":["整理数据","交付报告"]}';
const otherSource='a8f8c232-a7bb-416b-acc9-66848b0b3f03';
const evidence='{"status":"completed","result":"共有 3 个样本"}';
async function fixture(otherAuthor=false,adversarial=false,adaptiveGoal?:string){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wd-plan-')),store=await Store.open(path.join(dir,'test.sqlite'));
 cleanup.push(async()=>{store.close();await fs.rm(dir,{recursive:true,force:true});});
 const service=new WorkCoordinator(store,dir,()=>{}),standard=builtinHarnesses()[adversarial?1:0],v=adaptiveGoal?standard.versions.at(-1)!:standard.versions[1];
 const goal=adaptiveGoal??'整理样本并汇报',model={sourceId:'source',modelId:'model'};
 const author=v.graph.nodes.find(node=>node.type==='agent');
 if(otherAuthor&&author?.type==='agent')author.model={sourceId:otherSource,modelId:'model'};
 const {id}=await store.transaction(()=>service.create({conversationId:'c',requestId:'r',userMessageId:'u',assistantMessageId:'a',goal,model,projectId:null,sourceVersion:1,
  harness:{ref:{id:standard.id,version:v.version,hash:harnessHash(v.graph)},graph:v.graph,name:standard.name}},()=>({configVersion:1})));
 const work=()=>service.get(id),statuses=()=>work().plan?.map(s=>s.status);
 const execute=vi.fn(async()=>'ok'),stream:string[]=[],calls:ModelTurnInput[]=[],progress:unknown[]=[];
 const host:WorkHost={authorize:async()=>{},resolve:()=>({baseUrl:'',secret:''}),instructions:'任务',messages:[{role:'user',content:[{type:'text',text:goal}]}],
  tools:['workday_plan_update','workday_knowledge'].map(name=>({name,parameters:{type:'object',properties:{}},description:'fixture',effect:'read'})),
  execute,onDelta:async text=>{stream.push(text);}};
 async function run(...answers:(string|Error)[]){
  return service.run(id,new AbortController().signal,{...host,runModel:async input=>{
   calls.push(input);progress.push(statuses());const text=answers.shift();if(text instanceof Error)throw text;
   if(!text)throw Error('unexpected turn');
   await input.onDelta?.(text);return {text,calls:[],nativeOutput:[{role:'assistant',content:text}]};
  }});
 }
 return {service,id,work,statuses,host,execute,stream,calls,progress,run};
}

it.each(['schedule','v3'])('goal alignment keeps the legacy planning protocol for %s',async kind=>{
 const f=await fixture(false,false,'/对齐 先检查数据，再交付表格');
 await f.service.update(f.id,w=>{
  if(kind==='schedule')w.runtime.scheduled=true;
  else{
   const {version,hash,graph}=builtinHarnesses()[0].versions[2];
   w.harness={...w.harness,ref:{...w.harness.ref,version,hash},graph};
  }
 });
 expect((await f.run(plan,evidence,'完成')).work.status).toBe('completed');
 expect(f.calls[0].instructions).not.toContain('"summary"');
 expect(f.work().alignment).toBeUndefined();
});

it('goal alignment cannot be paused between saving a question and publishing its status',async()=>{
 const f=await fixture(false,false,'/对齐 核对会议记录');
 const next=JSON.stringify({summary:'交付表格',criteria:['表格可读'],steps:['交付表格']});
 await expect(f.run(next)).rejects.toMatchObject({question:{kind:'goal_confirm'}});
 await f.service.update(f.id,w=>{w.status='running';});
 await expect(f.service.state(f.id,'paused')).rejects.toThrow();
 expect(f.work().runtime.goalWait?.question.kind).toBe('goal_confirm');
});

it.each(['failed','waiting_user'] as const)('goal alignment honors new holds after %s',async status=>{
 const f=await fixture(false,false,'整理本周事项');
 if(status==='failed')await expect(f.run(Error('offline'))).rejects.toThrow('offline');
 else{
  f.host.verify=async()=>['缺少核验'];
  expect((await f.run('初稿')).work.status).toBe('waiting_user');
 }
 await f.service.steer(f.id,'correction','纠正：等我确认再做');
 await f.service.prepareResume(f.id);
 const next=JSON.stringify({summary:'交付表格',criteria:['表格可读'],steps:['交付表格']});
 await expect(f.run(next)).rejects.toMatchObject({question:{kind:'goal_confirm'}});
 expect(f.calls.at(-1)?.tools).toEqual([]);
});

it('goal alignment keeps completed work and replaces only unfinished steps on correction',async()=>{
 const f=await fixture(false,false,'先整理数据，再画图，最后汇报');
 const initial=JSON.stringify({summary:'图表报告',steps:['整理数据','画图','交付报告'],criteria:['包含图表']});
 await expect(f.run(initial,evidence,Error('pause'))).rejects.toThrow('pause');
 expect(f.statuses()).toEqual(['completed','running','pending']);
 await f.service.update(f.id,w=>{w.status='paused';});
 await f.service.steer(f.id,'correction','纠正：不画图，只交付表格');
 await f.service.prepareResume(f.id);
 const next=JSON.stringify({summary:'交付表格',criteria:['表格可读'],steps:['交付表格']});
 const out=await f.run(next,'表格有 3 个样本。');
 expect(out.work.status).toBe('completed');
 expect(out.work.plan?.map(s=>s.title)).toEqual(['整理数据','交付表格']);
 expect(out.work.alignment).toMatchObject({revision:2,summary:'交付表格'});
 expect(f.calls).toHaveLength(5);
 expect(JSON.stringify(f.calls.at(-1))).toContain('表格可读');
});
it.each([false,true])('retries only the rejected author without redoing the decision or completed steps (planned=%s)',async planned=>{
 const f=await fixture(false,false,planned?'先列计划再汇报':'解释一下这个词');
 f.host.verify=async()=>['缺少依据'];
 const out=await f.run(...(planned?[plan,evidence]:[]),'初稿');
 expect(out.work.status).toBe('waiting_user');
 await f.service.prepareResume(f.id);
 f.host.verify=async()=>[];
 expect((await f.run('修正')).work.status).toBe('completed');
 expect(f.calls.at(-1)?.instructions).toContain('缺少依据');
 expect(f.calls).toHaveLength(planned?4:2);
 expect(f.work().events.filter(e=>e.nodeId==='decision')).toHaveLength(1);
 expect(f.statuses()).toEqual(planned?['completed','completed']:undefined);
});
it('replans invalid structured output without rerouting or falling back to direct execution',async()=>{
 const f=await fixture(false,false,'先列计划再汇报');
 await expect(f.run('bad plan')).rejects.toMatchObject({code:'HARNESS_PLAN'});
 await f.service.prepareResume(f.id);
 await f.run(plan,evidence,'结果');
 expect(f.work().events.filter(e=>e.nodeId==='decision')).toHaveLength(1);
 expect(f.statuses()).toEqual(['completed','completed']);
});
it('holds unapproved answers, reuses completed writes during repair, and resumes with the latest rejected draft',async()=>{
 const f=await fixture(false,true),reviews:string[]=[],attempts:string[]=[];
 f.host.tools.push({name:'save',effect:'external',parameters:{type:'object',properties:{}},description:'fixture'});
 let turn=0;
 f.host.runModel=async input=>{
  const answer=async(text:string)=>{
   await input.onDelta?.(text);
   return {text,calls:[],nativeOutput:[{role:'assistant',content:text}]};
  };
  if(input.instructions.includes('你是流程规划节点'))return answer('{"steps":["交付报告"]}');
  if(input.instructions.includes('candidateHash')){
   const candidateHash=f.work().runtime.graph!.candidate!.hash;
   reviews.push(JSON.stringify(input.nativeHistory));
   expect(input.tools.every(t=>t.effect==='read')).toBe(true);
   const ok={pass:true,evidence:'核对原文第 1 行'};
   return answer(JSON.stringify({candidateHash,checks:{requirements:ok,correctness:ok,edgeCases:reviews.length===3?ok:{pass:false,evidence:'遗漏第 '+reviews.length+' 组',fix:'补上空组'}}}));
  }
  if(++turn%2){
   attempts.push(JSON.stringify(input.nativeHistory));
   const id='save-'+turn;
   return {text:'',calls:[{id,name:'save',arguments:'{}'}],nativeOutput:[{type:'function_call',call_id:id,name:'save',arguments:'{}'}]};
  }
  return answer('第 '+attempts.length+' 稿');
 };
 const execute=()=>f.service.run(f.id,new AbortController().signal,f.host);
 const paused=await execute();
 expect(paused.work.status).toBe('waiting_user');expect(paused.text).toBe('');
 expect(f.stream).toEqual([]);expect(f.execute).toHaveBeenCalledTimes(1);
 expect(reviews).toHaveLength(2);expect(paused.work.stopReason).toContain('遗漏第 2 组');
 await f.service.prepareResume(f.id);
 const final=await execute();
 expect(attempts[2]).toContain('第 2 稿');expect(attempts[2]).toContain('遗漏第 2 组');
 expect(reviews[2]).not.toContain('第 1 稿');expect(reviews[2]).toContain('第 3 稿');
 expect(final.text).toBe('第 3 稿');expect(final.work.status).toBe('completed');
 expect(f.execute).toHaveBeenCalledTimes(1);expect(f.statuses()).toEqual(['completed']);
});
it('plans from user input without business tools, runs one item at a time and publishes only the final answer',async()=>{
 const f=await fixture();const out=await f.run(plan,evidence,'报告完成');
 expect(f.calls).toHaveLength(3);
 expect(f.calls[0].tools).toEqual([]);expect(JSON.stringify(f.calls[0].nativeHistory)).toContain('整理样本并汇报');
 expect(f.calls[1].tools.map(t=>t.name)).toEqual(['workday_knowledge']);
 expect(JSON.stringify(f.calls[2].nativeHistory)).toContain('3 个样本');
 expect(f.progress).toEqual([undefined,['running','pending'],['completed','running']]);
 expect(f.statuses()).toEqual(['completed','completed']);expect(out.text).toBe('报告完成');expect(f.stream).toEqual(['报告完成']);
 expect(f.work().usage.modelCalls).toBe(3);
});
it.each([1,2])('requires an actual delivery and a successful reviewer read when saved in round %i',async savedAt=>{
 const f=await fixture(false,true),repairs:string[]=[];
 await f.service.update(f.id,w=>{w.deliverable={format:'markdown',required:true};});
 const name='workday_artifact_read';
 f.host.tools.push({name,effect:'read',parameters:{type:'object',properties:{artifactId:{type:'string'}},required:['artifactId']},description:'fixture'});
 f.host.execute=async(_,args)=>JSON.stringify(await f.service.artifacts.read(f.id,f.service.artifact(f.id,String(args.artifactId))));
 let read=false;
 f.host.runModel=async input=>{
  const answer=(text:string)=>({text,calls:[],nativeOutput:[{role:'assistant',content:text}]});
  if(input.instructions.includes('你是流程规划节点'))return answer('{"steps":["保存报告"]}');
  if(!input.instructions.includes('candidateHash')){
   repairs.push(JSON.stringify(input.nativeHistory));
   if(repairs.length===savedAt)await f.service.write(f.id,{name:'report.md',content:'# 报告\n三份样本'});
   return answer('已保存报告');
  }
  const candidate=f.work().runtime.graph!.candidate!;
  if(repairs.length===2&&!read){
   read=true;
   const args=JSON.stringify({artifactId:candidate.artifacts[0].id});
   return {text:'',calls:[{id:'read',name,arguments:args}],nativeOutput:[{type:'function_call',call_id:'read',name,arguments:args}]};
  }
  const ok={pass:true,evidence:'报告包含样本数'};
  return answer(JSON.stringify({candidateHash:candidate.hash,checks:{requirements:ok,correctness:ok,edgeCases:ok}}));
 };
 const r=await f.service.run(f.id,new AbortController().signal,f.host);
 expect(repairs[1]).toContain(savedAt===1?'评审未读取':'尚未保存');
 expect(r.work.status).toBe('completed');expect(read).toBe(true);
});
it.each(['not a plan','{"steps":[]}','{"steps":["  "]}','{"steps":["a"," a "]}','{"steps":[{"title":"伪造","status":"completed"}]}',JSON.stringify({steps:Array.from({length:21},(_,i)=>String(i))})])('rejects malformed or unbounded plans %# before dispatch',async bad=>{
 const f=await fixture();await expect(f.run(bad)).rejects.toMatchObject({code:'HARNESS_PLAN'});
 expect(f.execute).not.toHaveBeenCalled();expect(f.statuses()).toBeUndefined();expect(f.work().status).toBe('failed');
 await f.service.prepareResume(f.id);await f.run('{"steps":["一次回答"]}','回答');expect(f.statuses()).toEqual(['completed']);
});
it('never infers a successful intermediate step from arbitrary prose',async()=>{
 const f=await fixture();await expect(f.run(plan,'还没完成')).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.statuses()).toEqual(['running','pending']);expect(f.calls).toHaveLength(2);
 await f.service.prepareResume(f.id);await f.run(evidence,'报告');expect(f.statuses()).toEqual(['completed','completed']);
});
it('keeps a blocked delivery pending and never prints an internal receipt in the chat',async()=>{
 const f=await fixture();
 await expect(f.run(plan,evidence,'{"status":"blocked","reason":"需要用户提供原始记录"}')).rejects.toMatchObject({code:'HARNESS_STEP'});
 expect(f.statuses()).toEqual(['completed','running']);expect(f.work().stopReason).toBe('需要用户提供原始记录');
 expect(f.stream).toEqual([]);
});
it('still delivers a requested JSON answer intact',async()=>{
 const f=await fixture();const answer='{"count":3}';
 const out=await f.run(plan,evidence,answer);
 expect(out.text).toBe(answer);expect(f.stream.join('')).toBe(answer);
});
it('keeps earlier source history out of a checklist that will go to a different author model source',async()=>{
 const f=await fixture(true);
 f.host.messages.unshift({role:'user',content:[{type:'text',text:'PRIOR_SOURCE_ONLY'}]});
 await f.run(plan,evidence,'报告');
 expect(f.calls.map(c=>c.route.sourceId)).toEqual(['source',otherSource,otherSource]);
 expect(f.calls.some(c=>JSON.stringify(c.nativeHistory).includes('PRIOR_SOURCE_ONLY'))).toBe(false);
});
it('goal alignment interrupts a running author, waits again and never repeats a settled write',async()=>{
 const f=await fixture(false,false,'先保存数据，再交付报告');
 f.host.tools.push({name:'save',effect:'external',parameters:{type:'object',properties:{}},description:'fixture'});
 const initial=JSON.stringify({summary:'报告',steps:['保存数据','生成报告'],criteria:['有摘要']});
 const revised=JSON.stringify({summary:'表格',steps:['交付表格'],criteria:['只含表格']});
 const events=[initial,'save',evidence,'redirect',revised,'save','表格已交付'];
 f.host.runModel=async input=>{
  const text=events.shift()!;
  if(text==='save'){
   const id='call-'+events.length;
   return {text:'',calls:[{id,name:'save',arguments:'{}'}],nativeOutput:[{type:'function_call',call_id:id,name:'save',arguments:'{}'}]};
  }
  if(text==='redirect')await f.service.steer(f.id,'edit','纠正：只要表格，等我确认再做',true);
  if(text===revised)expect(input.tools).toEqual([]);
  return {text,calls:[],nativeOutput:[{role:'assistant',content:text}]};
 };
 const run=()=>f.service.run(f.id,new AbortController().signal,f.host);
 await expect(run()).rejects.toMatchObject({question:{kind:'goal_confirm'}});
 expect(f.execute).toHaveBeenCalledOnce();
 const w=f.service.public(f.work());
 expect(w.alignment?.summary).toBe('表格');
 await f.service.prepareResume(f.id,undefined,{questionId:w.question!.id,answer:'按这个做'});
 expect((await run()).work.status).toBe('completed');
 expect(f.execute).toHaveBeenCalledOnce();
 expect(f.work().plan?.map(s=>s.title)).toEqual(['保存数据','交付表格']);
});

it('shares committed tool receipts across steps so duplicate writes are not issued twice',async()=>{
 const f=await fixture();
 f.host.tools.push({name:'save',effect:'external',parameters:{type:'object',properties:{}},description:'fixture'});
 const events=[plan,'save',evidence,'save','已交付'];
 f.host.runModel=async()=>{
  const text=events.shift()!;
  if(text==='save'){
   const id='call-'+events.length;
   return {text:'',calls:[{id,name:'save',arguments:'{}'}],nativeOutput:[{type:'function_call',call_id:id,name:'save',arguments:'{}'}]};
  }
  return {text,calls:[],nativeOutput:[{role:'assistant',content:text}]};
 };
 await f.service.run(f.id,new AbortController().signal,f.host);
 expect(f.execute).toHaveBeenCalledOnce();expect(f.work().usage.toolCalls).toBe(1);
 expect(f.statuses()).toEqual(['completed','completed']);
});
it('resumes the interrupted step, retaining completed steps, and retries only the failed delivery on verification failure',async()=>{
 const f=await fixture();await expect(f.run(plan,evidence,Error('offline'))).rejects.toThrow();
 expect(f.statuses()).toEqual(['completed','running']);await f.service.prepareResume(f.id);
 f.host.verify=async()=>['缺少依据'];expect((await f.run('初稿')).work.status).toBe('waiting_user');
 expect(f.statuses()).toEqual(['completed','running']);await f.service.prepareResume(f.id);
 f.host.verify=async()=>[];await f.run('修正');
 expect(f.calls).toHaveLength(5);expect(f.calls.at(-1)?.instructions).toContain('缺少依据');
 expect(f.statuses()).toEqual(['completed','completed']);
});
