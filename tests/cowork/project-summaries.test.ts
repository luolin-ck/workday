import {expect,it} from 'vitest';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {DistillationRecord} from '../../src/main/cowork/knowledge-distillation';
import {Store} from '../../src/main/storage/store';
import {emptyContext,type Knowledge} from '../../src/shared/types';
import {fixture,done,identity} from '../fixtures/chat-service';

const opening='试映时观众看不清开门的动作，所以我们决定把这个镜头多留一会。';
const correction='我们重新试映，开门的动作已经能看清了，配乐还没定。';
const first={
 title:'门打开时，观众错过了什么？',lead:'试映暴露了一个问题。门还没完全打开，镜头就切走了。',
 sections:[{heading:'多留一拍',body:'剪辑时决定把开门的镜头留长一点，好让观众看清动作。'}]
};
const second={
 title:'开门的动作看清了，配乐还没定',lead:'再看样片，观众已经能看清开门的动作。声音怎么处理，仍待决定。',
 sections:[...first.sections,{heading:'再看一遍样片',body:'复看解答了画面节奏的问题，配乐的选择仍然悬着。'}]
};
const tree={category:'剪辑',topic:'试映',title:'用试映找出跳得太快的地方',lead:'剪辑师很熟悉每一个动作，观众却是头一回看。',
 sections:[{heading:'留意看不清的动作',body:'让观众说说看见了什么，从漏掉的部分回头检查剪辑。'}]};

async function setup(){
 const f=await fixture();
 const project={...identity(),name:'短片',description:'',directory:null,repository:null,archived:false};
 await f.store.transaction(()=>f.store.put('projects',project));
 const newChat=()=>f.service.call('conversations.create',{projectId:project.id,date:null,model:f.model});
 const chat=await newChat();
 const calls:{materials:{key:string;points:string[]}[]}[]=[];
 const treeInputs:string[]=[];
 let fail='',treeCalls=0;
 f.host.replyToMemory(async turn=>{
  const input=JSON.parse((turn.input[0] as {text:string}).text);
  if(input.sources){
   const trim=input.sources.some((s:any)=>s.text==='接着看');
   const steps=input.sources.filter((s:any)=>[opening,correction].includes(s.text)).map((s:any)=>({
    text:s.text===opening?'试映时开门动作太快，决定延长。':'复看已能看清，配乐未定。',evidence:[{messageId:s.messageId,quote:trim?s.text.slice(0,-1):s.text}]
   }));
   await turn.onDelta(JSON.stringify([{kind:'projectExperience',title:'开门的镜头',steps},
    {kind:'workflow',title:'通用经验',steps:[{...steps[0],text:'另记通用的试映方法。'}]}]));
   return;
  }
  const keys=input.materials.map((m:any)=>m.key);
  if(turn.instructions.includes('项目总结')){
   calls.push(input);
   const updated=JSON.stringify(input).includes('配乐未定');
   await turn.onDelta(JSON.stringify([{keys,category:'项目总结',topic:'项目进展',...updated?second:first,
    ...fail==='summary'?{lead:'试映获得了 999 次好评。'}:{}}]));
  }else{
   treeInputs.push(JSON.stringify(input));treeCalls++;
   await turn.onDelta(fail==='tree'?'[]':JSON.stringify([{keys,...tree}]));
  }
 });
 async function send(text:string,id=chat.id,model=f.model){
  const sent=await f.service.call('chat.send',{conversationId:id,text,model,context:emptyContext()});
  await done(f,sent);await Promise.allSettled([...(f.service as any).pending]);
  return sent;
 }
 const state=()=>f.service.call('state.get',{});
 const docs=async()=>(await state()).knowledge.filter(doc=>doc.projectSummary&&!doc.removed);
 return {...f,project,chat,newChat,send,state,docs,calls,treeInputs,fail:(part:string)=>{fail=part;},treeCalls:()=>treeCalls};
}

