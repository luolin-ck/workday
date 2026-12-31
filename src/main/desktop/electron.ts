import {BrowserWindow,ipcMain,nativeImage,systemPreferences,powerMonitor,screen,shell} from 'electron';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {DesktopState,WindowPrompt,WindowMode} from '../../shared/desktop';
import type {AppService} from '../service';
import {AppError,requireThat} from '../validation';
import {trustedCapture} from '../screenshots/geometry';
import {ApplicationControl,type DesktopPlatform} from './host';
import {pickWindow} from './window';
import {openCua} from './cua';

const cropSchema=z.object({x:z.number().int().nonnegative(),y:z.number().int().nonnegative(),
  width:z.number().int().min(8),height:z.number().int().min(8)}).strict();
function approvedImage(data:string,area:unknown) {
  const source=nativeImage.createFromDataURL(data);
  const size=source.getSize();
  const parsed=cropSchema.safeParse(area===undefined?{x:0,y:0,...size}:area);
  requireThat(parsed.success,'请重新框选窗口画面。');
  const rect=parsed.data;
  requireThat(rect.x+rect.width<=size.width && rect.y+rect.height<=size.height,'选区超出窗口范围。');
  return {image:area===undefined?data:source.crop(rect).toDataURL(),frame:{...size,crop:rect}};
}

export function registerDesktop(main:()=>BrowserWindow|null,url:string,service:AppService) {
  let state:DesktopState|null=null;
  let pending:((allowed:boolean,crop?:unknown,mode?:WindowMode)=>void)|undefined;
  function publish(next:DesktopState|null) {
    state=next;
    const owner=main();
    if(owner && !owner.isDestroyed() && !owner.webContents.isDestroyed() && owner.webContents.getURL()===url)
      owner.webContents.send('workday:desktop-state',next);
  }
  const ask:DesktopPlatform['ask']=(prompt:WindowPrompt,signal)=>new Promise((resolve,reject)=>{
    const owner=main();
    if(!owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized() || pending || signal.aborted)
      return reject(new AppError('PERMISSION','请在 WorkDay 窗口中确认。'));
    const cancel=()=>answer(false);
    const timer=setTimeout(cancel,90_000);
    function answer(allow:boolean,crop?:unknown,mode?:WindowMode) {
      if(pending!==answer)return;
      pending=undefined;
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      publish(null);
      try {resolve({allow,mode:prompt.kind==='read'?mode:undefined,...(allow&&prompt.image?approvedImage(prompt.image,crop):{})});}
      catch(error){reject(error);}
    }
    pending=answer;
    signal.addEventListener('abort',cancel,{once:true});
    publish({id:randomUUID(),prompt,status:''});
  });
  const control=new ApplicationControl({
    enabled:()=>service.computerUseEnabled(),pick:pickWindow,ask,
    interrupt:()=>service.revokeDesktop(),
    matches(data,approved,frame){
      const source=nativeImage.createFromDataURL(data),size=source.getSize();
      if(size.width!==frame.width||size.height!==frame.height)return false;
      const crop=source.crop(frame.crop),other=nativeImage.createFromDataURL(approved);
      return !crop.isEmpty()&&!other.isEmpty()&&crop.toBitmap().equals(other.toBitmap());
    },
    status:text=>publish(text?{id:randomUUID(),status:text}:null),
    async open(target,signal) {
      if(!systemPreferences.isTrustedAccessibilityClient(false)){
        if((await ask({kind:'permission'},signal)).allow && !signal.aborted)
          await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
        throw new AppError('PERMISSION','请允许辅助功能后重新发起对话。');
      }
      return openCua(target,signal);
    }
  });
  control.setOwner(null);
  const [major,minor]=process.getSystemVersion().split('.').map(Number);
  if(major>15 || (major===15 && minor>=2))service.desktopHost=control;
  function revoke(){service.revokeDesktop();if(!service.desktopHost)control.revoke();}
  ipcMain.handle('workday:desktop',async(event,op,id,allow,crop,mode)=>{
    const owner=main();
    requireThat(owner&&!owner.isDestroyed()&&trustedCapture(owner.webContents,event,url),'调用来源无效','ORIGIN');
    if(op==='owner'){
      control.setOwner(z.object({conversationId:z.string().min(1).max(200),projectId:z.string().min(1).max(200).nullable()}).strict().nullable().parse(id));
      return;
    }
    if(op==='respond'){
      if(!state || id!==state.id || typeof allow!=='boolean')return;
      if(pending)pending(allow,crop,z.enum(['guide','step','navigate']).optional().parse(mode));
      else if(!allow)revoke();
      return;
    }
    requireThat(op==='reference','无效的窗口请求。');
    try{
      const image=await control.reference();
      const value=image?await service.pasteAttachments(id,[{name:'应用窗口.png',bytes:Buffer.from(image.split(',')[1],'base64')}]):[];
      return {ok:true,value};
    } catch(error){
      return {ok:false,error:{code:'WINDOW',message:error instanceof AppError?error.message:'未能引用窗口画面，请重新选择。'}};
    }
  });
  powerMonitor.on('suspend',revoke);
  powerMonitor.on('lock-screen',revoke);
  powerMonitor.on('user-did-resign-active',revoke);
  screen.on('display-added',revoke);
  screen.on('display-removed',revoke);
  screen.on('display-metrics-changed',revoke);
  return revoke;
}
