import {afterEach, describe, expect, it, vi} from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {planSwap, performSwap} from '../../src/main/updates/swap';

const {execFile, pause} = vi.hoisted(() => ({execFile: vi.fn(), pause:vi.fn()}));
vi.mock('node:child_process', () => ({execFile, spawn:vi.fn()}));
vi.mock('node:timers/promises', () => ({setTimeout:pause}));
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => fs.rm(root, {recursive: true, force: true})));
});

async function fixture() {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-swap-test-')));
  roots.push(home);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  const parent = path.join(home, 'Applications');
  await fs.mkdir(parent);
  const dir = await fs.mkdtemp(path.join(parent, '.workday-update-'));
  const live = path.join(parent, 'WorkDay.app');
  const staged = path.join(dir, 'WorkDay.app');
  for (const [folder, version] of [[live, 'old'], [staged, 'new']]) {
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'version'), version);
  }
  const plan = await planSwap(live, staged);
  const read = (folder = live) => fs.readFile(path.join(folder, 'version'), 'utf8');
  const ops = {
    waitForExit: vi.fn(async () => true),
    verify: vi.fn(async (_bundle: string) => {}),
    inUse: vi.fn(async () => false),
    start: vi.fn(async (): Promise<'ready'|'exited'|'pending'> => 'ready'),
    reopen: vi.fn(async () => {}),
  };
  return {home, dir, live, staged, plan, read, ops};
}

async function registrationFixture({platform='darwin', isolated=false, fail=false} = {}) {
  pause.mockReset().mockResolvedValue(undefined);
  const {live, dir, plan:{rollback}} = await fixture();
  const commands: string[][] = [];
  const plist = (app: string) => path.join(app,'Contents/Info.plist');
  for (const app of [live,rollback]) {
    await fs.mkdir(path.dirname(plist(app)), {recursive:true});
    await fs.writeFile(plist(app), 'local.workday.desktop');
  }
  execFile.mockReset().mockImplementation((file, args, options, callback) => {
    if (file === '/usr/libexec/PlistBuddy') {
      void fs.readFile(args[2], 'utf8').then(stdout => callback(null,{stdout}), callback);
    } else if (file.endsWith('/lsregister')) {
      commands.push(args);
      callback(fail ? Error('Registry unavailable') : null,{stdout:''});
    } else callback(Error('Unexpected command'));
  });
  vi.stubGlobal('process', Object.create(process, {
    platform:{value:platform}, execPath:{value:path.join(live,'Contents/MacOS/Electron')},
    env:{value:{...process.env, WORKDAY_DATA_DIR:isolated ? dir : undefined}},
    argv:{value:[process.execPath,'--workday-update-ready=' + path.basename(dir)]},
  }));
  vi.resetModules();
  const swap = await import('../../src/main/updates/swap');
  return {live, rollback, dir, plist, commands, swap};
}

