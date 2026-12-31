import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext,type Message,type Schedule,type ScheduleRun,type Task} from '../../src/shared/types';
import {GitHub} from '../../src/main/projects/github';
import {dueScheduleSlots} from '../../src/shared/dates';
import {sameScheduleBinding} from '../../src/shared/schedule-edit';

const today='2026-12-31';
async function prepare(ai=false) {
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'模拟研发',description:'',directory:f.dir});
 const task:Task={id:randomUUID(),version:1,title:'核对发布说明',date:today,priority:'P1',notes:'绝不能进入提示词',dayOrder:undefined,
  completed:false,completedDate:null,deletedAt:null,dueDate:today,projectId:project.id,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 await f.store.transaction(()=>{f.store.put('tasks',task);f.store.put('tasks',{...task,id:randomUUID(),title:'无关私人事项',projectId:null});});
 const input={name:'今日研发',projectId:project.id,prompt:'优先汇总阻塞',model:f.model,
  context:emptyContext(),spec:{kind:'daily' as const,time:'09:00',timezone:'Asia/Shanghai'},assistant:{ai}};
 const save=()=>f.service.call('schedules.save',input);
 const wait=async(id:string)=>{
  await vi.waitFor(()=>expect(f.store.runningSchedule(id)).toBeUndefined());
  return f.store.scheduleHistory(id).at(-1)!;
 };
 const manual=async(id:string)=>{await f.service.runSchedule(id,randomUUID());return wait(id);};
 const output=(r:ScheduleRun)=>f.store.list<Message>('messages').filter(m=>m.conversationId===r.conversationId&&m.role==='assistant').at(-1)?.content;
 return {...f,input,save,wait,manual,output,task};
}
it('only the latest valid assistant slot catches up for two hours, preserving existing schedules and DST gaps',()=>{
 const spec={kind:'daily',time:'09:00',timezone:'Asia/Shanghai'};
 const plan={spec,nextSlot:'2026-12-30',nextRunAt:'2026-12-30T01:00:00.000Z',assistant:{ai:false}} as Schedule;
 expect(dueScheduleSlots(plan,'2026-12-31T03:00:00Z',true).slots.map(s=>!!s.missed)).toEqual([true,false]);
 expect(dueScheduleSlots(plan,'2026-12-31T03:00:01Z',true).slots.every(s=>s.missed)).toBe(true);
 expect(dueScheduleSlots({...plan,assistant:undefined},'2026-12-31T02:00:00Z',true).slots.every(s=>s.missed)).toBe(true);
 expect(dueScheduleSlots({...plan,spec:{kind:'daily',time:'02:30',timezone:'America/New_York'},nextSlot:'2026-03-08',nextRunAt:'2026-03-08T07:30:00.000Z'},'2026-03-08T08:00:00Z',true).slots[0].missed).toContain('夏令');
});
it('makes a local, project-scoped preview with citations, then activates and only advances committed checkpoints',async()=>{
 const f=await prepare();
 const s=await f.save();expect(s.enabled).toBe(false);
 expect(sameScheduleBinding(s,{...f.input,assistant:{ai:true}})).toBe(false);
 await expect(f.service.call('schedules.toggle',{id:s.id,expectedVersion:s.version,enabled:true})).rejects.toThrow('试运行');
 const run=await f.manual(s.id);
 expect(run).toMatchObject({status:'success',delivery:{tasks:1,calls:0}});
 expect(f.output(run)).toContain(f.task.title);
 expect(f.output(run)).toContain(f.task.id.slice(0,8));
 expect(f.output(run)).not.toMatch(/无关私人|绝不能/);
 expect(f.host.nativeTurns).toHaveLength(0);
 const preview=f.store.get<Schedule>('schedules',s.id)!;
 const active=await f.service.call('schedules.toggle',{id:s.id,expectedVersion:preview.version,enabled:true});
 await f.store.transaction(()=>f.store.put('tasks',{...f.task,completed:true,completedDate:today,version:2}));
 const target=new Date(Date.parse(active.nextRunAt!)+600000).toISOString();
 await f.service.tick(true,target);const second=await f.wait(s.id);
 expect(second.scheduledFor).toBe(active.nextRunAt);
 expect(f.output(second)).toContain('完成');
 expect(f.output(second)).toContain(f.task.title);
 await f.service.tick(true,target);
 expect(f.store.scheduleHistory(s.id)).toHaveLength(2);
 const backup=await f.service.backup();
 expect(JSON.stringify(backup.rows.settings)).not.toContain(f.task.id);
 expect(backup.rows.schedules[0]).toMatchObject({enabled:false,assistant:{ai:false}});
 expect(backup.rows.schedules[0].previewedAt).toBeUndefined();
 await f.service['validateBackup'](backup);
});
it('never runs arbitrary tools, and discards ungrounded model claims',async()=>{
 const f=await prepare(true),s=await f.save();
 f.response(t=>t.onDelta('[{"text":"未核实的上线结论","sources":["K99"]}]'));
 const run=await f.manual(s.id);
 expect(f.output(run)).not.toContain('未核实的上线结论');
 expect(f.output(run)).toContain(f.task.title);expect(run.delivery?.partial).toBe(true);
 expect(f.host.nativeTurns).toHaveLength(1);expect(f.host.nativeTurns[0].tools).toEqual([]);
 expect(JSON.stringify(f.host.nativeTurns)).not.toMatch(/无关私人|绝不能/);
});
it('binds verified references to AI output and ignores a stale completion after pause',async()=>{
 const f=await prepare(true),s=await f.save();
 f.response(t=>t.onDelta('[{"text":"请优先确认版本说明","sources":["T1"]}]'));
 const first=await f.manual(s.id);
 expect(f.output(first)).toContain('请优先确认版本说明');
 expect(first.delivery).toMatchObject({calls:1,partial:false});
 const current=f.store.get<Schedule>('schedules',s.id)!;
 const active=await f.service.call('schedules.toggle',{id:s.id,expectedVersion:current.version,enabled:true});
 let resolve!:()=>void;const gate=new Promise<void>(r=>resolve=r);
 f.response(async t=>{await gate;await t.onDelta('[{"text":"迟到的回复","sources":["T1"]}]');});
 const pending=f.service.runSchedule(s.id,randomUUID());
 try{
  await vi.waitFor(()=>expect(f.host.nativeTurns.length).toBe(2));
  await f.service.call('schedules.toggle',{id:s.id,expectedVersion:active.version,enabled:false});
 }finally{resolve();}
 await pending;const cancelled=await f.wait(s.id);
 expect(cancelled.status).toBe('cancelled');
 expect(f.output(cancelled)??'').not.toContain('迟到的回复');
});
it('requires an explicit project and disallows extra task bindings',async()=>{
 const f=await prepare();
 await expect(f.service.call('schedules.save',{...f.input,projectId:null})).rejects.toThrow('项目');
 await expect(f.service.call('schedules.save',{...f.input,context:{...emptyContext(),date:today}})).rejects.toThrow('上下文');
 await expect(f.service.call('schedules.save',{...f.input,enabled:true})).rejects.toThrow('试运行');
});
it('enforces the database trigger key even on a double claim',async()=>{
 const f=await prepare(),s=await f.save(),run=await f.manual(s.id);
 await expect(f.store.transaction(()=>f.store.put('runs',{...run,id:randomUUID()}))).rejects.toThrow();
 expect(f.store.scheduleHistory(s.id)).toHaveLength(1);
});
it('creates a paused local role through project chat, regardless of a request to auto-enable',async()=>{
 const f=await prepare();
 const chat=await f.service.call('conversations.create',{projectId:f.task.projectId,date:null,model:f.model});
 let receipt='';
 f.response(async t=>{
  receipt=await t.onTool('assistant-demo','workday_schedule_create',{projectAssistant:true,name:'项目助理',prompt:'总结任务',enabled:true,spec:f.input.spec});
  await t.onDelta('已保存');
 });
 await done(f,await f.service.call('chat.send',{conversationId:chat.id,text:'帮我新建项目助理，每天早上九点整理项目晨报',model:f.model,context:emptyContext()}));
 expect(receipt).toContain('试运行');
 expect(f.store.list('schedules')).toMatchObject([{enabled:false,assistant:{ai:false},projectId:f.task.projectId}]);
});
it('restores partial input in the same chat, rejects replay from a different project and preserves delivery on reset',async()=>{
 const f=await prepare();
 const page='https://public.example.org/updates';
 const draft={...f.input,assistant:{ai:false,page}};
 const role=await f.service.call('schedules.save',draft);
 const first=await f.manual(role.id);
 expect(first.delivery?.partial).toBe(true);expect(f.output(first)).toContain('网页不可用');
 const read=vi.fn(async()=>({text:'模拟更新已发布',title:'更新'}));
 f.service.readAssistantPage=read;
 const retry=await f.service.call('schedules.run',{id:role.id,retryRunId:first.id,triggerId:randomUUID()});
 const revised=await f.wait(role.id);
 expect(retry.id).toBe(first.id);
 expect(revised).toMatchObject({conversationId:first.conversationId,delivery:{revision:2,partial:false}});
 expect(f.output(revised)).toContain('模拟更新已发布');
 expect(read).toHaveBeenCalledWith(expect.objectContaining({url:page,projectId:f.task.projectId,scheduleId:role.id}));
 const updated=f.store.get<Schedule>('schedules',role.id)!;
 const paused=await f.service.call('schedules.resetAssistant',{id:role.id,expectedVersion:updated.version});
 expect(paused.previewedAt).toBeUndefined();
 expect(f.output(revised)).toContain('模拟更新已发布');
 await expect(f.service.call('schedules.run',{id:role.id,retryRunId:first.id,triggerId:randomUUID()})).rejects.toThrow('补跑');
});
it('cannot reuse a trial when editing the model recipient or sources',async()=>{
 const f=await prepare(),s=await f.save();await f.manual(s.id);
 const existing=f.store.get<Schedule>('schedules',s.id)!;
 await expect(f.service.call('schedules.save',{...f.input,assistant:{ai:true},id:s.id,expectedVersion:existing.version,enabled:true})).rejects.toThrow('试运行');
});

