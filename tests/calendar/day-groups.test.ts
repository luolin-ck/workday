import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DayTasks } from '../../src/renderer/calendar/calendar';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { MeetingsResult, Task } from '../../src/shared/types';

const date = '2027-05-15';
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, version: 1, createdAt: '', updatedAt: '', title: `合成事项 ${id}`, notes: '', date, dueDate: null, priority: 'P2', projectId: null, completed: false, completedDate: null, deletedAt: null, ...extra });
const ready: MeetingsResult = { startDate: '2027-05-01', endDate: '2027-06-01', timezone: 'Asia/Shanghai', status: 'ready', message: null, meetings: [{ id: 'meeting', title: '合成会议', start: `${date}T09:00:00+08:00`, end: `${date}T10:00:00+08:00`, allDay: false, startDate: null, endDate: null }] };
function render(tasks: Task[], meetings = ready, loading = false) {
  const runtime: Runtime = { state: { tasks, projects: [], conversations: [], sources: [], knowledge: [], skills: [], mcpServers: [], grants: [], plugins: [], drafts: [], schedules: [], runs: [], gitAccount: null, defaultModel: null,imageGeneration:{primary:null,fallback:null}, dataDirectory: '', appVersion: 'test' }, call: async () => { throw new Error('SSR must not query'); }, refresh: async () => {}, report: () => {}, go: () => {}, openChat: () => {}, browseProject: () => {} };
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children: createElement(RuntimeContext.Provider, { value: runtime }, createElement(DayTasks, { date, weatherPreference: { mode: 'auto' }, meetings, meetingsLoading: loading })) }));
}
const headings = (html: string) => (html.match(/<h3\b[^>]*>.*?<\/h3>/g) ?? []).map(value => value.replace(/<[^>]+>/g, ''));

describe('selected day categories', () => {
  it('keeps a visible recording control at the end of every meeting before installation', () => {
    const html = render([], { ...ready, meetings: [...ready.meetings, { ...ready.meetings[0], id: 'second', title: '第二场' }] });
    expect(html.match(/data-meeting-record="/g)).toHaveLength(2);
    expect(html.indexOf('data-meeting-record="meeting"')).toBeGreaterThan(html.indexOf('class="meeting-title"'));
    expect(html).toContain('aria-label="录制 · 需安装会议转写包"');
    expect(html).not.toContain('录制前需安装会议转写包');
  });
  it('offers meeting creation and history but never standalone recording without calendar access', () => {
    const html = render([], { ...ready, status: 'denied', meetings: [] });
    expect(html).not.toContain('录制临时会议');
    expect(html).not.toContain('lucide-record');
    expect(html).toContain('aria-label="新增会议"');
    expect(html).toContain('aria-label="会议记录"');
  });
  it('keeps local meetings editable and recordable when calendar access is denied', () => {
    const entry = { ...ready.meetings[0], id:'local:abc' };
    const html = render([], { ...ready, status:'denied', meetings:[entry], localMeetings:{
      [entry.id]: { id:'abc', title:entry.title, start:entry.start, end:entry.end, location:'', attendees:'', notes:'', version:1, createdAt:'', updatedAt:'' }
    } });
    expect(headings(html)).toEqual(['会议1','事项0']);
    expect(html).toContain('aria-label="编辑会议 合成会议"');
    expect(html).toContain('data-meeting-record="local:abc"');
    expect(render([])).not.toContain('编辑会议 合成会议');
  });
  it('keeps a playable feature banner without weather and exposes the selected day to screen readers', () => {
    const html = render([]);
    const heading = html.slice(html.indexOf('<div class="section-heading day-heading'), html.indexOf('<div class="task-list"'));
    expect(heading).toContain('data-activity="iching"');
    expect(heading.match(/<button\b/g)).toHaveLength(1);
    expect(heading.replace(/<[^>]+>/g, '')).toBe('周易一卦掷铜钱');
    expect(html).toMatch(/<section class="day-panel" aria-label="[^"]*2027-05-15/);
    expect(heading).toMatch(/<button[^>]*activity-entry[^>]*>[\s\S]*?<svg[^>]+activity-scene[^>]+aria-hidden="true"/);
    expect(heading).toContain('aria-haspopup="dialog"');
    expect(heading).toContain('aria-expanded="false"');
    expect(heading).not.toContain('一键成卦');
  });
  it('separates meetings and items, counting only the selected day including completed items', () => {
    const html = render([task('open'), task('done', { completed: true }), task('deleted', { deletedAt: '2027-05-15T00:00:00Z' }), task('other', { date: '2027-05-16' })]);
    expect(headings(html)).toEqual(['会议1', '事项2']);
    expect(html).toContain('aria-label="事项"');
    expect(html).not.toContain('合成事项 deleted');
    expect(html).not.toContain('合成事项 other');
    expect(html).toContain('aria-label="新增待办"');
  });
  it('hides the meetings category when the day has no meetings', () => {
    const html = render([], { ...ready, meetings: [] });
    expect(headings(html)).toEqual(['事项0']);
    expect(html).not.toContain('aria-label="会议"');
    expect(html).toMatch(/<div class="day-empty"[^>]*aria-label="暂无待办"[^>]*><svg[^>]+data-empty-art="tasks"/);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('>暂无待办<');
  });
  it('keeps the empty illustration inside items even when there are meetings', () => {
    const html = render([task('deleted', { deletedAt: '2027-05-15T00:00:00Z' }), task('other', { date: '2027-05-16' })]);
    expect(headings(html)).toEqual(['会议1', '事项0']);
    expect(html).toMatch(/<section class="day-group day-items"[\s\S]*<svg[^>]+data-empty-art="tasks"/);
    expect(html).toContain('aria-label="新增待办"');
  });
  it.each([false, true])('keeps saved records instead of an empty illustration (completed: %s)', completed => {
    const html = render([task('visible', { completed })]);
    expect(html).not.toContain('data-empty-art="tasks"');
    expect(html).not.toContain('暂无待办');
    expect(html).toContain('合成事项 visible');
  });
  it('hides meetings for the selected day even if another day has meetings', () => {
    const html = render([task('open')], { ...ready, meetings: ready.meetings.map(meeting => ({ ...meeting, start: '2027-05-16T09:00:00+08:00', end: '2027-05-16T10:00:00+08:00' })) });
    expect(headings(html)).toEqual(['事项1']);
    expect(html).not.toContain('aria-label="会议"');
  });
  it.each(['notDetermined', 'denied', 'error', 'unsupported'] as const)('hides the meetings category when calendar status is %s', status => {
    const html = render([task('open')], { ...ready, status, meetings: [], message: '合成日历状态' });
    expect(headings(html)).toEqual(['事项1']);
    expect(html).not.toContain('合成日历状态');
    expect(html).not.toContain('aria-label="会议"');
  });
  it('does not display stale meeting counts while loading', () => {
    const html = render([], ready, true);
    expect(headings(html)).toEqual(['事项0']);
    expect(html).not.toContain('正在同步会议');
    expect(html).not.toContain('合成会议');
  });
});
