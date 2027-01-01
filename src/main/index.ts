import {readEmployeeWeb} from './browser/employee-web';
import {registerDesktop} from './desktop/electron';
import {registerUpdates} from './updates/desktop';
import {confirmUpdateReady} from './updates/swap';
import {openShortcuts} from './screenshots/global-shortcut';
import {trustedCapture} from './screenshots/geometry';
import {createScreenshots} from './screenshots/controller';
import {installedScreenRepair} from './screenshots/screen-reset';
import {ProjectBrowser} from './browser/project-browser';
import {scheme} from './browser/resources';
import {pruneOriginals} from './browser/attachments';
import {app,protocol,BrowserWindow,globalShortcut,ipcMain,dialog,safeStorage,powerMonitor,shell,Notification,Menu,nativeTheme} from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {Store} from './storage/store';
import {ComposerVault} from './storage/composer-vault';
import {Credentials} from './storage/credentials';
import {AppService,type NativeDialogs} from './service';
import {AppError,requireThat} from './validation';
import {OPERATIONS,type Operations} from '../shared/api';
import type {Task} from '../shared/types';
import {TaskReminders} from './calendar/task-reminders';
import {DesktopTaskNotifications,deliverFeedback} from './calendar/task-notifications';
import {createMenubar} from './calendar/menubar';
import {registerMeetings} from './meetings/desktop';
import {observeDockPlacement} from './platform/dock-placement';
// The title bar is 44 CSS pixels high. The native controls are 14 Mac points high.
const windowButtons=(zoom:number)=>({x:12,y:Math.max(0,Math.round((44*zoom-14)/2))});
protocol.registerSchemesAsPrivileged([{scheme,privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
app.setName('WorkDay');
if(process.env.WORKDAY_DATA_DIR)app.setPath('userData',path.resolve(process.env.WORKDAY_DATA_DIR));
if(!app.requestSingleInstanceLock()){app.quit();}else{
 let browser:ProjectBrowser|undefined;
 let composer:ComposerVault|undefined;
 let window:BrowserWindow|null=null,service:AppService|undefined,timer:NodeJS.Timeout|undefined;
 let reminders:TaskReminders|undefined,notifications:DesktopTaskNotifications|undefined;
 let menubar:ReturnType<typeof createMenubar>|undefined,navigationReady=false;
 type HomeDestination='today'|{meetingDate:string};
 let pendingHome:HomeDestination|undefined;
 let meetings:Awaited<ReturnType<typeof registerMeetings>>|undefined;
 let screenshots:ReturnType<typeof createScreenshots>|undefined;
 let createMainWindow:()=>void=()=>{};
 function sendHomeNavigation(){
  if(!pendingHome||!navigationReady||!window||window.isDestroyed()||window.webContents.getURL()!==allowedUrl)return;
  if(pendingHome==='today')window.webContents.send('workday:navigate-today');
  else window.webContents.send('workday:new-meeting',pendingHome.meetingDate);
  pendingHome=undefined;
 }
 const showMain=(destination?:HomeDestination)=>{
  if(quitting)return;
  if(!window)createMainWindow();
  if(!window)return;
  if(window.isMinimized())window.restore();
  window.show();window.focus();
  if(destination)pendingHome=destination;
  sendHomeNavigation();
 };
 let reminderErrorReported=false;
 const checkReminders=()=>{if(quitting||!reminders)return;return reminders.check().catch(()=>{if(!reminderErrorReported){console.warn('WorkDay priority reminder receipt could not be saved.');reminderErrorReported=true;}});};
 const renderer=path.resolve(__dirname,'../renderer/index.html');const allowedUrl=pathToFileURL(renderer).href;
 if(process.platform==='darwin')ipcMain.on('workday:titlebar-scale',event=>{
  if(!window||window.isDestroyed()||!trustedCapture(window.webContents,event,allowedUrl))return;
  window.setWindowButtonPosition(windowButtons(window.webContents.getZoomFactor()));
 });
 app.on('second-instance',()=>showMain());
 app.whenReady().then(async()=>{
  let appBundle:string|undefined;
  if(process.platform==='darwin'&&!process.env.WORKDAY_DATA_DIR){
   const bundle=path.resolve(path.dirname(process.execPath),'../..');
   if(path.basename(bundle)==='WorkDay.app'&&app.getAppPath()===path.join(bundle,'Contents','Resources','app')){
    appBundle=bundle;
    const stop=observeDockPlacement(app.getPath('home'),bundle,policy=>app.setActivationPolicy(policy));
    if(stop)app.once('before-quit',stop);
   }
  }
  const directory=app.getPath('userData');await fs.mkdir(directory,{recursive:true});const credentials=new Credentials(path.join(directory,'credentials.json'),safeStorage);const store=await Store.open(path.join(directory,'workday.sqlite'));await credentials.init({store,allowOffline:true});
  const dialogs:NativeDialogs={
   async openFile(file){if(await shell.openPath(file))throw new AppError('OPEN_FILE','无法打开媒体文件');},
   desktopDirectory:()=>app.getPath('desktop'),
   async openAttachments(){const r=await dialog.showOpenDialog({title:'添加聊天附件',properties:['openFile','multiSelections'],filters:[{name:'图片、PDF、文本与代码',extensions:['png','jpg','jpeg','webp','pdf','txt','md','json','yaml','yml','csv','ts','tsx','js','jsx','py','go','rs','java','swift','html','css']},{name:'所有文件',extensions:['*']}]});return r.canceled?[]:r.filePaths;},
   async openProject(){const r=await dialog.showOpenDialog({title:'选择项目文件夹',properties:['openDirectory']});return r.canceled?null:r.filePaths[0]??null;},
   async openText(){const r=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'文本资料',extensions:['md','txt']}]});return r.canceled?null:r.filePaths[0];},
   async openComponentMaterial(kind){const r=await dialog.showOpenDialog({title:kind==='skill'?'选择 Skill 目录或 SKILL.md':kind==='mcp'?'选择 MCP JSON':'选择 Plugin 目录',properties:kind==='skill'?['openFile','openDirectory']:kind==='mcp'?['openFile']:['openDirectory'],...(kind==='mcp'?{filters:[{name:'MCP',extensions:['json']}]}:{})});return r.canceled?null:r.filePaths[0];},
   async openSkill(){const r=await dialog.showOpenDialog({title:'选择 SKILL.md',properties:['openFile'],filters:[{name:'Skill',extensions:['md']}]});return r.canceled?null:r.filePaths[0];},
   async openComponentMigration(){const r=await dialog.showOpenDialog({title:'选择组件迁移清单',properties:['openFile'],filters:[{name:'WorkDay 组件迁移',extensions:['json']}]});return r.canceled?null:r.filePaths[0]??null;},
   async openPlugin(){const r=await dialog.showOpenDialog({title:'选择插件目录',properties:['openDirectory']});return r.canceled?null:r.filePaths[0];},
   async saveBackup(){const r=await dialog.showSaveDialog({title:'保存备份',defaultPath:'WorkDay-backup.json',filters:[{name:'WorkDay backup',extensions:['json']}]});return r.canceled?null:r.filePath??null;},
   async openHandbookEvaluation(){const r=await dialog.showOpenDialog({title:'选择冻结版本、盲评和解盲材料',properties:['openFile'],filters:[{name:'工作手册评测材料',extensions:['json']}]});return r.canceled?null:r.filePaths[0];},
   async openBackup(){const r=await dialog.showOpenDialog({title:'选择备份',properties:['openFile'],filters:[{name:'WorkDay backup',extensions:['json']}]});return r.canceled?null:r.filePaths[0];},
   async openExternal(url){await shell.openExternal(url);},
   async openDirectory(directory){
    try{if(await shell.openPath(directory))throw new Error('openPath failed');}
    catch{throw new AppError('OPEN_DIRECTORY','无法打开数据文件夹，请检查目录是否存在或访问权限');}
   }
  };
  service=new AppService(store,credentials,dialogs,directory,undefined,{mobileLoopback:!app.isPackaged&&!!process.env.WORKDAY_DATA_DIR});service.readAssistantPage=readEmployeeWeb;await service.recover();
  meetings=await registerMeetings(service,()=>window,allowedUrl,()=>menubar,showMain);
  composer=new ComposerVault(directory);
  const restartAfterPermission=registerUpdates(()=>window,allowedUrl,service,showMain);
  const revokeDesktop=registerDesktop(()=>window,allowedUrl,service);
  app.once('before-quit',revokeDesktop);
  ipcMain.handle('workday:composer-draft',async(event,command)=>{
   if(!composer||!window||window.isDestroyed()||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!==allowedUrl)return {ok:false};
   return composer.invoke(command);
  });
  void pruneOriginals(directory,id=>!!service?.store.get('messages',id));
  ipcMain.handle('workday:browser',async(event,scope,command)=>{
   try{
    requireThat(browser&&window&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&event.senderFrame.url===allowedUrl,'调用来源无效','ORIGIN');
    return {ok:true,value:await browser.command(scope,command)};
   }catch(error){return {ok:false,error:{code:error instanceof AppError?error.code:'FAILED',message:error instanceof AppError?error.message:'无法打开页面或文件，请检查格式和访问权限'}}}
  });
  powerMonitor.on('suspend',()=>browser?.suspend());
  powerMonitor.on('lock-screen',()=>browser?.suspend());
  ipcMain.handle('workday:call',async(event,operation,payload)=>{try{requireThat(window&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&event.senderFrame.url===allowedUrl,'调用来源无效','ORIGIN');requireThat(typeof operation==='string'&&OPERATIONS.includes(operation as any),'操作不在白名单');const value=await service!.call(operation as keyof Operations,payload);return {ok:true,value};}catch(error){return {ok:false,error:{code:error instanceof AppError?error.code:'FAILED',message:error instanceof AppError?error.message:'操作失败，请检查输入、连接或磁盘空间'}};}});
  ipcMain.handle('workday:paste',async(event,owner,files)=>{try{requireThat(window&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&event.senderFrame.url===allowedUrl,'调用来源无效','ORIGIN');return {ok:true,value:await service!.pasteAttachments(owner,files)};}catch(error){return {ok:false,error:{code:error instanceof AppError?error.code:'FAILED',message:error instanceof AppError?error.message:'无法准备附件，请重新粘贴'}};}});
  ipcMain.on('workday:navigation-ready',event=>{
   if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!==allowedUrl)return;
   navigationReady=true;
   void confirmUpdateReady().catch(()=>console.warn('无法确认更新就绪'));
   sendHomeNavigation();
  });
  ipcMain.handle('workday:feedback',(event,input)=>deliverFeedback(window?.webContents,event,allowedUrl,input,notifications));
  let tasksRevision=store.revision('tasks');
  service.subscribe(event=>{
   if(window&&!window.isDestroyed())window.webContents.send('workday:event',event);
   if(event.type==='stateChanged'){
    browser?.validate();
    if(event.meetings)menubar?.invalidate();
    if(tasksRevision!==store.revision('tasks')){
     tasksRevision=store.revision('tasks');
     menubar?.invalidateTasks();
     void checkReminders();
    }
   }
  });
  function createWindow(){window=new BrowserWindow({width:1500,height:980,minWidth:660,minHeight:620,title:'WorkDay',...(process.platform==='darwin'?{titleBarStyle:'hiddenInset' as const,trafficLightPosition:windowButtons(1)}:{}),backgroundColor:nativeTheme.shouldUseDarkColors ? '#111214' : '#f3f3f0',webPreferences:{preload:path.join(__dirname,'../preload/index.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());window.webContents.on('will-attach-webview',event=>event.preventDefault());window.webContents.on('context-menu',(_event,params)=>{const current=window;if(!current||current.isDestroyed()||current.webContents.getURL()!==allowedUrl||params.mediaType!=='image'||!params.hasImageContents||!/^data:image\/(?:png|jpeg);base64,/.test(params.srcURL))return;Menu.buildFromTemplate([{label:'复制图片',click:()=>{if(!current.isDestroyed()&&current.webContents.getURL()===allowedUrl)current.webContents.copyImageAt(params.x,params.y);}}]).popup({window:current});});window.webContents.on('did-start-loading',()=>{navigationReady=false;});window.on('close',event=>{if(process.platform==='darwin'&&menubar&&!quitting){event.preventDefault();window?.hide();}});
   window.on('hide',revokeDesktop);
   window.on('minimize',revokeDesktop);
   window.on('closed',revokeDesktop);
   window.webContents.on('did-start-loading',revokeDesktop);
   window.webContents.on('render-process-gone',revokeDesktop);
   window.on('blur',stopRecording);
   window.on('hide',stopRecording);
   window.on('closed',stopRecording);
   window.webContents.on('did-start-loading',stopRecording);
   window.webContents.on('render-process-gone',stopRecording);
   window.webContents.on('render-process-gone',()=>meetings?.interrupt());
   window.on('closed',()=>{if(!quitting)meetings?.interrupt()});
   browser=new ProjectBrowser(window,service!);service!.browserHost=browser;
   window.on('hide',()=>browser?.suspend());window.on('minimize',()=>browser?.suspend());
   window.webContents.on('did-start-loading',()=>browser?.clear());
   window.webContents.on('render-process-gone',()=>browser?.clear());
   window.loadFile(renderer);window.on('closed',()=>{browser?.dispose();browser=undefined;window=null;navigationReady=false;});}
  screenshots=createScreenshots({renderer,appBundle,preload:path.join(__dirname,'../preload/screenshots.js'),main:()=>window,
   permissionRepair:installedScreenRepair(app.getAppPath(),appBundle),restartAfterPermission,
   page:async()=>{if(!browser)throw Error('请先打开项目中的网页。');return browser.captureFullPage();}});
  const screenshot=()=>screenshots?.desktop();
  const shortcuts=await openShortcuts(path.join(directory,'shortcuts.json'),globalShortcut,screenshot,process.platform,process.env.WORKDAY_DATA_DIR);
  let recording=false;
  function stopRecording(){
   if(!recording)return;
   recording=false;
   shortcuts.recording(false);
   if(window&&!window.isDestroyed()&&!window.webContents.isDestroyed())window.webContents.setIgnoreMenuShortcuts(false);
  }
  ipcMain.handle('workday:shortcuts',(event,action,input)=>{
   requireThat(window&&!window.isDestroyed()&&trustedCapture(window.webContents,event,allowedUrl),'调用来源无效','ORIGIN');
   if(action==='get')return shortcuts.get();
   if(action==='save'){
    stopRecording();
    return shortcuts.save(input);
   }
   requireThat(action==='recording'&&typeof input==='boolean','快捷键操作无效');
   if(!input)return stopRecording();
   requireThat(window.isFocused(),'请在 WorkDay 主窗口中录入快捷键。');
   window.webContents.setIgnoreMenuShortcuts(true);
   recording=true;
   shortcuts.recording(true);
  });
  ipcMain.handle('workday:shot:shortcut',event=>{
   if(!window||window.isDestroyed()||!trustedCapture(window.webContents,event,allowedUrl))return 'local';
   return shortcuts.get().regionStatus;
  });
  app.once('before-quit',()=>{
   ipcMain.removeHandler('workday:shot:shortcut');
   ipcMain.removeHandler('workday:shortcuts');
   shortcuts.dispose();
  });
  createMainWindow=createWindow;createWindow();
if(process.platform==='darwin')menubar=createMenubar({renderer,screenshot,pauseAssistants:()=>{void service!.pauseAssistants().catch(()=>{dialog.showErrorBox('WorkDay','暂停未完成，请在定时任务中核对。');});},preload:path.join(__dirname,'../preload/menubar.js'),icon:path.join(__dirname,'../renderer/workday-menubarTemplate.png'),tasks:()=>service!.store.list<Task>('tasks'),query:input=>service!.call('meetings.query',input),weather:input=>service!.call('weather.query',input),holidays:year=>service!.call('holidays.query',{year}),addTask:async(title,date)=>{await service!.call('tasks.save',{title,notes:'',date,dueDate:null,projectId:null,completed:false,completedDate:null,priority:'P2'});},saveTask:input=>service!.call('tasks.save',input),openToday:()=>showMain('today'),openMeetingEditor:date=>showMain({meetingDate:date}),quit:()=>app.quit()});
  notifications=new DesktopTaskNotifications(Notification,()=>showMain());
  try{reminders=await TaskReminders.open(path.join(directory,'task-reminders.json'),{tasks:()=>store.list<Task>('tasks'),revision:()=>store.revision('tasks'),notify:tasks=>notifications!.show(tasks)});}catch{console.warn('WorkDay priority reminder receipt is unavailable; original data preserved.');}
  void checkReminders();
  timer=setInterval(()=>void service!.tick().then(checkReminders).catch(()=>undefined),1000);powerMonitor.on('resume',()=>void service!.tick(true).then(checkReminders).catch(()=>undefined));
  app.on('activate',()=>showMain());
 }).catch(error=>{const message=error instanceof AppError?error.message:'本地数据无法读取，请检查数据目录；原文件保留。';console.error('WorkDay startup failed:',message);dialog.showErrorBox('WorkDay 启动失败',message);app.quit();});
 app.on('window-all-closed',()=>{if(!menubar)app.quit();});
 let quitting=false;app.on('before-quit',event=>{if(quitting||!service)return;event.preventDefault();quitting=true;screenshots?.dispose();menubar?.dispose();menubar=undefined;if(timer)clearInterval(timer);notifications?.dispose();void Promise.allSettled([meetings?.dispose(),service.dispose(),reminders?.settled(),composer?.shutdown()]).finally(()=>app.quit());});
}
