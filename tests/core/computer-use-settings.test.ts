import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { backupSchemas } from '../../src/main/storage/backup-schema';
import { Store } from '../../src/main/storage/store';
import { OPERATIONS } from '../../src/shared/api';
import { fixture } from '../fixtures/chat-service';

it('enables computer use for new and upgraded profiles without issuing any session grants', async () => {
  const { service, store } = await fixture();
  expect(store.get('settings', 'computer-use')).toBeUndefined();
  expect((await service.call('state.get', {})).computerUseEnabled).toBe(true);
  expect(service.computerUseEnabled()).toBe(true);
  expect(OPERATIONS).toContain('settings.computerUse');
  expect(store.list('grants')).toEqual([]);
  expect((await service.backup()).version).toBe(6);
});

it('revokes immediately before waiting for disk, persists the app-wide opt-out and supports re-enabling', async () => {
  const { service, store, dir } = await fixture();
  const revoke = vi.fn();
  service.desktopHost = { revoke, active: () => false, execute: vi.fn(), release: vi.fn() };
  const changes = vi.fn();
  service.subscribe(changes);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const writer = store.transaction(() => pending);
  const disabling = service.call('settings.computerUse', { enabled: false });
  const immediate = revoke.mock.calls.length;
  const disabled = service.computerUseEnabled();
  release();
  await writer;
  await expect(disabling).resolves.toBe(false);
  expect(immediate).toBe(1);
  expect(disabled).toBe(false);
  expect(service.computerUseEnabled()).toBe(false);
  expect(changes).toHaveBeenCalledWith({ type: 'stateChanged' });
  const reopened = await Store.open(path.join(dir, 'workday.sqlite'));
  try {
    expect(reopened.get('settings', 'computer-use')).toEqual({ id: 'computer-use', enabled: false });
  } finally { reopened.close(); }
  await expect(service.call('settings.computerUse', { enabled: true })).resolves.toBe(true);
  expect((await service.call('state.get', {})).computerUseEnabled).toBe(true);
  expect(store.list('grants')).toEqual([]);
  expect((await service.backup()).rows.settings.some(row => row.id === 'computer-use')).toBe(false);
});

it('rejects invalid settings and does not treat a malformed stored flag as permission', async () => {
  const { service, store } = await fixture();
  await store.transaction(() => store.put('settings', { id: 'computer-use', enabled: 'true' }));
  expect((await service.call('state.get', {})).computerUseEnabled).toBe(false);
  expect((await service.backup()).rows.settings).toContainEqual({ id: 'computer-use', enabled: false });
  for (const payload of [{}, { enabled: 1 }, { enabled: 'true' }, { enabled: true, windowId: 1 }]) {
    await expect(service.call('settings.computerUse', payload)).rejects.toThrow('参数无效');
  }
});

it('restores only an explicit opt-out and rejects attempts to smuggle grants through backups', async () => {
  const { service, backup, store, dir } = await fixture();
  await service.call('settings.computerUse', { enabled: false });
  const optOut = { id: 'computer-use', enabled: false };
  await store.transaction(() => store.put('settings', { ...optOut, windowId: 1 }));
  const saved = await service.backup();
  expect(saved.version).toBe(10);
  expect(saved.rows.settings).toContainEqual(optOut);
  expect(backupSchemas.settings.safeParse({ ...optOut, enabled: true }).success).toBe(false);
  expect(backupSchemas.settings.safeParse({ ...optOut, windowId: 1 }).success).toBe(false);
  backup(path.join(dir, 'desktop-backup.json'));
  await service.call('data.backup', {});
  const preview = await service.call('data.validate', {});
  const copy = await service.call('data.restoreCopy', { token: preview!.token });
  const restored = await Store.open(path.join(copy.path, 'workday.sqlite'));
  try {
    expect(restored.get('settings', 'computer-use')).toEqual(optOut);
    expect(restored.list('grants')).toEqual([]);
  } finally { restored.close(); }
});
