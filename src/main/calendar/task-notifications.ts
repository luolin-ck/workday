import type {Task} from '../../shared/types';
import {z} from 'zod';
import {systemFeedbackMessages} from '../../shared/feedback';
export interface NotificationLike {
  once(event:'show'|'failed'|'click'|'close',listener:()=>void):unknown;
  show():void;
  close():void;
}
export interface NotificationConstructor {
  new(options:{title:string;body:string}):NotificationLike;
  isSupported():boolean;
}
export class DesktopTaskNotifications {
  private active=new Map<NotificationLike,()=>void>();
  private disposed=false;
  constructor(private Native:NotificationConstructor,private activate:()=>void){}
  async show(tasks:Task[]):Promise<boolean>{
    if(!tasks.length)return false;
    const body=tasks.slice(0,3).map(task=>task.title.length>80?task.title.slice(0,79)+'…':task.title).join('\n')+(tasks.length>3?`\n共 ${tasks.length} 项 P0 待办`:'');
    return this.send('WorkDay · P0 重要事项',body);
  }
  showMessage(body:string){return this.send('WorkDay',body);}
  private async send(title:string,body:string):Promise<boolean>{
    try{if(this.disposed||!this.Native.isSupported())return false;}catch{return false;}
    return new Promise(resolve=>{
      let notification:NotificationLike;
      try{notification=new this.Native({title,body});}catch{resolve(false);return;}
      let settled=false;
      const finish=(shown:boolean)=>{if(settled)return;settled=true;clearTimeout(timer);resolve(shown);};
      const dismiss=()=>{finish(false);this.active.delete(notification);try{notification.close();}catch{}};
      const timer=setTimeout(dismiss,10_000);
      this.active.set(notification,dismiss);
      try{
        notification.once('show',()=>finish(true));
        notification.once('failed',dismiss);
        notification.once('close',()=>{finish(false);this.active.delete(notification);});
        notification.once('click',()=>{finish(true);try{this.activate();}catch{}});
        notification.show();
      }catch{dismiss();}
    });
  }
  dispose(){this.disposed=true;for(const dismiss of [...this.active.values()])dismiss();}
}
const feedbackInput=z.object({message:z.enum(systemFeedbackMessages)}).strict();
export async function deliverFeedback(contents:{mainFrame:unknown}|null|undefined,event:{sender?:unknown;senderFrame?:{url?:string}|null}|null,allowedUrl:string,input:unknown,notifications:Pick<DesktopTaskNotifications,'showMessage'>|undefined):Promise<boolean>{
  if(!contents||!event||event.sender!==contents||event.senderFrame!==contents.mainFrame||event.senderFrame?.url!==allowedUrl)return false;
  const parsed=feedbackInput.safeParse(input);if(!parsed.success||!notifications)return false;
  try{return await notifications.showMessage(parsed.data.message);}catch{return false;}
}
