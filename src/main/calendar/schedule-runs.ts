import {randomUUID} from 'node:crypto';
import type {Schedule,ScheduleRun} from '../../shared/types';
import type {Store} from '../storage/store';

type TerminalStatus=Exclude<ScheduleRun['status'],'running'>;

export function newRun(schedule:Schedule,trigger:{triggerId:string}|{scheduledFor:string},startedAt:string):ScheduleRun {
 return {
  id:randomUUID(),scheduleId:schedule.id,model:schedule.model,conversationId:null,
  ...(schedule.assistant?{assistantEpoch:schedule.assistantEpoch,assistantKey:schedule.id+('triggerId' in trigger?':manual:'+trigger.triggerId:':slot:'+trigger.scheduledFor)}:{}),
  ...('triggerId' in trigger
   ?{triggerType:'manual' as const,triggerId:trigger.triggerId,scheduledFor:null}
   :{triggerType:'auto' as const,triggerId:null,scheduledFor:trigger.scheduledFor}),
  startedAt,endedAt:null,status:'running',error:null
 };
}

// A terminal event must be committed with its chat result. An interruption
// during shutdown can then never reclassify a completed run on next launch.
export function finishRun(store:Store,run:ScheduleRun,status:TerminalStatus,error:string|null,at:string){
 if(run.status!=='running')return;
 store.put('runs',{...run,status,endedAt:at,error} satisfies ScheduleRun);
 if(run.triggerType!=='auto')return;
 const schedule=store.get<Schedule>('schedules',run.scheduleId);
 if(!schedule||schedule.spec.kind!=='once'||schedule.nextRunAt||schedule.status!=='active')return;
 store.put('schedules',{
  ...schedule,version:schedule.version+1,updatedAt:at,enabled:false,
  status:status==='success'?'completed':status==='missed'?'missed':'paused',
  pauseReason:status==='success'?null:error,nextSlot:null,nextRunAt:null
 } satisfies Schedule);
}

export function finishScheduledChat(store:Store,request:{
 scopeType:string;scopeId:string;conversationId:string;status:string;error?:string;
},at:string){
 if(request.scopeType!=='schedule')return;
 const run=store.runningSchedule(request.scopeId);
 if(!run||run.conversationId!==request.conversationId)return;
 const status=request.status==='complete'?'success':request.status==='cancelled'?'cancelled':'failed';
 finishRun(store,run,status,request.error??null,at);
}
