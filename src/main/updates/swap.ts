import {execFile, spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';

const run = promisify(execFile);
const registry = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const executable = 'Contents/MacOS/Electron';
const updateDir = /^\.workday-update-[a-zA-Z0-9_-]{6,64}$/;
const bootFlag = '--workday-update-ready=';
const helperFlag = '--workday-update-helper';
const bundle = path.resolve(path.dirname(process.execPath), '../..');

interface SwapOperations {
  waitForExit(): Promise<boolean>;
  verify(bundle: string): Promise<void>;
  inUse(): Promise<boolean>;
  start(): Promise<'ready' | 'exited' | 'pending'>;
  reopen(): Promise<void>;
}

function validLive(live: string) {
  return live === '/Applications/WorkDay.app' || live === path.join(os.homedir(), 'Applications/WorkDay.app');
}

function rollbackPath(live: string) {
  return path.join(path.dirname(live), '.workday-rollback-' + process.getuid?.() + '.noindex');
}

// WorkDay keeps the executable name Electron, so app.isPackaged can be false in a release.
export function installedBundle(appPath: string) {
  if (process.platform !== 'darwin' || process.env.WORKDAY_DATA_DIR || !validLive(bundle)) return;
  if (process.execPath === path.join(bundle, executable) &&
      appPath === path.join(bundle, 'Contents/Resources/app')) return bundle;
}

async function identity(dir: string, privateDir = false) {
  const info = await fs.lstat(dir, {bigint:true});
  if (!info.isDirectory() || await fs.realpath(dir) !== dir ||
      (privateDir && (Number(info.uid) !== process.getuid?.() || (Number(info.mode) & 0o077)))) {
    throw Error('更新目录无效或权限不安全');
  }
  return info.dev + ':' + info.ino;
}
async function optionalIdentity(dir: string) {
  try { return await identity(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function planSwap(live: string, staged: string) {
  const parent = path.dirname(live);
  const dir = path.dirname(staged);
  if (!validLive(live) || !updateDir.test(path.basename(dir)) ||
      staged !== path.join(parent, path.basename(dir), 'WorkDay.app')) throw Error('更新包位置不正确');
  const rollback = rollbackPath(live);
  const [rootId, liveId, nextId, previousId] = await Promise.all([
    identity(dir, true), identity(live), identity(staged), optionalIdentity(rollback),
  ]);
  if ([liveId,nextId,previousId].some(id => id && id.split(':')[0] !== rootId.split(':')[0])) {
    throw Error('更新包必须与应用位于同一磁盘');
  }
  const entries = await fs.readdir(dir);
  if (entries.includes('ready') || entries.includes('retired.noindex')) throw Error('更新目录已被使用');
  return {live, staged, dir, rollback, rootId, liveId, nextId, previousId};
}
type SwapPlan = Awaited<ReturnType<typeof planSwap>>;

function fingerprint(plan: SwapPlan) {
  return JSON.stringify([plan.rootId, plan.liveId, plan.nextId, plan.previousId]);
}

// The helper owns only these specific paths. Never overwrite an app moved into place during shutdown.
async function move(source: string, target: string, expected: string) {
  if (await identity(source) !== expected || await optionalIdentity(target) !== null) {
    throw Error('更新期间应用路径发生变化');
  }
  await fs.rename(source, target);
}

export async function performSwap(plan: SwapPlan, ops: SwapOperations) {
  if (!await ops.waitForExit() || await ops.inUse()) return;
  const {live, staged, dir, rollback, previousId} = plan;
  const retired = path.join(dir, 'retired.noindex');
  let parked = false, saved = false, installed = false;
  try {
    const after = await planSwap(live, staged);
    if (fingerprint(after) !== fingerprint(plan)) throw Error('应用目录已变化');
    await ops.verify(staged);
    if (previousId) await ops.verify(rollback);
    if (await ops.inUse()) return;
    if (previousId) {
      await move(rollback, retired, previousId);
      parked = true;
    }
    await move(live, rollback, plan.liveId);
    saved = true;
    await move(staged, live, plan.nextId);
    installed = true;
    if (await ops.start() === 'exited') throw Error('新版启动失败');
  } catch (error) {
    if (await ops.inUse()) throw error;
    if (installed) await move(live, staged, plan.nextId);
    if (saved) await move(rollback, live, plan.liveId);
    if (parked && previousId) await move(retired, rollback, previousId);
    if (await identity(live) === plan.liveId) await ops.reopen();
    throw error;
  }
  if (parked && await identity(retired) === previousId) await fs.rm(retired, {recursive:true});
}

let exitMarker: string | undefined;
let confirmedReady = false;

/** Called on the main process's final quit event, after pending work and drafts have flushed. */
export function confirmUpdateExit() {
  if (!exitMarker) return;
  try { writeFileSync(exitMarker, 'ok', {flag:'wx', mode:0o600}); }
  catch { console.warn('WorkDay 未能确认正常退出，已停止更新。'); }
  exitMarker = undefined;
}

/** Called only after the trusted main renderer reports it is ready. */
export async function confirmUpdateReady() {
  const token = process.argv.find(arg => arg.startsWith(bootFlag))?.slice(bootFlag.length);
  if (confirmedReady || !token || !updateDir.test(token) || !validLive(bundle)) return;
  confirmedReady = true;
  const dir = path.join(path.dirname(bundle), token);
  const rootId = await identity(dir, true);
  await fs.writeFile(path.join(dir, 'ready'), 'ok', {flag:'wx', mode:0o600});
  if (process.platform !== 'darwin' || process.env.WORKDAY_DATA_DIR) return;
  // The old helper is still executing from the renamed rollback bundle. It
  // removes "ready" at the end of cleanup, even if it cannot remove the folder.
  const rollback = rollbackPath(bundle);
  const [liveId, previousId] = await Promise.all([identity(bundle), optionalIdentity(rollback)]);
  for (let i = 0; i < 60 && await optionalIdentity(dir) === rootId && await hasMarker(dir, 'ready'); i++) {
    await delay(250);
  }
  // Let the helper exit before LaunchServices forgets its executable.
  await delay(750);
  if (await optionalIdentity(bundle) !== liveId || await optionalIdentity(rollback) !== previousId) return;
  await refreshInstalledRegistration(bundle);
}

async function verifyIdentifier(app: string) {
  const plist = path.join(app, 'Contents/Info.plist');
  if (await fs.realpath(plist) !== plist || !(await fs.lstat(plist)).isFile()) throw Error('更新包标识文件无效');
  const {stdout} = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], {timeout:3000});
  if (stdout.trim() !== 'local.workday.desktop') throw Error('更新包应用标识不匹配');
}
async function verify(app: string) {
  await verifyIdentifier(app);
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {timeout:30000});
}
async function hasMarker(dir: string, name: string) {
  return await fs.readFile(path.join(dir,name), 'utf8').catch(() => '') === 'ok';
}
async function waitForExit(parent: number, plan: SwapPlan) {
  for (let i = 0; i < 300; i++) {
    try { process.kill(parent, 0); }
    catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH' &&
        await identity(plan.dir, true) === plan.rootId && await hasMarker(plan.dir, 'quit');
    }
    await delay(200);
  }
  return false;
}

