import {pathToFileURL} from 'node:url';
import {afterEach,expect,it,vi} from 'vitest';
import {createScreenshots} from '../../src/main/screenshots/controller';

const {permission,sources,confirm,getFileIcon,openExternal,showItemInFolder,handle,windows,area}=vi.hoisted(()=>({
 permission:vi.fn(),sources:vi.fn(),confirm:vi.fn(),getFileIcon:vi.fn(),openExternal:vi.fn(),showItemInFolder:vi.fn(),handle:vi.fn(),
 windows:[] as any[],area:{x:-1280,y:24,width:1280,height:780}
}));
vi.mock('electron',()=>({
 app:{getFileIcon},shell:{openExternal,showItemInFolder},
 systemPreferences:{getMediaAccessStatus:permission},desktopCapturer:{getSources:sources},dialog:{showMessageBox:confirm},
 ipcMain:{handle,removeHandler:vi.fn()},powerMonitor:{on:vi.fn(),off:vi.fn()},
 screen:{getCursorScreenPoint:vi.fn(),getDisplayNearestPoint:()=>({workArea:area,bounds:area,scaleFactor:1}),getAllDisplays:()=>[{bounds:area,size:area,scaleFactor:1}],on:vi.fn(),off:vi.fn()},
 BrowserWindow:class {
  webContents={mainFrame:{url:''},getURL:()=>this.webContents.mainFrame.url,on:vi.fn(),send:vi.fn(),
    setWindowOpenHandler:vi.fn(),startDrag:vi.fn()};
  constructor(readonly options:unknown){windows.push(this);}
  async loadFile(file:string){this.webContents.mainFrame.url=pathToFileURL(file).href;}
  isDestroyed=()=>false;destroy=vi.fn();on=vi.fn();hide=vi.fn();show=vi.fn();focus=vi.fn();
  setAlwaysOnTop=vi.fn();showInactive=vi.fn();setBounds=vi.fn();setVisibleOnAllWorkspaces=vi.fn();
 }
}));

const refresh=vi.fn(),restart=vi.fn();
const bundle='/Applications/WorkDay.app',icon={isEmpty:()=>false};
let shots:ReturnType<typeof createScreenshots>;
afterEach(()=>{shots?.dispose();vi.useRealTimers();windows.length=0;vi.unstubAllGlobals();vi.resetAllMocks();});

async function failed(appBundle:string|undefined,reset?:()=>Promise<void>,status='denied'){
 permission.mockReturnValue(status);
 vi.stubGlobal('process',Object.create(process,{platform:{value:'darwin'}}));
 getFileIcon.mockResolvedValue(icon);
 shots=createScreenshots({renderer:'/fixture/index.html',preload:'/fixture/preload.js',main:()=>null,page:vi.fn(),appBundle,
  permissionRepair:reset?{refresh,reset}:undefined,restartAfterPermission:appBundle&&reset?restart:undefined});
 return openCapture();
}

async function openCapture(){
 const handler=(name:string)=>handle.mock.calls.find(([key])=>key==='workday:shot:'+name)![1];
 shots.desktop();
 const win=windows.at(-1),sender=win.webContents,event={sender,senderFrame:sender.mainFrame};
 await vi.waitFor(()=>expect(win.show).toHaveBeenCalled());
 const state=()=>handler('view')(event);
 expect(state().phase).toBe('error');
 return {win,state,act:(type:string,frame=sender.mainFrame)=>handler('act')(
  {...event,senderFrame:frame},{type,file:'/untrusted.app'})};
}

it('offers only the running app after opening Settings and keeps focus on Settings',async()=>{
 const {win,state,act}=await failed(bundle);
 await act('drag-app');await act('reveal-app');
 expect(win.webContents.startDrag).not.toHaveBeenCalled();
 expect(showItemInFolder).not.toHaveBeenCalled();
 await act('permission');
 expect(openExternal).toHaveBeenCalledWith('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
 expect(state()).toMatchObject({phase:'permission-guide',step:'enable',canDrag:true});
 expect(win.options.acceptFirstMouse).toBe(true);
 expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true,'floating');
 expect(win.showInactive).toHaveBeenCalledOnce();
 expect(win.focus).toHaveBeenCalledTimes(1);
 const rect=win.setBounds.mock.calls.at(-1)[0];
 expect(rect.y+rect.height).toBe(area.y+area.height);
 expect(rect.height).toBeLessThanOrEqual(180);
 expect(rect.x).toBeGreaterThanOrEqual(area.x);
 expect(rect.x+rect.width).toBeLessThanOrEqual(area.x+area.width);
 await act('drag-app',{...win.webContents.mainFrame});
 expect(win.webContents.startDrag).not.toHaveBeenCalled();
 await act('drag-app');
 expect(win.webContents.startDrag).toHaveBeenCalledExactlyOnceWith({file:bundle,icon});
 await act('reveal-app');
 expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(bundle);
 await act('cancel');expect(win.destroy).toHaveBeenCalledOnce();
 await act('drag-app');expect(win.webContents.startDrag).toHaveBeenCalledTimes(1);
});