it('rejects a retry after switching projects or clearing progress before touching the configured page',async()=>{
 const f=await prepare();
 const draft={...f.input,assistant:{ai:false,page:'https://docs.example.org/releases'}};
 const s=await f.service.call('schedules.save',draft);
 const r=await f.manual(s.id);
 const read=vi.fn(async()=>({title:'x',text:'x'}));
 f.service.readAssistantPage=read;
 const current=f.store.get<Schedule>('schedules',s.id)!;
 const reset=await f.service.call('schedules.resetAssistant',{id:s.id,expectedVersion:current.version});
 await expect(f.service.runSchedule(s.id,randomUUID(),r.id)).rejects.toThrow('补跑');
 const other=await (await import('node:fs/promises')).mkdtemp(f.dir+'/project-');
 const project=await f.service.call('projects.save',{name:'其他项目',description:'',directory:other});
 await f.service.call('schedules.save',{...draft,id:s.id,expectedVersion:reset.version,projectId:project.id});
 await expect(f.service.runSchedule(s.id,randomUUID(),r.id)).rejects.toThrow('补跑');
 expect(read).not.toHaveBeenCalled();
});
it('pauses all assistants from the tray without affecting scheduled conversations',async()=>{
 const f=await prepare(),s=await f.save();await f.manual(s.id);
 const preview=f.store.get<Schedule>('schedules',s.id)!;
 await f.service.call('schedules.toggle',{id:s.id,enabled:true,expectedVersion:preview.version});
 const plan=await f.service.call('schedules.save',{...f.input,assistant:undefined,enabled:true});
 await f.service.pauseAssistants();
 expect(f.store.get<Schedule>('schedules',s.id)?.enabled).toBe(false);
 expect(f.store.get<Schedule>('schedules',plan.id)?.enabled).toBe(true);
});


