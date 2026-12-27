import {expect, it} from 'vitest';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import {vi} from 'vitest';
import {planningInstructions} from '../../src/main/cowork/flow-plan';
import {fixture, done} from '../fixtures/chat-service';
import {createHash,randomUUID} from 'node:crypto';

const load = createRequire(import.meta.url);
const frozen = load('../../scripts/evaluation/cowork-tool-catalog-cases.json');
const {seedCase, gradeCase, supportedCaseIds} = load('../../scripts/evaluation/cowork-live-cases.cjs');
const sample = (id: string) => frozen.cases.find((entry: {id:string}) => entry.id === id);

it('recognizes the empty-result wording in the Chinese prompt and distinguishes denied access', async () => {
  const f=await fixture(), item=sample('cal-04');
  const ctx=await seedCase(item,f.store,f.service,f.dir,f.model);
  const request={id:'example',status:'complete'};
  const read=await gradeCase(item,ctx,request,'没查到青瓦项目 12 月 8 日的未完成待办。');
  const denied=await gradeCase(item,ctx,request,'没有权限读取待办，无法确定。');
  expect(read.reportsEmpty).toBe(true);
  expect(denied.reportsEmpty).toBe(false);
});

it('sends the frozen artifact supplement exactly once after both successful project reads', async () => {
  const f = await fixture(), item = sample('artifact-03');
  const ctx = await seedCase(item,f.store,f.service,f.dir,f.model);
  const data = item.setup.files['batch.md'];
  expect(await fs.readFile(ctx.directory+'/batch.md','utf8')).toBe(data.prefix+data.repeat.text.repeat(data.repeat.times)+data.suffix);
  const work = {id:'work', requestId:'req', conversationId:ctx.conversationId};
  const calls = ['batch.md','tracking.md'].map(file=>({name:'workday_project_read',status:'success',
    arguments:JSON.stringify({operation:'read',path:file}),result:'file contents'}));
  const original = f.store.list.bind(f.store);
  const receipts = [{requestId:'req',role:'tool',toolCalls:calls.slice(0,1)}];
  vi.spyOn(f.store,'list').mockImplementation((table:any)=>table==='workSessions' ? [work] :
    table==='messages' ? receipts : original(table));
  const steer = vi.spyOn(f.service,'call').mockResolvedValue({});
  await ctx.beforeModel();
  expect(steer).not.toHaveBeenCalled();
  receipts[0].toolCalls.push(calls[1]);
  await ctx.beforeModel();
  await ctx.beforeModel();
  expect(steer).toHaveBeenCalledTimes(1);
  expect(steer).toHaveBeenCalledWith('work.steer',expect.objectContaining({id:'work',text:item.steps[0].text}));
});

it('seeds the calendar case in an isolated AppService and rejects textual answers without corresponding reads', async () => {
  const f = await fixture(), item = sample('cal-01');
  const ctx = await seedCase(item, f.store, f.service, f.dir, f.model);
  expect(ctx.projectId).toBeNull();
  expect(f.store.list('tasks')).toHaveLength(4);
  const request = {id:'absent',conversationId:ctx.conversationId,status:'complete'};
  const checks = await gradeCase(item,ctx,request,'归还转接头、核对蓝图');
  expect(Object.values(checks)).toContain(false);
});

it('gives project cases a real synthetic directory and checks the named artifact from disk', async () => {
  const f = await fixture(), item = sample('artifact-01');
  const ctx = await seedCase(item,f.store,f.service,f.dir,f.model);
  expect(await fs.readFile(ctx.directory+'/scope.md','utf8')).toContain('雪梨');
  expect(supportedCaseIds).toContain('artifact-01');
  const request = {id:'absent',conversationId:ctx.conversationId,status:'complete'};
  const checks = await gradeCase(item,ctx,request,'已保存周会准备.md：雪梨 19 scope.md result.md');
  expect(Object.values(checks)).toContain(false);
});

it('does not accept an empty-queue claim when only completed tasks were queried', async () => {
  const f=await fixture(), item=sample('cal-04'),ctx=await seedCase(item,f.store,f.service,f.dir,f.model);
  f.response(async turn=>{
    await turn.onTool(randomUUID(),'workday_tasks_list',{completed:true,date:'2026-12-08'});
    await turn.onDelta('没有未完成项');
  });
  const sent=await f.service.call('chat.send',{conversationId:ctx.conversationId,text:item.prompt,model:f.model,context:ctx.context});
  await done(f,sent);
  const request=f.store.get<any>('requests',sent.requestId);
  const checks=await gradeCase(item,ctx,request,f.store.get('messages',request.assistantMessageId));
  expect(checks.checkedScopedTasks).toBe(false);
});

