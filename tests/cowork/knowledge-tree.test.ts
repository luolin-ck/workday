import {expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {fixture,done,identity} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

const rough='先剪一段无配乐的样片，凭动作判断节奏。';
const refined='动作看不清时，先延长停顿，再调音乐。';
const article={
 category:'影像创作',topic:'剪辑节奏',title:'关掉音乐，动作还看得清吗？',
 lead:'配乐能让剪辑显得流畅，也容易掩盖一处仓促的切换。把声音关掉，画面才有机会暴露自己的节拍。',
 sections:[{heading:'把注意力还给动作',body:'先看一遍无声的短样片。视线能跟上动作，才说明画面交代得清楚。'}]
};
const extra={heading:'给观众留一拍',body:'看不清动作时，先延长停顿再放回音乐。这样才能分清节奏来自动作还是伴奏。'};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function setup(){
 const f=await fixture();
 const editions:any[]=[];
 f.host.replyToMemory(async t=>{
  const input=JSON.parse((t.input[0] as {text:string}).text);
  if(input.materials){
   editions.push(input);
   const keys=input.materials.map((m:any)=>m.key);
   await t.onDelta(JSON.stringify([{keys,...article,sections:keys.length>1?[...article.sections,extra]:article.sections}]));
   return;
  }
  const user=input.sources.filter((s:any)=>s.role==='user').at(-1);
  const text=user.text===rough?'关掉音乐看动作。':'延长停顿后再调配乐。';
  await t.onDelta(JSON.stringify([{kind:'workflow',title:user.text===rough?'短样片的试放':'让动作可读',
   steps:[{text,evidence:[{messageId:user.messageId,quote:user.text}]}]}]));
 });
 const send=async(conversationId:string,text:string)=>{
  const sent=await f.service.call('chat.send',{conversationId,text,model:f.model,context:emptyContext()});
  await done(f,sent);await Promise.allSettled([...(f.service as any).pending]);
 };
 const state=()=>f.service.call('state.get',{});
 const old=async(text:string,hash?:string)=>{
  const source=f.store.get<any>('sources',f.model.sourceId)!;
  const chat=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
  const message={id:identity().id,createdAt:new Date().toISOString(),requestId:identity().id,role:'user',content:text,conversationId:chat.id,status:'complete'};
  const row={...identity(),projectId:null,conversationId:chat.id,kind:'workflow',title:'试片',
    routeHash:hash??digest([source.id,source.configVersion,f.model.modelId,source.protocol??'responses']),
    steps:[{text:'先关掉音乐检查动作。',evidence:[{messageId:message.id,quote:text}]}]};
  await f.store.transaction(()=>{f.store.put('messages',message);f.store.put('distillations',row);});
  return {chat,row};
 };
 return {...f,editions,send,state,old};
}

it('publishes one source-free topic across differently named chats, revises the same document and respects archive',async()=>{
 const f=await setup();
 const other=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 await f.send(f.chat.id,rough);
 const first=(await f.state()).distillations![0];
 expect(first).toMatchObject({...article,version:1});
 await f.send(other.id,refined);
 const state=await f.state();
 expect(f.editions).toHaveLength(2);
 expect(f.editions[1].materials).toHaveLength(2);
 expect(f.editions[1].catalog).toMatchObject([{topic:article.topic}]);
 expect(JSON.stringify(f.editions)).not.toMatch(/quote|messageId|conversationId|assistant|evidence/);
 expect(state.distillations).toMatchObject([{...article,sections:[...article.sections,extra],id:first.id,version:2}]);
 expect(state.knowledge).toMatchObject([{id:first.id,category:article.category,content:expect.stringContaining(extra.body)}]);
 const payload=JSON.stringify([state.knowledge,state.distillations]);
 for(const hidden of [rough,refined,'conversationId','quote','evidence','routeHash','steps','members'])expect(payload).not.toContain(hidden);
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:0,failed:0});
 expect(f.editions).toHaveLength(2);
 await f.service.call('conversations.archive',{id:other.id,expectedVersion:state.conversations.find(c=>c.id===other.id)!.version,archived:true});
 expect((await f.state()).distillations).toEqual([]);
 expect((await f.service.backup()).rows.knowledgeArticles).toBeUndefined();
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:1,failed:0});
 expect((await f.state()).distillations).toMatchObject([{sections:article.sections}]);
});