it('writes a standalone, readable project edition from checked facts across chats without overwriting history',async()=>{
 const f=await setup();
 await f.send(opening);
 const docs=await f.docs();
 expect(docs).toHaveLength(1);
 const [original]=docs;
 expect(original).toMatchObject({name:first.title,category:'项目总结',projectId:f.project.id,
  projectSummary:{projectName:'短片',lead:first.lead,sections:first.sections},content:expect.stringContaining(first.sections[0].body)});
 expect((await f.state()).distillations).toMatchObject([tree]);
 expect(f.treeInputs[0]).toContain('另记通用');
 expect(f.treeInputs[0]).not.toContain('开门');
 await expect(f.service.call('knowledge.save',{id:original.id,expectedVersion:original.version,projectId:f.project.id,name:'覆盖',content:'覆盖正文'})).rejects.toThrow('项目总结');
 const other=await f.newChat();
 await f.send(correction,other.id);
 expect(f.calls[1].materials).toHaveLength(2);
 expect(await f.docs()).toEqual(expect.arrayContaining([original,expect.objectContaining({name:second.title})]));
 const output=JSON.stringify([await f.docs(),f.calls]);
 for(const hidden of ['通用经验','另记通用',opening,correction,'messageId','routeHash','summaryProof',f.chat.id])expect(output).not.toContain(hidden);
 await f.send('继续',other.id);
 await f.service.call('knowledge.organize',{});
 expect(f.calls).toHaveLength(2);
 expect(await f.docs()).toHaveLength(2);
});

it('retains the original project and text after rename, move, archive and backup restore',async()=>{
 const f=await setup();
 await f.send(opening);
 const saved=await f.docs();
 expect(saved).toHaveLength(1);
 const renamed=await f.service.call('projects.save',{id:f.project.id,expectedVersion:1,name:'新片名',description:'',directory:null});
 const current=(await f.state()).conversations.find(c=>c.id===f.chat.id)!;
 const moved=await f.service.call('conversations.move',{id:f.chat.id,expectedVersion:current.version,projectId:null});
 await f.service.call('conversations.archive',{id:moved.id,expectedVersion:moved.version,archived:true});
 await f.service.call('projects.archive',{id:renamed.id,expectedVersion:renamed.version,archived:true});
 expect((await f.state()).distillations).toEqual([]);
 expect(await f.docs()).toEqual(saved);
 expect((await f.service.backup()).version).toBe(9);
 f.backup(path.join(f.dir,'archive.json'));
 await f.service.call('data.backup',{});
 const preview=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const restored=await Store.open(path.join(copy.path,'workday.sqlite'));
 try{expect(restored.list<Knowledge>('knowledge')).toMatchObject(saved);}finally{restored.close();}
});

it('retries only the failed project summary, preserving the tree and previous edition and respecting explicit removal',async()=>{
 const f=await setup();
 await f.send(opening);
 const saved=await f.docs();
 f.fail('summary');
 await f.send(correction);
 expect((await f.state()).knowledgePending).toBe(1);
 expect(await f.docs()).toEqual(saved);
 expect(f.treeCalls()).toBe(1);
 f.fail('');
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:1,skipped:0,failed:0});
 expect(f.treeCalls()).toBe(1);
 const latest=(await f.docs()).find(doc=>doc.name===second.title)!;
 const removed=await f.service.call('knowledge.remove',{id:latest.id,expectedVersion:latest.version});
 expect(removed).not.toHaveProperty('summaryProof');
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:0,skipped:0,failed:0});
 expect(await f.docs()).toEqual(saved);
});

it('can publish the summary even if the knowledge tree writer fails',async()=>{
 const f=await setup();
 f.fail('tree');
 await f.send(opening);
 expect(await f.docs()).toHaveLength(1);
 expect((await f.state()).knowledgePending).toBe(1);
 f.fail('');
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:1,skipped:0,failed:0});
 expect(f.calls).toHaveLength(1);
 expect((await f.state()).knowledgePending).toBe(0);
});