it.each(['development','empty icon','unavailable icon'])('retains the manual path without an unsafe drag target (%s)',async mode=>{
 const {win,act,state}=await failed(mode==='development'?undefined:bundle);
 if(mode==='empty icon')getFileIcon.mockResolvedValue({isEmpty:()=>true});
 if(mode==='unavailable icon')getFileIcon.mockRejectedValue(Error('No icon'));
 await act('permission');
 expect(state()).toMatchObject({phase:'permission-guide',step:'enable',canDrag:false});
 await act('drag-app');expect(win.webContents.startDrag).not.toHaveBeenCalled();
 shots.desktop();
 expect(win.destroy).toHaveBeenCalledOnce();expect(windows).toHaveLength(2);
});

it('keeps the manual alternative and Finder available after a failed native drag',async()=>{
 const {win,act,state}=await failed(bundle);
 await act('permission');
 win.webContents.startDrag.mockImplementationOnce(()=>{throw Error('drag unavailable');});
 expect(await act('drag-app')).toContain('「＋」');
 expect(state().phase).toBe('permission-guide');
 await act('reveal-app');
 expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(bundle);
});

it('keeps the dialog usable on failure and never reopens a cancelled window',async()=>{
 const {win,state,act}=await failed(bundle);
 openExternal.mockRejectedValueOnce(Error('blocked'));
 expect(await act('permission')).toContain('系统设置');
 expect(state().phase).toBe('error');
 let complete!:()=>void;
 openExternal.mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;}));
 const opening=act('permission');
 await vi.waitFor(()=>expect(complete).toBeDefined());
 await act('cancel');complete();await opening;
 expect(win.showInactive).not.toHaveBeenCalled();
});

it('cleans a denied WorkDay entry on the trusted click before requesting access, only once per launch',async()=>{
 const reset=vi.fn();
 const {win,act,state}=await failed(bundle,reset);
 expect(state().message).toContain('清理');
 await act('permission',{...win.webContents.mainFrame});
 expect(refresh).not.toHaveBeenCalled();
 expect(reset).not.toHaveBeenCalled();
 await Promise.all([act('permission'),act('permission')]);
 expect(refresh).toHaveBeenCalledBefore(reset);
 expect(reset).toHaveBeenCalledBefore(sources);
 expect(sources).toHaveBeenCalledBefore(openExternal);
 expect(confirm).not.toHaveBeenCalled();
 expect(state()).toMatchObject({step:'enable',canReset:false,canDrag:true});
 await act('reset-permission');
 expect(confirm).not.toHaveBeenCalled();
 const next=await openCapture();
 expect(next.state().message).not.toContain('清理');
 await next.act('permission');
 expect(openExternal).toHaveBeenCalledTimes(2);
 expect(reset).toHaveBeenCalledOnce();
});

it.each(['refresh','no entry'])('continues normally when automatic cleanup cannot run (%s)',async reason=>{
 const reset=vi.fn();
 if(reason==='refresh')refresh.mockRejectedValueOnce(Error('unavailable'));
 else reset.mockRejectedValueOnce(Error('no entry'));
 const {act,state}=await failed(bundle,reset);
 expect(await act('permission')).toBeUndefined();
 expect(refresh).toHaveBeenCalledOnce();
 expect(reset).toHaveBeenCalledTimes(reason==='refresh'?0:1);
 expect(sources).toHaveBeenCalledOnce();
 expect(openExternal).toHaveBeenCalledOnce();
 expect(state()).toMatchObject({step:'enable',canReset:true});
});

