import {MantineProvider} from '@mantine/core';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {Chat} from '../../src/renderer/chat/chat';
import {messageDetailRows} from '../../src/renderer/chat/ChatMessageContent';
import {replyStatus} from '../../src/renderer/chat/TurnActivity';
import {HarnessPicker} from '../../src/renderer/harness/HarnessPicker';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {emptyContext,type AppState,type Message} from '../../src/shared/types';
import {COMFY_MODEL,COMFY_WORKFLOW_ID} from '../../src/shared/comfy';

const ref={id:COMFY_WORKFLOW_ID,version:1,hash:'b'.repeat(64)};
const flows=[
  {name:'色卡示例',builtin:true,usesPrompt:true,ref:{...ref,hash:'a'.repeat(64)}},
  {name:'图像创作',builtin:false,usesPrompt:true,ref}
];
function render(children:ReactNode,items=flows){
  const state={
    conversations:[{id:'chat',projectId:null,title:'讨论',harness:ref,context:{...emptyContext(),taskIds:['task']}}],
    skills:[],plugins:[],knowledge:[],tasks:[],sources:[],projects:[],grants:[],mcpServers:[],
    workSessions:[],drafts:[],comfyWorkflows:items
  } as unknown as AppState;
  const value={state,call:vi.fn(),report:vi.fn()} as unknown as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
}
it('resolves a pinned schedule workflow by hash and preserves unavailable selections',()=>{
  const field=createElement(HarnessPicker,{value:ref,simple:false,onChange:vi.fn()});
  const html=render(field);
  expect(html.includes('图像创作')).toBe(true);
  expect(html.includes('选择工作流')).toBe(true);
  expect(render(field,flows.slice(0,1)).includes('不可用')).toBe(true);
});
it('offers a text-only ComfyUI composer without an LLM, task references or an upload menu',()=>{
  const html=render(createElement(Chat,{conversationId:'chat',date:null}));
  expect(html.includes('ComfyUI')).toBe(true);
  expect(html.includes('图像创作')).toBe(true);
  for (const forbidden of ['配置模型源','选择模型与模型源','添加上下文','选择待办','已选待办已移除','选择 Harness']) {
    expect(html.includes(forbidden),forbidden).toBe(false);
  }
});
it('warns about fixed graph inputs and makes a missing workflow explicit',()=>{
  const chat=createElement(Chat,{conversationId:'chat',date:null});
  expect(render(chat,[{...flows[1],usesPrompt:false}])).toContain('按原有参数运行');
  const unavailable=render(chat,[]);
  expect(unavailable).toContain('工作流不可用，请重新选择');
  expect(unavailable).not.toContain('配置模型源');
});
it('uses workflow progress and omits language-model accounting for local jobs',()=>{
  const message:Message={id:'m',conversationId:'chat',requestId:'r',createdAt:'',status:'running',role:'assistant',content:'',snapshot:{model:COMFY_MODEL}};
  expect(replyStatus(message)?.label).toContain('ComfyUI');
  const rows=messageDetailRows(message,'ComfyUI · 生成色卡');
  expect(rows.map(row=>row.label)).toContain('工作流');
  expect(rows.map(row=>row.label)).not.toContain('总 Token');
});
