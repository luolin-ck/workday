import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {WorkQuestion} from '../../shared/cowork';
import {AppError,parse,requireThat} from '../validation';
import type {AgentCheckpoint,RuntimeTool,ToolReceipt} from './runtime-contracts';

export const askTool:RuntimeTool={name:'workday_ask_user',effect:'external',requiresUserInput:true,
 description:'Pause and ask one necessary clarification. Offer up to five distinct choices or accept a free-text answer. Resume from the answer. Never ask for passwords, login codes or secrets.',
 parameters:{type:'object',properties:{question:{type:'string',minLength:1,maxLength:500},options:{type:'array',maxItems:5,items:{type:'string',minLength:1,maxLength:100}},allowText:{type:'boolean'}},required:['question'],additionalProperties:false}};
export const retryLink='已登录，重新读取';
export class WorkInputRequired extends AppError {
 constructor(readonly question:WorkQuestion,readonly tabId?:string){super('WORK_INPUT_REQUIRED',question.prompt);}
}
export function askUser(args:Record<string,unknown>):never{
 const q=parse(z.object({question:z.string().trim().min(1).max(500),options:z.array(z.string().trim().min(1).max(100)).max(5).optional(),allowText:z.boolean().optional()}).strict(),args);
 const options=q.options??[],allowText=q.allowText??true;
 requireThat(new Set(options).size===options.length&&(allowText||options.length>0),'问题需要不同的选项或允许填写答案');
 throw new WorkInputRequired({id:randomUUID(),kind:'question',prompt:q.question,options,allowText});
}
export function loginRequired(tabId:string){
 return new WorkInputRequired({id:randomUUID(),kind:'browser_login',prompt:'请在右侧原网页完成登录，然后点「已登录，重新读取」继续。',options:[retryLink,'跳过此页'],allowText:false},tabId);
}
export function waitingReceipt(cp:AgentCheckpoint,r:ToolReceipt){
 return r.status==='waiting_user'&&cp.awaiting?.callId===r.callId&&cp.pendingCalls?.length===1&&cp.pendingCalls[0].id===r.callId&&
  ((cp.awaiting.question.kind==='question'&&r.name===askTool.name)||(cp.awaiting.question.kind==='browser_login'&&r.name==='workday_read_link'&&!!cp.awaiting.tabId));
}
