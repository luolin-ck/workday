import {afterEach,expect,it,vi} from 'vitest';
const {on,execute}=vi.hoisted(()=>({
 on:vi.fn(),execute:vi.fn(({func,args})=>func(...args))
}));
vi.mock('electron',()=>({ipcRenderer:{on},contextBridge:{executeInMainWorld:execute}}));
afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();on.mockClear();execute.mockClear();});
async function simulate(mode='disabled',node='Example',version=true){
 const loadApiJson=vi.fn().mockResolvedValue(undefined);
 const queuePrompt=vi.fn();
 const app={extensionManager:{workflow:{tabsRestored:true},queueSettings:{mode}},loadApiJson:version?loadApiJson:undefined,queuePrompt};
 const win={app,location:{origin:'http://127.0.0.1:8188'},LiteGraph:{registered_node_types:{Example:{}}}};
 vi.stubGlobal('window',win);
 vi.stubGlobal('document',{addEventListener:vi.fn(),querySelector:()=>null});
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

async function localUI(origin='http://127.0.0.1:8188'){
 const events=new Map<string,(event?:unknown)=>void>();
 const style={textContent:''};
 const append=vi.fn();
 vi.stubGlobal('window',{location:{origin}});
 vi.stubGlobal('document',{
  head:{append},createElement:()=>style,
  addEventListener:(name:string,callback:()=>void)=>events.set(name,callback)
 });
 await import('../../src/main/comfy/canvas-import');
 events.get('DOMContentLoaded')?.();
 return {append,css:style.textContent,events};
}
it('omits cloud account controls without hiding normal workflow commands or local profile selection',async()=>{
 const {append,css}=await localUI();
 expect(append).toHaveBeenCalledTimes(1);
 for(const id of ['login-button','login-button-popover','cloud-button','current-user-button','partner-sign-in-to-run-button','partner-run-gate-caption','partner-nodes-education-card','help-menu-item-ask-agent']){
  expect(css).toContain('[data-testid="'+id+'"]');
 }
 expect(css).toContain('[data-nav-id="user"]');
 expect(css).toContain('[data-testid="template-workflow-detail"] section[aria-labelledby$="-cloud-title"]');
 expect(css).not.toContain('paid-template-badge');
 expect(css).toContain('keybinding-row-Comfy.User.OpenSignInDialog');
 expect(css).toMatch(/display:\s*none\s*!important/);
 expect(css).not.toMatch(/queue-button|current-user-indicator|help-center-button|global-workflow-template-selector/);
 expect(execute).not.toHaveBeenCalled();
});
it('does not customize a page outside the embedded local origin',async()=>{
 const {append,events}=await localUI('https://cloud.comfy.org');
 expect(append).not.toHaveBeenCalled();
 expect(events.has('focusin')).toBe(false);
});
it('dismisses a login dialog opened via keyboard through its own close button, leaving other dialogs alone',async()=>{
 const {events}=await localUI();
 const focus=events.get('focusin');
 expect(focus).toBeDefined();
 const click=vi.fn();
 const querySelector=vi.fn((selector:string)=>selector.includes('lucide--x')?{click}:null);
 class Target {
  constructor(private key:string){}
  closest(){return {dataset:{dialogKey:this.key},querySelector};}
 }
 vi.stubGlobal('Element',Target);
 for(const key of ['global-workflow-template-selector','global-settings','save','global-signin-preview']){
  focus!({target:new Target(key)});
 }
 expect(querySelector).not.toHaveBeenCalled();
 for(const key of ['global-signin','api-nodes-signin','global-run-on-comfy-cloud']){
  focus!({target:new Target(key)});
 }
 expect(click).toHaveBeenCalledTimes(3);
 expect(execute).not.toHaveBeenCalled();
});
