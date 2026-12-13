import {MantineProvider} from '@mantine/core';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {ComfyPage} from '../../src/renderer/comfy/ComfyPage';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {COMFY_WORKFLOW_ID} from '../../src/shared/comfy';

it('shows a separate canvas action and details without loading or running a quick-open selection',()=>{
 const flow={ref:{id:COMFY_WORKFLOW_ID,version:1,hash:'a'.repeat(64)},name:'双图',builtin:false,usesPrompt:false};
 const call=vi.fn();
 const value={state:{comfyWorkflows:[flow]},call,report:vi.fn()} as unknown as Runtime;
 const children=createElement<{initialFlowHash?:string}>(ComfyPage,{initialFlowHash:flow.ref.hash});
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
 expect(html.includes('aria-label="查看 双图"')).toBe(true);
 expect(html.includes('aria-label="在画布中打开 双图"')).toBe(true);
 expect(call).not.toHaveBeenCalled();
});

it.each([
 [undefined,'仅本机',false],
 [{mode:'local'},'仅本机',false],
 [{mode:'system'},'系统网络',true],
 [{mode:'proxy',port:8888},'本机代理',true]
] as const)('only offers manual cloud access when enabled (%j)',(comfyNetwork,label,online)=>{
 const call=vi.fn();
 const value={state:{comfyNetwork},call,report:vi.fn()} as unknown as Runtime;
 for(const initialFlowHash of [undefined,'a'.repeat(64)]){
  const children=createElement<{initialFlowHash?:string}>(ComfyPage,{initialFlowHash});
  const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
  expect(html.includes('aria-label="ComfyUI 网络设置"')).toBe(true);
  expect(html.includes(label)).toBe(true);
  expect(html.includes('打开云端')).toBe(online);
  expect(html.includes('导入 API')).toBe(true);
  expect(html.includes('保存工作流')).toBe(!initialFlowHash);
 }
 expect(call).not.toHaveBeenCalled();
});
