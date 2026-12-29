import type {LocalMeeting,Schedule,ToolCall} from '../../shared/types';
import type {Store} from '../storage/store';
import {canonical} from './model-validation';

const meeting='workday_meeting_create',schedule='workday_schedule_create';
const saved=/(?:已经?|成功)(?:帮你|为你|在本地|在 WorkDay 中)?(?:创建|新增|添加|安排|保存|设置|预[约定]|建好|加入)|(?:创建|新增|添加|安排|保存|设置)(?:好了|成功|完成)|\b(?:I(?:['’]ve| have)? (?:added|created|scheduled|saved)|(?:was|has been) (?:added|created|scheduled|saved))\b/i;
const nonClaim=/如果|假如|若|尚未|未能|没有|并未|无法|不能|示例|(?:^|\s)(?:if|unless|not|couldn't|example)\b/i;
const calendar=/会议(?!纪要|记录|文案|提醒|按钮|模板|笔记|总结)|开会|建会|例会|周会|晨会|\bmeeting\b(?!\s+(?:notes|minutes|reminder))/i;
const timer=/定时任务|定时执行|定时计划|定时提醒|scheduled task|recurring task/i;
const bareSuccess=/^已经?(?:为你|帮你)?(?:创建|新增|添加|安排|设置|预[约定])(?:成功|完成|好了|好)?[。！.!]?$/;

// Only the host can confirm a local write. Prose may trigger a check but never
// authorizes a tool, supplies a receipt, or causes a write to be retried.
function confirmed(store:Store,userId:string,call:ToolCall){
 if(call.status!=='success'||call.kind!=='workday'||!call.result)return false;
 try{
  const result=JSON.parse(call.result),args=JSON.parse(call.arguments);
  if(typeof result.id!=='string')return false;
  if(call.name===meeting){
   const item=store.get<LocalMeeting>('localMeetings',result.id);
   return item?.chatCreation?.messageId===userId&&item.title===result.title&&item.title===args.title.trim()&&
    item.start===result.start&&item.end===result.end&&Date.parse(item.start)===Date.parse(args.start)&&Date.parse(item.end)===Date.parse(args.end);
  }
  const item=store.get<Schedule>('schedules',result.id);
  return item?.chatCreation?.messageId===userId&&item.prompt===args.prompt.trim()&&item.name===result.name&&
   item.projectId===result.projectId&&item.enabled===result.enabled&&canonical(item.spec)===canonical(result.spec);
 }catch{return false;}
}

export function unverifiedSave(store:Store,userId:string,goal:string,answer:string,calls:ToolCall[]){
 const claims=answer.replace(/```[\s\S]*?```|^>.*$|“[^”]*”|「[^」]*」/gm,'')
  .split(/[，,。；;！？!?\n]/u).filter(part=>saved.test(part)&&!nonClaim.test(part));
 if(!claims.length||/^(?:请|帮我)?(?:解释|翻译|润色|改写|示例|假设|如何|how |translate )/i.test(goal.trim()))return;
 const bare=bareSuccess.test(answer.trim())&&calendar.test(goal)!==timer.test(goal)&&
  !/文案|按钮|功能|接口|代码|组件|模板|怎么|如何|提醒我查看/.test(goal);
 for(const [name,label,topic,requested] of [
  [meeting,'会议',calendar,calendar.test(goal)&&/加|创建|建会|新建|安排|开会|预[约定]|schedule|add|create/i.test(goal)],
  [schedule,'定时任务',timer,timer.test(goal)||/(?:每天|每周|每月|定期).{0,30}(?:提醒|推送|执行)/.test(goal)]
 ] as const){
  const writes=calls.filter(c=>c.name===name);
  const claimed=claims.some(part=>topic.test(part));
  if(!writes.length){
   if(!requested||!(claimed||bare))continue;
  }else if(!claimed&&!claims.some(part=>!calendar.test(part)&&!timer.test(part)))continue;
  if(!writes.some(c=>confirmed(store,userId,c)))return label+'缺少可核实的保存回执，请先核对结果。';
 }
}
