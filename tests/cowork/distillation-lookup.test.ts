import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,done,identity} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

it.each(['chat','schedule'])('%s finds a synthesized workflow on demand, and withdraws it when its source is archived',async mode=>{
 const f=await fixture();
 const source=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 const quote='先用一份样本核对指标，再处理余下数据。';
 const message={id:randomUUID(),requestId:randomUUID(),conversationId:source.id,role:'user',content:quote,status:'complete',createdAt:new Date().toISOString()};
 const note={...identity(),projectId:null,conversationId:source.id,kind:'workflow',title:'抽样核对指标',routeHash:'a'.repeat(64),
  steps:[{text:'先核对样本，再处理全部数据。',evidence:[{messageId:message.id,quote}]}]};
 const entry={...identity(),projectId:null,category:'数据分析',topic:'抽样核对',title:'批量核对之前，先看一个样本',
  lead:'一个样本足以暴露部分口径差异。',sections:[{heading:'先小后大',body:'先检验样本里的指标口径，再处理全部数据。'}],
  routeHash:note.routeHash,members:[{id:note.id,version:note.version}]};
 await f.store.transaction(()=>{f.store.put('messages',message);f.store.put('distillations',note);f.store.put('knowledgeArticles',entry);});
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const raw=await f.service.call('knowledge.save',{name:'报告原文',content:'REFERENCE_ONLY',projectId:null});
 const state=await f.service.call('state.get',{});
 const pinned=state.knowledge.find(d=>d.id===entry.id);
 expect(pinned).toMatchObject({category:'数据分析',name:entry.title,version:entry.version});
 const results:any[]=[];
 f.response(async t=>{
  if(t.instructions.includes('你是流程规划节点'))return t.onDelta('{"steps":["查阅资料"]}');
  for(const args of [{operation:'search',query:'全部数据',category:'数据分析'},{operation:'read',id:entry.id},{operation:'read',id:raw.id}]){
   results.push(JSON.parse(await t.onTool(randomUUID(),'workday_knowledge',args)));
  }
  await t.onDelta('已查阅');
 });
 if(mode==='schedule'){
  const schedule=await f.service.call('schedules.save',{name:'Morning',prompt:'查阅数据分析',projectId:null,model:f.model,
   spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'},context:emptyContext()});
  await f.service.call('schedules.run',{id:schedule.id,triggerId:randomUUID()});
  await Promise.all([...(f.service as any).pending]);
  const available=f.host.nativeTurns.find(turn=>turn.tools.some(t=>t.name==='workday_knowledge'));
  expect(available).toBeDefined();
  expect(JSON.stringify(available)).not.toContain(entry.id);
 }else{
  const r=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'请查阅数据分析',
   context:{...emptyContext(),knowledgeRefs:[{id:entry.id,version:entry.version}]}});
  await done(f,r);
 }
 expect(results[0].items.map((item:any)=>item.id)).toEqual([entry.id]);
 expect(results[1].content).toContain(entry.sections[0].body);
 expect(results[1].content).not.toContain(note.steps[0].text);
 expect(JSON.stringify(results)).not.toContain(quote);
 expect(results[2]).toMatchObject({error:{code:'PERMISSION'}});
 await f.service.call('conversations.archive',{id:source.id,expectedVersion:source.version,archived:true});
 expect((await f.service.call('state.get',{})).knowledge.some(k=>k.id===entry.id)).toBe(false);
});
