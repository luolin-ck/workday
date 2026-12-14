import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Calendar } from '../../src/renderer/calendar/calendar';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { MeetingsResult } from '../../src/shared/types';

function render(status: MeetingsResult['status'], loading = false) {
  const runtime: Runtime = { state: { tasks: [], projects: [], conversations: [], sources: [], knowledge: [], skills: [], mcpServers: [], grants: [], plugins: [], drafts: [], schedules: [], runs: [], gitAccount: null, defaultModel: null,imageGeneration:{primary:null,fallback:null}, dataDirectory: '', appVersion: 'test' }, call: async () => { throw new Error('SSR must not query'); }, refresh: async () => {}, report: () => {}, go: () => {}, openChat: () => {}, browseProject: () => {} };
  const meetings: MeetingsResult = { startDate: '2026-09-27', endDate: '2026-11-08', timezone: 'Asia/Shanghai', status, message: status === 'ready' ? null : '合成连接状态', meetings: [] };
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children: createElement(RuntimeContext.Provider, { value: runtime }, createElement(Calendar, { date: '2026-10-15', onDate: () => {}, meetings, meetingsLoading: loading, onMeetingsRefresh: async () => {} })) }));
}

describe('one calendar refresh control for the calendar and meetings', () => {
  it.each([
    ['notDetermined', '申请读取钉钉会议'],
    ['ready', '同步钉钉会议'],
    ['denied', '合成连接状态'],
    ['restricted', '合成连接状态'],
    ['notFound', '合成连接状态'],
    ['ambiguous', '合成连接状态'],
    ['unsupported', '合成连接状态'],
    ['error', '合成连接状态'],
  ] as const)('keeps the same refresh and today actions when meetings are %s', (status, description) => {
    const html = render(status);
    const heading = html.slice(html.indexOf('class="calendar-title"'), html.indexOf('class="weekdays"'));
    const split = heading.indexOf('class="actions"');
    expect(split).toBeGreaterThan(0);
    const month = heading.slice(0, split);
    expect(month).toContain('aria-label="上个月"');
    expect(month).toContain('aria-label="下个月"');
    const actions = heading.slice(split);
    expect(actions.match(/<button\b/g)).toHaveLength(2);
    const button = actions.match(/<button[^>]*aria-label="刷新日历"[^>]*>/)?.[0];
    expect(button).toContain(`data-state="${status}"`);
    expect(button).toContain('aria-description=');
    expect(button).toContain(description);
    expect(button).not.toContain('disabled');
    expect(actions.indexOf('今天')).toBeGreaterThan(actions.indexOf('刷新日历'));
  });
  it('prevents another click while meetings are synchronizing', () => {
    const html = render('ready', true);
    const control = html.match(/<button[^>]*aria-label="刷新日历"[^>]*>/)?.[0];
    expect(control).toBeDefined();
    expect(control).toContain('disabled');
    expect(control).toContain('aria-busy="true"');
    expect(control).toContain('data-state="loading"');
  });
});