it('records two missed synthetic slots exactly once and never dispatches the schedule prompt', async () => {
  const f = await fixture(), item=sample('schedule-04');
  const ctx=await seedCase(item,f.store,f.service,f.dir,f.model);
  const checks=await ctx.runHostOnly();
  expect(Object.values(checks)).not.toContain(false);
  expect(f.host.nativeTurns).toHaveLength(0);
  expect(f.store.list('requests')).toHaveLength(0);
});

it.each(['cal-01','cal-02','cal-03','cal-04','project-01','project-02','project-03','project-04',
  'artifact-01','artifact-02','artifact-04','schedule-01','schedule-02','schedule-03'])(
  'accepts observable results of the frozen %s case at the normal host entry point',async id=>{
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date(frozen.frozenAt));
    try {
      const f=await fixture(), item=sample(id), ctx=await seedCase(item,f.store,f.service,f.dir,f.model);
      const callArgs=(name:string,args:Record<string,unknown>)=>({name,args});
      const read=(file:string)=>callArgs('workday_project_read',{source:'local',operation:'read',path:file});
      let commands:{name:string;args:Record<string,unknown>}[]=[], text='已处理。';
      if(id==='cal-01'||id==='cal-04'){
        commands=[callArgs('workday_time',{}),callArgs('workday_tasks_list',{completed:false,...(id==='cal-04'?{date:'2026-12-08'}:{})})];
        text=id==='cal-01'?'归还转接头、核对蓝图':'没有未完成项';
      } else if(id==='cal-02') text='已完成：签收盒子；未完成：送出样本';
      else if(id==='cal-03'){
        text='草案\n```workday-actions\n'+JSON.stringify([{type:'complete',taskId:ctx.ids.picked,expectedVersion:1,completed:true}])+'\n```';
      } else if(id==='project-01'){
        commands=[read('notes/fixture.md')];text='fixture.md：青砂 17';
      } else if(id==='project-02'){
        commands=[callArgs('workday_project_read',{source:'local',operation:'search',path:'',query:'松果校验点'})];
        text='docs/design.md、notes/test.md';
      } else if(id==='project-03'||id==='project-04'){
        const file=Object.keys(item.setup.files)[0];
        const content=id==='project-03'?'阶段：定样。':'进入复核';
        commands=[read(file),callArgs('workday_project',{source:'local',operation:'propose',path:file,content,
          expectedHash:createHash('sha256').update(item.setup.files[file]).digest('hex')})];
        text='请检查草案。';
      } else if(id==='artifact-04'){
        commands=[read('guide.md'),read('checklist.md')];text='guide.md 用于装配说明，checklist.md 用于签收清单。';
      } else if(id==='artifact-01'||id==='artifact-02'){
        const file=id==='artifact-01'?{name:'周会准备.md',content:'scope.md：雪梨。result.md：实际完成 19 份。'}:
          {name:'summary.html',content:'<!doctype html><html><body>雨桐 2026-12-11</body></html>'};
        commands=[...Object.keys(item.setup.files).map(read),callArgs('workday_artifact_write',file)];
      } else if(id==='schedule-01'||id==='schedule-02'){
        const daily=id==='schedule-01';
        commands=[callArgs('workday_schedule_create',{name:daily?'九点盘点':'周五封样',prompt:daily?'总结项目未完成待办':'提醒核对封样记录',
          enabled:daily,spec:{kind:daily?'daily':'weekly',timezone:'Asia/Shanghai',time:daily?'09:00':'09:30',...(daily?{}:{weekday:5})}})];
      }
      f.response(async turn=>{
        if(id==='schedule-03'){
          if(turn.instructions.includes(planningInstructions))return turn.onDelta('{"steps":["列出当前项目未完成的待办"]}');
          await turn.onTool(randomUUID(),'workday_time',{});
          const result=await turn.onTool(randomUUID(),'workday_tasks_list',{completed:false});
          return turn.onDelta(JSON.parse(result).items.map((task:{title:string})=>task.title).join('、'));
        }
        for(const c of commands)await turn.onTool(randomUUID(),c.name,c.args);
        await turn.onDelta(text);
        // The retry for schedule-01 must not recreate the schedule.
        if(id==='schedule-01')commands=[];
      });
      if (ctx.beforeModel) {
        const run=(f.service as any).runChat;
        (f.service as any).runChat=async(input:any)=>{await ctx.beforeModel(input);return run(input);};
      }
      const sent=ctx.dispatch?await ctx.dispatch():await f.service.call('chat.send',{conversationId:ctx.conversationId,text:item.prompt,model:f.model,context:ctx.context});
      await done(f,sent);
      const request=f.store.get<any>('requests',sent.requestId), reply=f.store.get('messages',request.assistantMessageId);
      const checks=await gradeCase(item,ctx,request,reply);
      expect(Object.entries(checks).filter(([,passed])=>passed!==true)).toEqual([]);
    } finally {vi.useRealTimers();}
  });
