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
