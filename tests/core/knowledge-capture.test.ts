import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {fixture,identity,done} from '../fixtures/chat-service';
import {emptyContext,type Knowledge,type Message} from '../../src/shared/types';
import {Store} from '../../src/main/storage/store';

async function setup(){
 const f=await fixture();
 const owner={projectId:null,conversationId:f.chat.id,draftKey:randomUUID()};
 const filePicker=vi.spyOn(f.service['dialogs'],'openText');
 const capture=(text:string,replyId?:string)=>f.service.call('knowledge.capture',{owner,text,replyId});
 const file=async(name:string,bytes:string|Buffer)=>{
  const target=path.join(f.dir,name);
  await fs.writeFile(target,bytes);filePicker.mockResolvedValueOnce(target);
 };
 return {...f,filePicker,owner,capture,file};
}
it('creates a new reference locally, does not overwrite the same name or silently share it',async()=>{
 const f=await setup();
 const old={...identity(),projectId:null,name:'周会纪要',content:'保留旧内容',removed:false};
 await f.store.transaction(()=>f.store.put('knowledge',old));
 const doc=await f.capture('请帮我新建资料《周会纪要》：下周三复盘。');
 expect(doc).toMatchObject({name:old.name,content:'下周三复盘。',projectId:null,category:'会议记录',version:1});
 expect(doc!.id).not.toBe(old.id);
 expect(f.store.get('knowledge',old.id)).toEqual(old);
 expect(f.store.get('conversations',f.chat.id)).toEqual(f.chat);
 expect(f.store.list('messages')).toEqual([]);
 expect(f.host.turns).toHaveLength(0);
 expect(f.filePicker).not.toHaveBeenCalled();
});
it('uses only the selected project, and validates it again after the native picker returns',async()=>{
 const f=await setup();
 const project=await f.service.call('projects.save',{name:'合成项目',description:'',directory:f.dir});
 const owner={...f.owner,projectId:project.id,conversationId:null};
 const created=await f.service.call('knowledge.capture',{owner,text:'新建资料：会议纪要\n确认交付日期'});
 expect(created).toMatchObject({projectId:project.id,category:'会议记录'});
 await expect(f.service.call('knowledge.capture',{owner:{...owner,conversationId:f.chat.id},text:'导入资料'})).rejects.toThrow('聊天');
 expect(f.filePicker).not.toHaveBeenCalled();
 await f.file('周会纪要.md','会议议题');
 f.filePicker.mockReset().mockImplementationOnce(async()=>{
  await f.service.call('projects.archive',{id:project.id,expectedVersion:project.version,archived:true});
  return path.join(f.dir,'周会纪要.md');
 });
 await expect(f.service.call('knowledge.capture',{owner,text:'导入资料'})).rejects.toThrow('归档');
 expect(f.store.list('knowledge')).toEqual([created]);
});
it('can capture the last completed reply, never a reply in another chat or stale content',async()=>{
 const f=await setup(),replyId=randomUUID();
 const msg:Message={id:replyId,requestId:randomUUID(),role:'assistant',status:'complete',createdAt:new Date().toISOString(),conversationId:f.chat.id,content:'会议纪要\n第一条\n第二条'};
 await f.store.transaction(()=>{
  f.store.put('messages',{...msg,id:randomUUID(),role:'user',content:'整理会议'});
  f.store.put('messages',msg);
 });
 const text='把刚才的回答保存到我的资料';
 await expect(f.capture(text,randomUUID())).rejects.toThrow('回复');
 const doc=await f.capture(text,replyId);
 expect(doc).toMatchObject({name:'会议纪要',content:msg.content,category:'会议记录'});
 await f.store.transaction(()=>f.store.put('messages',{...msg,id:randomUUID(),createdAt:new Date(Date.now()+5000).toISOString(),status:'failed'}));
 await expect(f.capture(text,replyId)).rejects.toThrow('回复');
 expect(f.store.list('knowledge')).toHaveLength(1);
});
it('imports UTF-8 across chunk boundaries, edits it and restores the entire large reference',async()=>{
 const f=await setup();
 const body='x'.repeat(65535)+'🌱'+'会'.repeat(1000000)+'\n';
 await f.file('周会纪要.MD',body);
 const doc=await f.capture('请导入文件到我的资料');
 expect(doc).toMatchObject({category:'会议记录',name:'周会纪要.MD'});
 expect(doc?.content===body).toBe(true);
 expect(f.filePicker).toHaveBeenCalledOnce();
 expect(f.host.turns).toHaveLength(0);
 const edited=await f.service.call('knowledge.save',{name:doc!.name,id:doc!.id,expectedVersion:doc!.version,projectId:null,content:body+'末行'});
 f.backup(f.dir+'/copy.json');await f.service.call('data.backup',{});
 const preview=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const restored=await Store.open(path.join(copy.path,'workday.sqlite'));
 try{
  const saved=restored.get<Knowledge>('knowledge',edited.id)!;
  expect(saved.version).toBe(edited.version);
  expect(saved.content===body+'末行').toBe(true);
 }finally{restored.close();}
});
it('keeps one large TXT reference, finds its last page and never splits an emoji between pages',async()=>{
 const f=await setup(),head='请求参数\n'+'x'.repeat(1100000),tail='🌱 响应示例 末尾标识';
 await f.file('file.txt',head+tail);
 const doc=(await f.service.call('knowledge.import',{projectId:null}))!;
 expect(f.store.list('knowledge')).toHaveLength(1);
 expect(doc.category).toBe('技术文档');
 expect(f.host.turns).toHaveLength(0);
 const reads=vi.spyOn(f.store,'list');
 const results:any[]=[];
 f.response(async turn=>{
  if(!turn.toolsEnabled){await turn.onDelta('[]');return;}
  const request=async(args:Record<string,unknown>)=>JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',args));
  results.push(await request({operation:'search',query:'末尾标识'}));
  results.push(await request({operation:'read',id:doc.id,cursor:head.length-1,limit:2}));
  results.push(await request({operation:'read',id:doc.id,cursor:results[1].nextCursor}));
  await turn.onDelta('已读取末页');
 });
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'查看末尾标识',model:f.model,
  context:{...emptyContext(),knowledgeRefs:[{id:doc.id,version:doc.version}]}}));
 expect(results[0].items).toMatchObject([{id:doc.id,characters:head.length+tail.length}]);
 expect(results[1].content).toBe('x');
 expect(results[2]).toMatchObject({content:tail,nextCursor:null});
 expect(reads.mock.calls.some(([table])=>table==='knowledge')).toBe(false);
});
it('preserves an explicit category and reads files in fixed sized chunks',async()=>{
 const f=await setup();
 const length=1200000;
 await f.file('会议纪要.txt','x'.repeat(length));
 const handle=await fs.open(path.join(f.dir,'会议纪要.txt'),'r');
 const read=vi.spyOn(handle,'read');
 vi.spyOn(fs,'open').mockResolvedValueOnce(handle);
 const doc=await f.service.call('knowledge.import',{projectId:null,category:'自定义'});
 expect(doc?.content.length).toBe(length);
 expect(doc?.category).toBe('自定义');
 expect(read.mock.calls.length).toBeGreaterThan(1);
 expect(read.mock.calls.every(([part])=>Buffer.isBuffer(part)&&part.byteLength<=64*1024)).toBe(true);
});
it('does not store a partial reference if a file changes during import',async()=>{
 const f=await setup(),name='changed.txt';
 await f.file(name,'x'.repeat(1048577));
 const handle=await fs.open(path.join(f.dir,name),'r+');
 vi.spyOn(fs,'open').mockResolvedValueOnce(handle);
 const original=await handle.stat();
 vi.spyOn(handle,'stat').mockImplementationOnce(async()=>{
  await handle.truncate(65536);
  return original;
 });
 await expect(f.capture('导入资料')).rejects.toThrow('文件已变化');
 expect(f.store.list('knowledge')).toHaveLength(0);
});
it('rejects invalid tails and does not write on cancel, errors or path injection',async()=>{
 const f=await setup();
 const text='导入资料';
 expect(await f.capture(text)).toBeNull();
 for(const [name,bytes,why] of [
  ['test.pdf','abc','Markdown'],['invalid.txt',Buffer.from([255]),'UTF-8'],['binary.md','a\0b','二进制'],
  ['broken.txt',Buffer.concat([Buffer.alloc(1050000,65),Buffer.from([0xe2,0x82])]),'UTF-8'],
  ['data.md','x'.repeat(1050000)+'\0','二进制'],['empty.txt',' \n','空']
 ] as const){
  await f.file(name,bytes);await expect(f.capture(text)).rejects.toThrow(why);
 }
 await expect(f.service.call('knowledge.capture',{owner:f.owner,text,path:'picked-by-tool.txt'})).rejects.toThrow();
 expect(f.store.list('knowledge')).toHaveLength(0);
});
it('keeps unclassified TXT files and supports explicit correction and scoped search and read',async()=>{
 const f=await setup();
 await f.file('memo.txt','ZXCV_731');
 const doc=(await f.capture('导入资料'))!;
 expect(doc).toMatchObject({content:'ZXCV_731',category:null});
 const fixed=await f.service.call('knowledge.save',{name:doc.name,content:doc.content,projectId:null,id:doc.id,expectedVersion:doc.version,category:'团队资料'});
 const results:any[]=[];
 f.response(async turn=>{
  if(!turn.toolsEnabled){await turn.onDelta('[]');return;}
  for(const args of [{operation:'search',query:'团队资料'},{operation:'read',id:doc.id}]){
   results.push(JSON.parse(await turn.onTool(randomUUID(),'workday_knowledge',args)));
  }
  await turn.onDelta('已读取资料');
 });
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'查阅选中的资料',model:f.model,context:{...emptyContext(),knowledgeRefs:[{id:fixed.id,version:fixed.version}]}}));
 expect(results[0].items).toMatchObject([{id:doc.id,category:'团队资料'}]);
 expect(results[1]).toMatchObject({content:doc.content});
 expect(f.store.list<Knowledge>('knowledge')).toEqual([fixed]);
});
it('rejects unsolicited, unclear or archived requests and never lets a file name choose a path',async()=>{
 const f=await setup();
 for(const text of ['我想了解如何导入资料？','不要新建资料：测试','新建资料','请解释“导入资料”']){
  await expect(f.capture(text)).rejects.toThrow();
 }
 await f.service.call('conversations.archive',{id:f.chat.id,expectedVersion:f.chat.version,archived:true});
 await expect(f.capture('导入资料')).rejects.toThrow('聊天');
 expect(f.filePicker).not.toHaveBeenCalled();expect(f.store.list('knowledge')).toEqual([]);
});
it('classifies identical file names by content and keeps personal references out of projects',async()=>{
 const f=await setup();
 const project=await f.service.call('projects.save',{name:'不能自动选中',description:'',directory:f.dir});
 const projectChat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:null});
 const samples=[
  ['会议纪要\n讨论下一次版本规划','会议记录'],['请求参数 A\n响应示例 B','技术文档'],
  ['发票号码 111\n价税合计 10','财务资料'],['A13XYZQ',null]
 ] as const;
 for(const [body,category] of samples){
  await f.file('reference.txt',body);
  const doc=await f.capture('导入资料');
  expect(doc).toMatchObject({name:'reference.txt',projectId:null,content:body,category});
  await expect(f.service.call('chat.send',{conversationId:projectChat.id,model:f.model,text:'测试跨项目引用',
   context:{...emptyContext(),knowledgeRefs:[{id:doc!.id,version:doc!.version}]}})).rejects.toThrow('所选资料版本或归属已变化');
 }
 expect(f.host.turns).toHaveLength(0);
 expect(f.store.list('knowledge')).toHaveLength(4);
 const personal=await f.service.call('knowledge.capture',{owner:{...f.owner,conversationId:null},text:'新建资料：无项目的草稿'});
 expect(personal).toMatchObject({projectId:null,category:null,content:'无项目的草稿'});
 const scoped=await f.service.call('knowledge.capture',{owner:{...f.owner,conversationId:projectChat.id,projectId:project.id},text:'新建资料：项目计划'});
 expect(scoped).toMatchObject({projectId:project.id,category:'项目资料'});
});
it('falls back to unclassified without losing sound input when classification throws',async()=>{
 const f=await setup();
 const classifier=await import('../../src/main/knowledge/reference-category');
 vi.spyOn(classifier,'classifyReference').mockImplementationOnce(()=>{throw Error('fixture failure');});
 const doc=await f.capture('新建资料《项目计划》：第一阶段');
 expect(doc).toMatchObject({projectId:null,name:'项目计划',content:'第一阶段',category:null});
 expect(f.store.list('knowledge')).toEqual([doc]);
});
it('rejects a project move during import, and never triggers from a scheduled prompt',async()=>{
 const f=await setup();
 const project=await f.service.call('projects.save',{name:'迁移验证',description:'',directory:f.dir});
 const file=path.join(f.dir,'周报.md');await fs.writeFile(file,'未提交正文');
 f.filePicker.mockImplementationOnce(async()=>{
  await f.service.call('conversations.move',{id:f.chat.id,expectedVersion:f.chat.version,projectId:project.id});
  return file;
 });
 await expect(f.capture('导入资料')).rejects.toThrow('聊天');
 const schedule=await f.service.call('schedules.save',{name:'计划测试',projectId:null,model:f.model,prompt:'导入资料',enabled:false,
  context:emptyContext(),spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'}});
 f.response(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["核对定时任务"]}':'已核对'));
 const run=await f.service.call('schedules.run',{id:schedule.id,triggerId:randomUUID()});
 await vi.waitFor(()=>expect(f.store.get('runs',run.id)).toMatchObject({status:'success'}));
 expect(f.filePicker).toHaveBeenCalledOnce();expect(f.store.list('knowledge')).toHaveLength(0);
});
it('captures only the final assistant text after a tool receipt, leaving its private output out',async()=>{
 const f=await setup();
 const conversationId=f.chat.id;
 f.response(async turn=>{
  await turn.onTool(randomUUID(),'workday_knowledge',{operation:'list'});
  await turn.onDelta('会议纪要\n只保存最终答复');
 });
 await done(f,await f.service.call('chat.send',{conversationId,model:f.model,text:'整理本周会议',context:emptyContext()}));
 const messages=f.store.conversationMessages(conversationId);
 expect(messages.at(-1)?.role).toBe('tool');
 const reply=messages.find(m=>m.role==='assistant')!;
 const doc=await f.capture('把上一条回复保存到我的资料',reply.id);
 expect(doc).toMatchObject({name:'会议纪要',content:'会议纪要\n只保存最终答复',projectId:null,category:'会议记录'});
 expect(f.store.conversationMessages(conversationId)).toEqual(messages);
});
it('does not persist an address, question, or unselected file pointer and only stores an expressly requested URL verbatim',async()=>{
 const f=await setup();
 for(const input of ['https://example.org/保存到我的资料：内容','新建资料 需要选项目吗？','新建资料 如何操作：要先选项目吗？','把这个文件保存到我的资料吗？','把它存到我的资料']){
  await expect(f.capture(input)).rejects.toThrow('请明确');
 }
 expect(f.filePicker).not.toHaveBeenCalled();
 for(const input of ['把这个文件保存到我的资料','把这个附件存到我的资料','把 /tmp/sample.txt 保存到我的资料']){
  expect(await f.capture(input)).toBeNull();
 }
 expect(f.filePicker).toHaveBeenCalledTimes(3);
 expect(f.store.list('knowledge')).toEqual([]);
 const url='https://example.org/?q=保存到我的资料：测试';
 const doc=await f.capture('新建资料\n'+url);
 expect(doc?.content).toBe(url);
 expect(f.store.list('knowledge')).toEqual([doc]);
 expect(f.host.turns).toEqual([]);
});
it('rejects a receipt, older reply, a different chat and a newer unfinished turn without copying anything else',async()=>{
 const f=await setup();
 const other=await f.service.call('conversations.create',{projectId:null,date:null,model:null});
 const answer:Message={id:randomUUID(),requestId:randomUUID(),role:'assistant',status:'complete',createdAt:new Date().toISOString(),conversationId:f.chat.id,content:'旧回复'};
 const foreign={...answer,id:randomUUID(),conversationId:other.id,content:'其他对话'};
 const user={...answer,id:randomUUID(),role:'user' as const,content:'问题'};
 const final={...answer,id:randomUUID(),requestId:randomUUID(),replyToMessageId:user.id,content:'最终答复'};
 const receipt={...final,id:randomUUID(),role:'tool' as const,content:'工具回执'};
 await f.store.transaction(()=>{for(const m of [user,answer,foreign,final,receipt])f.store.put('messages',m);});
 const text='把上一条回复保存到我的资料';
 for(const m of [answer,foreign,receipt])await expect(f.capture(text,m.id)).rejects.toThrow('回复');
 expect(f.store.list('knowledge')).toEqual([]);
 const doc=await f.capture(text,final.id);
 expect(doc?.content).toBe('最终答复');
 await f.store.transaction(()=>f.store.put('messages',{...final,id:randomUUID(),role:'user',content:'新问题'}));
 await expect(f.capture(text,final.id)).rejects.toThrow('回复');
 expect(f.store.list('knowledge')).toEqual([doc]);
});
it('rejects an orphaned assistant or a late reply to an earlier question',async()=>{
 const f=await setup(),text='把上一条回复保存到我的资料';
 const orphan:Message={id:randomUUID(),requestId:randomUUID(),role:'assistant',status:'complete',createdAt:new Date().toISOString(),conversationId:f.chat.id,content:'无关联回复'};
 await f.store.transaction(()=>f.store.put('messages',orphan));
 await expect(f.capture(text,orphan.id)).rejects.toThrow('回复');
 const old={...orphan,id:randomUUID(),requestId:randomUUID(),role:'user' as const,content:'旧问题'};
 const newer={...old,id:randomUUID(),requestId:randomUUID(),content:'新问题'};
 const late={...orphan,id:randomUUID(),replyToMessageId:old.id,content:'迟到回复'};
 await f.store.transaction(()=>{for(const msg of [old,newer,late])f.store.put('messages',msg);});
 await expect(f.capture(text,late.id)).rejects.toThrow('回复');
 expect(f.store.list('knowledge')).toEqual([]);
});
