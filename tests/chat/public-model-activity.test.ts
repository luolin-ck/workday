import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {emptyContext,type Message} from '../../src/shared/types';
import {ReplyFlow} from '../../src/renderer/chat/TurnActivity';
import {mergeChatHistory} from '../../src/renderer/chat/chat-attempts';
import {finishReply,maxActivityText,maxReplyActivities,publicModelActivity,resumeReply,upsertReplyActivity,type ReplyStream} from '../../src/shared/chat-stream';
import {fixture,done} from '../fixtures/chat-service';

it('persists only public provider activity in order with verified tools and never adds it to the answer or future model input',async()=>{
 const f=await fixture(),events:any[]=[];
 f.service.subscribe(event=>events.push(event));
 const source=await f.service.call('sources.save',{name:'Local activity',protocol:'codex-cli',baseUrl:'',models:[]});
 const model={sourceId:source.id,modelId:'codex-default'};
 let captured:Message|undefined;
 f.response(async turn=>{
  const native=(turn as any).native;
  await native.onActivity?.({kind:'reasoning',id:'private-1',text:'NONPUBLIC_REASONING',status:'complete'});
  await native.onActivity?.({kind:'tool',id:'unverified',text:'UNVERIFIED_TOOL',status:'complete'});
  await native.onActivity?.({kind:'commentary',id:'a',text:'PUBLIC_UPDATE',status:'complete',raw:'NONPUBLIC_PAYLOAD'});
  await native.onActivity?.({kind:'summary',id:'b',text:'PUBLIC',status:'running'});
  await native.onActivity?.({kind:'summary',id:'b',text:'PUBLIC_SUMMARY',status:'complete'});
  await native.onActivity?.({kind:'compaction',id:'c',status:'running',text:'NONPUBLIC_COMPACTED_HISTORY'});
  captured=(await f.service.call('conversations.history',{id:f.chat.id})).find(m=>m.role==='assistant');
  await native.onActivity?.({kind:'compaction',id:'c',status:'complete'});
  await turn.onTool('verified-time','workday_time',{});
  await turn.onDelta('FINAL_ANSWER');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model,text:'Original question',context:emptyContext()});
 await done(f,sent);
 const message=(await f.service.call('conversations.history',{id:f.chat.id})).find(m=>m.role==='assistant')!;
 expect(captured?.parts).toContainEqual({type:'activity',activity:{id:expect.any(String),kind:'compaction',status:'running'}});
 const parts=message.parts as any[];
 expect(parts.map(p=>p.type==='activity'?p.activity.kind:p.type)).toEqual(['commentary','summary','compaction','tool','text']);
 expect(parts[1].activity).toMatchObject({status:'complete',text:'PUBLIC_SUMMARY'});
 expect(message.content).toBe('FINAL_ANSWER');
 expect(events.some(e=>e.type==='chatActivity')).toBe(true);
 expect(JSON.stringify([events,message])).not.toMatch(/NONPUBLIC|UNVERIFIED_TOOL/);
 const backup=await f.service.backup();await (f.service as any).validateBackup(backup);
 expect(JSON.stringify(backup.rows.messages)).toContain('PUBLIC_SUMMARY');
 f.response(turn=>turn.onDelta('NEXT_ANSWER'));const start=f.host.nativeTurns.length;
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model,text:'Next',context:emptyContext()}));
 expect(JSON.stringify(f.host.nativeTurns.slice(start).map(t=>t.nativeHistory))).not.toMatch(/PUBLIC_UPDATE|PUBLIC_SUMMARY|NONPUBLIC/);
});

