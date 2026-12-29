import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ReplyFlow } from '../../src/renderer/chat/TurnActivity';
import { inlineToolMessages } from '../../src/renderer/chat/chat-attempts';
import { emptyContext, type LocalMeeting } from '../../src/shared/types';
import { done, fixture } from '../fixtures/chat-service';

const tool = 'workday_meeting_create';
const title = '项目复盘';
const offered = (f: Awaited<ReturnType<typeof fixture>>) => f.host.nativeTurns.at(-1)?.tools.some(t => t.name === tool);

it.each(['responses', 'chat-completions', 'codex-cli'] as const)('creates one local meeting from a %s chat and shows the saved title', async protocol => {
  const f = await fixture();
  const source = await f.service.call('sources.save', protocol === 'codex-cli'
    ? { name: 'Local', protocol, baseUrl: '', models: [] }
    : { name: 'API', protocol, baseUrl: 'https://meeting.invalid/v1', models: [{ id: 'mock', name: 'Mock', supportsTools: true }] });
  const model = { sourceId: source.id, modelId: protocol === 'codex-cli' ? 'codex-default' : 'mock' };
  const details = { title, attendees: '小林、小夏', location: '松竹厅', notes: '梳理上线问题' };
  const receipts: Pick<LocalMeeting, 'id' | 'title' | 'start' | 'end'>[] = [];
  let start!: DateTime;
  f.response(async turn => {
    if (!offered(f)) return turn.onDelta('当前无法创建会议。');
    const time = JSON.parse(await turn.onTool(randomUUID(), 'workday_time', {}));
    start = DateTime.fromISO(time.date, { zone: time.timezone }).plus({ days: 1 }).set({ hour: 15 });
    const args = { ...details, start: start.toISO()!, end: start.plus({ minutes: 30 }).toISO()! };
    receipts.push(JSON.parse(await turn.onTool(randomUUID(), tool, args)));
    const replay = { ...args, start: start.toUTC().toISO()!, end: start.toUTC().plus({ minutes: 30 }).toISO()! };
    receipts.push(JSON.parse(await turn.onTool(randomUUID(), tool, replay)));
    await turn.onDelta('已安排项目复盘。');
  });
  const sent = await f.service.call('chat.send', { conversationId: f.chat.id, model, context: emptyContext(),
    text: '明天下午三点和小林、小夏在松竹厅开半小时项目复盘，梳理上线问题。' });
  await done(f, sent);
  expect(receipts).toHaveLength(2);
  const offer = f.host.nativeTurns.find(turn => turn.tools.some(t => t.name === tool))!;
  expect(offer.route.protocol).toBe(protocol);
  expect(offer.tools.find(t => t.name === tool)).toMatchObject({ effect: 'external',
    parameters: { required: ['title', 'start', 'end'], additionalProperties: false } });
  expect(offer.instructions + JSON.stringify(offer.nativeHistory)).toContain('`workday_meeting_create`');
  expect(receipts[0]).toEqual(receipts[1]);
  expect(receipts[0]).toEqual({ id: expect.any(String), title, start: expect.any(String), end: expect.any(String) });
  expect(Date.parse(receipts[0].start)).toBe(start.toMillis());
  expect(Date.parse(receipts[0].end)).toBe(start.plus({ minutes: 30 }).toMillis());
  const saved = f.store.list<LocalMeeting>('localMeetings');
  expect(saved).toMatchObject([{ ...details, id: receipts[0].id }]);
  expect(f.store.list('schedules')).toHaveLength(0);
  expect(f.store.list('tasks')).toHaveLength(0);
  const backup = await f.service.backup();
  await f.service['validateBackup'](backup);
  expect(backup.rows.localMeetings).toEqual(saved);
  const history = await f.service.call('conversations.history', { id: f.chat.id });
  const message = inlineToolMessages(history).find(m => m.role === 'assistant')!;
  expect(renderToStaticMarkup(createElement(ReplyFlow, { message }))).toContain('已创建会议 · 项目复盘');
});

it('refuses incomplete or invalid times and never grants meeting creation to scheduled runs or component editors', async () => {
  const f = await fixture();
  const start = '2030-05-04T10:00:00+08:00', end = '2030-05-04T10:30:00+08:00';
  const receipts: unknown[] = [];
  f.response(async turn => {
    if (!offered(f)) return turn.onDelta('当前无法创建会议。');
    for (const invalid of [{ start: start.slice(0, 19), end }, { start: end, end: start }])
      receipts.push(JSON.parse(await turn.onTool(randomUUID(), tool, { ...invalid, title })));
    await turn.onDelta('需要确认会议时间。');
  });
  const sent = await f.service.call('chat.send', { conversationId: f.chat.id, model: f.model, text: '安排项目复盘', context: emptyContext() });
  await done(f, sent);
  expect(receipts).toEqual(Array(2).fill({ applied: false, error: { code: 'INVALID', message: expect.any(String) } }));
  type Request = Parameters<typeof f.service['runtimeTools']>[0];
  const request = f.store.get<Request>('requests', sent.requestId)!;
  const component = { kind: 'skill', intent: 'create', generation: 'mock', capabilityKey: 'mock',
    capabilityVersion: 1, capabilityDigest: 'mock' } as const;
  for (const altered of [{ ...request, scopeType: 'schedule' as const }, { ...request, component }]) {
    expect(f.service['runtimeTools'](altered).map(t => t.name)).not.toContain(tool);
    await expect(f.service['businessTool'](altered, tool, { title, start, end }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'PERMISSION' });
  }
  expect(f.store.list('localMeetings')).toHaveLength(0);
});
