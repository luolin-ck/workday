import {randomUUID} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {expect,it,vi} from 'vitest';
import {GitHub} from '../../src/main/projects/github';
import {emptyContext,type Message,type Project,type Schedule,type Task} from '../../src/shared/types';
import {fixture} from '../fixtures/chat-service';
import {testDeliveryAdapter} from '../fixtures/assistant-delivery';
import {AssistantDeliveryEngine} from '../../src/main/calendar/assistant-delivery';

it('runs three isolated roles across ten simulated weekdays, weekend sleep, late wake and one offline repair',async()=>{
 vi.useFakeTimers({toFake:['Date']});
 try{
  vi.setSystemTime(new Date('2026-06-01T00:30Z')); // Monday before 09:00 in Shanghai
  const network=vi.fn(async()=>{throw Error('Network disabled in this test');});
  vi.stubGlobal('fetch',network);
  const f=await fixture(),{store,service}=f;
  let day=0,offline=false;
  vi.spyOn(GitHub.prototype,'user').mockResolvedValue({id:10,login:'simulated'});
  const {connectionId}=await service.call('git.connect',{secret:'SYNTHETIC_ONLY'});
  const sha=(id:number,n:number)=>(id*100+n).toString(16).padStart(40,'0');
  const git=vi.spyOn(GitHub.prototype,'briefCommits').mockImplementation(async({repositoryId:id},previous)=>{
   const head=sha(id,Math.ceil(day/2));
   return {head,gap:false,items:!previous||head===previous?[]:[{title:'提交-'+id+'-'+day,sha:head,at:new Date().toISOString()}]};
  });
  const roles:{id:number;s:Schedule;project:Project;task:Task;page:string}[]=[];
  for(const id of [1,2,3]){
   const name='模拟岗位'+id;
   const project=await service.call('projects.save',{name,description:'',directory:await mkdtemp(f.dir+'/project-')});
   const repository={provider:'github' as const,owner:'simulated',name:'project'+id,repositoryId:id,connectionId,defaultBranch:'main'};
   await store.transaction(()=>store.put('projects',{...project,repository}));
   const task=await service.call('tasks.save',{title:'资料-'+id,date:'2026-06-01',projectId:project.id,completed:false,notes:'不可摘录-'+id});
   const page='https://updates.example.org/project'+id;
   const s=await service.call('schedules.save',{name,projectId:project.id,prompt:'核实项目进度',model:f.model,
    context:emptyContext(),spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'},assistant:{ai:false,repository,page}});
   roles.push({id,s,project,task,page});
  }
  const pageReads:{scheduleId:string;projectId:string;url:string}[]=[];
  service.readAssistantPage=async({scheduleId,projectId,url})=>{
   const id=roles.find(role=>role.s.id===scheduleId)!.id;
   pageReads.push({scheduleId,projectId,url});
   if(offline&&id===2)throw Error('offline');
   return {title:'模拟动态',text:'公告-'+id+'-'+day};
  };
  const idle=async()=>{
   for(let i=0;i<500&&roles.some(({s})=>store.runningSchedule(s.id));i++)await wait(5);
   for(const {s} of roles)expect(store.runningSchedule(s.id)).toBeUndefined();
  };
  await Promise.all(roles.map(({s})=>service.runSchedule(s.id,randomUUID())));
  await idle();
  for(const {s} of roles){
   const preview=store.get<Schedule>('schedules',s.id)!;
   await service.call('schedules.toggle',{id:s.id,expectedVersion:preview.version,enabled:true});
  }
  const group=testDeliveryAdapter(),engine=new AssistantDeliveryEngine(store,group.adapter);
  const stats={weekdays:0,completeOnTime:0,late:0,partial:0,repaired:0,commits:0,noCommits:0};
  for(const date of [1,2,3,4,5,8,9,10,11,12]){
   day++;
   const recovery=day===3||day===6;
   const at=Date.UTC(2026,5,date,1,0);
   vi.setSystemTime(at+(recovery?37:0)*60000);
   offline=day===5;
   await service.tick(recovery);
   await idle();
   for(let repeat=0;repeat<10;repeat++)await service.tick(recovery);
   for(const {s,id,task} of roles){
    const matches=store.scheduleHistory(s.id).filter(r=>Date.parse(r.scheduledFor!)===at);
    expect(matches).toHaveLength(1);
    const [run]=matches;
    expect(run.status).toBe('success');
    stats.weekdays++;
    if(run.delivery!.partial){
     stats.partial++;
     expect(id).toBe(2);expect(day).toBe(5);
     expect(run.delivery!.missing.join('')).toContain('网页不可用');
     offline=false;
     await service.call('schedules.run',{id:s.id,retryRunId:run.id,triggerId:randomUUID()});
     await idle();
     stats.repaired++;
    }else if(Date.parse(run.endedAt!)-at>300000)stats.late++;
    else stats.completeOnTime++;
    const result=store.scheduleHistory(s.id).at(-1)!;
    expect(result).toMatchObject({id:run.id,conversationId:run.conversationId,
     delivery:{partial:false,revision:run.delivery!.partial?2:1,commits:day%2,calls:0}});
    if(result.delivery!.commits)stats.commits++;
    else stats.noCommits++;
    const report=store.get<Message>('messages',result.delivery!.messageId!)!.content;
    expect(report).toContain(task.title);expect(report).toContain(task.id.slice(0,8));
    expect(report).toContain('公告-'+id+'-'+day);
    if(day%2)expect(report).toContain('提交-'+id+'-'+day);
    else expect(report).toContain('没有新增提交');
    expect(report).not.toContain('不可摘录');
    for(const other of roles)if(other.id!==id)expect(report).not.toMatch(new RegExp('(资料|公告|提交)-'+other.id));
    const draft=await engine.execute({kind:'get',runId:run.id});
    expect(draft.text).toContain(task.title);
    expect(draft.text).not.toMatch(/https:|不可摘录|（[TGW]/);
   }
  }
  expect(stats).toEqual({weekdays:30,completeOnTime:23,late:6,partial:1,repaired:1,commits:15,noCommits:15});
  for(const {s,project,page} of roles){
   const scheduled=store.scheduleHistory(s.id).filter(r=>r.triggerType==='auto');
   expect(scheduled).toHaveLength(12);
   expect(scheduled.filter(r=>r.status==='missed')).toHaveLength(2);
   for(const call of pageReads.filter(r=>r.scheduleId===s.id))expect(call).toMatchObject({projectId:project.id,url:page});
  }
  expect(git).toHaveBeenCalledTimes(34);
  expect(pageReads).toHaveLength(34);
  expect(f.host.nativeTurns).toHaveLength(0);
  expect(group.send).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  console.info('assistant simulated calendar',JSON.stringify({...stats,missedWeekend:6,repeatTicks:100,realCalls:0}));
 }finally{vi.useRealTimers();}
},30000);
