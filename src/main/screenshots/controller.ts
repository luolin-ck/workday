import {
 app,BrowserWindow,clipboard,ClipboardItem,dialog,globalShortcut,ipcMain,nativeImage,powerMonitor,screen,shell,systemPreferences,
 type Display,type NativeImage,type IpcMainInvokeEvent
} from 'electron';
import {pathToFileURL} from 'node:url';
import {writeFile} from 'node:fs/promises';
import {scrollMask} from './scroll-mask';
import type {ShotRect,ShotRequest,ShotState,ShotAction} from '../../shared/screenshots';
import {captureArea,pngSize,fits,localSelection,toolbarBounds,trustedCapture} from './geometry';
import {ScreenPermission,desktopRegion,pixels,requestScreenAccess} from './desktop';
import {SCROLL_LIMITS,ScrollStitcher} from './stitch';

type Options={
 renderer:string;
 appBundle?:string;
 permissionRepair?:{refresh():Promise<void>;reset():Promise<void>};
 restartAfterPermission?:()=>string|undefined;
 preload:string;
 main:()=>BrowserWindow|null;
 page:()=>Promise<NativeImage>;
};
type Session={
 window:BrowserWindow;
 display:Display;
 state:ShotState;
 image?:NativeImage;
 appIcon?:NativeImage;
 timer?:NodeJS.Timeout;
 deadline?:NodeJS.Timeout;
 pressing:boolean;
 sampled?:Promise<void>;
 stitching?:ScrollStitcher;
 mask?:ReturnType<typeof scrollMask>;
 paused?:boolean;
 area?:ShotRect;
 mismatchSince?:number;
 partialOffered?:boolean;
 stopping?:boolean;
 escape?:boolean;
};

function decodePng(png:Uint8Array){
 const size=pngSize(png);
 const image=nativeImage.createFromBuffer(Buffer.from(png.buffer,png.byteOffset,png.byteLength));
 const actual=image.getSize();
 if(actual.width!==size.width||actual.height!==size.height||image.isEmpty())throw Error('无法读取截图。');
 return image;
}

