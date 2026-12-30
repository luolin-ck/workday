import {app,ipcMain,net,powerMonitor,systemPreferences,type BrowserWindow} from 'electron';
import path from 'node:path';
import type {Meeting} from '../../shared/types';
import type {MeetingState} from '../../shared/meeting-records';
import type {AppService} from '../service';
import type {createMenubar} from '../calendar/menubar';
import {AppError,parse,requireThat} from '../validation';
import {trustedCapture} from '../screenshots/geometry';
import {MeetingModels} from './pack';
import {launcher,probeModels,startCapture} from './capture';
import {meetingCommand} from './commands';
import {MeetingController} from './controller';
import {launchReview,probeReview} from './speaker-review';

function menuState(state:MeetingState):MeetingState{
  const {pack,revision,active}=state;
  return {pack,revision,active:active?{...active,partial:''}:null,detail:null,records:[]};
}
async function permission(){
  const status=systemPreferences.getMediaAccessStatus('microphone');
  if(status==='not-determined')return systemPreferences.askForMediaAccess('microphone');
  return status==='granted';
}
export async function registerMeetings(service:AppService,main:()=>BrowserWindow|null,url:string,
  menubar:()=>ReturnType<typeof createMenubar>|undefined,showMain:()=>void){
  const directory=path.join(service.directory,'meetings');
  const native=path.join(app.getAppPath(),'native');
  const models=new MeetingModels(directory,
    (url,signal)=>net.fetch(url,{credentials:'omit',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(1800000)])}),
    async(root,signal)=>{
      await probeModels(launcher(native,root),signal);
      await probeReview(native,root,signal);
    });
  const contents=()=>{
    const win=main();
    if(win&&!win.isDestroyed()&&win.webContents.getURL()===url)return win.webContents;
  };
  const broadcast=(state:MeetingState)=>{
    contents()?.send('workday:meeting-state',state);
    menubar()?.meetingState(menuState(state));
  };
  let controller:MeetingController|undefined;
  try{
    await models.init();
    controller=await MeetingController.open(directory,models,events=>startCapture({
      verify:signal=>models.verify(signal),permission,launch:launcher(native,models.root)
    },events),service.meetingMinutes.bind(service),broadcast,meeting=>service.resolveRecordingMeeting(meeting),
    Date.now,()=>launchReview(native,models.root));
    controller.activity=(revision,active)=>{
      contents()?.send('workday:meeting-activity',revision,active);
      menubar()?.meetingState(menuState({revision,active,pack:models.state,detail:null,records:[]}));
    };
  }catch{
    console.warn('WorkDay meeting storage is unavailable. Existing records have been preserved.');
  }
  service.meetingBusy=()=>Boolean(controller?.busy);
  service.recordingMeetingId=()=>controller?.recordingMeetingId;
  let pending:Meeting|undefined;
  ipcMain.on('workday:meeting-ready',event=>{
    if(!trustedCapture(contents(),event,url)||pending===undefined)return;
    event.sender.send('workday:meeting-open',pending);
    pending=undefined;
  });
  ipcMain.handle('workday:meeting-command',async(event,input)=>{
    try{
      const menu=menubar();
      const fromMenu=menu?.owns(event);
      requireThat(fromMenu||trustedCapture(contents(),event,url),'调用来源无效','ORIGIN');
      requireThat(controller,'会议存储暂不可用，请检查可用空间并重启 WorkDay。');
      const command=parse(meetingCommand,input);
      if(fromMenu)requireThat(['show','state','pause','resume','finish','cancelStart'].includes(command.type),'菜单栏操作无效。');
      if(['start','resume','install','summarize'].includes(command.type))requireThat(service.canRecord(),'请等待更新或恢复完成。');
      if(command.type==='show'){
        requireThat(fromMenu,'请从菜单栏选择录制。');
        menu?.hide();
        showMain();
        const target=contents();
        if(target&&!target.isLoadingMainFrame())target.send('workday:meeting-open',command.meeting);
        else pending=command.meeting;
        return {ok:true,value:menuState(controller.state())};
      }
      const state=await controller.command(command);
      return {ok:true,value:fromMenu?menuState(state):state};
    }catch(error){return {ok:false,error:error instanceof AppError?{code:error.code,message:error.message}:
      {code:'MEETINGS',message:'会议操作失败，请检查可用空间后重试。'}}}
  });
  const suspend=()=>controller?.interrupt('电脑进入睡眠，收音已停止。');
  powerMonitor.on('suspend',suspend);
  return {
    interrupt:()=>controller?.interrupt('窗口意外关闭，收音已停止。'),
    async dispose(){
      ipcMain.removeHandler('workday:meeting-command');
      powerMonitor.removeListener('suspend',suspend);
      await controller?.dispose();
    }
  };
}
