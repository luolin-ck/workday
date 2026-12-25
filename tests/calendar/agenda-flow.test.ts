import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DayTasks } from '../../src/renderer/calendar/calendar';
import { newTaskKey, deadlineInput, scheduleMonth } from '../../src/renderer/calendar/agenda';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, ContextEditor, type Runtime } from '../../src/renderer/shared/ui';
import { emptyContext, type Schedule, type ScheduleRun, type Task } from '../../src/shared/types';
import * as dates from '../../src/shared/dates';
import { sameScheduleBinding } from '../../src/shared/schedule-edit';

const date = '2020-05-15', at = new Date(date+'T10:00:00').toISOString();
const task: Task = { id:'t', version:8, createdAt:at, updatedAt:at, title:'排期确认', notes:'保留备注', priority:'P1', projectId:null, date, dueDate:date, completed:false, completedDate:null, deletedAt:null };
const schedule: Schedule = {id:'s',name:'汇总',version:2,createdAt:at,updatedAt:at,prompt:'合成提示词',model:{sourceId:'source',modelId:'model'},projectId:null,context:emptyContext(),spec:{kind:'daily',time:'10:00',timezone:'Asia/Shanghai'},enabled:false,status:'paused',pauseReason:'请检查绑定',nextRunAt:null,nextSlot:null,sourceVersion:1,harness:{id:'h',version:1,hash:'x'}};
const run: ScheduleRun = {id:'r',scheduleId:'s',model:schedule.model,triggerType:'auto',triggerId:null,scheduledFor:at,startedAt:at,endedAt:at,error:null,status:'success',conversationId:'chat'};
function render(runs:ScheduleRun[], context=false) {
  const runtime: Runtime = { state: { tasks:[task], projects:[], conversations:[], sources:[], knowledge:[], skills:[], mcpServers:[], grants:[], plugins:[], drafts:[], schedules:[schedule], runs, gitAccount:null,defaultModel:null,imageGeneration:{primary:null,fallback:null},dataDirectory:'',appVersion:'test' }, call:async()=>{throw new Error('no IPC in render');}, refresh:async()=>{},report:()=>{},go:()=>{},openChat:()=>{},browseProject:()=>{},askTask:()=>{} };
  const child = context ? createElement(ContextEditor,{value:emptyContext(),onChange:()=>{},projectId:null,scopeType:'schedule',scopeId:null}) : createElement(DayTasks,{date,weatherPreference:{mode:'auto'}});
  return renderToStaticMarkup(createElement(WorkDayProvider,{appearance:'mono',children:createElement(RuntimeContext.Provider,{value:runtime},child)}));
}
describe('agenda actions',()=>{
  it('keeps the four actions in the trailing group after both pickers and reveals them with the row',()=>{
    const html = render([]);
    const row = html.slice(html.indexOf('class="task-actions"'), html.indexOf('class="task-add"'));
    expect(row).not.toContain('task-corner-actions');
    expect(row).toMatch(/task-priority-picker.*task-project-picker.*class="task-tools" data-reveal="true"/);
    expect(row).toMatch(/交给 AI 排期确认.*修改截止日期 排期确认.*编辑与改期 排期确认.*删除 排期确认/);
    const css = readFileSync(new URL('../../src/renderer/calendar/agenda.css', import.meta.url), 'utf8');
    const idle = css.split('@media (hover: hover)')[1].split('}')[0];
    expect(idle).toContain('.task-row:not(:hover, :focus-within, :has([aria-expanded="true"])) .task-actions [data-reveal]');
    expect(idle).toContain('position: absolute');
    expect(idle).toContain('opacity: 0');
    expect(idle).toContain('pointer-events: none');
  });
  it('shows the result and a distinct AI action beside the task, avoiding duplicate manual runs',()=>{
    const html=render([run,{...run,id:'m',triggerType:'manual',scheduledFor:null}]);
    expect(html).toContain('aria-label="交给 AI 排期确认"');
    expect(html).toContain('aria-label="修改截止日期 排期确认"');
    expect(html.match(/aria-label="打开结果 汇总"/g)).toHaveLength(1);
    expect(render([{...run,scheduledFor:new Date('2020-05-16T10:00:00').toISOString()}])).not.toContain('打开结果 汇总');
  });
  it('shows an actual failure reason and offers a manual retry for missed slots',()=>{
    expect(render([{...run,status:'failed',error:'需要重新绑定模型'}])).toContain('需要重新绑定模型');
    expect(render([{...run,status:'missed',conversationId:null}])).toContain('aria-label="补跑 汇总"');
  });
  it('keeps new schedule authorization in the editor',()=>{
    const html=render([],true);
    expect(html).toContain('保存为暂停草稿并授权');
    expect(html.includes('保存为对话参考')).toBe(false);
  });
  it('keeps the row after Enter and never commits an IME choice or key repetition',()=>{
    const key={key:'Enter',keyCode:13,isComposing:false,repeat:false};
    expect(newTaskKey(key)).toBe('continue');
    expect(newTaskKey({...key,key:'Escape'})).toBe('cancel');
    expect(newTaskKey({...key,keyCode:229})).toBeUndefined();
    expect(newTaskKey({...key,isComposing:true})).toBeUndefined();
    expect(newTaskKey({...key,repeat:true})).toBeUndefined();
  });
  it.each([
    [null, '2020-05-20'],
    ['2020-05-20', '2020-05-14'],
    ['2020-05-20', null]
  ])('changes only the deadline from %s to %s and undoes on the saved version', (previous, next) => {
    const original = { ...task, projectId: 'p', dueDate: previous };
    const input = deadlineInput(original, next);
    expect(input).toEqual({
      id: 't', expectedVersion: 8, title: task.title, notes: task.notes, projectId: 'p', priority: 'P1',
      date, dueDate: next, completed: false, completedDate: null
    });
    const saved = { ...original, dueDate: next, version: 9 };
    expect(deadlineInput(saved, previous)).toEqual({ ...input, dueDate: previous, expectedVersion: 9 });
  });
  it('reuses the visible month until the slot passes, ignoring unrelated history outside the grid',()=>{
    const spy=vi.spyOn(dates,'calendarSchedules');
    try {
      const first='2020-04-26',last='2020-06-06',zone='Asia/Shanghai';
      const plans: Schedule[]=[{...schedule,enabled:true,status:'active',nextRunAt:'2020-05-15T02:00:00Z',createdAt:'2020-01-01T00:00:00Z'}];
      const rows=[{...run,scheduledFor:'2019-01-01T00:00:00Z'}];
      const now=Date.parse('2020-05-15T01:59:00Z');
      const a=scheduleMonth(plans,rows,first,last,zone,now);
      expect(a.days.get(date)).toHaveLength(1);
      expect(scheduleMonth(plans,rows,first,last,zone,now+1)).toBe(a);
      expect(spy).toHaveBeenCalledOnce();
      expect(spy.mock.calls[0][1]).toHaveLength(0);
      expect(scheduleMonth(plans,rows,first,last,zone,now+60_001).days.has(date)).toBe(false);
      expect(scheduleMonth(plans,rows,first,last,'UTC',now)).not.toBe(a);
      expect(scheduleMonth([{...plans[0],enabled:false}],rows,first,last,zone,now)).not.toBe(a);
    } finally { spy.mockRestore(); }
  });
});
describe('schedule name-only edits',()=>{
  it('ignores name, key order and omitted harness but detects changes to any binding',()=>{
    const input={name:'改名',model:{modelId:'model',sourceId:'source'},context:emptyContext(),prompt:schedule.prompt,projectId:null,spec:schedule.spec};
    expect(sameScheduleBinding(schedule,input)).toBe(true);
    for(const patch of [{model:{...input.model,sourceId:'another'}},{context:{...input.context,taskIds:['t']}},{prompt:'变更内容'},{projectId:'p'},{spec:{...schedule.spec,time:'11:00'}},{harness:{...schedule.harness!,version:2}}])expect(sameScheduleBinding(schedule,{...input,...patch})).toBe(false);
  });
});