it('keeps withdrawn information out of project summaries and does not recreate it',async()=>{
 const f=await setup();
 const sent=await f.send(opening);
 expect(await f.docs()).toHaveLength(1);
 const source={...identity(),messageId:sent.userMessageId,quote:opening,withdrawn:false};
 await f.store.transaction(()=>f.store.put('handbookSources',source));
 await f.service.call('knowledge.withdrawSource',{sourceId:source.id,expectedVersion:source.version});
 await f.service.call('knowledge.organize',{});
 expect(await f.docs()).toEqual([]);
 expect(f.store.list<Knowledge>('knowledge').some(doc=>doc.content.includes(first.lead))).toBe(false);
});

it('backfills only checked notes, using the original route and the existing memory switch',async()=>{
 const f=await setup();
 await f.send(opening);
 // Model an existing installation with a tree article but no snapshot yet.
 await f.store.transaction(()=>{for(const row of f.store.list<Knowledge>('knowledge'))f.store.remove('knowledge',row.id);});
 expect((await f.state()).knowledgePending).toBe(1);
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 await expect(f.service.call('knowledge.organize',{})).rejects.toThrow('自动记忆');
 await f.service.call('knowledge.setAutoMemory',{enabled:true});
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:1,failed:0,skipped:0});
 expect(await f.docs()).toHaveLength(1);
 expect(f.treeCalls()).toBe(1);
});

it('does not republish a removed edition when the writer changes the excerpt from the same message',async()=>{
 const f=await setup();
 await f.send(opening);
 const [doc]=await f.docs();
 await f.service.call('knowledge.remove',{id:doc.id,expectedVersion:doc.version});
 await f.send('接着看');
 expect(await f.docs()).toEqual([]);
 expect(f.calls).toHaveLength(1);
});

it('keeps projects and original model routes separate when building a retrospective',async()=>{
 const f=await setup();
 await f.send(opening);
 const other={...f.project,...identity(),name:'音乐'};
 await f.store.transaction(()=>f.store.put('projects',other));
 const chat=await f.service.call('conversations.create',{projectId:other.id,date:null,model:f.model});
 await f.send(correction,chat.id);
 const source=await f.service.call('sources.save',{name:'Alternative',baseUrl:'https://other.invalid/v1',models:[{id:'plain',name:'plain',supportsTools:false}]});
 const model={sourceId:source.id,modelId:'plain'};
 const next=await f.service.call('conversations.create',{projectId:f.project.id,date:null,model});
 await f.send(correction,next.id,model);
 expect(f.calls.map(c=>c.materials.length)).toEqual([1,1,1]);
 expect((await f.docs()).map(doc=>doc.projectSummary!.projectName)).toEqual(['短片','音乐','短片']);
});

it('lets a person correct an archived project locally without overwriting the original, even across backups',async()=>{
 const f=await setup();
 await f.send(opening);
 const [doc]=await f.docs();
 await f.service.call('projects.archive',{id:f.project.id,expectedVersion:1,archived:true});
 const input={id:doc.id,expectedVersion:doc.version,name:'门口的停顿',lead:'先看清动作，再决定剪法。',sections:[{heading:'还有什么没定',body:'保留多久仍在试。'}]};
 const next=await f.service.call('knowledge.correctSummary',input);
 expect(next.id).not.toBe(doc.id);
 expect(next).toMatchObject({projectId:doc.projectId,category:'项目总结',name:input.name,
  projectSummary:{projectName:'短片',lead:input.lead,sections:input.sections,corrected:true}});
 expect(next.content).toBe('先看清动作，再决定剪法。\n\n还有什么没定\n保留多久仍在试。');
 expect(next).not.toHaveProperty('summaryProof');
 expect(await f.docs()).toEqual([doc,next]);
 expect(f.calls).toHaveLength(1);
 await expect(f.service.call('knowledge.correctSummary',{...input,expectedVersion:0})).rejects.toThrow();
 await expect(f.service.call('knowledge.correctSummary',{...input,sections:[]})).rejects.toThrow();
 const backup=await f.service.backup();
 await (f.service as any).validateBackup(backup);
 expect(backup.rows.knowledge).toMatchObject([doc,next]);
});