it.each(['granted','restricted','cancel'])('rechecks access and window before automatic removal (%s)',async outcome=>{
 const reset=vi.fn();
 const {act,state}=await failed(bundle,reset);
 refresh.mockImplementationOnce(async()=>{
  if(outcome==='cancel')await act('cancel');
  else permission.mockReturnValue(outcome);
 });
 const result=await act('permission');
 expect(refresh).toHaveBeenCalledOnce();
 expect(reset).not.toHaveBeenCalled();
 expect(sources).not.toHaveBeenCalled();
 expect(openExternal).not.toHaveBeenCalled();
 if(outcome==='granted')expect(state().step).toBe('ready');
 if(outcome==='restricted')expect(result).toContain('限制');
});

it('does not request permission after the user cancels during automatic removal',async()=>{
 const reset=vi.fn();
 const {act}=await failed(bundle,reset);
 reset.mockImplementationOnce(()=>act('cancel'));
 await act('permission');
 expect(reset).toHaveBeenCalledOnce();
 expect(sources).not.toHaveBeenCalled();
 expect(openExternal).not.toHaveBeenCalled();
});

it('does not erase a fresh decision made during the first capture attempt',async()=>{
 const reset=vi.fn();
 sources.mockImplementationOnce(async()=>{permission.mockReturnValue('denied');return [];});
 const {act,state}=await failed(bundle,reset,'not-determined');
 expect(state().message).not.toContain('清理');
 await act('permission');
 const next=await openCapture();
 await next.act('permission');
 expect(reset).not.toHaveBeenCalled();
 expect(refresh).not.toHaveBeenCalled();
});

it('does not repeat automatic removal after Settings fails to open',async()=>{
 const reset=vi.fn();
 const {act}=await failed(bundle,reset);
 openExternal.mockRejectedValueOnce(Error('unavailable'));
 expect(await act('permission')).toContain('系统设置');
 await act('permission');
 expect(reset).toHaveBeenCalledOnce();
 expect(openExternal).toHaveBeenCalledTimes(2);
});

async function guided(reset:()=>Promise<void>){
 const session=await failed(bundle,reset);
 // Exercise the manual fallback when the system has no decision at click time.
 permission.mockReturnValueOnce('not-determined');
 await session.act('permission');
 return session;
}

it.each(['not-determined','unknown'])('skips automatic repair for %s and still offers manual repair',async status=>{
 const reset=vi.fn();
 const {win,act,state}=await failed(bundle,reset);
 expect(state()).toMatchObject({phase:'error',permission:true});
 expect(state().canReset).toBeFalsy();
 await act('reset-permission');
 permission.mockReturnValueOnce(status);
 await act('permission');
 expect(state()).toMatchObject({phase:'permission-guide',step:'enable',canReset:true,canRestart:true});
 await act('reset-permission',{...win.webContents.mainFrame});
 expect(confirm).not.toHaveBeenCalled();
 expect(reset).not.toHaveBeenCalled();
 expect(openExternal).toHaveBeenCalledOnce();
});

it('confirms removal explicitly and switches directly to the add step',async()=>{
 const reset=vi.fn();
 const {win,act,state}=await guided(reset);
 confirm.mockResolvedValueOnce({response:0});
 await act('reset-permission');
 expect(confirm).toHaveBeenCalledWith(win,expect.objectContaining({
  cancelId:0,defaultId:0,buttons:['取消','移除旧记录']
 }));
 expect(JSON.stringify(confirm.mock.calls[0][1])).not.toContain('重新授权');
 expect(refresh).not.toHaveBeenCalled();
 expect(reset).not.toHaveBeenCalled();
 confirm.mockResolvedValueOnce({response:1});
 await Promise.all([act('reset-permission'),act('reset-permission')]);
 expect(refresh).toHaveBeenCalledBefore(reset);
 expect(reset).toHaveBeenCalledOnce();
 expect(state()).toMatchObject({phase:'permission-guide',canDrag:true,step:'add',canReset:false});
 await act('drag-app');
 expect(win.webContents.startDrag).toHaveBeenCalledWith({file:bundle,icon});
 await act('reset-permission');
 expect(reset).toHaveBeenCalledOnce();
 expect(sources).toHaveBeenCalledTimes(2);
 for(const call of sources.mock.calls)expect(call[0].thumbnailSize).toEqual({width:0,height:0});
});

