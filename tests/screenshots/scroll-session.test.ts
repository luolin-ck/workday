import {pathToFileURL} from 'node:url';
import {afterEach,expect,it,vi} from 'vitest';
import {createScreenshots} from '../../src/main/screenshots/controller';

const {view,handle,windows,masks,read,unregister,write,draw}=vi.hoisted(()=>({
 view:{x:-900,y:25,width:900,height:720},handle:vi.fn(),windows:[] as any[],masks:[] as any[],
 read:vi.fn(),unregister:vi.fn(),write:vi.fn(),draw:vi.fn()
}));
vi.mock('../../src/main/screenshots/desktop',async original=>({
 ...await original<typeof import('../../src/main/screenshots/desktop')>(),desktopRegion:read
}));
vi.mock('electron',()=>({
 clipboard:{write},ClipboardItem:class{constructor(readonly blobs:object){}},
 ipcMain:{handle,removeHandler:vi.fn()},powerMonitor:{on:vi.fn(),off:vi.fn()},
 globalShortcut:{register:()=>true,unregister},
 nativeImage:{createFromBitmap:(data:Buffer,size:object)=>({getSize:()=>size,isEmpty:()=>false,
  getScaleFactors:()=>[1],toDataURL:()=>String(data.length),toPNG:()=>data,resize:()=>({})})},
 screen:{getCursorScreenPoint:vi.fn(),getDisplayNearestPoint:()=>({workArea:view}),on:vi.fn(),off:vi.fn()},
 BrowserWindow:class{
  webContents={mainFrame:{url:''},getURL:()=>this.webContents.mainFrame.url,on:vi.fn(),send:vi.fn(),setWindowOpenHandler:vi.fn()};
  bounds=view;
  constructor(){windows.push(this);}
  async loadFile(file:string){this.webContents.mainFrame.url=pathToFileURL(file).href;}
  isDestroyed=()=>false;destroy=vi.fn();on=vi.fn();hide=vi.fn();show=vi.fn();focus=vi.fn();
  setAlwaysOnTop=vi.fn();showInactive=vi.fn();setBounds=(b:typeof view)=>{this.bounds=b;};
  getBounds=()=>this.bounds;getContentBounds=()=>this.bounds;setVisibleOnAllWorkspaces=vi.fn();
 },
 BaseWindow:class{
  contentView={addChildView:vi.fn(),setBackgroundColor:vi.fn()};
  constructor(readonly options:typeof view){masks.push(this);}
  isDestroyed=()=>false;destroy=vi.fn();showInactive=vi.fn();setVisibleOnAllWorkspaces=vi.fn();
  setAlwaysOnTop=vi.fn();setIgnoreMouseEvents=vi.fn();getContentBounds=()=>this.options;
 },
 ImageView:class{setBounds=vi.fn();setImage=draw;setBackgroundColor=vi.fn();},
 View:class{setBounds=vi.fn();setBackgroundColor=vi.fn();}
}));

const rect={x:45,y:120,width:240,height:160};
function frame(offset:number){
 const width=rect.width*2,height=rect.height*2,buffer=Buffer.alloc(width*height*4);
 for(let y=0;y<height;y++){
  const n=Math.imul(y+1+offset,0x9e3779b1);
  buffer.fill(Buffer.from([n&255,(n>>>8)&255,(n>>>16)&255,255]),width*4*y,width*4*(y+1));
 }
 return {getSize:()=>({width,height}),toBitmap:()=>buffer,isEmpty:()=>false};
}
let shots:ReturnType<typeof createScreenshots>;
afterEach(()=>{
 shots.dispose();windows.length=masks.length=0;vi.useRealTimers();vi.resetAllMocks();
});
async function begin(offset=0,selection=rect){
 vi.useFakeTimers();
 const renderer='/fixture/index.html';
 const main={webContents:{mainFrame:{url:pathToFileURL(renderer).href}},isDestroyed:()=>false};
 const crop=vi.fn(()=>frame(0));
 read.mockResolvedValueOnce({crop,getSize:()=>({width:1800,height:1440}),toDataURL:()=>'frozen'}).mockResolvedValue(frame(offset));
 shots=createScreenshots({renderer,preload:'fixture',main:()=>main as any,page:vi.fn()});
 const handler=(name:string)=>handle.mock.calls.find(([key])=>key==='workday:shot:'+name)![1];
 const request=(kind:string)=>handler('start')({sender:main.webContents,senderFrame:main.webContents.mainFrame},{kind});
 await request('region');
 const sender=windows[0].webContents,event={sender,senderFrame:sender.mainFrame};
 const act=(type:string)=>handler('act')(event,{type,rect:selection});
 const state=()=>handler('view')(event);
 const tracking=act('scroll');
 await vi.advanceTimersByTimeAsync(400);await tracking;
 return {state,act,crop,request};
}