it('quarantines legacy mixed articles from lookup and rebuilds only the workflow in the tree',async()=>{
 const f=await setup();
 await f.send(opening);
 const original=f.store.list<any>('knowledgeArticles')[0];
 const notes=f.store.list<DistillationRecord>('distillations');
 await f.store.transaction(()=>f.store.put('knowledgeArticles',{...original,title:'旧稿混入了项目细节',
  members:notes.map(({id,version})=>({id,version}))}));
 expect((await f.state()).distillations).toEqual([]);
 expect((await f.state()).knowledgePending).toBe(1);
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:1,failed:0,skipped:0});
 expect(f.treeInputs[1]).not.toContain('开门');
 expect((await f.state()).distillations![0].id).not.toBe(original.id);
 expect((await f.docs()).length).toBe(1);
});

it('limits project understanding to an explicit user query or selection for that single turn',async()=>{
 const f=await setup();
 await f.send(opening);
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const [doc]=await f.docs();
 const results:any[]=[];
 f.response(async turn=>{
  const list=JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',{operation:'search',query:'',category:'项目总结'}));
  const read=JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',{operation:'read',id:doc.id}));
  results.push({list,read});
  await turn.onDelta('已完成。');
 });
 const probe=async(text:string,selected=false)=>{
  const context=emptyContext();
  if(selected)context.knowledgeRefs.push({id:doc.id,version:doc.version});
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,context,text}));
  return results.at(-1);
 };
 const noAccess={list:{items:[]},read:{error:{code:'PERMISSION'}}};
 expect(await probe('给首页换个标题')).toMatchObject(noAccess);
 expect(await probe('查看项目总结')).toMatchObject({list:{items:[{id:doc.id}]},read:{content:doc.content}});
 expect(await probe('继续写标题')).toMatchObject(noAccess);
 expect(await probe('读一下选中的资料',true)).toMatchObject({read:{content:doc.content}});
 expect((await f.state()).conversations.find(c=>c.id===f.chat.id)!.context.knowledgeRefs).toEqual([]);
 expect(await probe('无需查阅项目总结')).toMatchObject(noAccess);
 await expect(f.service.call('schedules.save',{name:'复盘',prompt:'查看项目总结',projectId:f.project.id,model:f.model,
  spec:{kind:'daily',time:'08:00',timezone:'Asia/Shanghai'},context:{...emptyContext(),knowledgeRefs:[{id:doc.id,version:doc.version}]}})).rejects.toThrow('项目总结');
});

it('orders an explicit project lookup by edition, respects a single selected version and drops private tool output afterwards',async()=>{
 const f=await setup();
 await f.send(opening);
 const [original]=await f.docs();
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const updated=await f.service.call('knowledge.correctSummary',{id:original.id,expectedVersion:1,name:'复看结果待核对',
  lead:'重新试映前先确认剪辑版本。',sections:[{heading:'复看',body:'CORRECTION_FIXTURE_ONLY'}]});
 const calls:any[]=[];
 f.response(async turn=>{
  const listed=JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',{operation:'list',category:'项目总结'}));
  const read=JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',{operation:'read',id:updated.id}));
  calls.push({listed,read});
  await turn.onDelta('完成核对。');
 });
 await f.send('你对这个项目的理解是什么？');
 expect(calls[0].listed.items).toMatchObject([{id:updated.id,corrected:true},{id:original.id,corrected:false}]);
 expect(calls[0].read.content).toContain('CORRECTION_FIXTURE_ONLY');
 const start=f.host.nativeTurns.length;
 await f.send('帮忙拟一个片名');
 expect(JSON.stringify(f.host.nativeTurns.slice(start))).not.toContain('CORRECTION_FIXTURE_ONLY');
 expect(calls[1].listed.items).toEqual([]);
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'查阅项目总结',
  context:{...emptyContext(),knowledgeRefs:[{id:original.id,version:1}]}}));
 expect(calls[2].listed.items.map((row:Knowledge)=>row.id)).toEqual([original.id]);
 expect(calls[2].read.error.code).toBe('PERMISSION');
});
