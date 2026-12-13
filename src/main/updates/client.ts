import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { UpdateState } from '../../shared/updates';

const releases = 'https://github.com/luolin-ck/workday/releases';
const stable = z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/);
const manifest = z.object({
  version: stable,
  arch: z.enum(['arm64', 'x64']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive().max(512 * 1024 * 1024),
  notes: z.string().max(1000).trim(),
}).strict();

export type Release = z.infer<typeof manifest>;
export type FetchUpdate = (url: string, init: RequestInit) => Promise<Response>;
export type Progress = (percent: number) => void;
export class UpdateError extends Error {}

export function newer(candidate: string, current: string) {
  const a = stable.parse(candidate).split('.').map(Number);
  const b = stable.parse(current).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

async function* bytes(request: FetchUpdate, asset: string, limit: number, timeout: number) {
  const response = await request(releases + asset, {
    credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(timeout),
  });
  if (response.url) {
    const {origin} = new URL(response.url);
    if (!['https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(origin))
      throw new UpdateError('更新包来源不正确。');
  }
  if (!response.ok || !response.body) throw new UpdateError('暂时无法从 GitHub 获取更新，请稍后重试。');
  const reader = response.body.getReader();
  let count = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return;
      count += value.length;
      if (count > limit) throw new UpdateError('更新文件大小异常，已停止下载。');
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readRelease(arch: string, request: FetchUpdate): Promise<Release> {
  if (arch !== 'arm64' && arch !== 'x64') throw new UpdateError('当前架构暂不支持更新。');
  const chunks: Uint8Array[] = [];
  for await (const part of bytes(request, '/latest/download/WorkDay-mac-' + arch + '.json', 16384, 20000))
    chunks.push(part);
  const release = manifest.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (release.arch !== arch) throw new UpdateError('更新包与这台 Mac 的架构不匹配。');
  return release;
}

export async function download(release: Release, file: string, request: FetchUpdate, progress: Progress) {
  const {version, arch, size, sha256} = release;
  const asset = '/download/v' + version + '/WorkDay-' + version + '-mac-' + arch + '.zip';
  const hash = createHash('sha256');
  let total = 0, last = 0;
  const stream = async function* () {
    for await (const part of bytes(request, asset, size, 15 * 60_000)) {
      hash.update(part);
      total += part.length;
      const percent = Math.floor(total * 100 / size);
      if (percent !== last) progress(last = percent);
      yield part;
    }
  };
  await pipeline(stream(), createWriteStream(file, {flags:'wx', mode:0o600}));
  if (total !== size || hash.digest('hex') !== sha256)
    throw new UpdateError('更新包不完整或校验失败，已保留当前版本。');
}

export function safeEntry(name: string) {
  return name.startsWith('WorkDay.app/') && !name.includes('\\') &&
    !name.split('/').some(field => field === '..' || field === '.');
}

/** No URL, file name, or version supplied by the renderer is ever installed. */
export class UpdateClient {
  state: UpdateState;
  private running?: Promise<UpdateState>;
  constructor(
    private currentVersion: string,
    private latest: () => Promise<Release>,
    private stage: (release: Release, progress: Progress) => Promise<void>,
    private changed: (state: UpdateState) => void,
  ) {
    this.state = {currentVersion, status:'idle'};
  }
  private set(next: Omit<UpdateState,'currentVersion'>) {
    this.state = {currentVersion:this.currentVersion, ...next};
    this.changed(this.state);
    return this.state;
  }
  check() { return this.run(false); }
  install() { return this.run(true); }
  private run(install: boolean) {
    if (this.running) return this.running;
    if (this.state.status === 'installing' || (install && !this.state.version)) return Promise.resolve(this.state);
    this.running = this.refresh(install).finally(() => { this.running = undefined; });
    return this.running;
  }
  private async refresh(install: boolean) {
    const previous = this.state;
    let version = previous.version, notes = previous.notes;
    if (install) this.set({status:'downloading', version, progress:0});
    else if (!version) this.set({status:'checking'});
    try {
      // A card can stay open for days. Respect withdrawn releases and fetch the latest stable one.
      const release = await this.latest();
      if (!newer(release.version, this.currentVersion)) return this.set({status:'current'});
      ({version, notes} = release);
      if (!install) return this.set({status:'available', version, notes});
      this.set({status:'downloading', version, progress:0});
      await this.stage(release, progress => this.set({status:'downloading', version, progress}));
      return this.set({status:'installing', version});
    } catch (error) {
      if (!install && version) return previous;
      return this.set({status:'error', version, notes, error: error instanceof UpdateError ? error.message :
        install ? '下载或验证更新包失败，已保留当前版本。' : '无法检查更新，请检查网络后重试。'});
    }
  }
}