it('keeps the selected first screen if the wheel moves before the first live read',async()=>{
 const {state,crop,act}=await begin(100);
 expect(state()).toMatchObject({phase:'tracking',height:420,count:2});
 expect(crop).toHaveBeenCalledWith({x:90,y:240,width:480,height:320});
 await act('finish');
 expect(write).toHaveBeenCalledOnce();
 expect(write.mock.calls[0][0][0].blobs['image/png'].size).toBe(420*480*4);
 expect(windows[0].destroy).toHaveBeenCalledOnce();
 expect(windows[0].webContents.send.mock.calls.some(([,s]:any)=>s.phase==='preview')).toBe(false);
});
it('automatically recovers from a transient browser repaint without flashing a warning',async()=>{
 const {state}=await begin();
 read.mockResolvedValueOnce(frame(310)).mockResolvedValue(frame(68));
 await vi.advanceTimersByTimeAsync(500);
 expect(state()).toMatchObject({phase:'tracking',height:388,count:2});
 expect(windows[0].webContents.send.mock.calls.some(([,s]:any)=>s.hint?.includes('未对齐'))).toBe(false);
});
it('warns on sustained loss of overlap and clears the warning when the last position returns',async()=>{
 const {state}=await begin(80);
 read.mockResolvedValue(frame(390));
 await vi.advanceTimersByTimeAsync(240);
 expect(state().hint).not.toContain('未对齐');
 await vi.advanceTimersByTimeAsync(650);
 expect(state().hint).toContain('未对齐');
 expect(state().height).toBe(400);
 read.mockResolvedValue(frame(80));
 await vi.advanceTimersByTimeAsync(300);
 expect(state().hint).not.toContain('未对齐');
 expect(state().height).toBe(400);
});
it('keeps tracking when Done would silently omit an unaligned last screen',async()=>{
 const {state,act}=await begin(80);
 read.mockResolvedValue(frame(390));
 await act('finish');
 expect(write).not.toHaveBeenCalled();
 expect(state().hint).toContain('未对齐');
 read.mockResolvedValue(frame(175));
 await vi.advanceTimersByTimeAsync(300);
 expect(state()).toMatchObject({height:495,count:3});
 await act('finish');
 expect(write).toHaveBeenCalledOnce();
 expect(write.mock.calls[0][0][0].blobs['image/png'].size).toBe(495*480*4);
 expect(vi.getTimerCount()).toBe(0);
});
it('allows explicitly copying only the stitched part if the user cannot recover the last screen',async()=>{
 const {state,act}=await begin(80);
 read.mockResolvedValue(frame(390));
 await act('finish');
 await vi.advanceTimersByTimeAsync(900);
 expect(write).not.toHaveBeenCalled();
 expect(state().hint).toContain('再点完成');
 await act('finish');
 expect(write).toHaveBeenCalledOnce();
 expect(write.mock.calls[0][0][0].blobs['image/png'].size).toBe(400*480*4);
 expect(vi.getTimerCount()).toBe(0);
});
it('forgets the partial-copy choice once scrolling resumes',async()=>{
 const {state,act}=await begin(80);
 read.mockResolvedValue(frame(390));
 await act('finish');
 read.mockResolvedValue(frame(125));
 await vi.advanceTimersByTimeAsync(300);
 read.mockResolvedValue(frame(450));
 await act('finish');
 expect(state().hint).toContain('再点完成');
 expect(write).not.toHaveBeenCalled();
});
it('keeps an inactive click-through mask outside the exact selection until cancel',async()=>{
 const {state,act}=await begin();
 expect(state().phase).toBe('tracking');
 expect(masks).toHaveLength(1);
 const mask=masks[0];
 expect(mask.options).toMatchObject({...view,focusable:false,transparent:true});
 expect(mask.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
 expect(mask.showInactive).toHaveBeenCalledOnce();
 expect(draw).toHaveBeenCalledOnce();
 const layers=mask.contentView.addChildView.mock.calls;
 expect(layers.length).toBeGreaterThanOrEqual(4);
 for(const [layer] of layers){
  const b=layer.setBounds.mock.calls[0][0];
  expect(b.x+b.width<=rect.x||b.y+b.height<=rect.y||b.x>=rect.x+rect.width||b.y>=rect.y+rect.height).toBe(true);
 }
 await act('finish');
 expect(state().phase).toBe('tracking');
 await act('cancel');
 expect(write).not.toHaveBeenCalled();
 expect(mask.destroy).toHaveBeenCalledOnce();expect(unregister).toHaveBeenCalledWith('Escape');
 expect(vi.getTimerCount()).toBe(0);
});
it('waits for an in-flight read and takes a new sample after Done before removing the mask',async()=>{
 const {state,act}=await begin();
 read.mockResolvedValue(frame(80));await vi.advanceTimersByTimeAsync(400);
 let release!:(image:ReturnType<typeof frame>)=>void;
 read.mockReturnValueOnce(new Promise(resolve=>{release=resolve;})).mockResolvedValue(frame(200));
 await vi.advanceTimersByTimeAsync(400);
 const done=act('finish');
 release(frame(120));await done;
 expect(write).toHaveBeenCalledOnce();
 expect(write.mock.calls[0][0][0].blobs['image/png'].size).toBe(520*480*4);
 expect(masks[0].destroy).toHaveBeenCalledOnce();
 expect(vi.getTimerCount()).toBe(0);
});
it('rejects the old independent scrolling IPC entry',async()=>{
 const {act,request}=await begin();await act('cancel');
 expect(await request('scroll')).toContain('无法从此页面');
 expect(windows).toHaveLength(1);
});

it('updates the live thumbnail with new content, then cancels without writing a partial shot',async()=>{
 const {act}=await begin();
 expect(draw).toHaveBeenCalledOnce();
 read.mockResolvedValue(frame(100));await vi.advanceTimersByTimeAsync(400);
 expect(draw).toHaveBeenCalledTimes(2);
 await act('cancel');
 expect(write).not.toHaveBeenCalled();
});

it.each([
 {x:0,y:0,width:520,height:720},
 {x:380,y:0,width:520,height:720},
 {x:0,y:0,width:900,height:600}
])('keeps the live thumbnail outside both the toolbar and a large selection $x/$y/$width/$height',async area=>{
 const {act}=await begin(0,area);
 const thumb=masks[0].contentView.addChildView.mock.calls.at(-1)[0].setBounds.mock.calls[0][0];
 const bar=windows[0].bounds;
 expect(thumb.x>=0&&thumb.y>=0&&thumb.x+thumb.width<=view.width&&thumb.y+thumb.height<=view.height).toBe(true);
 for(const b of [area,{...bar,x:bar.x-view.x,y:bar.y-view.y}]){
  expect(thumb.x+thumb.width<=b.x||thumb.y+thumb.height<=b.y||thumb.x>=b.x+b.width||thumb.y>=b.y+b.height).toBe(true);
 }
 await act('cancel');
});

it('retains the stitched image on clipboard failure for a retry without recapturing',async()=>{
 const {state,act}=await begin(100);
 write.mockRejectedValueOnce(Error('clipboard busy'));
 await act('finish');
 expect(state()).toMatchObject({phase:'tracking',height:420,hint:'复制失败，请重试'});
 const calls=read.mock.calls.length;
 await act('finish');
 expect(read.mock.calls.length).toBe(calls);
 expect(write).toHaveBeenCalledTimes(2);
 expect(masks[0].destroy).toHaveBeenCalledOnce();
});

it('never writes on cancellation during a pending final sample',async()=>{
 const {act}=await begin(100);
 let release!:(image:ReturnType<typeof frame>)=>void;
 read.mockReturnValueOnce(new Promise(resolve=>{release=resolve;}));
 const pending=act('finish');
 await vi.advanceTimersByTimeAsync(1);
 await act('cancel');
 release(frame(200));await pending;
 expect(write).not.toHaveBeenCalled();
 expect(masks[0].destroy).toHaveBeenCalledOnce();
});
