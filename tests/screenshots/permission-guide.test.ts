import {pathToFileURL} from 'node:url';
import {afterEach,expect,it,vi} from 'vitest';
import {createScreenshots} from '../../src/main/screenshots/controller';

const {getFileIcon,openExternal,showItemInFolder,handle,windows,area}=vi.hoisted(()=>({
 getFileIcon:vi.fn(),openExternal:vi.fn(),showItemInFolder:vi.fn(),handle:vi.fn(),
 windows:[] as any[],area:{x:-1280,y:24,width:1280,height:780}
}));
vi.mock('electron',()=>({
 app:{getFileIcon},shell:{openExternal,showItemInFolder},
 systemPreferences:{getMediaAccessStatus:()=> 'denied'},
 ipcMain:{handle,removeHandler:vi.fn()},powerMonitor:{on:vi.fn(),off:vi.fn()},
 screen:{getCursorScreenPoint:vi.fn(),getDisplayNearestPoint:()=>({workArea:area}),on:vi.fn(),off:vi.fn()},
 BrowserWindow:class {
  webContents={mainFrame:{url:''},getURL:()=>this.webContents.mainFrame.url,on:vi.fn(),send:vi.fn(),
    setWindowOpenHandler:vi.fn(),startDrag:vi.fn()};
  constructor(readonly options:unknown){windows.push(this);}
  async loadFile(file:string){this.webContents.mainFrame.url=pathToFileURL(file).href;}
  isDestroyed=()=>false;destroy=vi.fn();on=vi.fn();hide=vi.fn();show=vi.fn();focus=vi.fn();
  setAlwaysOnTop=vi.fn();showInactive=vi.fn();setBounds=vi.fn();setVisibleOnAllWorkspaces=vi.fn();
 }
}));

const bundle='/Applications/WorkDay.app',icon={isEmpty:()=>false};
let shots:ReturnType<typeof createScreenshots>;
afterEach(()=>{shots?.dispose();windows.length=0;vi.unstubAllGlobals();vi.resetAllMocks();});

async function denied(appBundle:string|undefined){
 vi.stubGlobal('process',Object.create(process,{platform:{value:'darwin'}}));
 getFileIcon.mockResolvedValue(icon);
 shots=createScreenshots({renderer:'/fixture/index.html',preload:'/fixture/preload.js',main:()=>null,page:vi.fn(),appBundle});
 const handler=(name:string)=>handle.mock.calls.find(([key])=>key==='workday:shot:'+name)![1];
 shots.desktop('region');
 const win=windows[0],sender=win.webContents,event={sender,senderFrame:sender.mainFrame};
 await vi.waitFor(()=>expect(win.show).toHaveBeenCalled());
 const state=()=>handler('view')(event);
 expect(state()).toMatchObject({phase:'error',permission:true});
 return {win,state,act:(type:string,frame=sender.mainFrame)=>handler('act')(
  {...event,senderFrame:frame},{type,file:'/untrusted.app'})};
}

it('offers only the running app after opening Settings and keeps focus on Settings',async()=>{
 const {win,state,act}=await denied(bundle);
 await act('drag-app');await act('reveal-app');
 expect(win.webContents.startDrag).not.toHaveBeenCalled();
 expect(showItemInFolder).not.toHaveBeenCalled();
 await act('permission');
 expect(openExternal).toHaveBeenCalledWith('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
 expect(state()).toEqual({phase:'permission-guide',canDrag:true});
 expect(win.options.acceptFirstMouse).toBe(true);
 expect(win.setAlwaysOnTop).toHaveBeenLastCalledWith(true,'floating');
 expect(win.showInactive).toHaveBeenCalledOnce();
 expect(win.focus).toHaveBeenCalledTimes(1);
 const rect=win.setBounds.mock.calls.at(-1)[0];
 expect(rect.y+rect.height).toBe(area.y+area.height);
 expect(rect.height).toBeLessThan(120);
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
 const {win,act,state}=await denied(mode==='development'?undefined:bundle);
 if(mode==='empty icon')getFileIcon.mockResolvedValue({isEmpty:()=>true});
 if(mode==='unavailable icon')getFileIcon.mockRejectedValue(Error('No icon'));
 await act('permission');
 expect(state()).toEqual({phase:'permission-guide',canDrag:false});
 await act('drag-app');expect(win.webContents.startDrag).not.toHaveBeenCalled();
 shots.desktop('scroll');
 expect(win.destroy).toHaveBeenCalledOnce();expect(windows).toHaveLength(2);
});

it('keeps the manual alternative and Finder available after a failed native drag',async()=>{
 const {win,act,state}=await denied(bundle);
 await act('permission');
 win.webContents.startDrag.mockImplementationOnce(()=>{throw Error('drag unavailable');});
 expect(await act('drag-app')).toContain('「＋」');
 expect(state().phase).toBe('permission-guide');
 await act('reveal-app');
 expect(showItemInFolder).toHaveBeenCalledExactlyOnceWith(bundle);
});

it('keeps the dialog usable on failure and never reopens a cancelled window',async()=>{
 const {win,state,act}=await denied(bundle);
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
