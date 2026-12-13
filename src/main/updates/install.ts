import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { download, safeEntry, UpdateError, type FetchUpdate, type Progress, type Release } from './client';
import { launchSwap } from './swap';

const run = promisify(execFile);
const options = {maxBuffer: 8 * 1024 * 1024, timeout: 120_000};

export async function unpack(archive: string, directory: string, release: Release) {
  const list = await run('/usr/bin/tar', ['-tf', archive], options);
  const entries = list.stdout.trimEnd().split('\n');
  if (!entries.every(safeEntry) || !entries.includes('WorkDay.app/Contents/Info.plist'))
    throw new UpdateError('更新包目录不正确。');
  // macOS bsdtar rejects traversal through symlink parents by default. Never pass -P.
  await run('/usr/bin/tar', ['-xkf', archive, '--no-same-owner', '-C', directory], options);
  const staged = path.join(directory, 'WorkDay.app');
  if ((await fs.realpath(staged)) !== staged) throw new UpdateError('更新包位置异常。');
  const links = await run('/usr/bin/find', [staged, '-type', 'l', '-print0'], options);
  for (const link of links.stdout.split('\0').filter(Boolean)) {
    if (path.isAbsolute(await fs.readlink(link)) || !(await fs.realpath(link)).startsWith(staged + '/'))
      throw new UpdateError('更新包含无效的文件链接。');
  }
  const contents = path.join(staged,'Contents');
  const plist = path.join(contents,'Info.plist');
  const keys = {
    CFBundleIdentifier:'local.workday.desktop', CFBundleExecutable:'Electron',
    CFBundleVersion:release.version, CFBundleShortVersionString:release.version,
  };
  for (const [key, expected] of Object.entries(keys)) {
    const {stdout} = await run('/usr/libexec/PlistBuddy', ['-c','Print :' + key,plist], options);
    if (stdout.trim() !== expected) throw new UpdateError('应用标识或版本不匹配。');
  }
  const pkg = JSON.parse(await fs.readFile(path.join(contents,'Resources/app/package.json'),'utf8'));
  if (pkg.name !== 'workday' || pkg.version !== release.version || pkg.main !== 'dist/main/index.js')
    throw new UpdateError('应用内容与发布版本不符。');
  const binary = path.join(contents, 'MacOS/Electron');
  const {stdout} = await run('/usr/bin/file', ['-b', binary], options);
  if (!stdout.includes(release.arch === 'arm64' ? 'arm64' : 'x86_64'))
    throw new UpdateError('更新包没有对应的 Mac 架构。');
  await run('/usr/bin/codesign', ['--verify','--deep','--strict',staged], options);
  return staged;
}

interface Lock {
  reserveUpdate(): boolean;
  cancelUpdate(): void;
}

export function installedBundle() {
  if (process.platform !== 'darwin' || process.env.WORKDAY_DATA_DIR) return;
  const live = path.resolve(path.dirname(process.execPath), '../..');
  if (live === '/Applications/WorkDay.app' || live === path.join(os.homedir(),'Applications/WorkDay.app')) return live;
}

export async function stageUpdate(
  live: string | undefined, release: Release, request: FetchUpdate, progress: Progress, lock: Lock,
) {
  if (!live) throw new UpdateError('请从「应用程序」中的 WorkDay 启动后更新。');
  const directory = await fs.mkdtemp(path.join(path.dirname(live),'.workday-update-')).catch(() => {
    throw new UpdateError('无法写入应用目录，请检查权限和磁盘空间。');
  });
  let reserved = false;
  try {
    const archive = path.join(directory,'update.zip');
    await download(release,archive,request,progress);
    const staged = await unpack(archive,directory,release);
    await fs.unlink(archive);
    reserved = lock.reserveUpdate();
    if (!reserved) throw new UpdateError('有对话或任务正在运行，请等完成后重试更新。');
    await launchSwap(live,staged);
  } catch (error) {
    if (reserved) lock.cancelUpdate();
    await fs.rm(directory,{recursive:true,force:true}).catch(() => {});
    throw error;
  }
}
