import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DayTasks } from '../../src/renderer/calendar/calendar';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { RecordingContext, initialState } from '../../src/renderer/meetings/recording';
import { MeetingPackage, packageStatus } from '../../src/renderer/meetings/MeetingPackage';
import type { MeetingActive, MeetingState } from '../../src/shared/meeting-records';
import type { MeetingsResult } from '../../src/shared/types';

const date = '2026-12-01';
const meeting = { id: 'first', title: '现场讨论', start: date + 'T09:00:00+08:00', end: date + 'T10:00:00+08:00', allDay: false, startDate: null, endDate: null };
const ready: MeetingsResult = { startDate: date, endDate: '2026-12-31', status: 'ready', message: null, timezone: 'Asia/Shanghai', meetings: [meeting, { ...meeting, id: 'second', title: '第二场' }] };
const recording: MeetingActive = { id: 'record', meetingId: 'first', title: meeting.title, startedAt: meeting.start, endedAt: null,
  durationMs: 65000, version: 1, level: 0.5, device: '会议室麦克风', partial: '', status: 'recording' };

function render(state: Partial<MeetingState>, meetings = ready) {
  const runtime = { state: { tasks: [], projects: [], schedules: [], sources: [], runs: [] }, report: vi.fn() } as unknown as Runtime;
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children:
    createElement(RuntimeContext.Provider, { value: runtime }, createElement(RecordingContext.Provider, { value: {
      state: { ...initialState, ...state }, command: vi.fn(), request: vi.fn(), settings: vi.fn(), back: null,
      history: vi.fn(), focus: null, focused: vi.fn()
    } }, createElement(DayTasks, { date, weatherPreference: { mode: 'auto' }, meetings }))) }));
}

describe('meeting controls', () => {
  it.each([
    ['recording', ['暂停', '结束'], '继续'],
    ['paused', ['继续', '结束'], '暂停'],
    ['preparing', ['取消准备'], '结束'],
    ['interrupted', ['检查输入', '结束'], '暂停']
  ] as const)('keeps controls for %s unique and disables recording a second meeting', (status, available, unavailable) => {
    const html = render({ active: { ...recording, status } });
    for (const action of available) expect(html.split('aria-label="' + action + '"')).toHaveLength(2);
    expect(html).not.toContain('aria-label="' + unavailable + '"');
    expect(html.match(/<button[^>]*data-meeting-record="second"[^>]*>/)?.[0]).toContain('disabled');
    if (status === 'recording') expect(html).toMatch(/会议室麦克风[\s\S]*01:05/);
  });

  it('keeps active controls when calendar rows disappear and prior text after package removal', () => {
    expect(render({ active: recording }, { ...ready, meetings: [] })).toContain('aria-label="结束"');
    const history = render({ records: [{ ...recording, endedAt: meeting.end }] });
    expect(history).toContain('aria-label="查看原文"');
    expect(history).toContain('data-meeting-record="first"');
  });

  it('uses the actual manifest size and handles unknown lengths', () => {
    expect(packageStatus({ ...initialState.pack, total: 398_120_976 })).toBe('未安装 · 约 398 MB');
    expect(packageStatus({ ...initialState.pack, total: 92_000_000 })).toBe('未安装 · 约 92 MB');
    expect(packageStatus({ ...initialState.pack, status: 'downloading', total: 92_000_000, bytes: 46_000_000 })).toBe('下载中 50% · 46 / 92 MB');
    expect(packageStatus({ ...initialState.pack, status: 'downloading' })).not.toMatch(/NaN|Infinity/);
  });
  function renderPack(pack: MeetingState['pack']) {
    const runtime = { state: { tasks: [], projects: [], schedules: [], sources: [], runs: [] }, report: vi.fn() } as unknown as Runtime;
    return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children:
      createElement(RuntimeContext.Provider, { value: runtime }, createElement(RecordingContext.Provider, { value: {
        state: { ...initialState, pack }, command: vi.fn(), request: vi.fn(), settings: vi.fn(), back: null,
        history: vi.fn(), focus: null, focused: vi.fn()
      } }, createElement(MeetingPackage, { focused: false }))) }));
  }
  it('shows one update action and keeps removal and retry available', () => {
    const pack = { ...initialState.pack, status: 'outdated' as const, total: 1_640_000_000 };
    const html = renderPack(pack);
    expect(html).toContain('待更新 · 约 1.64 GB');
    expect(html).toContain('>更新<');
    expect(html).toContain('>移除<');
    expect(html).not.toMatch(/下载并安装|标准版|高精度版/);
    expect(render({ pack })).toContain('aria-label="录制 · 需更新会议转写包"');
    const failure = renderPack({ ...pack, error: '下载失败' });
    expect(failure).toContain('更新失败');
    expect(failure).toContain('>重试<');
    expect(failure).toContain('>移除<');
    expect(packageStatus({ ...pack, status: 'downloading', bytes: 820_000_000 })).toContain('50% · 0.82 / 1.64 GB');
  });
  it('shows verification without an ineffective cancel action', () => {
    const html = renderPack({ ...initialState.pack, status: 'verifying' });
    expect(html).toContain('校验中');
    expect(html).not.toContain('取消');
  });
});
