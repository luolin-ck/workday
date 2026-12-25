import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {applyDelta} from './delta';
import { download, readDelta, safeEntry, UpdateError, type Delta, type FetchUpdate, type Progress, type Release } from './client';
import { launchSwap } from './swap';

const run = promisify(execFile);
const options = {maxBuffer: 8 * 1024 * 1024, timeout: 120_000};

function stageError(error: unknown, step: string) {
  if (error instanceof UpdateError) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC') return new UpdateError('磁盘空间不足，请腾出空间后重试。');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return new UpdateError(step + '失败，请检查应用目录的读写权限。');
  return new UpdateError(step + '失败，已保留当前版本。');
}

export async function unpack(archive: string, directory: string, release: Release) {
  const list = await run('/usr/bin/tar', ['-tf', archive], options);
  const entries = list.stdout.trimEnd().split('\n');
  if (!entries.every(safeEntry) || !entries.includes('WorkDay.app/Contents/Info.plist'))
    throw new UpdateError('更新包目录不正确。');
  // macOS bsdtar rejects traversal through symlink parents by default. Never pass -P.
  await run('/usr/bin/tar', ['-xkf', archive, '--no-same-owner', '-C', directory], options);
  return verifyBundle(path.join(directory,'WorkDay.app'),release);
}

async function verifyBundle(staged:string, release:Release) {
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
  await run('/usr/bin/codesign', ['--verify','--deep','--strict',staged], options)
    .catch(error => { throw stageError(error, '验证新版应用签名'); });
  return staged;
}

export async function stageDelta(live:string, directory:string, release:Release, delta:Delta,
  request:FetchUpdate, progress:Progress, signal?:AbortSignal) {
  signal?.throwIfAborted();
  const file=path.join(directory,'update.delta.gz');
  progress(0,'delta');
  await download(delta,file,request,percent=>progress(percent,'delta'),signal);
  const rebuilt=await applyDelta(live,file,directory,delta.treeSha256,signal);
  await fs.unlink(file);
  return verifyBundle(rebuilt,release);
}

interface Lock {
  reserveUpdate(): boolean;
  cancelUpdate(): void;
}

// Only staging failures may fall back. Never download again once the update
// lock is requested or an installer may have taken ownership of the directory.
export async function stageUpdate(
  live: string | undefined, currentVersion: string, release: Release,
  request: FetchUpdate, progress: Progress, lock: Lock, signal?: AbortSignal,
) {
  if (!live) throw new UpdateError('请从「应用程序」中的 WorkDay 启动后更新。');
  const workspace = () => fs.mkdtemp(path.join(path.dirname(live),'.workday-update-')).catch(() => {
    throw new UpdateError('无法写入应用目录，请检查权限和磁盘空间。');
  });
  let directory: string | undefined;
  let reserved = false;
  let step = '下载更新包';
  try {
    signal?.throwIfAborted();
    let staged:string | undefined;
    try {
      const delta = await readDelta(release,request);
      if (delta.from === currentVersion && delta.size < release.size) {
        directory = await workspace();
        staged = await stageDelta(live,directory,release,delta,request,progress,signal);
      }
    } catch {
      // A transport can abort independently. Only an application quit cancels the entire update.
      signal?.throwIfAborted();
      // A failed patch may leave a partial app. The full ZIP always gets a fresh directory.
      if (directory) await fs.rm(directory,{recursive:true,force:true}).catch(() => {});
    }
    if (!staged) {
      signal?.throwIfAborted();
      directory = await workspace();
      const archive = path.join(directory,'update.zip');
      progress(0,'full');
      await download(release,archive,request,percent=>progress(percent,'full'),signal);
      signal?.throwIfAborted();
      step = '解压并检查更新包';
      staged = await unpack(archive,directory,release);
      step = '清理更新包';
      await fs.unlink(archive);
    }
    signal?.throwIfAborted();
    step = '检查运行中的任务';
    reserved = lock.reserveUpdate();
    if (!reserved) throw new UpdateError('有对话或任务正在运行，请等完成后重试更新。');
    step = '启动更新程序';
    await launchSwap(live,staged);
  } catch (error) {
    if (reserved) lock.cancelUpdate();
    if (directory) await fs.rm(directory,{recursive:true,force:true}).catch(() => {});
    throw stageError(error, step);
  }
}
