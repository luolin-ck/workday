import {DateTime} from 'luxon';
import type {Meeting, Schedule, ScheduleRun, ScheduleSpec, Task} from './types';
type CompletionRecord=Pick<Task,'completed'|'date'> & {completedDate?:string|null};
export function localCalendarDate(instant:string):string|null {
 return DateTime.fromISO(instant).toISODate();
}

// Use the computer's current civil date, never the selected calendar cell.
export function holidayGreetingFor(today: string): 'eve' | 'day' | 'newYear' | null {
  switch (today.slice(5)) {
    case '01-01': return 'newYear';
    case '12-24': return 'eve';
    case '12-25': return 'day';
    default: return null;
  }
}

// Input is already a local calendar date. Walk date labels without DST offsets.
export function activityCalendarDays(today: string): string[] {
 const end = DateTime.fromISO(today, {zone: 'utc'});
 const first = end.startOf('week').minus({weeks: 52});
 return Array.from({length: 52 * 7 + end.weekday}, (_, i) => first.plus({days: i}).toISODate()!);
}
// Like the activity grid, weeks are civil dates, independent of elapsed hours.
export function calendarWeek(date: string): string[] {
 const selected = DateTime.fromISO(date, {zone: 'utc'});
 const sunday = selected.minus({days: selected.weekday % 7});
 return Array.from({length: 7}, (_, i) => sunday.plus({days:i}).toISODate()!);
}
export function shiftWeek(date: string, offset: number): string {
 return DateTime.fromISO(date, {zone:'utc'}).plus({weeks:offset}).toISODate()!;
}
export function taskCalendarDate(task:CompletionRecord):string {
 return task.completed?task.completedDate??task.date:task.date;
}
export function dayTasks(tasks:Task[],date:string):Task[] {
 const position=(task:Task)=>task.dayOrder?.date===date?task.dayOrder.position:Number.MAX_SAFE_INTEGER;
 return tasks.filter(task=>!task.deletedAt&&taskCalendarDate(task)===date).sort((a,b)=>Number(a.completed)-Number(b.completed)||position(a)-position(b));
}
export function taskCompletionDate(completed:boolean,previous?:CompletionRecord,selected?:string|null):string|null {
 if(!completed)return null;
 return selected??(previous?.completed?taskCalendarDate(previous):DateTime.local().toISODate()!);
}
export function priorityReminderTasks(tasks:Task[],day:string):Task[] {
 return tasks.filter(task=>task.priority==='P0'&&task.date===day&&!task.completed&&!task.deletedAt);
}
export interface Slot {at:string;key:string;gap:boolean}
export function slotFor(spec:ScheduleSpec,day:string):Slot {
 const [hour,minute]=spec.time.split(':').map(Number);const [year,month,date]=day.split('-').map(Number);
 const d=DateTime.fromObject({year,month,day:date,hour,minute},{zone:spec.timezone});
 const gap=d.toISODate()!==day||d.hour!==hour||d.minute!==minute;
 const possible=d.getPossibleOffsets();const early=possible.reduce((a,b)=>a.toMillis()<b.toMillis()?a:b,d);
 return {at:early.toUTC().toISO()!,key:`${day}T${spec.time}[${spec.timezone}]`,gap};
}
export function nextSlot(spec:ScheduleSpec,after:string):Slot|null {
 if(spec.kind==='once'){const s=slotFor(spec,spec.date);return DateTime.fromISO(s.at).toMillis()>DateTime.fromISO(after).toMillis()?s:null;}
 let day=DateTime.fromISO(after,{zone:spec.timezone}).startOf('day');
 if(spec.kind==='biweekly'){
  const start=DateTime.fromISO(spec.startDate,{zone:spec.timezone}).startOf('day');
  const cycles=Math.max(0,Math.floor(day.diff(start,'days').days/14));
  day=start.plus({days:cycles*14});
  const slot=slotFor(spec,day.toISODate()!);
  return DateTime.fromISO(slot.at).toMillis()>DateTime.fromISO(after).toMillis()?slot:slotFor(spec,day.plus({days:14}).toISODate()!);
 }
 for(let n=0;n<370;n++,day=day.plus({days:1})){if(spec.kind==='weekly'&&day.weekday!==spec.weekday)continue;const s=slotFor(spec,day.toISODate()!);if(DateTime.fromISO(s.at).toMillis()>DateTime.fromISO(after).toMillis())return s;}
 return null;
}

// Compute the entire catch-up window before the write. The caller checks the
// captured schedule version again inside the transaction that records the slots.
export function dueScheduleSlots(schedule:Schedule,instant:string,recovery:boolean) {
 const result:{at:string;missed:string|null}[]=[];
 const end=Date.parse(instant);
 let at=schedule.nextRunAt,key=schedule.nextSlot;
 while(at&&key&&Date.parse(at)<=end&&result.length<3660){
  const slot=slotFor(schedule.spec,key.slice(0,10));
  const missed=slot.gap?'夏令时造成该当地时间不存在':
   recovery||end-Date.parse(at)>60000?'应用退出或休眠期间已错过':null;
  result.push({at,missed});
  const next=nextSlot(schedule.spec,at);
  at=next?.at??null;key=next?.key??null;
 }
 // Only the newest real instant can catch up. A skipped DST time never becomes a real slot.
 const latest=result.at(-1);
 if(schedule.assistant&&latest&&latest.missed==='应用退出或休眠期间已错过'&&end-Date.parse(latest.at)<=2*60*60*1000){
  latest.missed=null;
 }
 return {slots:result,nextRunAt:at,nextSlot:key,overflow:!!at&&Date.parse(at)<=end};
}