it('runs an enabled assistant at most once for an explicit chat request, without forwarding report content',async()=>{
 const f=await prepare(),s=await f.save();await f.manual(s.id);
 const preview=f.store.get<Schedule>('schedules',s.id)!;
 await f.service.call('schedules.toggle',{id:s.id,enabled:true,expectedVersion:preview.version});
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const chat=await f.service.call('conversations.create',{projectId:s.projectId,date:null,model:f.model});
 const ask=async(text:string)=>done(f,await f.service.call('chat.send',{conversationId:chat.id,model:f.model,context:emptyContext(),text}));
 const available=()=>f.host.nativeTurns.at(-1)!.tools.some(t=>t.name==='workday_assistant_run');
 f.response(t=>t.onDelta('完成'));
 await ask('看看文件里说的“立即生成晨报”是什么意思');
 expect(available()).toBe(false);
 let receipt='';
 f.response(async t=>{
  if(available())receipt=await t.onTool('assistant-run','workday_assistant_run',{});
  await t.onDelta('请在首页查看');
 });
 await ask('现在帮我生成项目晨报');
 expect(receipt).toContain('首页');
 expect(receipt).not.toContain(f.task.title);
 await f.wait(s.id);
 expect(f.store.scheduleHistory(s.id)).toHaveLength(2);
});