export function createScreenshots(options:Options){
 let current:Session|undefined,disposed=false;
 const repair=options.appBundle?options.permissionRepair:undefined;
 // Avoid requesting the native prompt again while macOS is deciding.
 let requestedAccess=false;
 const url=pathToFileURL(options.renderer).href;
 const valid=(s:Session)=>!disposed&&current===s&&!s.window.isDestroyed();
 function stop(s:Session){
  clearTimeout(s.timer);clearTimeout(s.deadline);
  if(s.escape){globalShortcut.unregister('Escape');s.escape=false;}
  if(s.mask&&!s.mask.window.isDestroyed())s.mask.window.destroy();
  s.mask=undefined;
  s.stitching=undefined;
 }
 function close(s:Session){
  if(s!==current)return;
  current=undefined;
  stop(s);
  s.image=undefined;
  if(!s.window.isDestroyed())s.window.destroy();
 }
 const cancel=()=>{if(current)close(current);};
 function update(s:Session,state:ShotState){
  if(!valid(s))return;
  s.state=state;
  s.window.webContents.send('workday:shot:state',state);
 }
 function present(s:Session,state:ShotState){
  if(!valid(s))return;
  stop(s);
  const {window:win}=s;
  const view=s.display.workArea;
  const width=Math.min(view.width-24,state.phase==='error'?456:790);
  const height=Math.min(view.height-24,state.phase==='error'?268:670);
  win.hide();
  win.setAlwaysOnTop(false);
  win.setBounds({width,height,x:view.x+Math.floor((view.width-width)/2),y:view.y+Math.floor((view.height-height)/2)});
  update(s,state);
  win.show();
  win.focus();
 }
 function fail(s:Session,error:unknown){
  if(!valid(s))return;
  const reason=error instanceof ScreenPermission?error.reason:undefined;
  let canReset=false;
  if(reason==='denied'&&repair){
   try{canReset=systemPreferences.getMediaAccessStatus('screen')==='denied';}
   catch{/* Keep the normal Settings path if the decision is unavailable. */}
  }
  present(s,{phase:'error',message:error instanceof Error?error.message:'截图失败，请重试。',
   permission:reason==='denied',readFailed:reason==='unavailable',canReset});
 }
 function showPermissionGuide(s:Session,step:'enable'|'add'|'manual'|'ready'){
  if(!valid(s))return;
  clearTimeout(s.timer);
  const opening=s.state.phase==='error';
  if(opening){
   const {window:win,display:{workArea:view}}=s;
   const width=Math.min(448,view.width),height=Math.min(168,view.height);
   win.hide();
   win.setBounds({width,height,x:view.x+Math.floor((view.width-width)/2),y:view.y+view.height-height});
   win.setAlwaysOnTop(true,'floating');
  }
  const ready=step==='ready';
  if(ready)s.appIcon=undefined;
  update(s,{phase:'permission-guide',step,canDrag:!!s.appIcon,
   canReset:!!repair&&step==='enable',canRestart:!ready&&!!options.restartAfterPermission});
  if(!ready)watchPermission(s);
  if(opening)s.window.showInactive();
 }
 // While Settings is open, check the permission flag only. A denied grant can
 // take effect without relaunching. Never infer success from an old grant.
 function watchPermission(s:Session){
  const until=Date.now()+120_000;
  const check=()=>{
   if(!valid(s)||s.state.phase!=='permission-guide'||s.state.step==='ready')return;
   if(!s.pressing){
    try{
     if(systemPreferences.getMediaAccessStatus('screen')==='granted')return showPermissionGuide(s,'ready');
    }catch{return;}
   }
   if(Date.now()<until)s.timer=setTimeout(check,1500);
  };
  s.timer=setTimeout(check,1500);
 }
 function checkRepair(s:Session){
  switch(systemPreferences.getMediaAccessStatus('screen')){
   case 'denied':return true;
   case 'granted':return showPermissionGuide(s,'ready');
   case 'restricted':return '系统限制了屏幕录制，请联系设备管理员。';
   default:return '录屏权限已变化，请重新截图。';
  }
 }
 async function repairPermission(s:Session){
  if(!repair||(s.state.phase!=='permission-guide'&&s.state.phase!=='error')||!s.state.canReset)return;
  const initial=checkRepair(s);
  if(initial!==true)return initial;
  const {response}=await dialog.showMessageBox(s.window,{
   type:'warning',buttons:['取消','移除旧记录'],defaultId:0,cancelId:0,
   message:'移除 WorkDay 的旧录屏记录？',
   detail:'系统可能还记着旧版 WorkDay。移除后，请重新打开 WorkDay 的录屏开关，按系统提示验证身份。其他应用不受影响。'
  });
  if(response!==1||!valid(s))return;
  const confirmed=checkRepair(s);
  if(confirmed!==true)return confirmed;
  let step:'manual'|'add'='manual';
  try{
   await repair.refresh();
   if(!valid(s))return;
   const status=checkRepair(s);
   if(status!==true)return status;
   await repair.reset();
   step='add';
  }catch{/* Keep manual removal available when registration or reset fails. */}
  if(!valid(s))return;
  if(step==='manual'&&s.state.phase==='permission-guide')return showPermissionGuide(s,step);
  try{return await openPermissionGuide(s,step);}
  finally{
   // A Settings failure must not leave another reset available.
   if(s.state.canReset)showPermissionGuide(s,step);
  }
 }
 async function openPermissionGuide(s:Session,step:'enable'|'add'|'manual'='enable'){
  const status=systemPreferences.getMediaAccessStatus('screen');
  if(status==='restricted')return '系统限制了屏幕录制，请联系设备管理员。';
  clearTimeout(s.timer);
  // A denial may be an existing decision or a signature mismatch after an
  // update. Leave it intact and take the user straight to Settings.
  let ready=status==='granted';
  if(!ready&&repair&&(step==='add'||(step==='enable'&&status==='not-determined'&&!requestedAccess))){
   requestedAccess=true;
   ready=await requestScreenAccess();
  }
  if(!valid(s))return;
  // Prepare the native icon before the drag gesture. macOS requires a non-empty image.
  const file=ready?undefined:options.appBundle;
  const icon=file?await app.getFileIcon(file).catch(()=>undefined):undefined;
  if(!valid(s))return;
  s.appIcon=icon&&!icon.isEmpty()?icon:undefined;
  if(!ready){
   const latest=systemPreferences.getMediaAccessStatus('screen');
   if(latest==='restricted')return '系统限制了屏幕录制，请联系设备管理员。';
   ready=latest==='granted';
   if(!ready)await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }
  showPermissionGuide(s,ready?'ready':step);
 }
 function preview(s:Session,raw:NativeImage){
  if(!valid(s))return;
  const image=pixels(raw);
  const size=image.getSize();
  if(!fits(size)||image.isEmpty())throw Error('截图为空或超过 3200 万像素，请分段截图。');
  s.image=image;
  // The original stays only in the main process. Bound preview work for long images.
  const scale=Math.min(1,16384/size.height,Math.sqrt(16_000_000/(size.width*size.height)));
  const shown=scale<1?image.resize({width:Math.max(1,Math.round(size.width*scale))}):image;
  present(s,{phase:'preview',png:shown.toDataURL(),...size});
 }
 function tracking(s:Session,hint?:string){
  const stitch=s.stitching!;
  const status=hint??(stitch.count===1?'在蓝框内向下滚动':'继续滚动，完成后自动复制');
  if(s.state.phase==='tracking'&&s.state.count===stitch.count&&s.state.hint===status)return;
  if(s.state.phase!=='tracking'||s.state.count!==stitch.count)s.mask!.draw(stitch);
  update(s,{phase:'tracking',height:stitch.height,count:stitch.count,hint:status});
 }
 function pause(s:Session,hint:string){
  clearTimeout(s.timer);clearTimeout(s.deadline);
  s.paused=true;
  if(s.stitching!.count<2){fail(s,Error('未识别到向下滚动，请重新框选可滚动的内容。'));return;}
  tracking(s,hint);
 }
 function nextSample(s:Session,delay:number){
  s.timer=setTimeout(()=>{s.sampled=sample(s);},delay);
 }
 async function sample(s:Session){
  const stitch=s.stitching;
  if(!stitch||!s.area||s.paused)return;
  const started=Date.now();
  try{
   const image=await desktopRegion(s.display,s.area,true);
   if(!valid(s)||s.stitching!==stitch||s.paused)return;
   const outcome=stitch.add({...image.getSize(),data:image.toBitmap()});
   if(outcome==='limit'){pause(s,'已达上限，可完成复制');return;}
   // A repaint during momentum scrolling can fail for a single frame.
   // Retry against the last good image before asking the user to back up.
   if(outcome==='mismatch'){
    s.mismatchSince??=Date.now();
    if(!s.stopping&&!s.partialOffered&&Date.now()-s.mismatchSince>=450)tracking(s,'未对齐，请向上回滚少许');
   }else{
    s.mismatchSince=undefined;
    s.partialOffered=false;
    tracking(s);
   }
   // Capture time is part of the interval. Never queue competing reads.
   const interval=outcome==='same'?150:100;
   if(!s.stopping)nextSample(s,Math.max(24,interval-(Date.now()-started)));
  }catch(e){if(valid(s)&&s.stitching===stitch&&!s.paused)fail(s,e);}
 }
 async function finish(s:Session){
  const stitch=s.stitching;
  if(!stitch||!s.area||s.stopping||stitch.count<2)return;
  s.stopping=true;
  clearTimeout(s.timer);
  // A read started before the click can still return an earlier position.
  // Drain it before sampling the final position, then export exactly once.
  await s.sampled;
  if(!valid(s)||s.stitching!==stitch)return;
  if(!s.paused)await sample(s);
  if(!valid(s)||s.stitching!==stitch)return;
  if(!s.paused&&s.mismatchSince!==undefined&&!s.partialOffered){
   // Keep the accumulated image and original deadline while the user recovers.
   s.stopping=false;
   s.partialOffered=true;
   tracking(s,'未对齐，再点完成复制前段');
   nextSample(s,100);
   return;
  }
  clearTimeout(s.deadline);
  try{
   const {width,height,data}=stitch.finish();
   await output(s,nativeImage.createFromBitmap(data,{width,height}),'copy');
  }catch{
   s.stopping=false;
   pause(s,'复制失败，请重试');
  }
 }
 function startScroll(s:Session,rect:ShotRect){
  const win=s.window;
  const view=win.getContentBounds();
  let area:ShotRect,bar:ShotRect;
  const stitch=new ScrollStitcher();
  try{
   area=localSelection(rect,view,true);
   bar=toolbarBounds(area,view);
   // Seed from the exact frozen image the user selected. A quick first
   // scroll can already be underway by the time the next frame arrives.
   if(!s.image)return '未获得首屏，请重新截图。';
   const crop=captureArea(area,view,s.image.getSize());
   if(crop.width*crop.height>SCROLL_LIMITS.framePixels||crop.height>SCROLL_LIMITS.frameSide)return '截图区域过大，请重新框选较小区域。';
   const first=s.image.crop(crop);
   const result=stitch.add({...first.getSize(),data:first.toBitmap()});
   if(result!=='first')return '无法读取首屏，请重新截图。';
  }catch(e){return (e as Error).message;}
  try{
   s.area=area;s.stitching=stitch;s.image=undefined;
   s.mask=scrollMask(view,area,bar);
   win.hide();
   win.setBounds(bar);
   tracking(s);
   win.showInactive();
   const b=win.getBounds();
   if(!(b.x+b.width<=area.x||b.y+b.height<=area.y||b.x>=area.x+area.width||b.y>=area.y+area.height))
    throw Error('工具栏与选区重叠，请缩小选区。');
   try{s.escape=globalShortcut.register('Escape',()=>close(s));}catch{/* The toolbar still supports cancellation. */}
   s.deadline=setTimeout(()=>{
    if(valid(s))pause(s,s.mismatchSince===undefined?'已停止采集，可完成复制':'已停止，可复制已拼部分');
   },90_000);
   nextSample(s,80);
  }catch(e){fail(s,e);}
 }
 async function output(s:Session,image:NativeImage,target:'copy'|'save'){
  if(target==='copy'){
   const blob=new Blob([new Uint8Array(image.toPNG())],{type:'image/png'});
   await clipboard.write([new ClipboardItem({'image/png':blob})]);close(s);
  }else if(target==='save'){
   const stamp=new Date().toISOString().replace(/[:.]/g,'-');
   const result=await dialog.showSaveDialog(s.window,{title:'保存截图',defaultPath:'WorkDay-'+stamp+'.png',filters:[{name:'PNG 图片',extensions:['png']}]});
   if(!valid(s)||result.canceled||!result.filePath)return;
   await writeFile(result.filePath,image.toPNG(),{mode:0o600});close(s);
  }
 }
 async function start(request:ShotRequest){
  if(disposed)return;
  if(current?.state.phase==='permission-guide'||current?.state.phase==='error')close(current);
  if(current){if(current.state.phase!=='preparing'){current.window.show();current.window.focus();}return;}
  const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const win=new BrowserWindow({...display.workArea,title:'WorkDay 截图',show:false,frame:false,transparent:true,hasShadow:false,
   skipTaskbar:true,fullscreenable:false,resizable:false,minimizable:false,acceptFirstMouse:true,backgroundColor:'#00000000',
   webPreferences:{preload:options.preload,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
  const s:Session={display,window:win,state:{phase:'preparing'},pressing:false};
  current=s;
  win.on('closed',()=>close(s));
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('render-process-gone',()=>close(s));
  try{
   if(process.platform==='darwin')win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
   // Freeze before the overlay becomes visible, so neither it nor later screen changes enter the crop.
   const desktop=request.kind==='region'
    ?desktopRegion(display,display.workArea,false).then(image=>({image}),error=>({error})):undefined;
   const pendingPage=request.kind==='page'?options.page().then(image=>({image}),error=>({error})):undefined;
   await win.loadFile(options.renderer);
   if(!valid(s))return;
   if(desktop){
    const result=await desktop;
    if(!valid(s))return;
    if('error' in result)throw result.error;
    s.image=result.image;
    update(s,{phase:'select',frame:result.image.toDataURL()});
    win.setAlwaysOnTop(true,'screen-saver');
    win.setBounds(display.workArea);
    win.show();win.focus();
   }else if(pendingPage){
    const result=await pendingPage;
    if('error'in result)throw result.error;
    preview(s,result.image);
   }
   else if(request.kind==='chat')preview(s,decodePng(request.png));
   else{
    const main=options.main();
    if(!main?.isVisible()||main.isMinimized())throw Error('请先打开 WorkDay 窗口。');
    preview(s,await main.webContents.capturePage());
   }
  }catch(e){
   if(!valid(s))return;
   if(win.webContents.getURL()!==url){close(s);throw Error('无法打开截图窗口。');}
   fail(s,e);
  }
 }
 function authorized(event:IpcMainInvokeEvent){
  const s=current;
  return s&&valid(s)&&trustedCapture(s.window.webContents,event,url)?s:undefined;
 }
 ipcMain.handle('workday:shot:start',async(event,request:ShotRequest)=>{
  const main=options.main();
  if(!main||main.isDestroyed()||!trustedCapture(main.webContents,event,url)||!request||
    !['region','page','chat','window'].includes(request.kind))return '无法从此页面开始截图。';
  try{await start(request);}catch{return '无法打开截图窗口，请重试。';}
 });
 ipcMain.handle('workday:shot:view',event=>authorized(event)?.state);
 ipcMain.handle('workday:shot:act',async(event,action:ShotAction)=>{
  const s=authorized(event);
  if(!s||!action)return;
  if(action.type==='cancel'){close(s);return;}
  if(s.pressing)return;
  s.pressing=true;
  try{
   if(action.type==='scroll'&&s.state.phase==='select')return startScroll(s,action.rect);
   else if(action.type==='export'&&s.state.phase==='select')await output(s,decodePng(action.png),action.target);
   else if(action.type==='finish'&&s.state.phase==='tracking')await finish(s);
   else if(action.type==='reset-permission')return await repairPermission(s);
   else if(action.type==='retry-capture'&&s.state.phase==='error'&&s.state.readFailed)return await start({kind:'region'});
   else if(action.type==='permission'&&s.state.phase==='error'&&s.state.permission){
    return await openPermissionGuide(s);
   }else if(s.state.phase==='permission-guide'){
    if(action.type==='restart-app'&&s.state.canRestart)return options.restartAfterPermission?.();
    if(action.type==='retry-capture'&&s.state.step==='ready')return await start({kind:'region'});
    if(s.appIcon&&options.appBundle){
     if(action.type==='drag-app')s.window.webContents.startDrag({file:options.appBundle,icon:s.appIcon});
     if(action.type==='reveal-app')shell.showItemInFolder(options.appBundle);
    }
   }else if(s.image&&s.state.phase==='preview'&&(action.type==='copy'||action.type==='save')){
    await output(s,s.image,action.type);
   }
  }catch{
   if(action.type==='permission'||action.type==='reset-permission')return '请打开系统设置 → 隐私与安全 → 录屏与系统录音。';
   if(action.type==='restart-app')return '请退出 WorkDay 后重新打开。';
   if(s.state.phase==='permission-guide')return '请点列表下方的「＋」添加 WorkDay。';
   return '操作失败，请重试或更换保存位置。';
  }
  finally{s.pressing=false;}
 });
 powerMonitor.on('suspend',cancel);powerMonitor.on('lock-screen',cancel);
 screen.on('display-removed',cancel);screen.on('display-metrics-changed',cancel);
 return {
  desktop(){void start({kind:'region'}).catch(()=>dialog.showErrorBox('WorkDay','无法打开截图窗口。'));},
  dispose(){
   disposed=true;cancel();
   for(const channel of ['start','act','view'])ipcMain.removeHandler('workday:shot:'+channel);
   powerMonitor.off('suspend',cancel);powerMonitor.off('lock-screen',cancel);
   screen.off('display-removed',cancel);screen.off('display-metrics-changed',cancel);
  }
 };
}
