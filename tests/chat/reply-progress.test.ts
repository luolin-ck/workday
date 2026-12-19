import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { expect, it } from 'vitest';
import type { Message, ToolCall } from '../../src/shared/types';
import { ReplyFlow, replyStatus } from '../../src/renderer/chat/TurnActivity';

const reply: Message = { id:'a', conversationId:'c', requestId:'r', role:'assistant', status:'running', content:'', createdAt:'' };
const tool: ToolCall = { id:'tool', name:'workday_media_generate', arguments:'{}', kind:'media', status:'running' };

it('uses the component drawing for Skill and MCP calls without relabelling other tools', () => {
  const calls: ToolCall[] = [
    {id:'read', name:'workday_skill_read', kind:'skill', status:'success', arguments:'{}'},
    {id:'run', name:'workday_skill_run', kind:'skill', status:'success', arguments:'{}'},
    {id:'service', name:'lookup', mcpId:'server', status:'success', arguments:'{}'},
    {id:'file', name:'workday_artifact_read', status:'success', arguments:'{}'},
  ];
  const message: Message = {...reply, status:'complete', toolCalls:calls, parts:calls.map(({id})=>({type:'tool', id}))};
  const html = renderToStaticMarkup(createElement(ReplyFlow, {message}));
  expect(html).toMatch(/lucide-skill .*已读取技能文件.*lucide-skill .*已运行脚本.*lucide-mcp .*已调用 lookup.*lucide-folder .*已读取文件/s);
});

it('distinguishes waiting for the first character from streaming the current text segment', () => {
  expect(replyStatus(reply)).toMatchObject({phase:'waiting',label:'正在等待回复'});
  expect(replyStatus({...reply,content:'已收到的首段'})).toMatchObject({phase:'streaming',label:'正在回复'});
  const message: Message = {...reply,content:'前半段后半段',parts:[
    {type:'text',text:'前半段'},{type:'tool',id:'tool'},{type:'text',text:'后半段'}
  ],toolCalls:[{...tool,status:'success'}]};
  const html=renderToStaticMarkup(createElement(ReplyFlow,{message,streaming:true}));
  expect(html.match(/data-streaming="true"/g)).toHaveLength(1);
  expect(html.indexOf('前半段')).toBeLessThan(html.indexOf('data-streaming'));
  expect(html.indexOf('data-streaming')).toBeLessThan(html.indexOf('后半段'));
  expect(replyStatus({...message,parts:message.parts!.slice(0,2)})).toMatchObject({phase:'waiting'});
  expect(replyStatus({...message,status:'complete'})).toBeUndefined();
  expect(replyStatus({...reply,content:'保留的前文',snapshot:{continuationPrefix:'保留的前文'}})).toMatchObject({phase:'waiting'});
  expect(replyStatus({...reply,content:'保留的前文新字',snapshot:{continuationPrefix:'保留的前文'}})).toMatchObject({phase:'streaming'});
});

it('shows the latest real image stage for direct requests and collapsed media tools', () => {
  const stage='AI 帧表已保存；正在裁切 24 帧并合成 GIF…';
  expect(replyStatus({...reply,imageJobId:'j'})).toMatchObject({phase:'image',label:'正在准备图片'});
  expect(replyStatus({...reply,imageJobId:'j',content:'正在生图：fixture\n'+stage+'\n'})).toMatchObject({phase:'image',label:stage});
  const message: Message={...reply,toolCalls:[{...tool,result:stage}],parts:[{type:'tool',id:'tool'}]};
  expect(replyStatus(message)).toBeUndefined();
  expect(renderToStaticMarkup(createElement(ReplyFlow,{message}))).toContain(stage);
  expect(renderToStaticMarkup(createElement(ReplyFlow,{message}))).toContain('activity-pulse');
  expect(replyStatus({...message,imageJobId:'j',snapshot:{mediaTool:true},content:'正文',parts:[{type:'text',text:'正文'}],toolCalls:[{...tool,status:'success'}]})).toMatchObject({phase:'streaming'});
  expect(replyStatus({...reply,imageJobId:'j',status:'cancelled'})).toMatchObject({status:'cancelled'});
  for (const status of ['complete','cancelled','failed'] as const) {
    const stopped=renderToStaticMarkup(createElement(ReplyFlow,{message:{...message,status}}));
    expect(stopped).not.toContain('activity-pulse');
    expect(stopped).not.toContain('data-streaming');
  }
});