it('re-edits old summaries on demand, leaving raw files, opted-out work and unmatched routes alone',async()=>{
 const f=await setup();
 await f.old(rough);await f.old(refined);
 await f.old('其他模型的内容','a'.repeat(64));
 const raw=await f.service.call('knowledge.save',{name:'保留原稿',content:'原始文档',projectId:null});
 const before=await f.state();
 expect(before.distillations).toEqual([]);expect(before.knowledge).toEqual([raw]);
 expect(before.knowledgePending).toBe(3);
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 await expect(f.service.call('knowledge.organize',{})).rejects.toThrow('自动记忆');
 expect(f.editions).toHaveLength(0);
 await f.service.call('knowledge.setAutoMemory',{enabled:true});
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:1,failed:0,skipped:1});
 expect(f.editions[0].materials).toHaveLength(2);
 expect(JSON.stringify(f.editions)).not.toContain('原始文档');
 expect((await f.state()).knowledgePending).toBe(1);
 expect(f.store.get('knowledge',raw.id)).toEqual(raw);
});

it('keeps an existing article intact when the editor invents details, drops inputs, repeats topics or leaks a source',async()=>{
 const f=await setup();await f.old(rough);
 await f.service.call('knowledge.organize',{});
 const before=(await f.state()).distillations;
 await f.old(refined);
 const full={...article,keys:['1','2']};
 for(const output of [
  [{...full,lead:'据统计可以缩短 75% 的时间。'}],
  [{...full,keys:['1']}],
  [{...full,keys:['1']},{...full,keys:['2']}],
  [{...full,lead:'查看来源：刚才的会话。'}],
  [{...full,lead:'1. 先关掉配乐。\n2. 再核验节奏。'}],
  [{...full,sections:[{heading:'动作',body:'api_key=fixture_value'}]}]
 ]){
  f.host.replyToMemory(t=>t.onDelta(JSON.stringify(output)));
  expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:0,failed:1});
  expect((await f.state()).distillations).toEqual(before);
 }
});

it('does not publish a delayed draft after a contributing chat was archived',async()=>{
 const f=await setup();const {chat}=await f.old(rough);
 f.host.replyToMemory(async t=>{
  await f.service.call('conversations.archive',{id:chat.id,expectedVersion:chat.version,archived:true});
  await t.onDelta(JSON.stringify([{...article,keys:['1']}]));
 });
 await f.service.call('knowledge.organize',{});
 expect(f.store.list('knowledgeArticles')).toEqual([]);
});

async function failRewrite(f:Awaited<ReturnType<typeof setup>>){
 f.host.replyToMemory(async t=>{
  const {materials,sources}=JSON.parse((t.input[0] as {text:string}).text);
  if(materials)return t.onDelta('not a draft');
  const later=sources.find((s:any)=>s.text===refined);
  await t.onDelta(JSON.stringify([{kind:'workflow',title:'短样片的试放',steps:[
   {text:'动作难辨时先延长停顿，再调音乐。',evidence:[{messageId:later.messageId,quote:refined}]}
  ]}]));
 });
 await f.send(f.chat.id,refined);
}

it('omits orphan superseded notes from legacy backups while keeping members of visible articles',async()=>{
 const f=await setup();
 const {chat}=await f.old(rough);
 await f.send(f.chat.id,rough);
 await failRewrite(f);
 const published=await f.service.backup();
 expect(published.version).toBe(8);
 expect(published.rows.knowledgeArticles[0].members).toHaveLength(2);
 expect(published.rows.distillations.filter(note=>note.superseded)).toHaveLength(1);
 await f.service.call('conversations.archive',{id:chat.id,expectedVersion:chat.version,archived:true});
 const legacy=await f.service.backup();
 expect(legacy.version).toBe(6);
 expect(legacy.rows.knowledgeArticles).toBeUndefined();
 expect(legacy.rows.distillations).toHaveLength(1);
 expect(legacy.rows.distillations[0]).not.toHaveProperty('superseded');
 expect(f.store.list('distillations')).toHaveLength(3);
});

it('keeps the published edition while a correction awaits a successful rewrite, then replaces it once',async()=>{
 const f=await setup();
 await f.send(f.chat.id,rough);
 const before=(await f.state()).distillations![0];
 await failRewrite(f);
 expect((await f.state()).distillations).toEqual([before]);
 expect((await f.state()).knowledgePending).toBe(1);
 f.host.replyToMemory(async t=>{
  const {materials}=JSON.parse((t.input[0] as {text:string}).text);
  expect(materials).toHaveLength(1);
  expect(materials[0].points).toEqual(['动作难辨时先延长停顿，再调音乐。']);
  await t.onDelta(JSON.stringify([{...article,keys:['1'],sections:[extra]}]));
 });
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:1});
 expect((await f.state()).distillations).toMatchObject([{id:before.id,version:2,sections:[extra]}]);
 expect(f.store.list('distillations')).toHaveLength(1);
});

