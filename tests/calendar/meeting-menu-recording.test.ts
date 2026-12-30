import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MenubarView } from '../../src/renderer/calendar/menubar';
import { menuRecordingState } from '../../src/renderer/meetings/MenuRecording';
import { initialState } from '../../src/renderer/meetings/recording';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import type { MeetingActive } from '../../src/shared/meeting-records';

const active: MeetingActive = {
  id: 'record', meetingId: 'meeting', title: '现场讨论', startedAt: '2026-12-01T09:00:00+08:00',
  endedAt: null, durationMs: 65000, version: 1, level: 0.5, device: '会议室麦克风',
  partial: '最新半句', status: 'recording', speakerCount: 3
};
const preview = ['更早内容', '第一句', '第二句', '第三句'].map((text, i) =>
  ({ id: String(i), startMs: i * 21000, speaker: '发言人 ' + (1 + i % 2), text }));

function render(status: MeetingActive['status'] | null) {
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children:
    createElement(MenubarView, {
      snapshot: null, loading: false, error: '', selectedDate: '2026-12-09', now: new Date(active.startedAt),
      onSelect: vi.fn(), onRetry: vi.fn(), onOpen: vi.fn(), onNewMeeting: vi.fn(), onAdd: vi.fn(), onUpdate: vi.fn(),
      recording: { active: status ? { ...active, status } : null, preview, autoMinutes: true,
        pack: initialState.pack, error: '', busy: false, send: vi.fn() }
    }) }));
}

describe('recording preview in the menu bar', () => {
  it.each([
    ['recording', '暂停'], ['preparing', '取消准备'], ['paused', '继续'], ['interrupted', '检查输入']
  ] as const)('replaces both calendar panes, retaining controls while %s', (status, action) => {
    const html = render(status);
    expect(html).toContain('data-recording="true"');
    expect(html).toContain('class="menubar-agenda" hidden');
    expect(html).toContain('class="menubar-calendar-pane" hidden');
    expect(html).toContain('aria-label="' + action + '"');
    if (status !== 'preparing') expect(html).toContain('aria-label="结束"');
    if (status !== 'recording') expect(html).not.toContain('最新半句');
  });

  it('shows the full live transcript with speakers and recording times on an unrelated date', () => {
    const html = render('recording');
    expect(html).toMatch(/会议室麦克风.*输入音量.*01:05/);
    expect(html).toMatch(/实际发言人数.*value="3" selected/);
    expect(html).toMatch(/00:00.*发言人 1.*更早内容.*00:21.*发言人 2.*第一句.*第二句.*01:03.*第三句.*最新半句/);
  });

  it('keeps visible speech across level updates only for this session, clearing on hide or end', () => {
    const state = { ...initialState, active, preview };
    const tick = { ...state, revision: state.revision + 1, preview: null };
    expect(menuRecordingState(tick, false, state).preview).toBe(preview);
    expect(menuRecordingState(tick, true, state).preview).toBeUndefined();
    expect(menuRecordingState({ ...tick, active: { ...active, id: 'new' } }, false, state).preview).toBeUndefined();
    expect(menuRecordingState({ ...tick, active: { ...active, status: 'finishing' } }, false, state).preview).toBeUndefined();
    expect(menuRecordingState({ ...tick, preview: undefined }, false, state).preview).toBeUndefined();
    const waiting = menuRecordingState(tick, false);
    const ready = menuRecordingState(state, false, waiting);
    expect(ready.preview).toBe(preview);
    expect(ready.revision).toBe(tick.revision);
    expect(menuRecordingState(state, false, { ...waiting, active: null }).active).toBeNull();
  });

  it.each(['finishing', null] as const)('restores the selected calendar without any transcript while %s', status => {
    const html = render(status);
    expect(html).not.toMatch(/data-recording|menubar-recorder|menubar-agenda" hidden|menubar-calendar-pane" hidden|第三句|最新半句/);
    expect(html).toContain('2026-12-09 的会议与事项');
  });

  it('clears speech immediately when hidden, without losing the session or changing the incoming state', () => {
    const state = { ...initialState, active, preview };
    const hidden = menuRecordingState(state, true);
    expect(hidden.active).toMatchObject({ id: active.id, status: 'recording', partial: '' });
    expect(hidden.preview).toBeUndefined();
    expect(menuRecordingState(state, false).active?.partial).toBe('最新半句');
  });
});
