import {Children,isValidElement,type ReactNode} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {ComfyPage} from '../../src/renderer/comfy/ComfyPage';

// Exercise the page's tab and button handlers without starting Electron or a server.
const call=vi.fn();
const slots:unknown[]=[];
let index=0,deps:unknown[]|undefined,cleanup:(()=>void)|undefined;
vi.mock('../../src/renderer/shared/ui',()=>({useApp:()=>({call,state:{}})}));
vi.mock('../../src/renderer/shared/useViewport',()=>({useViewport:()=>null}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
 useRef:(current:unknown)=>({current}),useCallback:(fn:unknown)=>fn,
 useState:(initial:unknown)=>{
  const i=index++;
  if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
  return [slots[i],(value:unknown)=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];
 },
 useEffect:(effect:()=>void|(()=>void),next:unknown[])=>{
  if(deps&&next.every((entry,i)=>deps![i]===entry))return;
  cleanup?.();deps=next;cleanup=effect()||undefined;
 }
}));
afterEach(()=>{cleanup?.();cleanup=deps=undefined;slots.length=0;call.mockReset();});

function render(){
 index=0;
 const buttons=new Map<string,{disabled?:boolean;onClick:()=>void}>();
 function content(node:ReactNode):string{
  return Children.toArray(node).map(child=>{
   if(!isValidElement<{children?:ReactNode;disabled?:boolean;onClick?:()=>void}>(child))return String(child);
   const {children,disabled,onClick}=child.props;
   const text=content(children);
   if(onClick)buttons.set(text,{disabled,onClick});
   return text;
  }).join('');
 }
 const text=content(ComfyPage());
 return {text,buttons,click:(label:string)=>buttons.get(label)!.onClick()};
}
async function settle(){
 render();
 await Promise.resolve();await Promise.resolve();
 return render();
}

it('asks before installation and reconnects to the canvas only after it succeeds',async()=>{
 call.mockResolvedValueOnce('setup').mockRejectedValueOnce(Error('缺少安装工具')).mockResolvedValue(true);
 render().click('画布');
 const setup=await settle();
 expect(setup.text).toContain('安装并启动');
 expect(setup.buttons.get('保存工作流')?.disabled).toBe(true);
 expect(call.mock.calls).toEqual([['comfy.open',{}]]);
 setup.click('安装并启动');
 const failed=await settle();
 expect(failed.text).toContain('缺少安装工具');
 failed.click('重试安装');
 await settle();
 const ready=await settle();
 expect(ready.buttons.get('保存工作流')?.disabled).toBe(false);
 expect(call.mock.calls).toEqual([['comfy.open',{}],['comfy.install',{}],['comfy.install',{}],['comfy.open',{}]]);
});

it('can retry an existing server without installing anything',async()=>{
 call.mockResolvedValueOnce('setup').mockResolvedValue(true);
 render().click('画布');
 const setup=await settle();
 expect(setup.text).toContain('重新连接');
 setup.click('重新连接');
 expect((await settle()).buttons.get('保存工作流')?.disabled).toBe(false);
 expect(call.mock.calls).toEqual([['comfy.open',{}],['comfy.open',{}]]);
});

it('keeps the manual server path on unsupported hardware',async()=>{
 call.mockResolvedValueOnce('external').mockResolvedValue(true);
 render().click('画布');
 const setup=await settle();
 expect(setup.text).toContain('127.0.0.1:8188');
 expect(setup.buttons.has('安装并启动')).toBe(false);
 expect(setup.buttons.get('保存工作流')?.disabled).toBe(true);
 setup.click('重试');
 expect((await settle()).buttons.get('保存工作流')?.disabled).toBe(false);
});

it('leaves installation in the background and ignores stale results on return',async()=>{
 let finish!:(value:true)=>void;
 const installation=new Promise<true>(resolve=>{finish=resolve;});
 call.mockResolvedValueOnce('setup').mockReturnValueOnce(installation).mockReturnValueOnce(installation);
 render().click('画布');
 (await settle()).click('安装并启动');
 const pending=await settle();
 expect(pending.text).toContain('正在下载并安装');
 expect(pending.buttons.has('安装并启动')).toBe(false);
 pending.click('对话流程');
 const other=await settle();
 expect(call).toHaveBeenCalledTimes(2);
 other.click('画布');
 expect((await settle()).buttons.get('保存工作流')?.disabled).toBe(true);
 finish(true);
 await Promise.resolve();
 expect((await settle()).buttons.get('保存工作流')?.disabled).toBe(false);
 expect(call.mock.calls).toEqual([['comfy.open',{}],['comfy.install',{}],['comfy.open',{}]]);
});

it('does not propose installation after a port conflict',async()=>{
 call.mockRejectedValueOnce(Error('端口被占用')).mockResolvedValue(true);
 render().click('画布');
 const failed=await settle();
 expect(failed.text).toContain('端口被占用');
 expect(failed.buttons.has('安装并启动')).toBe(false);
 failed.click('重试');
 expect((await settle()).buttons.get('保存工作流')?.disabled).toBe(false);
});