async function register(live: string) {
  await run(registry, ['-f', live], {timeout:5000}).catch(() => {});
}

async function registrationIdentity(app: string) {
  try {
    const id = await identity(app);
    await verifyIdentifier(app);
    return id;
  } catch { return null; }
}

// Refresh only our two installation paths. LaunchServices is independent of screen recording consent.
export async function refreshInstalledRegistration(live: string) {
  if (process.platform !== 'darwin' || process.env.WORKDAY_DATA_DIR || !validLive(live)) return;
  const current = await registrationIdentity(live);
  if (!current) return;
  const rollback = rollbackPath(live);
  const previous = await registrationIdentity(rollback);
  if (previous && await identity(rollback).catch(() => null) === previous) {
    await run(registry, ['-u', rollback], {timeout:5000}).catch(() => {});
  }
  if (await identity(live).catch(() => null) === current) await register(live);
}

async function start(plan: SwapPlan): ReturnType<SwapOperations['start']> {
  await register(plan.live);
  const launch = spawn('/usr/bin/open', ['-n', '-W', plan.live, '--args', bootFlag + path.basename(plan.dir)], {
    stdio:'ignore',
  });
  let exited = false;
  launch.once('error', () => { exited = true; });
  launch.once('exit', () => { exited = true; });
  for (let i = 0; i < 300; i++) {
    if (await hasMarker(plan.dir, 'ready')) {
      launch.unref();
      return 'ready';
    }
    if (exited) return await hasMarker(plan.dir, 'ready') ? 'ready' : 'exited';
    await delay(200);
  }
  // A slow window must not be replaced underneath a running process.
  launch.unref();
  return 'pending';
}