it('uses the published catalog instead of sending a large unchanged library out again',async()=>{
 const f=await setup();
 for(let i=0;i<18;i++)await f.old('我会检查动作的节奏，再决定镜头长度。');
 const result=await f.service.call('knowledge.organize',{});
 expect(result).toEqual({updated:1,failed:0,skipped:0});
 const before=(await f.state()).distillations![0];
 await f.old(refined);
 const start=f.editions.length;
 await f.service.call('knowledge.organize',{});
 const calls=f.editions.slice(start);
 expect(calls[0].materials).toHaveLength(1);
 expect(calls[0].catalog).toMatchObject([{topic:'剪辑节奏'}]);
 expect(calls[1].materials).toHaveLength(2);
 expect((await f.state()).distillations).toMatchObject([{id:before.id,version:2}]);
});

it('refuses to reprint a raw passage as article prose',async()=>{
 const f=await setup();
 const raw='我那天做了很久的短片，临走前特意关掉了音乐，忽然发现主角的动作看不清。';
 await f.old(raw);
 f.host.replyToMemory(t=>t.onDelta(JSON.stringify([{...article,keys:['1'],lead:raw}])));
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:0,failed:1});
 expect((await f.state()).distillations).toEqual([]);
});

it('honors an opt-out while the editor is in flight, even after memory is enabled again',async()=>{
 const f=await setup();
 let edits=0;
 f.host.replyToMemory(async t=>{
  const {materials,sources}=JSON.parse((t.input[0] as {text:string}).text);
  if(materials){
   edits++;
   if(edits===1)await f.service.call('knowledge.setAutoMemory',{enabled:false});
   else await t.onDelta(JSON.stringify([{...article,keys:['1']}]));
   return;
  }
  await t.onDelta(JSON.stringify([{kind:'workflow',title:'声音',steps:[{text:'检查动作前先静音。',evidence:[{messageId:sources[0].messageId,quote:rough}]}]}]));
 });
 await f.send(f.chat.id,rough);
 expect(edits).toBe(1);
 await f.service.call('knowledge.setAutoMemory',{enabled:true});
 expect((await f.state()).knowledgePending).toBe(0);
 await f.service.call('knowledge.organize',{});
 expect(edits).toBe(1);
 expect((await f.service.backup()).rows.distillations).toHaveLength(0);
});

it('rejects an ungrounded replacement without erasing a prior edition and allows retry',async()=>{
 const f=await setup();
 await f.send(f.chat.id,rough);
 const before=(await f.state()).distillations;
 f.host.replyToMemory(t=>t.onDelta(JSON.stringify([{kind:'workflow',title:'虚构',steps:[{text:'未验证。',evidence:[{messageId:'missing',quote:'无效引文'}]}]}])));
 await f.send(f.chat.id,refined);
 expect((await f.state()).distillations).toEqual(before);
 expect(await f.service.call('knowledge.rebuild',{conversationId:f.chat.id})).toMatchObject({failed:2});
});

it('keeps stable topic references when the same notes are retitled alongside a new subject',async()=>{
 const f=await setup();
 await f.old(rough);await f.service.call('knowledge.organize',{});
 const before=(await f.state()).distillations![0];
 await f.old('写作时我会保留具体动作，用它代替对人物性格的空泛评论。');
 f.host.replyToMemory(t=>t.onDelta(JSON.stringify([{...article,topic:'剪辑的节拍',keys:['1']},
  {keys:['2'],category:'写作',topic:'人物描写',title:'让动作说话',lead:'人物的性格藏在他的举止里。',sections:[{heading:'选择细节',body:'把评价换成可见的动作。'}]}])));
 expect(await f.service.call('knowledge.organize',{})).toMatchObject({updated:1});
 expect((await f.state()).distillations).toContainEqual(before);
});

it('validates restored prose, even when a modified portable backup has a fresh checksum',async()=>{
 const f=await setup();
 await f.old(rough);await f.service.call('knowledge.organize',{});
 const {sha256,...backup}=await f.service.backup();
 backup.rows.knowledgeArticles[0].lead='查看来源：虚构聊天原话';
 await expect((f.service as any).validateBackup({...backup,sha256:digest(backup)})).rejects.toThrow('知识文章');
});

it('lets the visible organize action retry failed extraction without scanning other history',async()=>{
 const f=await setup();
 f.host.replyToMemory(t=>t.onDelta('invalid JSON'));
 await f.send(f.chat.id,rough);
 expect((await f.state()).knowledgePending).toBe(1);
 let calls=0;
 f.host.replyToMemory(t=>{
  calls++;
  const {materials,sources}=JSON.parse((t.input[0] as {text:string}).text);
  return t.onDelta(JSON.stringify(materials?[{...article,keys:['1']}]:[{kind:'workflow',title:'试映',
   steps:[{text:'静音看动作。',evidence:[{messageId:sources[0].messageId,quote:rough}]}]}]));
 });
 expect(await f.service.call('knowledge.organize',{})).toEqual({updated:1,failed:0,skipped:0});
 expect((await f.state()).knowledgePending).toBe(0);
 expect((await f.state()).distillations).toMatchObject([article]);
 await f.service.call('knowledge.organize',{});
 expect(calls).toBe(2);
});
