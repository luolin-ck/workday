import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { expect, it } from 'vitest';
import type { Message, ToolCall } from '../../src/shared/types';
import { ReplyFlow, replyStatus } from '../../src/renderer/chat/TurnActivity';

const reply: Message = { id:'a', conversationId:'c', requestId:'r', role:'assistant', status:'running', content:'', createdAt:'' };
const tool: ToolCall = { id:'tool', name:'workday_media_generate', arguments:'{}', kind:'media', status:'running' };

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
  expect(replyStatus({...message,imageJobId:'j',snapshot:{mediaTool:true},content:'正文',parts:[{type:'text',text:'正文'}],toolCalls:[{...tool,status:'success'}]})).toMatchObject({phase:'streaming'});
  expect(replyStatus({...reply,imageJobId:'j',status:'cancelled'})).toMatchObject({status:'cancelled'});
  for (const status of ['complete','cancelled','failed'] as const) {
    const stopped=renderToStaticMarkup(createElement(ReplyFlow,{message:{...message,status}}));
    expect(stopped).not.toContain('chat-bottom-dots');
    expect(stopped).not.toContain('data-streaming');
  }
});
