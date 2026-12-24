import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';
import * as dingTalk from '../../src/main/cowork/dingtalk-document';

it('reads a pasted DingTalk link in a chat outside a project using the configured skill',async()=>{
 const f=await fixture();
 const url='https://alidocs.dingtalk.com/i/nodes/example123';
 const reader=vi.spyOn(dingTalk,'readDingTalkDocument').mockResolvedValue({url,title:'Example',content:'Document body from the gateway',nextCursor:null});
 let result='';
 f.response(async turn=>{
  const available=f.host.nativeTurns.at(-1)!.tools.map(tool=>tool.name);
  if(available.includes('workday_dingtalk_read')) result=await turn.onTool(randomUUID(),'workday_dingtalk_read',{url});
  await turn.onDelta(result||'No reader available');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:`帮我看看 ${url}?utm_source=im。`,model:f.model,context:emptyContext()});
 await done(f,sent);
 expect(reader).toHaveBeenCalled();
 expect(result).toContain('Document body from the gateway');
});

it('reads a link from the same legacy chat when the user asks to try again',async()=>{
 const f=await fixture();
 const source='https://alidocs.dingtalk.com/i/nodes/';
 const original=source+'original', assistantLink=source+'assistant', toolLink=source+'tool', foreignLink=source+'foreign';
 const other=await f.service.call('conversations.create',{projectId:null,date:null,model:f.model});
 // Persist the kind of history an existing chat already has, without a successful read or a new-format session cache.
 await f.store.transaction(()=>{
  const previous={id:randomUUID(),requestId:randomUUID(),conversationId:f.chat.id,createdAt:'2026-01-01T00:00:00Z',status:'complete' as const};
  f.store.put('messages',{...previous,role:'user',content:'看下'+original+'?utm_source=im。'});
  f.store.put('messages',{...previous,id:randomUUID(),role:'assistant',content:'本轮没有读取工具。关联资料 '+assistantLink});
  f.store.put('messages',{...previous,id:randomUUID(),role:'tool',content:'关联资料 '+toolLink});
  f.store.put('messages',{...previous,id:randomUUID(),requestId:randomUUID(),conversationId:other.id,role:'user',content:foreignLink});
 });
 const reader=vi.spyOn(dingTalk,'readDingTalkDocument').mockImplementation(async url=>({url,title:'Example',content:'Recovered document body',nextCursor:null}));
 const denied:string[]=[];
 let offered:string[]|undefined;
 let result='';
 f.response(async turn=>{
  const descriptor=f.host.nativeTurns.at(-1)!.tools.find(t=>t.name==='workday_dingtalk_read');
  offered=descriptor && dingTalk.dingTalkDocumentUrls(descriptor.description);
  if(offered?.length){
   const forbidden=offered[0]===original?[assistantLink,toolLink,foreignLink]:[original];
   for(const url of forbidden){
    const reply=await turn.onTool(randomUUID(),'workday_dingtalk_read',{url});
    denied.push(JSON.parse(reply).error?.code);
   }
   result=await turn.onTool(randomUUID(),'workday_dingtalk_read',{url:offered[0]});
  }
  await turn.onDelta(result||'No reader available');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text:'再试下看能读到钉钉文档了么',model:f.model,context:emptyContext()});
 await done(f,sent);
 expect(result).toContain('Recovered document body');
 expect(reader.mock.calls.map(args=>args[0])).toEqual([original]);
 expect(offered).toEqual([original]);
 expect(denied).toEqual(['SCOPE','SCOPE','SCOPE']);
 const replacement=source+'replacement';
 const next=await f.service.call('chat.send',{conversationId:f.chat.id,text:'换这份 '+replacement,model:f.model,context:emptyContext()});
 await done(f,next);
 expect(offered).toEqual([replacement]);
 expect(denied).toEqual(['SCOPE','SCOPE','SCOPE','SCOPE']);
 expect(reader.mock.calls.map(args=>args[0])).toEqual([original,replacement]);
});

const nodeUrl='https://alidocs.dingtalk.com/i/nodes/';
const taskFields={date:'2026-12-23',projectId:null,completed:false};