it('has no system-changing actions outside the installed app',async()=>{
 const reset=vi.fn();
 const {act,state}=await failed(undefined,reset);
 await act('permission');
 expect(state().canReset).toBeFalsy();
 expect(state().canRestart).toBeFalsy();
 await act('reset-permission');await act('restart-app');
 expect(openExternal).toHaveBeenCalledOnce();
 expect(confirm).not.toHaveBeenCalled();
 expect(reset).not.toHaveBeenCalled();
 expect(restart).not.toHaveBeenCalled();
});

it('restarts only from the active guide, on a user click, and keeps busy feedback visible',async()=>{
 const {act,state,win}=await failed(bundle,vi.fn());
 await act('restart-app');
 await act('permission');
 await act('restart-app',{...win.webContents.mainFrame});
 expect(restart).not.toHaveBeenCalled();
 restart.mockReturnValueOnce('任务正在运行');
 expect(await act('restart-app')).toBe('任务正在运行');
 expect(state().phase).toBe('permission-guide');
 await act('restart-app');
 expect(restart).toHaveBeenCalledTimes(2);
 await act('cancel');
 await act('restart-app');
 expect(restart).toHaveBeenCalledTimes(2);
});

it('offers to continue instead of clearing a newly granted permission',async()=>{
 const reset=vi.fn();
 const {act,state}=await guided(reset);
 confirm.mockImplementationOnce(async()=>{permission.mockReturnValue('granted');return {response:1};});
 await act('reset-permission');
 expect(state().step).toBe('ready');
 expect(reset).not.toHaveBeenCalled();
});

it('does not clear a dismissed session',async()=>{
 const reset=vi.fn();
 const {act}=await guided(reset);
 confirm.mockImplementationOnce(async()=>{await act('cancel');return {response:1};});
 await act('reset-permission');
 expect(confirm).toHaveBeenCalledOnce();
 expect(reset).not.toHaveBeenCalled();
 expect(openExternal).toHaveBeenCalledOnce();
});

it('keeps manual removal available if the targeted reset fails',async()=>{
 const reset=vi.fn().mockRejectedValue(Error('private failure'));
 const {act,state}=await guided(reset);
 confirm.mockResolvedValue({response:1});
 await act('reset-permission');
 expect(state()).toMatchObject({phase:'permission-guide',step:'manual',canReset:false});
 expect(reset).toHaveBeenCalledOnce();
});

it('does not offer a permission reset for system restrictions',async()=>{
 const reset=vi.fn();
 const {act,state}=await failed(bundle,reset,'restricted');
 expect(state().message).toContain('限制');
 expect(state().permission).toBeFalsy();
 await act('permission');await act('reset-permission');
 expect(reset).not.toHaveBeenCalled();expect(openExternal).not.toHaveBeenCalled();
 expect(sources).not.toHaveBeenCalled();
});

it.each(['missing','empty','exception'])('offers recovery when macOS reports granted but the frame is %s',async mode=>{
 if(mode==='exception')sources.mockRejectedValue(Error('no screen'));
 else sources.mockResolvedValue(mode==='empty'?[{thumbnail:{isEmpty:()=>true}}]:[]);
 const reset=vi.fn();
 const {act,state}=await failed(bundle,reset,'granted');
 expect(state().permission).toBe(true);
 expect(state().message).toContain('重试');
 await act('permission');
 expect(state().canReset).toBe(true);
 expect(reset).not.toHaveBeenCalled();
});

it('does not clear consent when the user closes the window during registration',async()=>{
 const reset=vi.fn();
 const {act}=await guided(reset);
 confirm.mockResolvedValue({response:1});
 refresh.mockImplementationOnce(async()=>{await act('cancel');});
 await act('reset-permission');
 expect(refresh).toHaveBeenCalledOnce();
 expect(reset).not.toHaveBeenCalled();
 expect(openExternal).toHaveBeenCalledOnce();
});

it('checks restrictions again after refreshing the installed app',async()=>{
 const reset=vi.fn();
 const {act}=await guided(reset);
 confirm.mockResolvedValue({response:1});
 refresh.mockImplementationOnce(async()=>{permission.mockReturnValue('restricted');});
 expect(await act('reset-permission')).toContain('限制');
 expect(reset).not.toHaveBeenCalled();
 expect(openExternal).toHaveBeenCalledOnce();
});

