import {expect,it} from 'vitest';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Store} from '../../src/main/storage/store';
import {librarySnapshot} from '../../src/main/knowledge/articles';
import {fixture,done,identity} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

it('consolidates a continuous conversation and its later correction into one article with two private notes',async()=>{
 const f=await fixture();
 const project={...identity(),name:'Fixture',description:'',directory:null,repository:null,archived:false};
 await f.store.transaction(()=>f.store.put('projects',project));
 const chat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:f.model});
 const first='每次排查延迟先画请求时序，再检查两端的时间差。';
 const later='只在跨机调用时使用。我们已确认时钟漂移造成这次延迟，校时后已恢复。';
 const unrelated='助手自己建议换用另一套队列。';
 f.response(t=>t.onDelta(unrelated));
 let invocations=0;
 f.host.replyToMemory(async t=>{
  const {sources,materials}=JSON.parse((t.input[0] as {text:string}).text);
  if(materials){
   await t.onDelta(JSON.stringify([{keys:materials.map((m:any)=>m.key),category:'工程实践',topic:'跨机延迟',
    title:'时间差会让请求看起来更慢吗？',lead:'把请求的起点和终点画在一条时间线上，才能看清两端的时差。',
    sections:[{heading:'对准时钟',body:materials.length>1?'跨机调用出现延迟，要先核对两端时钟。校时后再看延迟是否恢复。':'排查延迟时，先核对两端的时钟。'}]}]));
   return;
  }
  invocations++;
  const quote=(s:string)=>({messageId:sources.find((x:any)=>x.text===s).messageId,quote:s});
  const steps=[{text:'排查时先画请求时序，再核对两端时间差。',evidence:[quote(first)]}];
  const entries:any[]=[];
  if(sources.some((s:any)=>s.text===later)){
   steps.push({text:'仅在跨机调用时使用。',evidence:[quote(later)]});
   entries.push({kind:'projectExperience',title:'跨机延迟的原因和处理',steps:[{text:'本次延迟来自时钟漂移，校时后恢复。',evidence:[quote(later)]}]});
  }
  entries.push({kind:'workflow',title:'定位跨机延迟',steps});
  await t.onDelta(JSON.stringify(entries));
 });
 async function send(text:string){
  const response=await f.service.call('chat.send',{conversationId:chat.id,text,model:f.model,context:emptyContext()});
  await done(f,response);await Promise.allSettled([...(f.service as any).pending]);
 }
 await send(first);await send(later);
 const state=await f.service.call('state.get',{});
 const entries=state.distillations!;
 expect(entries).toMatchObject([{projectId:project.id,topic:'跨机延迟',sections:[{body:expect.stringContaining('校时后')}]}]);
 const notes=librarySnapshot(f.store).materials;
 expect(notes).toHaveLength(2);
 expect(notes.find(x=>x.kind==='workflow')?.steps.map(s=>s.text)).toEqual(['排查时先画请求时序，再核对两端时间差。','仅在跨机调用时使用。']);
 expect(notes.every(x=>x.projectId===project.id&&x.conversationId===chat.id)).toBe(true);
 expect(state.handbook?.claims).toEqual([]);
 expect(invocations).toBe(2);
 const rebuilt=await f.service.call('knowledge.rebuild',{conversationId:chat.id});
 expect(rebuilt.failed).toBe(0);expect(invocations).toBe(2);
 const backup=await f.service.backup();expect(backup.version).toBe(8);expect(backup.rows.knowledgeArticles).toHaveLength(1);expect(backup.rows.distillations).toHaveLength(2);
 f.backup(path.join(f.dir,'distillation.json'));
 await f.service.call('data.backup',{});
 const preview=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const restored=await Store.open(path.join(copy.path,'workday.sqlite'));
 try{expect(librarySnapshot(restored).articles).toEqual(entries);}finally{restored.close();}
 const forged=structuredClone(backup);
 forged.rows.distillations[0].steps[0].evidence[0].quote='未发生过的结果';
 const {sha256,...body}=forged;
 forged.sha256=createHash('sha256').update(JSON.stringify(body)).digest('hex');
 await expect((f.service as any).validateBackup(forged)).rejects.toThrow('原话');
 const invalid=structuredClone(backup);
 invalid.rows.knowledgeArticles[0].members[0].version++;
 const {sha256:oldDigest,...changed}=invalid;
 invalid.sha256=createHash('sha256').update(JSON.stringify(changed)).digest('hex');
 await expect((f.service as any).validateBackup(invalid)).rejects.toThrow('知识文章');
 await f.service.call('conversations.archive',{id:chat.id,expectedVersion:state.conversations.find(c=>c.id===chat.id)!.version,archived:true});
 expect((await f.service.call('state.get',{})).distillations).toEqual([]);
});

it('rejects a workflow supported only by an assistant or a generic user acknowledgement',async()=>{
 const f=await fixture(); f.response(t=>t.onDelta('我建议先导出报表再检查样本。'));
 f.host.replyToMemory(async t=>{
  const {sources}=JSON.parse((t.input[0] as {text:string}).text);
  await t.onDelta(JSON.stringify([{kind:'workflow',title:'检查样本',steps:[{text:'先导出报表。',evidence:sources.map((s:any)=>({messageId:s.messageId,quote:s.text}))}]}]));
 });
 const r=await f.service.call('chat.send',{conversationId:f.chat.id,text:'好的',model:f.model,context:emptyContext()});
 await done(f,r);await Promise.allSettled([...(f.service as any).pending]);
 expect((await f.service.call('state.get',{})).distillations).toEqual([]);
});
