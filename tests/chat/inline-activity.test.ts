import { expect, it, vi } from 'vitest';
import { emptyContext, type Message } from '../../src/shared/types';
import { fixture, done } from '../fixtures/chat-service';
import { backupSchemas } from '../../src/main/storage/backup-schema';

it('replays public commentary, tools and the final answer in emission order from history and backup', async () => {
  const f = await fixture();
  const source = await f.service.call('sources.save', { name: 'Fixture', baseUrl: 'https://model.invalid/v1', models: [{ id: 'local', name: 'Local', supportsTools: true }] });
  const model = { sourceId: source.id, modelId: 'local' };
  const chat = await f.service.call('conversations.create', { model, projectId: null, date: null });
  // Hold the read after dispatch so reopening the transcript also exercises the pending receipt.
  let finishRead!: () => void;
  const gate = new Promise<void>(resolve => { finishRead = resolve; });
  const host = f.service as unknown as {businessTool(request:unknown,name:string,...args:unknown[]):Promise<unknown>};
  const runTool = host.businessTool.bind(host);
  vi.spyOn(host,'businessTool').mockImplementation(async (request,name,...args) => {
    if (name === 'workday_time') await gate;
    return runTool(request,name,...args);
  });
  f.response(async turn => {
    await turn.onDelta('先查当地时间。');
    await turn.onTool('clock', 'workday_time', {});
    await turn.onDelta('再查今天的待办。');
    await turn.onTool('tasks', 'workday_tasks_list', {});
    await turn.onDelta('今天没有待办。');
  });
  const sent = await f.service.call('chat.send', { conversationId: chat.id, text: '查时间和待办', model, context: emptyContext() });
  try {
    await vi.waitFor(async () => {
      const live = await f.service.call('conversations.history',{id:chat.id});
      expect(live.find(m=>m.toolCallId === 'clock')?.toolCalls?.[0].status).toBe('running');
      expect(live.find(m=>m.role === 'assistant')?.parts?.slice(-2)).toEqual([
        {type:'text',text:'先查当地时间。'},{type:'tool',id:'clock'}
      ]);
    },{timeout:10000});
    const inFlight = await f.service.backup();
    expect(inFlight.rows.messages.find((m:Message)=>m.toolCallId === 'clock').toolCalls[0].status).toBe('unknown');
  } finally { finishRead(); }
  await done(f, sent);
  const history = await f.service.call('conversations.history', { id: chat.id });
  const reply = history.find(m => m.role === 'assistant')!;
  expect(reply.content).toBe('今天没有待办。');
  // The tool-capable model can also read its system Skill before the first public sentence.
  const ordered = [
    { type: 'text', text: '先查当地时间。' }, { type: 'tool', id: 'clock' },
    { type: 'text', text: '再查今天的待办。' }, { type: 'tool', id: 'tasks' },
    { type: 'text', text: '今天没有待办。' }
  ];
  expect(reply.parts?.slice(-5)).toEqual(ordered);
  const backup = await f.service.backup();
  const saved = backupSchemas.messages.parse(backup.rows.messages.find((m: Message) => m.id === reply.id));
  expect(saved.parts).toEqual(reply.parts);
  expect(history.filter(m => m.toolCallId === 'tasks')).toHaveLength(1);
});
