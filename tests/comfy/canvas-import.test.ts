import {afterEach,expect,it,vi} from 'vitest';
const {on,execute}=vi.hoisted(()=>({
 on:vi.fn(),execute:vi.fn(({func,args})=>func(...args))
}));
vi.mock('electron',()=>({ipcRenderer:{on},contextBridge:{executeInMainWorld:execute}}));
afterEach(()=>{vi.unstubAllGlobals();execute.mockClear();});
async function simulate(mode='disabled',node='Example',version=true){
 const loadApiJson=vi.fn().mockResolvedValue(undefined);
 const queuePrompt=vi.fn();
 const app={extensionManager:{workflow:{tabsRestored:true},queueSettings:{mode}},loadApiJson:version?loadApiJson:undefined,queuePrompt};
 const win={app,location:{origin:'http://127.0.0.1:8188'},LiteGraph:{registered_node_types:{Example:{}}}};
 vi.stubGlobal('window',win);
 vi.stubGlobal('document',{querySelector:()=>null});
 const port={postMessage:vi.fn(),close:vi.fn()};
 const graph={1:{class_type:node,inputs:{text:'"; window.queuePrompt(); // `$'+'{secret}`'}}};
 await import('../../src/main/comfy/canvas-import');
 await on.mock.calls[0][1]({ports:[port]},JSON.stringify(graph));
 expect(queuePrompt).not.toHaveBeenCalled();
 expect(execute.mock.calls[0][0].func.toString()).not.toContain('secret');
 return {loadApiJson,graph,result:port.postMessage.mock.calls[0][0]};
}
it('passes the graph as inert data to ComfyUI with no filename to reuse or overwrite',async()=>{
 const {loadApiJson,graph,result}=await simulate();
 expect(loadApiJson).toHaveBeenCalledWith(graph);
 expect(result).toBe('ok');
});
it('rejects missing nodes before modifying the active editor',async()=>{
 const {loadApiJson,result}=await simulate('disabled','MissingNode');
 expect(loadApiJson).not.toHaveBeenCalled();
 expect(result).toEqual({missing:0});
});
it('requires manual queue mode before loading',async()=>{
 const {loadApiJson,result}=await simulate('change');
 expect(loadApiJson).not.toHaveBeenCalled();
 expect(result).toBe('auto');
});
it('reports incompatible frontends without invoking the editor',async()=>{
 const {loadApiJson,result}=await simulate('disabled','Example',false);
 expect(loadApiJson).not.toHaveBeenCalled();
 expect(result).toBe('unsupported');
});