describe('installed WorkDay registration', () => {
  it('signals readiness first, then lets the old helper finish before removing its registration', async () => {
    const {live, rollback, dir, commands, swap} = await registrationFixture();
    const marker=path.join(dir,'ready');
    const callsDuringCleanup: string[][] = [];
    pause.mockImplementationOnce(async () => {
      expect(await fs.readFile(marker,'utf8')).toBe('ok');
      await swap.confirmUpdateReady();
      callsDuringCleanup.push(...commands);
    }).mockImplementationOnce(async () => {
      callsDuringCleanup.push(...commands);
      await fs.unlink(marker); // Older helpers can leave the update directory behind.
    });
    await swap.confirmUpdateReady();
    expect(callsDuringCleanup).toEqual([]);
    expect(await fs.stat(marker).catch(() => null)).toBeNull();
    expect(pause.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(commands).toEqual([['-u',rollback],['-f',live]]);
  });
  it.each(['live','rollback'] as const)('ignores a replacement %s bundle while waiting for updater cleanup', async which => {
    const {live, rollback, dir, commands, swap} = await registrationFixture();
    pause.mockImplementationOnce(async () => {
      const target=which==='live'?live:rollback;
      await fs.rename(target,target+'.original');
      await fs.cp(target+'.original',target,{recursive:true});
      await fs.unlink(path.join(dir,'ready'));
    });
    await swap.confirmUpdateReady();
    expect(commands).toEqual([]);
  });
  it('refreshes the running app even when started by the old update helper', async () => {
    const {live, rollback, dir, commands, swap} = await registrationFixture();
    await swap.confirmUpdateReady();
    await swap.confirmUpdateReady();
    expect(await fs.readFile(path.join(dir,'ready'),'utf8')).toBe('ok');
    expect(pause.mock.calls.reduce((total,[ms]) => total+ms,0)).toBeLessThanOrEqual(16000);
    expect(commands).toEqual([['-u',rollback],['-f',live]]);
  });
  it('still registers the live app and confirms startup when LaunchServices fails', async () => {
    const {live, rollback, dir, commands, swap} = await registrationFixture({fail:true});
    await swap.confirmUpdateReady();
    expect(await fs.readFile(path.join(dir,'ready'),'utf8')).toBe('ok');
    expect(commands).toEqual([['-u',rollback],['-f',live]]);
  });
  it.each([{platform:'linux'}, {isolated:true}])('skips registration outside normal Mac installs (%o)', async options => {
    const {live, swap} = await registrationFixture(options);
    await swap.refreshInstalledRegistration(live);
    expect(execFile).not.toHaveBeenCalled();
  });
  it('ignores non-installation paths and unrelated live apps', async () => {
    const {live, rollback, commands, plist, swap} = await registrationFixture();
    await swap.refreshInstalledRegistration(rollback);
    expect(execFile).not.toHaveBeenCalled();
    await fs.writeFile(plist(live),'other.app');
    await swap.refreshInstalledRegistration(live);
    expect(commands).toEqual([]);
  });
  it.each(['missing','unrelated','linked bundle','linked plist'])('never unregisters a %s rollback', async kind => {
    const {live, rollback, commands, plist, swap} = await registrationFixture();
    if (kind === 'missing') await fs.rm(rollback,{recursive:true});
    else if (kind === 'unrelated') await fs.writeFile(plist(rollback),'other.app');
    else {
      const item = kind === 'linked bundle' ? rollback : plist(rollback);
      await fs.rename(item,item + '.original');
      await fs.symlink(item + '.original',item);
    }
    await swap.refreshInstalledRegistration(live);
    expect(commands).toEqual([['-f',live]]);
  });
  it('leaves both paths alone if the live app is a symbolic link', async () => {
    const {live, commands, swap} = await registrationFixture();
    await fs.rename(live,live + '.original');
    await fs.symlink(live + '.original',live);
    await swap.refreshInstalledRegistration(live);
    expect(commands).toEqual([]);
  });
});

describe('WorkDay macOS staged swap', () => {
  it('waits for a clean exit and retains one hidden previous bundle after startup', async () => {
    const {live, staged, plan, read, ops} = await fixture();
    const events: string[] = [];
    ops.waitForExit.mockImplementation(async () => { events.push('exit:'+await read()); return true; });
    ops.verify.mockImplementation(async file => { events.push('check:'+await read(file)); });
    ops.start.mockImplementation(async () => { events.push('boot:'+await read()); return 'ready'; });
    await performSwap(plan, ops);
    expect(events[0]).toBe('exit:old');
    expect(events).toContain('check:new');
    expect(events.at(-1)).toBe('boot:new');
    expect(await read(live)).toBe('new');
    expect(await read(plan.rollback)).toBe('old');
    expect(plan.rollback).toMatch(/\.noindex$/);
    await expect(fs.stat(staged)).rejects.toMatchObject({code:'ENOENT'});
    expect(ops.reopen).not.toHaveBeenCalled();
  });
  it('never moves either app while the parent or another instance is active', async () => {
    const {staged, plan, read, ops} = await fixture();
    ops.waitForExit.mockResolvedValueOnce(false);
    await performSwap(plan, ops);
    ops.inUse.mockResolvedValue(true);
    await performSwap(plan, ops);
    expect(await read()).toBe('old');
    expect(await read(staged)).toBe('new');
    expect(ops.start).not.toHaveBeenCalled();
    expect(ops.reopen).not.toHaveBeenCalled();
  });
  it.each(['exited','exception','signature'])('restores and reopens the previous version on %s', async failure => {
    const {plan, read, ops} = await fixture();
    if (failure === 'signature') ops.verify.mockRejectedValueOnce(Error('invalid signature'));
    else if (failure === 'exception') ops.start.mockRejectedValueOnce(Error('failed to open'));
    else ops.start.mockResolvedValueOnce('exited');
    ops.reopen.mockImplementation(async () => { expect(await read()).toBe('old'); });
    await expect(performSwap(plan, ops)).rejects.toThrow();
    expect(await read()).toBe('old');
    expect(ops.reopen).toHaveBeenCalledTimes(1);
  });
  it('preserves a slow but running successor and its rollback copy',async () => {
    const {plan, ops, read} = await fixture();
    ops.start.mockResolvedValue('pending');
    await performSwap(plan, ops);
    expect(await read()).toBe('new');
    expect(await read(plan.rollback)).toBe('old');
    expect(ops.reopen).not.toHaveBeenCalled();
  });
  it('rejects arbitrary paths, aliases, symlinks and shared staging directories', async () => {
    const {live, dir, staged, home} = await fixture();
    await expect(planSwap(path.join(home, 'WorkDay.app'), staged)).rejects.toThrow();
    await expect(planSwap(live, live)).rejects.toThrow();
    await expect(planSwap(live, dir+'/../'+path.basename(dir)+'/WorkDay.app')).rejects.toThrow();
    await fs.chmod(dir, 0o777);
    await expect(planSwap(live, staged)).rejects.toThrow();
    await fs.chmod(dir, 0o700);
    await fs.rename(staged, staged+'.moved');
    await fs.symlink(staged+'.moved', staged);
    await expect(planSwap(live, staged)).rejects.toThrow();
  });
  it('does not trust an existing ready marker from the staging directory', async () => {
    const {dir, live, staged} = await fixture();
    await fs.writeFile(path.join(dir, 'ready'), 'ok');
    await expect(planSwap(live, staged)).rejects.toThrow();
  });
  it('keeps the prior backup on failure and rotates it after a healthy launch', async () => {
    const {live, staged, plan, read, ops} = await fixture();
    await fs.mkdir(plan.rollback);
    await fs.writeFile(path.join(plan.rollback, 'version'), 'older');
    const withBackup = await planSwap(live, staged);
    ops.start.mockResolvedValueOnce('exited');
    await expect(performSwap(withBackup, ops)).rejects.toThrow();
    expect(await read()).toBe('old');
    expect(await read(withBackup.rollback)).toBe('older');
    await performSwap(withBackup, ops);
    expect(await read()).toBe('new');
    expect(await read(withBackup.rollback)).toBe('old');
    expect(await fs.readdir(path.dirname(staged))).toEqual([]);
  });
  it('does not touch a new occupant of the live path',async () => {
    const {live, plan, ops, read} = await fixture();
    ops.waitForExit.mockImplementation(async () => {
      await fs.rename(live, live+'.moved');
      await fs.mkdir(live);
      await fs.writeFile(path.join(live,'version'), 'other');
      return true;
    });
    await expect(performSwap(plan, ops)).rejects.toThrow();
    expect(await read()).toBe('other');
    expect(ops.reopen).not.toHaveBeenCalled();
  });
  it('rechecks both identities after waiting for shutdown',async () => {
    const {plan, staged, ops, read} = await fixture();
    ops.waitForExit.mockImplementation(async () => {
      await fs.rename(staged, staged+'.moved');
      await fs.mkdir(staged);
      return true;
    });
    await expect(performSwap(plan, ops)).rejects.toThrow();
    expect(await read()).toBe('old');
    expect(ops.start).not.toHaveBeenCalled();
  });
});