async function running(...bundles: string[]) {
  const {stdout} = await run('/bin/ps', ['-axo', 'pid=,comm='], {maxBuffer:8*1024*1024, timeout:5000});
  const paths = new Set(bundles.map(dir => path.join(dir, executable)));
  return stdout.split('\n').some(line => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    return match && Number(match[1]) !== process.pid && paths.has(match[2]);
  });
}

function runtime(plan: SwapPlan, parent: number): SwapOperations {
  return {
    waitForExit: () => waitForExit(parent, plan),
    verify,
    inUse: () => running(plan.live, plan.staged, plan.rollback),
    start: () => start(plan),
    async reopen() {
      await refreshInstalledRegistration(plan.live);
      await run('/usr/bin/open', [plan.live]);
    },
  };
}

async function helper() {
  const parent = process.ppid;
  const token = process.argv[3];
  if (!process.send || !updateDir.test(token) || !validLive(bundle)) return;
  const plan = await planSwap(bundle, path.join(path.dirname(bundle),token,'WorkDay.app'));
  const ops = runtime(plan, parent);
  process.send(fingerprint(plan));
  try {
    await performSwap(plan, ops);
  } finally {
    if (await identity(plan.dir, true) === plan.rootId && !await running(plan.staged)) {
      if (await optionalIdentity(plan.staged) === plan.nextId) {
        await run(registry, ['-u', plan.staged], {timeout:5000}).catch(() => {});
        if (await optionalIdentity(plan.staged) === plan.nextId) await fs.rm(plan.staged, {recursive:true});
      }
      for (const marker of ['quit','ready']) await fs.unlink(path.join(plan.dir,marker)).catch(() => {});
      await fs.rmdir(plan.dir).catch(() => {});
    }
  }
}

if (require.main === module && process.env.ELECTRON_RUN_AS_NODE === '1' && process.argv[2] === helperFlag) {
  delete process.env.ELECTRON_RUN_AS_NODE;
  void helper().catch(() => { process.exitCode = 1; });
}

export async function launchSwap(live: string, staged: string): Promise<void> {
  if (process.platform !== 'darwin' || process.execPath !== path.join(live, executable) || exitMarker) {
    throw Error('请从「应用程序」中的 WorkDay 启动后更新');
  }
  const plan = await planSwap(live, staged);
  if ((await fs.readdir(plan.dir)).includes('quit')) throw Error('更新目录已被使用');
  await Promise.all([verify(live), verify(staged), ...(plan.previousId ? [verify(plan.rollback)] : [])]);
  await fs.access(path.dirname(live),fs.constants.W_OK);
  await new Promise<void>((resolve,reject) => {
    const child = spawn(process.execPath,[__filename,helperFlag,path.basename(plan.dir)],{
      detached:true, cwd:'/', stdio:['ignore','ignore','ignore','ipc'],
      env:{HOME:os.homedir(),PATH:'/usr/bin:/bin',ELECTRON_RUN_AS_NODE:'1'},
    });
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid && child.exitCode === null) child.kill();
      reject(Error('更新程序未能启动，当前版本已保留'));
    };
    const timer = setTimeout(fail,10000);
    child.once('error',fail);
    child.once('exit',fail);
    child.once('message', message => {
      if (settled || message !== fingerprint(plan) || !child.connected) return fail();
      settled = true;
      clearTimeout(timer);
      child.removeListener('exit',fail);
      child.removeListener('error',fail);
      child.disconnect();
      child.unref();
      exitMarker = path.join(plan.dir,'quit');
      resolve();
    });
  });
}
