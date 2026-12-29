import type {HolidayMark,Meeting,MeetingsResult,Result,Task,TaskPriority,WeatherLocation,WeatherResult} from './types';
export type MenubarTask=Pick<Task,'id'|'version'|'title'|'priority'|'completed'>;
export type MenubarTaskUpdate={id:string;expectedVersion:number;date:string}&({completed:boolean;priority?:never}|{priority:TaskPriority;completed?:never});
export interface MenubarTaskResult {date:string;tasks:MenubarTask[]}
export interface MenubarLocal extends MenubarTaskResult {timezone:string;now:string;markerDates:string[]}
export interface MenubarSnapshot {
 date:string;
 timezone:string;
 now:string;
 markerDates?:string[];
 meetingDates?:string[];
 tasks:MenubarTask[];
 meetings:{status:MeetingsResult['status']|'pending';message:string|null;items:Array<Pick<Meeting,'id'|'title'|'start'|'end'|'allDay'>>};
}
export interface MenubarBridge {
 meetings?:Pick<import('./meeting-records').MeetingBridge,'command'|'subscribe'>;
 getToday():Promise<Result<MenubarSnapshot>>;
 getDay(date:string):Promise<Result<MenubarSnapshot>>;
 getTasks(date:string):Promise<Result<MenubarLocal>>;
 getHolidays(year:number):Promise<Result<HolidayMark[]>>;
 getWeather(date:string,location:WeatherLocation|null):Promise<Result<WeatherResult>>;
 openToday():Promise<Result<true>>;
 openMeetingEditor(date:string):Promise<Result<true>>;
 hide():Promise<Result<true>>;
 setHeight(height:number):Promise<Result<true>>;
 addTask(title:string,date?:string):Promise<Result<MenubarLocal>>;
 updateTask(request:MenubarTaskUpdate):Promise<Result<MenubarLocal>>;
 subscribe(listener:(tasksOnly?:boolean)=>void):()=>void;
}
declare global {interface Window {workdayMenubar?:MenubarBridge}}
