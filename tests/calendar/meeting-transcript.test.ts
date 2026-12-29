import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Transcript } from '../../src/renderer/meetings/Transcript';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { MeetingRecord } from '../../src/shared/meeting-records';
import type { Source } from '../../src/shared/types';
import { correctionOptions, displayedTurns, summaryTarget, transcriptPage } from '../../src/renderer/meetings/transcript-model';

vi.mock('@mantine/core', async original => ({
  ...await original<typeof import('@mantine/core')>(),
  Modal: ({ children }: { children: ReactNode }) => children
}));

const record: MeetingRecord = {
  id: 'demo', title: '讨论', meetingId: null, durationMs: 8000, startedAt: '', endedAt: null, version: 3,
  names: { '发言人 1': '小林' }, minutes: [], minutesStale: false, turns: [
    { kind: 'speech', id: 'one', speaker: '发言人 1', text: '确认日期 A', startMs: 0, endMs: 1000 },
    { kind: 'gap', id: 'gap', speaker: '', text: '暂停', startMs: 1000, endMs: 3000 },
    { kind: 'speech', id: 'two', speaker: '发言人 2', text: '日期 B', startMs: 3000, endMs: 8000 }
  ]
};

function render(fixture: MeetingRecord) {
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children:
    createElement(RuntimeContext.Provider, { value: { report: vi.fn() } as unknown as Runtime },
      createElement(Transcript, { record: fixture, onClose: vi.fn() })) }));
}

describe('meeting transcript', () => {
  const long = Array.from({ length: 1001 }, (_, i) => ({ ...record.turns[0], id: String(i), text: '原话 ' + i }));
  it('renders a bounded batch and flags affected minutes individually', () => {
    const html = render({ ...record, turns: long, endedAt: 'done', minutesStale: true, minutes: [
      { kind: '要点', text: '第一项', turnIds: ['0'], stale: true },
      { kind: '决定', text: '第二项', turnIds: ['800'] }
    ] });
    expect(html.match(/data-kind="speech"/g)).toHaveLength(80);
    expect(html).toContain('更晚');
    expect(html).not.toContain('原话 1000');
    expect(html.match(/>待更新</g)).toHaveLength(1);
  });
  it('follows new words, freezes the batch under a reader and centers citations across batch boundaries', () => {
    const tail = transcriptPage(long, null);
    expect(tail.entries.at(-1)?.id).toBe('1000');
    expect(tail.entries).toHaveLength(80);
    const extended = [...long, { ...long[0], id: 'next' }];
    expect(transcriptPage(extended, null).entries.at(-1)?.id).toBe('next');
    expect(transcriptPage(extended, tail.start).entries).toEqual(tail.entries);
    const context = transcriptPage(long, 0, '800');
    expect(context.entries.slice(39, 42).map(t => t.id)).toEqual(['799', '800', '801']);
    expect(transcriptPage([], 800).entries).toEqual([]);
    expect(transcriptPage(long.slice(0, 80), 80).entries).toHaveLength(80);
    // Merging on the frozen tail of 81 turns can make the pager disappear.
    expect(transcriptPage(long.slice(0, 80), 1).entries).toHaveLength(80);
    expect(transcriptPage(long.slice(0, 81), 80).entries.map(turn => turn.id)).toEqual(['80']);
    expect(transcriptPage(long, 0, '0').entries[0].id).toBe('0');
    expect(transcriptPage(long, 0, '1000').entries.at(-1)?.id).toBe('1000');
  });
  it('only splits unchanged final speech at a valid UTF-16 cursor and merges directly adjacent speech', () => {
    const line = { ...record.turns[0], text: 'A😀B' };
    const final = { ...record, endedAt: 'done', turns: [line, record.turns[2]] };
    const options = correctionOptions(final, line, line.text, 3);
    expect(options.at).toBe(3);
    expect(options.next).toEqual(record.turns[2]);
    for (const cursor of [0, 2, 4]) expect(correctionOptions(final, line, line.text, cursor).at).toBeNull();
    const whitespace = { ...line, text: ' 早 ' };
    expect(correctionOptions({ ...final, turns: [whitespace] }, whitespace, whitespace.text, 1).at).toBeNull();
    expect(correctionOptions(final, line, '已改', 1)).toEqual({ at: null, next: null });
    expect(correctionOptions({ ...final, endedAt: null }, line, line.text, 1)).toEqual({ at: null, next: null });
    const tooLong = { ...final, turns: [line, { ...record.turns[2], text: '长'.repeat(10000 - line.text.length) }] };
    expect(correctionOptions(tooLong, line, line.text, 1).next === null).toBe(true);
    for (const kind of ['gap', 'note'] as const) {
      const separate = { ...final, turns: [line, { ...record.turns[1], kind }, record.turns[2]] };
      expect(correctionOptions(separate, line, line.text, 1).next).toBeNull();
    }
  });
  it('allows only individual corrections for unknown speakers, with links back to evidence', () => {
    const fixture = { ...record, turns: [...record.turns, { ...record.turns[0], id: 'unclear', startMs: 9000, speaker: '未知发言人' }],
      minutes: [{ kind: '要点' as const, text: '确认日期 A', turnIds: ['one'] }] };
    const html = render(fixture);
    expect(html).toContain('aria-label="更改本场发言人姓名，小林"');
    expect(html).not.toContain('aria-label="更改本场发言人姓名，未知发言人"');
    expect(html).toContain('aria-label="修订 00:09"');
    expect(html).toContain('aria-label="查看原文 00:00"');
  });
  it('filters by stable speaker and visible name, preserving context for a referenced sentence', () => {
    expect(displayedTurns(record, '小林', '')).toEqual([record.turns[0]]);
    expect(displayedTurns(record, '日期', '发言人 2')).toEqual([record.turns[2]]);
    expect(displayedTurns(record, 'a', '发言人 1', 'two')).toEqual(record.turns);
    expect(displayedTurns(record, 'a', '发言人 1')).toEqual([record.turns[0]]);
  });

  it('binds explicit summary consent to an enabled default chat model and source version', () => {
    const source = { id: 's', name: '样例', models: [{ id: 'm', name: '测试' }], enabled: true, configVersion: 9, chatModelIds: ['m'] } as Source;
    const model = { sourceId: 's', modelId: 'm' };
    expect(summaryTarget([source], model)).toEqual({ model, source: '样例', name: '测试', configVersion: 9 });
    expect(summaryTarget([source], null)).toBeNull();
    expect(summaryTarget([{ ...source, protocol: 'codex-cli' }], model)).toBeNull();
    expect(summaryTarget([{ ...source, enabled: false }], model)).toBeNull();
    expect(summaryTarget([{ ...source, chatModelIds: [] }], model)).toBeNull();
  });
});
