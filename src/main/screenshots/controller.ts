import {
 app,BrowserWindow,clipboard,ClipboardItem,dialog,globalShortcut,ipcMain,nativeImage,powerMonitor,screen,shell,
 type Display,type NativeImage,type IpcMainInvokeEvent
} from 'electron';
import {pathToFileURL} from 'node:url';
import {writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ShotRect,ShotRequest,ShotState,ShotAction} from '../../shared/screenshots';
import {pngSize,fits,localSelection,toolbarBounds,trustedCapture} from './geometry';
import {ScreenPermission,desktopRegion,pixels} from './desktop';
import {ScrollStitcher} from './stitch';

type Options={
 renderer:string;
 appBundle?:string;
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
 area?:ShotRect;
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
 const url=pathToFileURL(options.renderer).href;
 const valid=(s:Session)=>!disposed&&current===s&&!s.window.isDestroyed();
 function stop(s:Session){
  clearTimeout(s.timer);clearTimeout(s.deadline);
  if(s.escape){globalShortcut.unregister('Escape');s.escape=false;}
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
  present(s,{phase:'error',message:error instanceof Error?error.message:'截图失败，请重试。',permission:error instanceof ScreenPermission});
 }
 async function openPermissionGuide(s:Session){
  // Prepare the native icon before the drag gesture. macOS requires a non-empty image.
  const file=options.appBundle;
  const icon=file?await app.getFileIcon(file).catch(()=>undefined):undefined;
  if(!valid(s))return;
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  if(!valid(s))return;
  s.appIcon=icon&&!icon.isEmpty()?icon:undefined;
  const {window:win,display:{workArea:view}}=s;
  const width=Math.min(404,view.width),height=Math.min(100,view.height);
  win.hide();
  win.setBounds({width,height,x:view.x+Math.floor((view.width-width)/2),y:view.y+view.height-height});
  win.setAlwaysOnTop(true,'floating');
  update(s,{phase:'permission-guide',canDrag:!!s.appIcon});
  win.showInactive();
 }
 function preview(s:Session,raw:NativeImage,note?:string){
  if(!valid(s))return;
  const image=pixels(raw);
  const size=image.getSize();
  if(!fits(size)||image.isEmpty())throw Error('截图为空或超过 3200 万像素，请分段截图。');
  s.image=image;
  // The original stays only in the main process. Bound preview work for long images.
  const scale=Math.min(1,16384/size.height,Math.sqrt(16_000_000/(size.width*size.height)));
  const shown=scale<1?image.resize({width:Math.max(1,Math.round(size.width*scale))}):image;
  present(s,{phase:'preview',png:shown.toDataURL(),...size,note});
 }
 function complete(s:Session,note?:string){
  if(!valid(s)||!s.stitching)return;
  const {width,height,data}=s.stitching.finish();
  const image=nativeImage.createFromBitmap(data,{width,height});
  preview(s,image,note??(s.stitching.count===1?'未识别到向下滚动，仅保留首屏。':undefined));
 }
 async function sample(s:Session){
  const stitch=s.stitching;
  if(!stitch||!s.area)return;
  try{
   const image=await desktopRegion(s.display,s.area,true);
   if(!valid(s)||s.stitching!==stitch)return;
   const outcome=stitch.add({...image.getSize(),data:image.toBitmap()});
   if(outcome==='limit'){complete(s,'已达长图上限，保留已拼接的部分。');return;}
   if(!stitch.count)throw Error('无法识别区域内的画面，请检查权限并重新框选。');
   const hint=outcome==='mismatch'?'未对齐，请向上回滚少许':'请缓慢向下滚动';
   update(s,{phase:'tracking',height:stitch.height,count:stitch.count,hint});
   if(s.stopping){
    complete(s,outcome==='mismatch'?'末段未对齐，已保留上次成功拼接的部分。':undefined);
   }else s.timer=setTimeout(()=>{s.sampled=sample(s);},220);
  }catch(e){fail(s,e);}
 }
 async function finish(s:Session){
  if(!s.stitching||!s.area||s.stopping)return;
  s.stopping=true;
  clearTimeout(s.timer);
  // Include the final position even if Done was pressed between two samples.
  await s.sampled;
  if(valid(s)&&s.stitching)await sample(s);
 }
 async function startScroll(s:Session,rect:ShotRect){
  const win=s.window;
  let area:ShotRect,bar:ShotRect;
  try{
   const view=win.getContentBounds();
   area=localSelection(rect,view,true);
   bar=toolbarBounds(area,view);
  }catch(e){return (e as Error).message;}
  win.hide();
  try{
   s.area=area;s.stitching=new ScrollStitcher();
   win.setBounds(bar);
   update(s,{phase:'tracking',height:0,count:0,hint:'正在读取首屏…'});
   win.showInactive();
   const b=win.getBounds();
   if(!(b.x+b.width<=area.x||b.y+b.height<=area.y||b.x>=area.x+area.width||b.y>=area.y+area.height))
    throw Error('工具栏与选区重叠，请缩小选区。');
   try{s.escape=globalShortcut.register('Escape',()=>close(s));}catch{/* The toolbar still supports cancellation. */}
   s.deadline=setTimeout(()=>{if(valid(s))void finish(s).catch(e=>fail(s,e));},90_000);
   await sleep(140);
   if(!valid(s))return;
   s.sampled=sample(s);await s.sampled;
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
  if(current?.state.phase==='permission-guide')close(current);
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
   const desktop=request.kind==='region'||request.kind==='scroll'
    ?desktopRegion(display,display.workArea,false).then(image=>({image}),error=>({error})):undefined;
   const pendingPage=request.kind==='page'?options.page().then(image=>({image}),error=>({error})):undefined;
   await win.loadFile(options.renderer);
   if(!valid(s))return;
   if(desktop){
    const result=await desktop;
    if(!valid(s))return;
    if('error' in result)throw result.error;
    update(s,{phase:'select',scroll:request.kind==='scroll',frame:result.image.toDataURL()});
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
    !['region','scroll','page','chat','window'].includes(request.kind))return '无法从此页面开始截图。';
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
   if(action.type==='scroll'&&s.state.phase==='select')return await startScroll(s,action.rect);
   else if(action.type==='export'&&s.state.phase==='select')await output(s,decodePng(action.png),action.target);
   else if(action.type==='finish'&&s.state.phase==='tracking')await finish(s);
   else if(action.type==='permission'&&s.state.phase==='error'&&s.state.permission){
    await openPermissionGuide(s);
   }else if(s.state.phase==='permission-guide'&&s.appIcon&&options.appBundle){
    if(action.type==='drag-app')s.window.webContents.startDrag({file:options.appBundle,icon:s.appIcon});
    if(action.type==='reveal-app')shell.showItemInFolder(options.appBundle);
   }else if(s.image&&s.state.phase==='preview'&&(action.type==='copy'||action.type==='save')){
    await output(s,s.image,action.type);
   }
  }catch{
   if(action.type==='permission')return '无法打开系统设置，请按上方路径手动打开。';
   if(s.state.phase==='permission-guide')return '请点列表下方的「＋」添加 WorkDay。';
   return '操作失败，请重试或更换保存位置。';
  }
  finally{s.pressing=false;}
 });
 powerMonitor.on('suspend',cancel);powerMonitor.on('lock-screen',cancel);
 screen.on('display-removed',cancel);screen.on('display-metrics-changed',cancel);
 return {
  desktop(kind:'region'|'scroll'){void start({kind}).catch(()=>dialog.showErrorBox('WorkDay','无法打开截图窗口。'));},
  dispose(){
   disposed=true;cancel();
   for(const channel of ['start','act','view'])ipcMain.removeHandler('workday:shot:'+channel);
   powerMonitor.off('suspend',cancel);powerMonitor.off('lock-screen',cancel);
   screen.off('display-removed',cancel);screen.off('display-metrics-changed',cancel);
  }
 };
}
