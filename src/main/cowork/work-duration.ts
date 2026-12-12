import {AppError} from '../validation';
import type {AgentCheckpoint} from './runtime-contracts';
import type {WorkRecord} from './work-coordinator';

export class WorkTimeLimit extends AppError {
 constructor(){super('BUDGET_EXHAUSTED','工作已达到总时限');}
}

export function timeLimitReached(work:WorkRecord){
 return work.status==='budget_exhausted' && (work.runtime?.failureCode==='WORK_TIME_LIMIT' ||
  work.runtime?.failureCode==='BUDGET_EXHAUSTED'&&['工作已达到总时限','工作时长预算已用完'].includes(work.stopReason??''));
}

export const checkpointProgress=(checkpoint:AgentCheckpoint|undefined)=>checkpoint?
 checkpoint.receipts.filter(receipt=>receipt.status==='complete').length+Number(checkpoint.completed):0;

export const savedProgress=(work:WorkRecord)=>work.artifacts.length+Object.values(work.runtime.agents).reduce((total,cp)=>total+checkpointProgress(cp),0);
