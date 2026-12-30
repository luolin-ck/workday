import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Transcript } from '../../src/renderer/meetings/Transcript';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { meetingCommand } from '../../src/main/meetings/commands';
import { initialState, RecordingContext } from '../../src/renderer/meetings/recording';
import type { MeetingActive, MeetingRecord } from '../../src/shared/meeting-records';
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

function render(fixture: MeetingRecord, active: MeetingActive | null = null) {
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children:
    createElement(RuntimeContext.Provider, { value: { report: vi.fn() } as unknown as Runtime },
      createElement(RecordingContext.Provider, { value: {
        state: { ...initialState, active }, command: vi.fn(), request: vi.fn(), settings: vi.fn(),
        history: vi.fn(), back: null, focus: null, focused: vi.fn()
      } }, createElement(Transcript, { record: fixture, onClose: vi.fn() }))) }));
}

describe('meeting transcript', () => {
  const active: MeetingActive = { ...record, status: 'recording', device: '麦克风', level: 0, partial: '' };
  const document: MeetingRecord = { ...record, endedAt: 'done', minutes: [
    { kind: '概览', text: '团队选定了试用日期，还需要确认后续安排。', turnIds: ['one', 'two'] },
    { kind: '议题', heading: '为何先小范围试用', text: '先收集反馈，再决定是否扩大范围。', turnIds: ['two'] },
    { kind: '逻辑图', text: '试用流程', steps: ['邀请试用', '汇总反馈', '评估下一步'], turnIds: ['two'] },
    { kind: '决定', text: '保留试用期。', turnIds: ['one'] },
    { kind: '行动项', text: '发出邀请。', turnIds: ['one'] },
    { kind: '行动项', text: '整理问题。', turnIds: ['two'] },
    { kind: '待确认', text: '扩大范围的日期。', turnIds: ['two'], stale: true }
  ] };
  it('distinguishes initial generation, regeneration, retry and progress in the footer', () => {
    expect(render(document)).toContain('>重新整理<');
    expect(render({ ...document, minutes: [] })).toContain('>AI 整理纪要<');
    expect(render({ ...document, minutesError: '本次整理失败' })).toContain('>重试整理<');
    expect(render({ ...document, generating: true })).toContain('>整理中…<');
  });
  it('opens a readable document with grouped actions, an ordered diagram and original sources', () => {
    const html = render(document).split('<article class="minutes-document"').at(-1)!;
    expect(html).toContain('aria-label="会议纪要"');
    expect(html).toContain('<h3>会议概览</h3>');
    expect(html).toContain('<h3>为何先小范围试用</h3>');
    expect(html.match(/<h3>行动项<\/h3>/g)).toHaveLength(1);
    expect(html).toContain('<figcaption>试用流程</figcaption>');
    expect(html).toMatch(/<ol class="minutes-flow".*邀请试用.*汇总反馈.*评估下一步.*<\/ol>/s);
    expect(html.match(/aria-label="查看原文 /g)).toHaveLength(8);
    expect(html).toContain('待更新');
    expect(html).not.toContain('原文摘录');
  });
  it('does not add a diagram when absent, render external content, or lose the last document on failure', () => {
    const html = render({ ...document, minutesError: '本次整理失败', minutes: [
      document.minutes[0], { kind: '议题', heading: '讨论', text: '<img src="private">', turnIds: ['gone'] }
    ] });
    expect(html).toContain('本次整理失败');
    expect(html).toContain('会议概览');
    expect(html).toContain('来源已移除');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img src="private">');
    expect(html).not.toContain('minutes-flow');
  });
  it('keeps old excerpts separate and waits for explicit AI generation', () => {
    const saved: MeetingRecord = { ...record, endedAt: 'done', minutes: [
      { kind: '要点', text: '一段旧原话', turnIds: ['one'] }
    ] };
    const html = render(saved);
    expect(html).toContain('<details class="minutes-excerpts"><summary>原文摘录</summary>');
    expect(html).toContain('一段旧原话');
    expect(html).toContain('「AI 整理纪要」');
    expect(html).not.toContain('minutes-document');
    expect(render({ ...saved, generating: true })).toContain('正在整理纪要');
    expect(render({ ...saved, minutes: [] })).toContain('「AI 整理纪要」');
    expect(render({ ...saved, turns: [{ ...record.turns[0], kind: 'note' }], minutes: [] })).not.toContain('「AI 整理纪要」');
    expect(render(record, active)).toContain('结束录制后');
  });
  it('accepts only a recording ID and an automatic or bounded speaker count', () => {
    const change = { type: 'speakerCount', id: 'c6d35343-414b-4529-aec6-5496255e315a', count: 0 };
    for (const count of [0, 1, 4, 8]) expect(meetingCommand.safeParse({ ...change, count }).success).toBe(true);
    for (const count of [-1, 1.5, 9, '2', null]) expect(meetingCommand.safeParse({ ...change, count }).success).toBe(false);
    expect(meetingCommand.safeParse({ ...change, id: 'invalid' }).success).toBe(false);
    expect(meetingCommand.safeParse({ ...change, names: [] }).success).toBe(false);
  });
  it('defaults to automatic and displays the chosen count when paused, separately from speaker filtering', () => {
    const html = render(record, active);
    expect(html).toContain('aria-label="实际发言人数"');
    expect(html).toContain('aria-label="筛选发言人"');
    expect(html).toMatch(/<option value="0" selected="">自动<\/option>/);
    for (let n = 1; n <= 8; n++) expect(html).toContain('value="' + n + '">' + n + ' 人</option>');
    const paused = render(record, { ...active, status: 'paused', speakerCount: 4 });
    expect(paused).toMatch(/<option value="4" selected="">4 人<\/option>/);
  });
  it('keeps a review failure with its own transcript instead of offering a new note', () => {
    expect(render({ ...record, endedAt: 'done', reviewIncomplete: true })).toContain('已保留实时结果');
    expect(render({ ...record, endedAt: 'done' })).not.toContain('已保留实时结果');
  });
  it('uses recording time in the transcript and citations after multiple pauses without changing stored offsets', () => {
    const paused = { ...document, durationMs: 6000, turns: [
      ...record.turns.slice(0,2),
      { ...record.turns[1], id:'gap2', startMs:4000, endMs:12000 },
      { ...record.turns[2], startMs:14000, endMs:15000 }
    ] };
    const html = render(paused);
    expect(html).toContain('aria-label="修订 00:04"');
    expect(html).toContain('aria-label="查看原文 00:04"');
    expect(html).not.toContain('00:14');
    expect(html).toContain('间隔 00:08');
    expect(paused.turns.at(-1)?.startMs).toBe(14000);
  });
  it('shows final processing and hides the count control outside the current recording', () => {
    const finishing = render(record, { ...active, status: 'finishing', partial:'缓存的临时文字' });
    expect(finishing).toContain('已停止收音');
    expect(finishing).not.toMatch(/识别中|等待发言|缓存的临时文字/);
    expect(render({...record,turns:[]}, {...active,status:'finishing'})).not.toContain('等待发言');
    for (const html of [finishing, render(record, { ...active, status: 'preparing' }),
      render({ ...record, id: 'other', endedAt: 'done' }, active), render({ ...record, endedAt: 'done' })]) {
      expect(html).not.toContain('实际发言人数');
    }
  });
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
    // The raw 9 s offset includes the two-second gap in this fixture.
    expect(html).toContain('aria-label="修订 00:07"');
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
