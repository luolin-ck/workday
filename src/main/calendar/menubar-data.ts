import {DateTime} from 'luxon';
import {calendarMeetings,meetingRange,taskCalendarDate} from '../../shared/dates';
import type {MeetingsQuery,MeetingsResult,Task} from '../../shared/types';
import type {MenubarLocal,MenubarSnapshot,MenubarTaskResult} from '../../shared/menubar';
type Rect={x:number;y:number;width:number;height:number};
export function todayTasks(tasks:Task[],date:string):MenubarTaskResult {
 return {date,tasks:tasks.filter(task=>!task.deletedAt&&taskCalendarDate(task)===date).sort((a,b)=>Number(a.completed)-Number(b.completed)||a.priority.localeCompare(b.priority)).map(({id,version,title,priority,completed})=>({id,version,title,priority,completed}))};
}
export function menubarCalendar(tasks:()=>Task[],query:(input:MeetingsQuery)=>Promise<MeetingsResult>){
 async function readMonth(range:ReturnType<typeof meetingRange>){
  const {status,message,meetings}=await query({...range,requestAccess:false});
  return {status,message,byDate:calendarMeetings(status==='ready'?meetings:[],range.startDate,range.endDate,range.timezone)};
 }
 let cached:{key:string;expires:number;result:ReturnType<typeof readMonth>}|undefined;
 function month(range:ReturnType<typeof meetingRange>){
  const key=range.startDate+'/'+range.timezone;
  if(cached?.key===key&&cached.expires>Date.now())return cached.result;
  const result=readMonth(range);
  cached={key,expires:Date.now()+60_000,result};
  const clear=()=>{if(cached?.result===result)cached=undefined;};
  void result.then(value=>{if(value.status!=='ready')clear();},clear);
  return result;
 }
 function local(date:string,now:DateTime=DateTime.local()):MenubarLocal{
  const timezone=now.zoneName!,range=meetingRange(date,timezone);
  const allTasks=tasks(),marked=new Set<string>();
  for(const task of allTasks){
   const day=taskCalendarDate(task);
   if(!task.deletedAt&&day>=range.startDate&&day<range.endDate)marked.add(day);
  }
  return {...todayTasks(allTasks,date),timezone,now:now.toISO()!,markerDates:[...marked].sort()};
 }
 return {
  local,
  invalidate(){cached=undefined;},
  async snapshot(now:DateTime=DateTime.local(),date=now.toISODate()!):Promise<MenubarSnapshot>{
   const timezone=now.zoneName!,range=meetingRange(date,timezone);
   const {status,message,byDate}=await month(range);
   const own=local(date,now),meetingDates=[...byDate.keys()];
   return {...own,meetingDates,markerDates:[...new Set([...own.markerDates,...meetingDates])].sort(),
    meetings:{status,message,items:(byDate.get(date)??[]).map(({id,title,start,end,allDay})=>({id,title,start,end,allDay}))}
   };
  }
 };
}
export const menubarWidth=620;
export function popoverBounds(tray:Rect,area:Rect,contentHeight=400):Rect{
 const gap=6,width=Math.min(menubarWidth,area.width),height=Math.max(1,Math.min(Math.ceil(contentHeight),area.height-gap*2));
 return {x:Math.round(Math.max(area.x,Math.min(tray.x+tray.width/2-width/2,area.x+area.width-width))),y:Math.round(Math.max(area.y,Math.min(tray.y+tray.height+gap,area.y+area.height-height))),width,height};
}
export function trustedMenubarSender(contents:{mainFrame:{url:string}}|null,event:{sender:unknown;senderFrame:unknown},url:string):boolean{
 return !!contents&&event.sender===contents&&event.senderFrame===contents.mainFrame&&contents.mainFrame.url===url;
}
