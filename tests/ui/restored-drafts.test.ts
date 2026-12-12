import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MantineProvider} from '@mantine/core';
import {expect,it} from 'vitest';
import {QueuedMessages} from '../../src/renderer/chat/WorkInteraction';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import type {Conversation} from '../../src/shared/types';

it('shows restored drafts with edit, send and delete controls alongside the active queue',()=>{
 const conversation={id:'chat',restoredDrafts:[{id:'draft',text:'恢复的文字'}],queuedMessages:[{id:'next',workId:'work',text:'正在排队'}]} as Conversation;
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,
  {value:{} as Runtime,children:createElement(QueuedMessages,{conversation,canSend:true,onSendDraft:async()=>{}})})}));
 for(const text of ['恢复的草稿','恢复的文字','编辑草稿','发送草稿','删除草稿','正在排队','发送队首'])expect(html).toContain(text);
});
