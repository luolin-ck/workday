import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppService } from '../../src/main/service';
import { Credentials } from '../../src/main/storage/credentials';
import { Store } from '../../src/main/storage/store';

// Use a fresh profile with no account, model source, global skills or Electron.
async function withProfile<T>(dir: string, run: (service: AppService) => Promise<T>) {
  const store = await Store.open(path.join(dir, 'workday.sqlite'));
  const reads = vi.spyOn(store, 'projectTasks');
  const file = path.join(dir, 'backup.json');
  const cancel = async () => null;
  try {
    const credentials = new Credentials(path.join(dir, 'credentials.json'), {
      isEncryptionAvailable: () => false, encryptString: vi.fn(), decryptString: vi.fn()
    });
    await credentials.init();
    const service = new AppService(store, credentials, {
      openProject: cancel, openText: cancel, openSkill: cancel, openPlugin: cancel,
      openExternal: vi.fn(), openDirectory: vi.fn(), saveBackup: async () => file, openBackup: async () => file
    }, dir, undefined, { globalSkillRoot: null, globalHarnessRoot: null });
    try {
      await service.recover();
      const result = await run(service);
      const status = await service.call('mobile.link', { type: 'state' });
      expect(status).toMatchObject({ signedIn: false, enabled: false });
      for (const field of ['email', 'server', 'projectId', 'pairing', 'pending'] as const) {
        expect(status[field]).toBeUndefined();
      }
      expect(reads).not.toHaveBeenCalled();
      return result;
    } finally { await service.dispose(); }
  } finally {
    reads.mockRestore();
    store.close();
  }
}

it('keeps ordinary projects, tasks and backup recovery offline when mobile access is unused', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-standalone-'));
  const network = vi.fn().mockRejectedValue(new Error('Unexpected network request'));
  vi.stubGlobal('fetch', network);
  try {
    const { project, task, copy } = await withProfile(dir, async service => {
      expect((await service.call('state.get', {})).sources).toEqual([]);
      const project = await service.call('projects.save', { name: '本机项目', description: '', directory: dir });
      const fields = { projectId: project.id, title: '校对草稿', date: '2027-01-01', notes: '本地备注' };
      const created = await service.call('tasks.save', { ...fields, completed: false });
      const task = await service.call('tasks.save', {
        ...fields, id: created.id, expectedVersion: created.version, completed: true
      });
      expect(task.completed).toBe(true);
      const backup = await service.call('data.backup', {});
      const contents = await fs.readFile(backup!.path, 'utf8');
      expect(contents).not.toMatch(/"(?:mobile|mobileLink|accountId|deviceId|signedIn|pairing|token)"\s*:/);
      const preview = await service.call('data.validate', {});
      const copy = await service.call('data.restoreCopy', { token: preview!.token });
      return { project, task, copy };
    });
    for (const profile of [dir, copy.path]) {
      await withProfile(profile, async service => {
        const state = await service.call('state.get', {});
        expect(state.projects).toContainEqual(project);
        expect(state.tasks).toContainEqual(task);
      });
    }
    expect(network).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
