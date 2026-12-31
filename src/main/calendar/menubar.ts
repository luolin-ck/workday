import {BrowserWindow,ipcMain,Menu,nativeImage,powerMonitor,screen,Tray,type IpcMainInvokeEvent} from 'electron';
import {pathToFileURL} from 'node:url';
import type {HolidayResult,MeetingsQuery,MeetingsResult,Task,WeatherResult} from '../../shared/types';
import {menubarCalendar,menubarWidth,popoverBounds,trustedMenubarSender} from './menubar-data';
import {AppError,date,holidayMark,holidayYear,requireThat} from '../validation';
import {schemas} from '../schemas';
import {DateTime} from 'luxon';
import type {Operations} from '../../shared/api';
import type {MeetingState} from '../../shared/meeting-records';
import {menubarTaskSave,parseMenubarTaskUpdate} from './menubar-actions';
import {recordingIcon,type RecordingMark} from './recording-icon';

export function createMenubar(options:{pauseAssistants?:()=>void;screenshot?:()=>void;renderer:string;preload:string;icon:string;tasks:()=>Task[];query:(input:MeetingsQuery)=>Promise<MeetingsResult>;holidays:(year:number)=>Promise<HolidayResult>;weather:(input:Operations['weather.query']['input'])=>Promise<WeatherResult>;addTask:(title:string,date:string)=>Promise<void>;saveTask:(input:Operations['tasks.save']['input'])=>Promise<Task>;openToday:()=>void;openMeetingEditor:(date:string)=>void;quit:()=>void}){
 const image=nativeImage.createFromPath(options.icon);image.setTemplateImage(true);
 const tray=new Tray(image);tray.setToolTip('WorkDay · 今天');
 let contentHeight=400;
 const popup=new BrowserWindow({width:menubarWidth,height:contentHeight,show:false,paintWhenInitiallyHidden:false,frame:false,transparent:true,vibrancy:'popover',visualEffectState:'active',hasShadow:true,resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,skipTaskbar:true,type:'panel',webPreferences:{preload:options.preload,contextIsolation:true,nodeIntegration:false,sandbox:true}});
 // One step above normal apps keeps the editor below floating IME candidate windows.
 popup.setAlwaysOnTop(true,'normal',1);
 // Electron otherwise hides the whole app from the Dock when enabling fullscreen spaces.
 popup.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
 popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 popup.webContents.on('will-navigate',event=>event.preventDefault());
 popup.webContents.on('will-attach-webview',event=>event.preventDefault());
 const url=pathToFileURL(options.renderer).href;
 let disposed=false,blurOnTray=0,saving=false;
 const updating=new Set<string>();
 const calendar=menubarCalendar(options.tasks,options.query);
 const notify=(scope:'all'|'tasks')=>{if(!disposed&&popup.isVisible())popup.webContents.send('workday:menubar:invalidate',scope);};
 const invalidate=()=>{calendar.invalidate();notify('all');};
 const invalidateTasks=()=>notify('tasks');
 let mark:RecordingMark|undefined;
 let redacted:MeetingState|undefined,protectedPanel=false;
 let hover:ReturnType<typeof setTimeout>|undefined,watch:ReturnType<typeof setInterval>|undefined;
 const cancelHover=()=>{clearTimeout(hover);hover=undefined};
 function stopWatching(){clearInterval(watch);watch=undefined}
 function clearTimers(){cancelHover();stopWatching()}
 const hide=()=>{clearTimers();if(!disposed)popup.hide()};
 function sendMeeting(state:MeetingState){
  if(!disposed&&popup.webContents.getURL()===url)popup.webContents.send('workday:meeting-state',state);
 }
 popup.on('hide',()=>{
  // macOS can finish hiding the old panel after the pointer has returned.
  // A new hover or a reopened window belongs to the next interaction.
  if(disposed||popup.isVisible())return;
  stopWatching();
  if(redacted)sendMeeting(redacted);
 });
 powerMonitor.on('lock-screen',hide);
 powerMonitor.on('suspend',hide);
 const place=()=>{
  if(disposed)return;
  const bounds=tray.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
  popup.setBounds(popoverBounds(bounds,area,contentHeight));
 };
 const contains=({x,y,width,height}:Electron.Rectangle,point:Electron.Point)=>
  point.x>=x&&point.x<x+width&&point.y>=y&&point.y<y+height;
 function show(){
  clearTimers();
  place();
  if(!mark){popup.show();popup.focus();notify('all');return}
  popup.showInactive();
  // A brief grace period lets the pointer cross the gap below the status item.
  // Only track while the panel is actually open.
  let outside=0;
  watch=setInterval(()=>{
   if(disposed||!popup.isVisible()){stopWatching();return}
   const point=screen.getCursorScreenPoint();
   if(contains(tray.getBounds(),point)||contains(popup.getBounds(),point))outside=0;
   else if(++outside===3)hide();
  },90);
 }
 tray.on('mouse-enter',()=>{
  if(!mark||disposed||popup.isVisible())return;
  cancelHover();
  hover=setTimeout(()=>{
   if(!disposed&&mark&&!popup.isVisible()&&contains(tray.getBounds(),screen.getCursorScreenPoint()))show();
  },260);
 });
 tray.on('mouse-leave',cancelHover);
 popup.on('close',event=>{if(!disposed){event.preventDefault();hide();}});
 popup.on('blur',()=>{
  if(disposed)return;
  const point=screen.getCursorScreenPoint(),bounds=tray.getBounds();
  // macOS may blur the panel before delivering the same click to its tray icon.
  blurOnTray=point.x>=bounds.x&&point.x<=bounds.x+bounds.width&&point.y>=bounds.y&&point.y<=bounds.y+bounds.height?Date.now():0;
  hide();
 });
 // Escape is handled by the renderer: close its priority menu before hiding this panel.
 tray.on('click',()=>{if(popup.isVisible()||Date.now()-blurOnTray<350)hide();else show();blurOnTray=0;});
 tray.on('right-click',()=>{hide();tray.popUpContextMenu(Menu.buildFromTemplate([
  {label:'打开 WorkDay',click:options.openToday},
  {label:'暂停全部项目助理并收回窗口',click:options.pauseAssistants},
  {type:'separator'},
  {label:'截图',click:()=>options.screenshot?.()},
  {type:'separator'},
  {label:'退出 WorkDay',click:options.quit}
 ]));});
 const onDisplay=()=>{if(popup.isVisible())place();};
 screen.on('display-metrics-changed',onDisplay);screen.on('display-removed',onDisplay);powerMonitor.on('resume',invalidate);
 const channels:string[]=[];
 function handle(name:string,count:number|number[],message:string,run:(...args:unknown[])=>unknown){
  const channel='workday:menubar:'+name;channels.push(channel);
  ipcMain.handle(channel,async(event:IpcMainInvokeEvent,...args:unknown[])=>{
   if(disposed||!trustedMenubarSender(popup.webContents,event,url))return {ok:false,error:{code:'ORIGIN',message:'调用来源无效'}};
   try{
    requireThat(Array.isArray(count)?count.includes(args.length):count===args.length,'参数无效');
    return {ok:true,value:await run(...args)};
   }catch(error){return {ok:false,error:{code:error instanceof AppError?error.code:'FAILED',message:error instanceof AppError?error.message:message}};}
  });
 }
 function selectedDay(value:unknown){
  const parsed=date.safeParse(value);requireThat(parsed.success,'日期无效');return parsed.data;
 }
 handle('today',0,'无法读取今日安排，请重试',()=>calendar.snapshot());
 handle('day',1,'无法读取所选日安排，请重试',value=>calendar.snapshot(DateTime.local(),selectedDay(value)));
 handle('tasks',1,'无法读取所选日事项，请重试',value=>calendar.local(selectedDay(value)));
 handle('weather',2,'暂时无法读取所选日期的天气，请稍后重试',(date,location)=>{
  const input=schemas['weather.query'].safeParse({date,location});
  requireThat(input.success,'天气日期或城市无效');return options.weather(input.data);
 });
 const holidayError='暂时无法读取节假日安排，请稍后重试';
 handle('holidays',1,holidayError,async value=>{
  const year=holidayYear.safeParse(value);requireThat(year.success,'年份无效');
  const result=await options.holidays(year.data).catch(()=>{throw new AppError('HOLIDAY_QUERY',holidayError);});
  requireThat(result.year===year.data,holidayError,'HOLIDAY_QUERY');
  if(result.status==='not-found'&&!result.data)return [];
  requireThat(result.data?.year===year.data,holidayError,'HOLIDAY_QUERY');
  return result.data.days.flatMap(day=>{
   const mark=holidayMark.safeParse(day);
   return mark.success&&mark.data.date.startsWith(year.data+'-')?[mark.data]:[];
  });
 });
 handle('open',0,'无法打开 WorkDay',()=>{hide();options.openToday();return true;});
 handle('new-meeting',1,'无法打开新增会议',value=>{
  const day=selectedDay(value);
  hide();
  options.openMeetingEditor(day);
  return true;
 });
 handle('hide',0,'无法关闭菜单栏窗口',()=>{hide();return true;});
 handle('height',1,'无法调整窗口高度',value=>{
  requireThat(typeof value==='number'&&Number.isFinite(value)&&value>0,'窗口高度无效');
  if(!mark){
   contentHeight=Math.ceil(value);place();
   // The renderer only measures the visible calendar after switching away
   // from the recorder. Keep protection on until that first calendar frame.
   if(protectedPanel&&popup.isVisible()){popup.setContentProtection(false);protectedPanel=false}
  }
  return true;
 });
 const saveError='无法保存事项，请检查输入或磁盘空间后重试';
 handle('add-task',[1,2],saveError,async(...args)=>{
  const title=args[0];requireThat(typeof title==='string','请输入事项标题');
  requireThat(title.trim().length>0,'事项标题不能为空');requireThat(title.length<=300,'事项标题最多 300 字');
  const day=args.length===2?selectedDay(args[1]):DateTime.local().toISODate()!;
  requireThat(!saving,'事项正在保存，请稍候','BUSY');saving=true;
  try{await options.addTask(title.trim(),day);return calendar.local(day);}
  finally{saving=false;}
 });
 handle('update-task',1,saveError,async value=>{
  const request=parseMenubarTaskUpdate(value);
  requireThat(!updating.has(request.id),'事项正在保存，请稍候','BUSY');updating.add(request.id);
  try{
   const input=menubarTaskSave(options.tasks(),request);
   if(input)await options.saveTask(input);
   // A committed task write never depends on a subsequent native calendar read.
   return calendar.local(request.date);
  }finally{updating.delete(request.id);}
 });
 void popup.loadFile(options.renderer);
 return {invalidate,invalidateTasks,hide,
  visible:()=>!disposed&&popup.isVisible(),
  previewVisible:()=>!disposed&&!!mark&&popup.isVisible(),
  owns:(event:IpcMainInvokeEvent)=>!disposed&&trustedMenubarSender(popup.webContents,event,url),
  meetingState(state:MeetingState){
   if(disposed)return;
   const next=state.active?.status==='finishing'?undefined:state.active?.status;
   const changed=mark!==next;
   if(changed){
    if(Boolean(mark)!==Boolean(next)){
     hide();
     if(next&&!protectedPanel){popup.setContentProtection(true);protectedPanel=true}
    }
    mark=next;
    tray.setImage(mark?recordingIcon(mark):image);
    tray.setToolTip(mark?'':'WorkDay · 今天');
    place();
   }
   redacted=mark&&state.active?{...state,active:{...state.active,partial:''},preview:undefined}:undefined;
   if(changed||popup.isVisible()||!state.active)sendMeeting(state);
  },
  dispose(){
   if(disposed)return;
   disposed=true;clearTimers();redacted=undefined;
   for(const channel of channels)ipcMain.removeHandler(channel);
   screen.removeListener('display-metrics-changed',onDisplay);
   screen.removeListener('display-removed',onDisplay);
   powerMonitor.removeListener('resume',invalidate);
   powerMonitor.removeListener('lock-screen',hide);
   powerMonitor.removeListener('suspend',hide);
   tray.destroy();popup.destroy();
  }
 };
}