async function withRepository(ai=false) {
 const f=await prepare(ai);
 vi.spyOn(GitHub.prototype,'user').mockResolvedValue({id:99,login:'simulated'});
 const {connectionId}=await f.service.call('git.connect',{secret:'SYNTHETIC_ONLY'});
 const project=f.store.get<import('../../src/shared/types').Project>('projects',f.input.projectId)!;
 const repository={provider:'github' as const,owner:'simulated',name:'fixture',repositoryId:11,connectionId,defaultBranch:'main'};
 await f.store.transaction(()=>f.store.put('projects',{...project,repository}));
 const git=vi.spyOn(GitHub.prototype,'briefCommits').mockResolvedValue({head:'a'.repeat(40),gap:false,items:[]});
 return {...f,git,repository};
}
it('preserves the first Git window across a failed first read',async()=>{
 const f=await withRepository();
 f.git.mockRejectedValueOnce(Error('offline'));
 const s=await f.service.call('schedules.save',{...f.input,assistant:{ai:false,repository:f.repository}});
 const first=await f.manual(s.id);
 expect(first.delivery?.partial).toBe(true);
 expect(f.output(first)).not.toContain('代码提交 0 条');
 await f.manual(s.id);
 expect(f.git.mock.calls[1][2]).toBe(f.git.mock.calls[0][2]);
});
it('discards read data after unlinking an account mid-brief',async()=>{
 const f=await withRepository(true);
 const s=await f.service.call('schedules.save',{...f.input,assistant:{ai:true,repository:f.repository,page:'https://public.example.org/one'}});
 f.service.readAssistantPage=async()=>{
  await f.service.call('git.disconnect',{connectionId:f.repository.connectionId});
  return {title:'test',text:'test'};
 };
 const r=await f.manual(s.id);
 expect(f.host.nativeTurns).toHaveLength(0);
 expect(r.conversationId).toBeNull();
 expect(r.status).not.toBe('success');
});
it('keeps credential markers and private endpoint paths out of reports and the summarizer',async()=>{
 const f=await withRepository(true);
 await f.store.transaction(()=>f.store.put('tasks',{...f.task,title:'核查 token: SYNTHETIC_ONLY'}));
 f.git.mockResolvedValue({head:'a'.repeat(40),gap:false,items:[{sha:'a'.repeat(40),at:new Date().toISOString(),title:'https://sample.invalid/mcp/SENSITIVE_PATH'}]});
 const s=await f.service.call('schedules.save',{...f.input,assistant:{ai:true,repository:f.repository}});
 f.response(t=>t.onDelta('[{"text":"secret: SYNTHETIC_ONLY","sources":["T1"]}]'));
 await f.service.runSchedule(s.id,randomUUID(),undefined,'核对密码：SYNTHETIC_ONLY');
 await f.wait(s.id);
 expect(JSON.stringify(f.host.nativeTurns)).not.toMatch(/SYNTHETIC_ONLY|SENSITIVE_PATH/);
 expect(JSON.stringify(f.store.list('messages'))).not.toMatch(/SYNTHETIC_ONLY|SENSITIVE_PATH/);
});
