import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Calendar, CalendarDayHeading, calendarAnnotation, lunarDate } from '../../src/renderer/calendar/calendar';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { calendarWeek, shiftWeek } from '../../src/shared/dates';
import type { MeetingsResult, Task } from '../../src/shared/types';

function renderCalendar(weekView: boolean) {
  const task: Task = {
    id:'pending', title:'合成事项', priority:'P2', notes:'', date:'2026-12-30', dueDate:null, completed:false,
    completedDate:null, deletedAt:null, projectId:null, version:1, createdAt:'2026-12-01T00:00:00Z', updatedAt:'2026-12-01T00:00:00Z'
  };
  const tasks = [task, {...task,id:'finished',completed:true,completedDate:'2026-12-31'},
    {...task,id:'deleted',date:'2026-12-29',deletedAt:'2026-12-29T00:00:00Z'}];
  const runtime: Runtime = {
    state:{tasks, projects:[], conversations:[], sources:[], knowledge:[], skills:[], mcpServers:[], grants:[], plugins:[], drafts:[], schedules:[], runs:[], gitAccount:null, defaultModel:null,imageGeneration:{primary:null,fallback:null},dataDirectory:'',appVersion:'test'},
    call:async()=>{throw new Error('No IPC in SSR');},refresh:async()=>{},report:()=>{},go:()=>{},openChat:()=>{},browseProject:()=>{}
  };
  const meetings: MeetingsResult = {
    startDate:'2026-11-29', endDate:'2027-01-10', timezone:'Asia/Shanghai', status:'ready', message:null,
    meetings:[{id:'meeting',title:'合成会议',start:'2027-01-01T09:00:00+08:00',end:'2027-01-01T10:00:00+08:00',allDay:false,startDate:null,endDate:null}]
  };
  const calendar = createElement(Calendar, {date:'2026-12-31', onDate:()=>{}, weekView, onToggleMonth:()=>{}, meetings});
  return renderToStaticMarkup(createElement(WorkDayProvider, {appearance:'mono',
    children:createElement(RuntimeContext.Provider, {value:runtime}, calendar)}));
}

describe('narrow Home calendar', () => {
  afterEach(() => vi.useRealTimers());
  it('renders the selected Sunday-first week, marking pending tasks and meetings only', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 30, 12));
    const html = renderCalendar(true);
    expect(html).toContain('class="week-strip"');
    expect(html).not.toContain('class="month-grid"');
    expect(html).toContain('aria-label="上周"');
    expect(html).toContain('aria-label="下周"');
    expect(html).toMatch(/aria-expanded="false"[^>]*>[^]*?月历/);
    const cells = [...html.matchAll(/<button[^>]*aria-label="(\d{4}-\d{2}-\d{2})[^>]*>([\s\S]*?)<\/button>/g)];
    expect(cells.map(cell => cell[1])).toEqual(['2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02']);
    expect(cells.filter(cell => cell[2].includes('week-dot')).map(cell => cell[1])).toEqual(['2026-12-30','2027-01-01']);
    expect(cells[3][2]).toContain('day-number today');
    expect(cells[4][0]).toContain('aria-pressed="true"');
    expect(cells[4][2]).toContain('四');
    expect(cells[4][2]).toContain(lunarDate(new Date(2026, 11, 31, 12)).label);
    expect(html).not.toMatch(/合成事项|合成会议/);
  });
  it('switches back to the full grid with month controls and the same selected date', () => {
    const html = renderCalendar(false);
    expect(html).toMatch(/aria-expanded="true"[^>]*>[^]*?月历/);
    expect(html).toContain('aria-label="上个月"');
    expect(html).toContain('aria-label="下个月"');
    expect(html).toContain('class="month-grid"');
    expect(html.match(/<button[^>]*aria-label="\d{4}-\d{2}-\d{2}/g)).toHaveLength(42);
    expect(html).toMatch(/aria-label="2026-12-31[^>]*aria-pressed="true"/);
  });
  it('moves by civil weeks over DST, leap day and New Year without changing weekday', () => {
    expect(calendarWeek('2026-03-11')).toEqual(['2026-03-08','2026-03-09','2026-03-10','2026-03-11','2026-03-12','2026-03-13','2026-03-14']);
    expect(shiftWeek('2026-11-01', 1)).toBe('2026-11-08');
    expect(shiftWeek('2026-12-31', 1)).toBe('2027-01-07');
    expect(shiftWeek('2024-03-07', -1)).toBe('2024-02-29');
  });
});

describe('month cell headings', () => {
  it.each([
    ['2026-10-01','rest','国庆节','休'],
    ['2026-10-03','rest','国庆','休'],
    ['2026-10-10','work','国庆','班']
  ] as const)('puts the name in the lunar slot and only the legal marker at the right on %s', (date, kind, label, tag) => {
    const day = new Date(date + 'T12:00:00');
    const heading = createElement(CalendarDayHeading, {
      day, lunar:lunarDate(day), annotation:calendarAnnotation(day), today:false, holiday:{date, name:'国庆节',kind}
    });
    const html = renderToStaticMarkup(createElement(WorkDayProvider, {appearance:'mono',children:heading}));
    expect(html).toContain(`class="lunar-date festival" aria-hidden="true">${label}</span>`);
    expect(html).not.toContain('holiday-name');
    expect(html).toContain(`class="holiday-kind">${tag}</span>`);
  });
});
