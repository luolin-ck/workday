import {DateTime} from 'luxon';
import {z} from 'zod';
import type {LocalMeeting,Meeting,MeetingsResult} from '../../shared/types';
import {edit,id} from '../validation';

const instant=z.string().max(40).datetime({offset:true})
 .refine(value=>DateTime.fromISO(value,{setZone:true}).isValid && Number.isFinite(Date.parse(value)));
const fields=z.object({
 title:z.string().trim().min(1).max(200),start:instant,end:instant,
 attendees:z.string().trim().max(500).default(''),location:z.string().trim().max(300).default(''),
 notes:z.string().trim().max(2000).default('')
}).strict();
function validDuration(input:{start:string;end:string}) {
 const ms=Date.parse(input.end)-Date.parse(input.start);
 return ms>0 && ms<=7*86400000;
}
const durationMessage='会议结束时间须晚于开始时间，时长最多 7 天';
export const localMeetingInput=fields.refine(validDuration,durationMessage);
export const saveMeetingInput=fields.extend(edit).refine(validDuration,durationMessage);
export const storedMeeting=fields.extend({
 id,version:z.number().int().positive(),createdAt:instant,updatedAt:instant,
 chatCreation:z.object({messageId:id,key:z.string().regex(/^[0-9a-f]{64}$/)}).strict().optional()
}).refine(validDuration,durationMessage);

export function calendarEntry({id,title,start,end}:LocalMeeting):Meeting {
 return {id:'local:'+id,title,start,end,allDay:false,startDate:null,endDate:null};
}

export function withLocalMeetings(result:MeetingsResult,rows:LocalMeeting[]):MeetingsResult {
 if(!rows.length)return result;
 const zone=result.timezone;
 const start=DateTime.fromISO(result.startDate,{zone}).toMillis();
 const end=DateTime.fromISO(result.endDate,{zone}).toMillis();
 const meetings=result.status==='ready'?[...result.meetings]:[];
 const localMeetings:Record<string,LocalMeeting>={};
 for(const row of rows){
  if(Date.parse(row.start)>=end||Date.parse(row.end)<=start)continue;
  const entry=calendarEntry(row);
  localMeetings[entry.id]=row;
  meetings.push(entry);
 }
 meetings.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)||a.title.localeCompare(b.title));
 return {...result,meetings,localMeetings};
}