it('keeps one collapsed trace and renders the accepted Markdown answer once, even across model events', () => {
  const message: Message = {...reply, status:'complete', content:'**已交付**', parts:[
    {type:'text',text:'先检查文件。'},
    {type:'activity',activity:{kind:'summary',id:'s1',status:'complete',text:'检查文件列表'}},
    {type:'tool',id:'t1'},
    {type:'activity',activity:{kind:'summary',id:'s2',status:'complete',text:'核对内容'}},
    {type:'tool',id:'t2'},
    {type:'text',text:'**已'},
    {type:'activity',activity:{kind:'summary',id:'s3',status:'complete',text:'整理结论'}},
    {type:'text',text:'交付**'}
  ],toolCalls:[
    {id:'t1',name:'workday_artifact_read',status:'success',arguments:'{}'},
    {id:'t2',name:'workday_artifact_validate',status:'success',arguments:'{}'}
  ]};
  const html=renderToStaticMarkup(createElement(ReplyFlow,{message}));
  expect(html.match(/<details class="turn-activity reply-process">/g)).toHaveLength(1);
  expect(html).toContain('2 次工具调用');
  expect(html).not.toContain('模型公开摘要');
  const [trace,body]=html.split('class="message-content message-markdown"');
  expect(trace).toMatch(/先检查文件。.*检查文件列表.*已读取文件.*核对内容.*已校验文件.*整理结论.*<\/details>/s);
  expect(body).toContain('<strong>已交付</strong>');
  expect(html.match(/已交付/g)).toHaveLength(1);
});

it('renders accepted content when the only ordered parts are progress, or when the draft was replaced', () => {
  const message:Message={...reply,status:'complete',content:'最终回答',parts:[
    {type:'activity',activity:{kind:'summary',id:'s1',status:'complete',text:'准备检查'}}
  ]};
  const render=(m:Message)=>renderToStaticMarkup(createElement(ReplyFlow,{message:m}));
  expect(render(message)).toContain('<p>最终回答</p>');
  const replacement=render({...message,parts:[...message.parts!,{type:'text',text:'已替换的草稿'}]});
  expect(replacement).not.toContain('已替换的草稿');
  expect(replacement).toContain('<p>最终回答</p>');
  expect(render({...message,parts:undefined})).not.toContain('<details');
});

it('keeps actions requiring attention outside the collapsed process while running', () => {
  const message:Message={...reply,parts:[
    {type:'activity',activity:{kind:'summary',id:'s1',status:'complete',text:'准备检查'}},
    {type:'tool',id:'t1'}
  ],toolCalls:[{id:'t1',name:'workday_skill_run',status:'running',arguments:'{}'}]};
  const html=renderToStaticMarkup(createElement(ReplyFlow,{message,waitingApproval:true}));
  expect(html).toMatch(/reply-process.*<\/details>.*等待你确认运行脚本/s);
  expect(html.match(/等待你确认运行脚本/g)).toHaveLength(1);
});

it('describes legacy interrupted turns without repeating the internal budget error', () => {
  const message:Message={...reply,status:'failed',error:'模型调用已达到工作或节点预算'};
  const work={status:'budget_exhausted',stopReason:message.error} as NonNullable<Parameters<typeof replyStatus>[1]>;
  expect(replyStatus(message,work)).toMatchObject({label:'回复未完成',status:'interrupted'});
  expect(JSON.stringify(replyStatus(message,work))).not.toMatch(/预算|上限/);
  expect(replyStatus(message)).toMatchObject({label:'回复未完成',status:'interrupted'});
  expect(replyStatus({...message,error:'请求失败'})).toMatchObject({label:'回复失败',reason:'请求失败'});
});

it('offers checkpoint continuation without a stale time limit or a second retry hint', () => {
  const work={status:'budget_exhausted',canResumeTimeLimit:true} as NonNullable<Parameters<typeof replyStatus>[1]>;
  expect(replyStatus({...reply,status:'failed'},work)).toEqual({
    label:'回复未完成',reason:'进度已保存，可从上次完成的步骤继续。',status:'paused'
  });
});