it('reads a document from an explicitly selected task and can request blocks only for that document',async ctx=>{
 const f=await fixture(),url=nodeUrl+'selected',other=nodeUrl+'unselected';
 const task=await f.service.call('tasks.save',{...taskFields,title:'Selected',notes:'参考：'+url+'?from=im。'});
 await f.service.call('tasks.save',{...taskFields,title:'Unselected',notes:other});
 // Run the real host bridge with a local CLI fixture and no credentials or network.
 vi.stubEnv('CODEX_HOME',f.dir);
 ctx.onTestFinished(()=>{vi.unstubAllEnvs();});
 const scripts=path.join(f.dir,'skills/dingtalk-doc-rw/scripts');
 await mkdir(scripts,{recursive:true});
 await writeFile(path.join(scripts,'dingtalk_doc.mjs'),`
  const [mode,flag,target]=process.argv.slice(2);
  if(flag!=='--url'||target!=='${url}'||!['read','read-blocks'].includes(mode))process.exit(1);
  console.log(JSON.stringify(mode==='read'?{markdown:'[Card]'}:{blocks:[{text:'Structured body'}]}));
 `);
 const reader=vi.spyOn(dingTalk,'readDingTalkDocument');
 let offered:string[]|undefined;
 const replies:string[]=[];
 f.response(async turn=>{
  const tool=f.host.nativeTurns.at(-1)!.tools.find(t=>t.name==='workday_dingtalk_read');
  offered=tool&&dingTalk.dingTalkDocumentUrls(tool.description);
  if(tool){
   for(const args of [{url},{url:other,mode:'blocks'},{url,mode:'blocks'}]){
    replies.push(await turn.onTool(randomUUID(),tool.name,args));
   }
  }
  await turn.onDelta('Done');
 });
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'读取勾选的待办里的文档',model:f.model,context:{...emptyContext(),taskIds:[task.id]}}));
 expect(offered).toEqual([url]);
 expect(reader.mock.calls.map(args=>args[0])).toEqual([url,url]);
 expect(replies[0]).toContain('[Card]');
 expect(JSON.parse(replies[1]).error.code).toBe('SCOPE');
 expect(replies[2]).toContain('Structured body');
});

it('does not inherit task links after deselection or grant them through the all-day calendar',async()=>{
 const f=await fixture(),url=nodeUrl+'selectedTitle';
 const task=await f.service.call('tasks.save',{...taskFields,title:url,notes:url});
 const offered:string[][]=[];
 f.response(async turn=>{
  const tool=f.host.nativeTurns.at(-1)!.tools.find(t=>t.name==='workday_dingtalk_read');
  offered.push(tool?dingTalk.dingTalkDocumentUrls(tool.description):[]);
  await turn.onDelta('Done');
 });
 for(const context of [{...emptyContext(),taskIds:[task.id]},emptyContext(),{...emptyContext(),date:taskFields.date,calendarTasks:true}]){
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'查看参考资料',model:f.model,context}));
 }
 expect(offered).toEqual([[url],[],[]]);
});

it('prefers this turn over an older pasted link and freezes task links on retry',async()=>{
 const f=await fixture(),old=nodeUrl+'old',original=nodeUrl+'original',edited=nodeUrl+'edited';
 const fields={...taskFields,title:original,notes:''};
 const task=await f.service.call('tasks.save',fields);
 const send=(text:string,taskIds:string[])=>f.service.call('chat.send',{conversationId:f.chat.id,text,model:f.model,context:{...emptyContext(),taskIds}});
 await done(f,await send(old,[]));
 const offered:string[][]=[];
 f.response(async turn=>{
  const tool=f.host.nativeTurns.at(-1)!.tools.find(t=>t.name==='workday_dingtalk_read');
  offered.push(tool?dingTalk.dingTalkDocumentUrls(tool.description):[]);
  await turn.onDelta('Done');
 });
 const first=await send('查看选中的任务',[task.id]);
 await done(f,first);
 await f.service.call('tasks.save',{...fields,id:task.id,expectedVersion:task.version,title:edited});
 await done(f,await f.service.call('chat.retry',{conversationId:f.chat.id,userMessageId:first.userMessageId}));
 await done(f,await send('对比 '+original,[task.id]));
 expect(offered).toEqual([[original],[original],[original,edited]]);
});
