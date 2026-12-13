import {MantineProvider,Menu} from '@mantine/core';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import {ComfyPage} from '../../src/renderer/comfy/ComfyPage';
import {RuntimeContext,type Runtime} from '../../src/renderer/shared/ui';
import {COMFY_WORKFLOW_ID} from '../../src/shared/comfy';

function renderPage(state:Partial<Runtime['state']>={},initialFlowHash?:string){
 const call=vi.fn();
 const value={state:{projects:[],...state},call,report:vi.fn()} as unknown as Runtime;
 const children=createElement<{initialFlowHash?:string}>(ComfyPage,{initialFlowHash});
 const html=renderToStaticMarkup(createElement(MantineProvider,{children:createElement(RuntimeContext.Provider,{value,children})}));
 const header=html.match(/<header.*?<\/header>/)?.[0]??'';
 const pressed=Array.from(header.matchAll(/aria-pressed="(true|false)"/g),match=>match[1]==='true');
 expect(call).not.toHaveBeenCalled();
 return {html,header,pressed};
}

it('opens conversation flows first, with only the three ordered workflow controls',()=>{
 const {html,header,pressed}=renderPage();
 expect.soft(html.match(/<h1>.*?<\/h1>/)?.[0]).toBe('<h1>工作流</h1>');
 expect.soft(pressed).toEqual([true,false,false]);
 expect.soft(header.replace(/<[^>]*>/g,'')).toBe('工作流对话流程生图工作流画布');
 expect.soft(html.includes('aria-label="对话流程目录"')).toBe(true);
 expect(html.match(/comfy-canvas|导入 API|保存工作流|网络设置/g)).toBeNull();
});

it('lists user flows first and marks the built-in sample without changing the shared order',()=>{
 const sample={ref:{id:COMFY_WORKFLOW_ID,version:1,hash:'b'.repeat(64)},name:'色卡',builtin:true,usesPrompt:true};
 const flow={...sample,ref:{...sample.ref,hash:'a'.repeat(64)},name:'双图',builtin:false};
 const comfyWorkflows=[sample,flow];
 const {html}=renderPage({comfyWorkflows},flow.ref.hash);
 expect.soft(html.match(/aria-label="查看 [^"]+"/g)).toEqual(['aria-label="查看 双图"','aria-label="查看 色卡"']);
 expect.soft(html.includes('catalog-sample')).toBe(true);
 expect.soft(html.includes('class="plugin-item-description">示例 · ')).toBe(true);
 expect.soft(html.match(/role="img" aria-label="[^"]+"/g)).toEqual(['role="img" aria-label="已保存"','role="img" aria-label="内置示例"']);
 expect(comfyWorkflows).toEqual([sample,flow]);
});

it('offers a menu beside the details without loading or running a quick-open selection',()=>{
 const flow={ref:{id:COMFY_WORKFLOW_ID,version:1,hash:'a'.repeat(64)},name:'双图',builtin:false,usesPrompt:false};
 const sample={...flow,ref:{...flow.ref,hash:'b'.repeat(64)},name:'色卡',builtin:true};
 // Render the portalled menu in place to inspect the real per-workflow actions.
 const dropdown=vi.spyOn(Menu,'Dropdown').mockImplementation(({children})=>createElement('div',null,children));
 try{
  const {html,pressed}=renderPage({comfyWorkflows:[flow,sample]},flow.ref.hash);
  expect(html.includes('aria-label="查看 双图"')).toBe(true);
  expect(html.includes('aria-label="更多操作 双图"')).toBe(true);
  expect(html.includes('aria-label="在画布中打开 双图"')).toBe(true);
  expect(html.includes('aria-label="在画布中打开 色卡"')).toBe(true);
  expect(html.match(/aria-label="移除 [^"]+"/g)).toEqual(['aria-label="移除 双图"']);
  expect(pressed).toEqual([false,true,false]);
 }finally{dropdown.mockRestore();}
});

it.each([
 [undefined,'仅本机',false],
 [{mode:'local'},'仅本机',false],
 [{mode:'system'},'系统网络',true],
 [{mode:'proxy',port:8888},'本机代理',true]
] as const)('only offers manual cloud access when enabled (%j)',(comfyNetwork,label,online)=>{
 for(const initialFlowHash of [undefined,'a'.repeat(64)]){
  const {html}=renderPage({comfyNetwork},initialFlowHash);
  expect(html.includes('aria-label="ComfyUI 网络设置"')).toBe(!!initialFlowHash);
  expect(html.includes(label)).toBe(!!initialFlowHash);
  expect(html.includes('打开云端')).toBe(!!initialFlowHash&&online);
  expect(html.includes('导入 API')).toBe(!!initialFlowHash);
  expect(html.includes('保存工作流')).toBe(false);
 }
});
