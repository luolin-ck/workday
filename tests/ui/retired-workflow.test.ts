import {MantineProvider} from '@mantine/core';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {Chat} from '../../src/renderer/chat/chat';
import {messageDetailRows} from '../../src/renderer/chat/ChatMessageContent';
import {HarnessPicker} from '../../src/renderer/harness/HarnessPicker';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {emptyContext,type AppState,type Message} from '../../src/shared/types';
const COMFY_MODEL={sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'};
const COMFY_WORKFLOW_ID='9f769e41-48db-490f-bfc7-1bb01d914465';

const ref={id:COMFY_WORKFLOW_ID,version:1,hash:'b'.repeat(64)};
const flows=[
  {name:'色卡示例',builtin:true,usesPrompt:true,ref:{...ref,hash:'a'.repeat(64)}},
  {name:'图像创作',builtin:false,usesPrompt:true,ref}
];
function render(children:ReactNode,items=flows){
  const state={
    conversations:[{id:'chat',projectId:null,title:'讨论',harness:ref,queuedMessages:[{id:'q',workId:'w',text:'排队内容'}],context:{...emptyContext(),taskIds:['task']}}],
    skills:[],plugins:[],knowledge:[],tasks:[],sources:[],projects:[],grants:[],mcpServers:[],
    workSessions:[],drafts:[],comfyWorkflows:items
  } as unknown as AppState;
  const value={state,call:vi.fn(),report:vi.fn()} as unknown as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
}
it('does not offer old graphs even when stale catalog data is supplied',()=>{
 const html=render(createElement(HarnessPicker,{value:ref,simple:false,onChange:vi.fn()}));
 expect(html).toContain('不可用');
 expect(html).not.toContain('图像创作');
});
it('explains retired bindings in chat and disables sending until explicitly changed',()=>{
 const html=render(createElement(Chat,{conversationId:'chat',date:null}));
 expect(html).toContain('已停用');
 expect(html).toContain('撤回：排队内容');
 expect(html).not.toContain('图像创作');
 expect(html.match(/<button[^>]*aria-label="发送消息"[^>]*>/)?.[0]).toContain('disabled');
});
it('preserves old output details without language-model token accounting',()=>{
 const message:Message={id:'m',conversationId:'chat',requestId:'r',createdAt:'',status:'running',role:'assistant',content:'',snapshot:{model:COMFY_MODEL}};
  const rows=messageDetailRows(message,'ComfyUI · 生成色卡');
  expect(rows.map(row=>row.label)).toContain('工作流');
  expect(rows.map(row=>row.label)).not.toContain('总 Token');
});
