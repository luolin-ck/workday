import {EventEmitter} from 'node:events';
import {afterEach,expect,it,vi} from 'vitest';
import {DesktopTaskNotifications,deliverFeedback} from '../../src/main/calendar/task-notifications';
class Native extends EventEmitter{
 static instances:Native[]=[];static mode='normal';
 static isSupported(){if(this.mode==='support-throws')throw new Error('unsupported');return this.mode!=='unsupported';}
 constructor(public options:{title:string;body:string}){super();if(Native.mode==='constructor-throws')throw new Error('constructor');Native.instances.push(this);}
 show(){if(Native.mode==='show-throws')throw new Error('show');}
 close=vi.fn();
}
afterEach(()=>{Native.instances=[];Native.mode='normal';vi.useRealTimers();});
it.each(['unsupported','support-throws','constructor-throws','show-throws'])('handles %s without rejection',async mode=>{
 Native.mode=mode;const notifications=new DesktopTaskNotifications(Native,()=>{});
 await expect(notifications.showMessage('备份已保存。')).resolves.toBe(false);notifications.dispose();
});
it('uses the fixed title, settles OS events, and focuses only the app',async()=>{
 const activate=vi.fn(),notifications=new DesktopTaskNotifications(Native,activate),shown=notifications.showMessage('备份已保存。');
 const n=Native.instances[0];expect(n.options).toEqual({title:'WorkDay',body:'备份已保存。'});n.emit('show');await expect(shown).resolves.toBe(true);n.emit('click');expect(activate).toHaveBeenCalledOnce();n.emit('close');notifications.dispose();
});
it.each(['failed','close','timeout','dispose'])('settles %s and does not leak unhandled failures',async event=>{
 vi.useFakeTimers();const notifications=new DesktopTaskNotifications(Native,()=>{}),pending=notifications.showMessage('备份已保存。');
 if(event==='timeout')await vi.advanceTimersByTimeAsync(10_000);else if(event==='dispose')notifications.dispose();else Native.instances[0].emit(event);
 await expect(pending).resolves.toBe(false);notifications.dispose();
});
it('rejects other senders, subframes, URLs, extra fields, arbitrary and overlong text before displaying',async()=>{
 const frame={url:'file:///app/index.html'},contents={mainFrame:frame},event={sender:contents,senderFrame:frame},showMessage=vi.fn().mockResolvedValue(true),notifications={showMessage};
 for(const e of [{...event,sender:{}},{...event,senderFrame:{url:frame.url}},{...event,senderFrame:{...frame,url:frame.url+'#fake'}}])expect(await deliverFeedback(contents,e,frame.url,{message:'备份已保存。'},notifications)).toBe(false);
 for(const payload of [{message:'备份已保存。',path:'/private/test'},{message:'sk-synthetic-secret'},{message:'x'.repeat(10000)},{message:42},null])expect(await deliverFeedback(contents,event,frame.url,payload,notifications)).toBe(false);
 expect(showMessage).not.toHaveBeenCalled();expect(await deliverFeedback(contents,event,frame.url,{message:'备份已保存。'},notifications)).toBe(true);expect(showMessage).toHaveBeenCalledOnce();
 showMessage.mockRejectedValueOnce(new Error('native'));expect(await deliverFeedback(contents,event,frame.url,{message:'备份已保存。'},notifications)).toBe(false);
});
