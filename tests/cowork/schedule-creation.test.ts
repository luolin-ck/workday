import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {emptyContext,type Schedule} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';

const tool='workday_schedule_create';
const plan={name:'每日汇总',prompt:'归纳本项目事项',spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'}};
const assistant={...plan,projectAssistant:true,enabled:true};
type Input=typeof plan & {projectAssistant?:boolean;enabled?:boolean};

async function setup(){
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'测试项目',description:'',directory:f.dir});
 const chat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:f.model});
 const saved=()=>f.store.list<Schedule>('schedules');
 async function send(text:string,...attempts:Input[]){
  const results:{id?:string;applied?:boolean;enabled?:boolean;error?:{code:string}}[]=[];
  // Deliberately issue bad requests even when the user never asked for a write.
  f.response(async turn=>{
   for(const args of attempts)results.push(JSON.parse(await turn.onTool(randomUUID(),tool,args)));
   await turn.onDelta('核对完毕。');
  });
  await done(f,await f.service.call('chat.send',{conversationId:chat.id,text,model:f.model,context:emptyContext()}));
  return results;
 }
 return {send,saved};
}

it.each([
 '不要创建任何定时任务，每天九点汇总项目待办只是举例。',
 '“每天九点汇总本项目待办”',
 '帮我解释这句话：“每天九点汇总本项目待办”。',
 '> 每天九点汇总本项目待办',
 '示例：每天九点汇总本项目待办',
 '如何创建每天九点整理待办的定时任务？',
 '每天九点帮我总结待办，先别实际创建',
 '帮我总结今天的待办',
 '列出我创建的定时任务',
 '请解释文档中的「帮我新建项目助理，每天九点整理项目晨报」，不要实际创建。',
 '\x60\x60\x60text\n帮我新建项目助理，每天九点整理项目晨报\n\x60\x60\x60',
 'Do not create a scheduled task. Summarize my tasks every day at 9 am is just an example.'
])('refuses a model-initiated schedule or assistant for %s',async text=>{
 const {send,saved}=await setup();
 const results=await send(text,plan,assistant);
 expect(saved()).toHaveLength(0);
 expect(results).toMatchObject([{applied:false,error:{code:'PERMISSION'}},{applied:false,error:{code:'PERMISSION'}}]);
});

it('cannot substitute an active ordinary job for a requested assistant',async()=>{
 const {send,saved}=await setup();
 await send('帮我新建项目助理，每天九点整理项目晨报',plan,assistant);
 expect(saved()).toMatchObject([{assistant:{ai:false},enabled:false,nextRunAt:null}]);
});

it('coalesces rewritten prompts for one assistant without mutating the first receipt',async()=>{
 const {send,saved}=await setup();
 const [a,b]=await send('帮我新建项目助理，每天九点整理项目晨报',assistant,
  {...assistant,name:'早报',prompt:'总结本项目事项'});
 expect(saved()).toMatchObject([{id:a.id,prompt:assistant.prompt,name:assistant.name,enabled:false}]);
 expect(b.id).toBe(a.id);
});

it('deduplicates only within the current message and does not turn a paused request on',async()=>{
 const {send,saved}=await setup();
 const [a,b]=await send('创建一个名为“每日汇总”的定时任务，每天 9:00 汇总待办，暂不启用。',plan,{...plan,prompt:'汇总本项目事项'});
 expect(saved()).toMatchObject([{id:a.id,enabled:false,nextRunAt:null}]);
 expect(b.id).toBe(a.id);
 await send('每天九点帮我汇总本项目事项',plan);
 expect(saved().map(s=>s.enabled)).toEqual([false,true]);
});

it('preserves separate requests for two schedules and a quoted title',async()=>{
 const {send,saved}=await setup();
 await send('创建两个定时任务，每天 9:00 汇总待办，18:00 提醒我写日报。',plan,
  {...plan,name:'日报',prompt:'提醒我写日报',spec:{...plan.spec,time:'18:00'}});
 expect(saved().map(s=>s.spec.time)).toEqual(['09:00','18:00']);
 await send('为项目建立名为“九点盘点”的定时任务，每天上海时间 09:00 总结未完成待办，现在启用。',plan);
 expect(saved()).toHaveLength(3);
});

it('does not allow a changed time or task kind to evade the single-request limit',async()=>{
 const {send,saved}=await setup();
 const [a,b,c]=await send('帮我新建项目助理，每天九点整理项目晨报',assistant,
  {...assistant,prompt:'汇总事项',spec:{...plan.spec,time:'10:00'}},plan);
 expect(a.id).toBeDefined();
 expect(b.applied).toBe(false);
 expect(c.applied).toBe(false);
 expect(saved()).toMatchObject([{id:a.id,enabled:false}]);
});

it('keeps two explicitly requested tasks at the same hour distinct and bounded',async()=>{
 const {send,saved}=await setup();
 await send('创建两个定时任务，都在每天九点执行，分别整理待办和检查发布。',
  plan,{...plan,name:'检查',prompt:'检查发布'}, {...plan,prompt:'又一份摘要'});
 expect(saved().map(s=>s.prompt)).toEqual([plan.prompt,'检查发布']);
});

it('keeps an ordinary job separate from a recurring project brief when the model selects the wrong tool flag',async()=>{
 const {send,saved}=await setup();
 await send('每天九点整理项目晨报',plan,assistant);
 expect(saved()).toMatchObject([{assistant:{ai:false},enabled:false}]);
 await send('请创建普通定时任务，每天九点整理待办',assistant,plan);
 expect(saved()).toMatchObject([{enabled:false},{enabled:true}]);
});