export interface CalendarSchedule {scheduleId:string;name:string;at:string;timezone:string;status:ScheduleRun['status']|'scheduled';gap:boolean}
export function calendarSchedules(schedules:Schedule[],runs:ScheduleRun[],firstDay:string,lastDay:string,now:string,timezone:string):Map<string,CalendarSchedule[]> {
 const result=new Map<string,CalendarSchedule[]>(),seen=new Set<string>();
 const start=DateTime.fromISO(firstDay,{zone:timezone}).startOf('day').toMillis();
 const end=DateTime.fromISO(lastDay,{zone:timezone}).plus({days:1}).startOf('day').toMillis();
 const current=DateTime.fromISO(now).toMillis();
 if(![start,end,current].every(Number.isFinite)||end<=start)return result;
 const byId=new Map(schedules.map(schedule=>[schedule.id,schedule]));
 function add(schedule:Schedule,at:string,status:CalendarSchedule['status'],gap=false){
  const instant=DateTime.fromISO(at),millis=instant.toMillis(),key=`${schedule.id}/${millis}`;
  if(!instant.isValid||millis<start||millis>=end||seen.has(key))return;
  seen.add(key);
  const day=instant.setZone(timezone).toISODate()!;
  const entries=result.get(day)??[];
  entries.push({scheduleId:schedule.id,name:schedule.name,at:instant.toUTC().toISO()!,timezone:schedule.spec.timezone,status,gap});result.set(day,entries);
 }
 for(const run of runs){
  const schedule=byId.get(run.scheduleId),at=run.scheduledFor?DateTime.fromISO(run.scheduledFor).toMillis():NaN;
  if(schedule&&run.triggerType==='auto'&&at<=current&&at>=DateTime.fromISO(schedule.createdAt).toMillis())add(schedule,run.scheduledFor!,run.status,run.error?.includes('夏令时')??false);
 }
 for(const schedule of schedules){
  if(!schedule.enabled||schedule.status!=='active'||!schedule.nextRunAt)continue;
  const lower=Math.max(start,current,DateTime.fromISO(schedule.nextRunAt).toMillis(),DateTime.fromISO(schedule.createdAt).toMillis());
  if(!Number.isFinite(lower)||lower>=end)continue;
  // nextSlot is strictly after; subtract 1 ms so an execution exactly at the range boundary is included.
  let slot=nextSlot(schedule.spec,DateTime.fromMillis(lower-1).toISO()!);
  while(slot&&DateTime.fromISO(slot.at).toMillis()<end){
   if(!slot.gap)add(schedule,slot.at,'scheduled');
   slot=nextSlot(schedule.spec,slot.at);
  }
 }
 for(const entries of result.values())entries.sort((a,b)=>a.at.localeCompare(b.at)||a.name.localeCompare(b.name));
 return result;
}

export function meetingDefaults(date:string, now:DateTime=DateTime.local()) {
 const immediate=now.toISODate()===date;
 return {immediate,date,time:immediate?now.toFormat('HH:mm'):'09:00'};
}

// Reject skipped wall times instead of silently moving the appointment by an hour.
export function meetingStart(date:string,time:string,zone:string,previous?:string) {
 const value=DateTime.fromISO(date+'T'+time,{zone});
 if(!value.isValid||value.toISODate()!==date||value.toFormat('HH:mm')!==time)return null;
 const prior=previous?DateTime.fromISO(previous).toMillis():NaN;
 return (value.getPossibleOffsets().find(option=>option.toMillis()===prior)??value).toISO();
}
export function meetingEnd(start:string,minutes:number,zone:string) {
 return DateTime.fromISO(start,{zone}).plus({minutes}).toISO();
}

export function meetingRange(month:string,timezone:string) {
 const first=DateTime.fromISO(month,{zone:timezone}).startOf('month');
 const start=first.minus({days:first.weekday%7});
 return {startDate:start.toISODate()!,endDate:start.plus({days:42}).toISODate()!,timezone};
}

export function calendarMeetings(meetings:Meeting[],startDate:string,endDate:string,timezone:string):Map<string,Meeting[]> {
 const result=new Map<string,Meeting[]>();
 const unique=[...new Map(meetings.map(meeting=>[`${meeting.id}/${meeting.start}`,meeting])).values()];
 for(let day=DateTime.fromISO(startDate,{zone:timezone}),count=0;day.isValid&&day.toISODate()!<endDate&&count<42;day=day.plus({days:1}),count++){
  const key=day.toISODate()!,next=day.plus({days:1});
  const entries=unique.filter(meeting=>meeting.allDay
   ? meeting.startDate!==null&&meeting.endDate!==null&&meeting.startDate<=key&&meeting.endDate>key
   : DateTime.fromISO(meeting.start).toMillis()<next.toMillis()&&DateTime.fromISO(meeting.end).toMillis()>day.toMillis());
  entries.sort((a,b)=>Number(b.allDay)-Number(a.allDay)||DateTime.fromISO(a.start).toMillis()-DateTime.fromISO(b.start).toMillis()||a.title.localeCompare(b.title));
  if(entries.length)result.set(key,entries);
 }
 return result;
}