it('shows public notes, summarizes genuine compaction, and closes unconfirmed activity on stop or resume',()=>{
 const base={id:'reply',conversationId:'c',requestId:'r',role:'assistant',status:'running',createdAt:'',content:'AB',parts:[
  {type:'text',text:'A'},{type:'activity',activity:{kind:'commentary',id:'a',text:'Public progress',status:'complete'}},
  {type:'activity',activity:{kind:'summary',id:'b',text:'Public summary',status:'complete'}},{type:'text',text:'B'},
  {type:'activity',activity:{kind:'compaction',id:'c',status:'running'}}]} as Message;
 const render=(message:Message)=>renderToStaticMarkup(createElement(ReplyFlow,{message}));
 expect(render(base)).toMatch(/Public progress[\s\S]*Public summary[\s\S]*正在压缩上下文/);
 expect(render({...base,status:'failed'})).not.toContain('正在压缩上下文');
 expect(render({...base,...resumeReply(base)})).not.toContain('正在压缩上下文');
 expect(finishReply(base,'AB').parts?.filter(p=>p.type==='text')).toHaveLength(2);
 const live=structuredClone(base),db=structuredClone(base);
 (db.parts!.at(-1) as any).activity.status='complete';
 expect(render(mergeChatHistory([db],[live])[0])).toContain('已压缩上下文');
});

it('bounds cumulative public updates and refuses stale or post-terminal running events',()=>{
 const first=publicModelActivity({kind:'summary',id:'s',text:'x'.repeat(maxActivityText+100),status:'running'});
 expect(first?.kind==='summary'&&first.text.length).toBe(maxActivityText);
 let reply:ReplyStream=upsertReplyActivity({content:'answer'},first!);
 const complete={kind:'summary' as const,id:'s',text:'final summary',status:'complete' as const};
 reply=upsertReplyActivity(reply,complete);
 expect(upsertReplyActivity(reply,first!)).toBe(reply);
 for(let i=0;i<maxReplyActivities+10;i++)reply=upsertReplyActivity(reply,{kind:'compaction',id:'c'+i,status:'complete'});
 expect(reply.parts?.filter(p=>p.type==='activity')).toHaveLength(maxReplyActivities);
 expect(reply.content).toBe('answer');
});

it('shows a script waiting for user approval only while the corresponding prompt is open',()=>{
 const message:Message={id:'reply',conversationId:'c',requestId:'r',role:'assistant',status:'running',createdAt:'',content:'',
  toolCalls:[{id:'call',name:'workday_skill_run',arguments:'{}',status:'running'}]};
 const render=(waitingApproval:boolean)=>renderToStaticMarkup(createElement(ReplyFlow,{message,waitingApproval}));
 expect(render(true)).toContain('等待你确认运行脚本');expect(render(false)).toContain('正在运行脚本');
});

it('displays the host reason on a failed link read without exposing the body of a successful page',()=>{
 const result=(status:'failed'|'success',data:unknown)=>{
  const message:Message={id:'m',conversationId:'c',requestId:'r',role:'assistant',status:'complete',content:'',createdAt:'',
   toolCalls:[{id:'tool',name:'workday_read_link',arguments:'{}',status,result:JSON.stringify(data)}]};
  return renderToStaticMarkup(createElement(ReplyFlow,{message}));
 };
 expect(result('failed',{error:{code:'SCOPE',message:'确认后页面已变化，本次未共享正文。请重新发送链接。'},applied:false})).toContain('确认后页面已变化');
 expect(result('success',{text:'PRIVATE_RESPONSE_TEXT'})).not.toContain('PRIVATE_RESPONSE_TEXT');
});

it.each([
 ['workday_web_search','已搜索网页',{results:[]}],
 ['workday_web_read','已读取公开网页',{text:'sample'}],
 ['workday_web_read','需在浏览器中继续读取',{needsBrowser:true}],
 ['workday_dingtalk_read','已读取钉钉文档',{content:'sample'}],
 ['workday_attachment_read','已读取本地附件',{nextOffset:12000}],
] as const)('shows a bounded activity label for %s (%s)',(name,label,receipt)=>{
 const message:Message={id:'reply',conversationId:'c',requestId:'r',role:'assistant',status:'complete',createdAt:'',content:'',
  toolCalls:[{id:'call',name,arguments:'{}',status:'success',result:JSON.stringify({...receipt,text:'PRIVATE_RESPONSE_TEXT'})}]};
 const html=renderToStaticMarkup(createElement(ReplyFlow,{message}));
 expect(html).toContain(label);
 expect(html).not.toContain('PRIVATE_RESPONSE_TEXT');
});
