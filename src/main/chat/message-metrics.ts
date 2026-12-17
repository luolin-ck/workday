import {estimateCost} from '../cowork/resource-feedback';
import {z} from 'zod';
import type {MessageMetrics,ModelResources,ResourceRound,SourceUsage,SourceUsageDay,TokenActivity,TokenUsage} from '../../shared/types';
import {localCalendarDate} from '../../shared/dates';

export const tokenFields=['inputTokens','outputTokens','totalTokens','cachedInputTokens','cacheWriteTokens'] as const;
const counter=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const tokenShape={inputTokens:counter.optional(),outputTokens:counter.optional(),totalTokens:counter.optional(),cachedInputTokens:counter.optional(),cacheWriteTokens:counter.optional()};
export const messageMetricsSchema=z.object({
 resourceRounds:z.array(z.object({sourceId:z.string().uuid(),sourceVersion:counter,modelId:z.string().min(1).max(200),estimatedInputTokens:counter.optional(),contextWindow:counter.optional(),previousInputTokens:counter.optional(),modelCalls:counter,toolCalls:counter,remainingMs:counter.optional(),discoveryCalls:counter,schemaCount:counter,reportedUsage:z.object(tokenShape).strict().optional(),estimatedUSD:z.number().finite().nonnegative().optional(),costCoverage:z.enum(['unknown','partial','reported']),priceDate:z.string().datetime({offset:true}).optional()}).strict()).optional(),
 activity:z.array(z.object({sourceId:z.string().uuid(),at:z.string().datetime({offset:true}),input:counter,output:counter,total:counter}).strict()).optional(),
 startedAt:z.string().datetime({offset:true}),completedAt:z.string().datetime({offset:true}).optional(),durationMs:counter.optional(),interrupted:z.boolean().optional(),
 rounds:counter,completedRounds:counter,usage:z.object(tokenShape).strict().optional(),reportedRounds:z.object(tokenShape).strict().optional(),
}).strict().superRefine((m,ctx)=>{
 const invalid=()=>ctx.addIssue({code:z.ZodIssueCode.custom,message:'Invalid message metric coverage'});
 if(m.completedRounds>m.rounds||m.interrupted&&(m.completedAt!==undefined||m.durationMs!==undefined)||m.durationMs!==undefined&&m.completedAt===undefined)invalid();
 for(const key of tokenFields){const value=m.usage?.[key],count=m.reportedRounds?.[key];if(value===undefined?count!==undefined:count===undefined||count<1||count>m.rounds)invalid();}
});

function activityEntry(sourceId:string,at:string,usage:TokenUsage):TokenActivity|undefined{
 const {inputTokens,outputTokens,totalTokens}=usage;
 if(inputTokens===undefined&&outputTokens===undefined&&totalTokens===undefined)return;
 const input=inputTokens??0,output=outputTokens??0;
 // Cache hits are included in input. Older messages can have total coverage
 // for fewer rounds than input/output, so retain the largest known subtotal.
 const total=Math.max(totalTokens??0,input+output);
 if(!Number.isSafeInteger(total))return;
 return {sourceId,at,input,output,total};
}

export function messageActivity(sourceId:string|undefined,metrics:MessageMetrics|undefined):TokenActivity[]{
 if(metrics?.activity)return metrics.activity;
 if(!sourceId||!metrics?.usage)return [];
 const entry=activityEntry(sourceId,metrics.completedAt??metrics.startedAt,metrics.usage);
 return entry?[entry]:[];
}

export function summarizeUsage(sourceIds:string[],messages:Iterable<{sourceId?:string;metrics:MessageMetrics}>):SourceUsage[]{
 const sources=new Map(sourceIds.map(id=>[id,new Map<string,SourceUsageDay>()]));
 for(const message of messages){
  for(const entry of messageActivity(message.sourceId,message.metrics)){
   const days=sources.get(entry.sourceId);
   if(!days)continue;
   const date=localCalendarDate(entry.at);
   if(!date)continue;
   const day=days.get(date)??{date,input:0,output:0,total:0};
   day.input+=entry.input;day.output+=entry.output;day.total+=entry.total;
   days.set(date,day);
  }
 }
 return Array.from(sources,([sourceId,days])=>({sourceId,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date))}));
}

/** One meter is created per assistant attempt. Its monotonic origin never crosses a process boundary. */
export class MessageMeter {
 // Resuming work reuses the assistant message. Keep earlier activity across
 // resumes while the existing reply duration and coverage describe this attempt.
 private readonly resourceHistory:ResourceRound[];
 constructor(private readonly priorActivity:TokenActivity[]=[],priorResources:ResourceRound[]=[]){this.resourceHistory=[...priorResources];}
 get resourceRounds():readonly ResourceRound[]{return this.resourceHistory;}
 trackResource(round:ResourceRound){this.resourceHistory.push(round);}
 settleResource(round:ResourceRound,usage:TokenUsage|undefined,rates:ModelResources['rates']){
  if(usage)round.reportedUsage={...usage};
  Object.assign(round,estimateCost(usage,rates));
 }
 private readonly startedAt=new Date().toISOString();
 private readonly origin=performance.now();
 private completedAt?:string;
 private durationMs?:number;
 private readonly rounds:{usage?:TokenUsage;complete:boolean;activity?:TokenActivity}[]=[];
 // Parallel model completions can arrive in either order.
 beginRound(){return this.rounds.push({complete:false})-1;}
 observe(usage:TokenUsage,index=-1){const round=this.rounds.at(index);if(round)round.usage={...usage};}
 completeRound(sourceId?:string,index=-1){
  const round=this.rounds.at(index);
  if(!round||round.complete)return;
  round.complete=true;
  if(sourceId&&round.usage)round.activity=activityEntry(sourceId,new Date().toISOString(),round.usage);
 }
 finish(){if(this.completedAt)return;const elapsed=performance.now()-this.origin;this.completedAt=new Date().toISOString();if(Number.isFinite(elapsed)&&elapsed>=0&&elapsed<=Number.MAX_SAFE_INTEGER)this.durationMs=Math.round(elapsed);}
 snapshot():MessageMetrics{
  const usage:TokenUsage={},reportedRounds:Partial<Record<keyof TokenUsage,number>>={};
  for(const key of tokenFields){let sum=0,count=0;for(const round of this.rounds){const value=round.usage?.[key];if(value!==undefined){sum+=value;count++;}}if(count&&Number.isSafeInteger(sum)){usage[key]=sum;reportedRounds[key]=count;}}
  const activity=this.priorActivity.concat(this.rounds.flatMap(r=>r.activity?[r.activity]:[]));
  return{...(this.resourceHistory.length?{resourceRounds:structuredClone(this.resourceHistory)}:{}),startedAt:this.startedAt,...(this.completedAt?{completedAt:this.completedAt}:{}),...(this.durationMs===undefined?{}:{durationMs:this.durationMs}),rounds:this.rounds.length,completedRounds:this.rounds.filter(r=>r.complete).length,...(Object.keys(usage).length?{usage,reportedRounds}:{}),...(activity.length?{activity}:{})};
 }
}

export function interruptedMetrics(metrics:MessageMetrics|undefined):MessageMetrics|undefined{
 if(!metrics)return;
 const {completedAt:_end,durationMs:_elapsed,...known}=metrics;
 return{...known,interrupted:true};
}
