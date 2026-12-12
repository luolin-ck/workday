import {randomUUID} from 'node:crypto';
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
