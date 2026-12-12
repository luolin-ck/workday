import { expect, it } from 'vitest';
import path from 'node:path';
import { backupSchemas } from '../../src/main/storage/backup-schema';
import { Store } from '../../src/main/storage/store';
import { fixture, identity } from '../fixtures/chat-service';

it('defaults to automatic recording and respects an existing local opt-out', async () => {
  const { service, store } = await fixture();
  expect(store.get('settings', 'knowledge-memory')).toBeUndefined();
  expect((await service.call('state.get', {})).autoMemoryEnabled).toBe(true);
  await store.transaction(() => store.put('settings', { id: 'knowledge-memory', enabled: false }));
  expect((await service.call('state.get', {})).autoMemoryEnabled).toBe(false);
  await service.call('knowledge.setAutoMemory', { enabled: true });
  expect((await service.call('state.get', {})).autoMemoryEnabled).toBe(true);
  expect(store.get('settings', 'knowledge-memory')).toEqual({ id: 'knowledge-memory', enabled: true });
  expect((await service.backup()).rows.settings).not.toContainEqual({ id: 'knowledge-memory', enabled: true });
  await service.call('knowledge.setAutoMemory', { enabled: false });
  expect((await service.call('state.get', {})).autoMemoryEnabled).toBe(false);
});

it('categorizes a legacy entry, preserves its category on older clients and allows moving or clearing it', async () => {
  const { service, store } = await fixture();
  const fields = { name: '测试约定', content: '先运行单元测试。', projectId: null };
  const legacy = { ...identity(), ...fields, removed: false };
  await store.transaction(() => store.put('knowledge', legacy));
  expect(backupSchemas.knowledge.parse(legacy)).toEqual(legacy);
  const edit = (version: number, extra: { category?: string | null }) =>
    service.call('knowledge.save', { ...fields, id: legacy.id, expectedVersion: version, ...extra });
  expect((await edit(1, { category: '  项目约定  ' })).category).toBe('项目约定');
  expect((await edit(2, {})).category).toBe('项目约定');
  expect((await edit(3, { category: '开发经验' })).category).toBe('开发经验');
  expect((await edit(4, { category: null })).category).toBeNull();
  await expect(edit(5, { category: '超'.repeat(81) })).rejects.toThrow('参数无效');
});

it('preserves categorized memory and its sources through a backup and manual edit', async () => {
  const { service, store, chat, backup, dir } = await fixture();
  const messageId = identity().id;
  const memory = {
    ...identity(), name: '发版规则', content: '每次发布前跑测试。', projectId: null, removed: false,
    category: '发布', memorySources: [{ conversationId: chat.id, messageId }]
  };
  expect(backupSchemas.knowledge.parse(memory)).toEqual(memory);
  await store.transaction(() => {
    store.put('knowledge', memory);
    store.put('messages', { id: messageId, conversationId: chat.id, requestId: identity().id, role: 'user',
      status: 'complete', content: memory.content, createdAt: memory.createdAt });
  });
  const saved = await service.call('knowledge.save', {
    id: memory.id, expectedVersion: 1, name: memory.name, projectId: null, content: '补一条说明。', category: '发布流程'
  });
  expect(saved.memorySources).toEqual(memory.memorySources);
  backup(path.join(dir, 'knowledge-backup.json'));
  await service.call('data.backup', {});
  const preview = await service.call('data.validate', {});
  const copy = await service.call('data.restoreCopy', { token: preview!.token });
  const restored = await Store.open(path.join(copy.path, 'workday.sqlite'));
  try {
    expect(restored.get('knowledge', memory.id)).toEqual(saved);
    expect(restored.get('settings', 'knowledge-memory')).toBeUndefined();
  }
  finally { restored.close(); }
});