it('does not repeat a successful reset if opening Settings fails',async()=>{
 const reset=vi.fn();
 const {act,state}=await guided(reset);
 confirm.mockResolvedValue({response:1});
 openExternal.mockRejectedValueOnce(Error('settings unavailable'));
 expect(await act('reset-permission')).toContain('系统设置');
 expect(state()).toMatchObject({phase:'permission-guide',step:'add',canReset:false});
 await act('reset-permission');
 await act('permission');
 expect(state().phase).toBe('permission-guide');
 expect(reset).toHaveBeenCalledOnce();
});

it('requests the system prompt only after a click and skips Settings when permission takes effect',async()=>{
 const reset=vi.fn();
 const {win,act,state}=await failed(bundle,reset);
 expect(sources).not.toHaveBeenCalled();
 sources.mockImplementationOnce(async()=>{permission.mockReturnValue('granted');return [];});
 await act('permission');
 expect(sources).toHaveBeenCalledExactlyOnceWith({types:['screen'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false});
 expect(openExternal).not.toHaveBeenCalled();
 expect(state()).toMatchObject({phase:'permission-guide',step:'ready',canReset:false,canDrag:false});
 await act('reset-permission');
 expect(confirm).not.toHaveBeenCalled();
 expect(reset).toHaveBeenCalledOnce();
 expect(reset).toHaveBeenCalledBefore(sources);
 await act('retry-capture');
 expect(win.destroy).toHaveBeenCalledOnce();
 expect(windows).toHaveLength(2);
 expect(sources).toHaveBeenCalledTimes(2);
});

it('handles refused system prompts and offers the switch step then the drag fallback',async()=>{
 sources.mockRejectedValue(Error('not granted'));
 const {act,state}=await guided(vi.fn());
 expect(state().step).toBe('enable');
 await act('retry-capture');
 expect(windows).toHaveLength(1);
 confirm.mockResolvedValue({response:1});
 await act('reset-permission');
 expect(state().step).toBe('add');
 expect(sources).toHaveBeenCalledTimes(2);
});

it('skips dragging if macOS accepts the current app after removing the old entry',async()=>{
 const {act,state}=await guided(vi.fn());
 confirm.mockResolvedValue({response:1});
 sources.mockImplementationOnce(async()=>{permission.mockReturnValue('granted');return [];});
 await act('reset-permission');
 expect(state()).toMatchObject({step:'ready',canDrag:false,canReset:false});
 expect(openExternal).toHaveBeenCalledOnce();
 expect(restart).not.toHaveBeenCalled();
});

it('does not launch Settings after the prompt window was dismissed',async()=>{
 const {win,act}=await failed(bundle,vi.fn());
 sources.mockImplementationOnce(async()=>{await act('cancel');return [];});
 await act('permission');
 expect(openExternal).not.toHaveBeenCalled();
 expect(win.showInactive).not.toHaveBeenCalled();
});

it('detects an enabled switch without taking a screenshot or restarting',async()=>{
 const {state,act}=await failed(bundle,vi.fn());
 vi.useFakeTimers();
 await act('permission');
 permission.mockReturnValue('granted');
 await vi.advanceTimersByTimeAsync(2000);
 expect(state()).toMatchObject({phase:'permission-guide',step:'ready',canReset:false,canDrag:false,canRestart:false});
 expect(sources).toHaveBeenCalledOnce();
 expect(restart).not.toHaveBeenCalled();
 expect(vi.getTimerCount()).toBe(0);
});

it.each(['cancel','timeout'])('stops checking permission on %s',async mode=>{
 const {act}=await failed(bundle,vi.fn());
 vi.useFakeTimers();
 await act('permission');
 expect(vi.getTimerCount()).toBe(1);
 if(mode==='cancel')await act('cancel');
 else await vi.advanceTimersByTimeAsync(120000);
 expect(vi.getTimerCount()).toBe(0);
 expect(sources).toHaveBeenCalledOnce();
});

it('does not mistake a failed read under an existing grant for a new permission',async()=>{
 sources.mockResolvedValue([]);
 const {act,state}=await failed(bundle,vi.fn(),'granted');
 vi.useFakeTimers();
 await act('permission');
 await vi.advanceTimersByTimeAsync(2000);
 expect(state().step).toBe('enable');
 expect(vi.getTimerCount()).toBe(0);
});
