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

export async function* githubBytes(request: FetchUpdate, url: string, limit: number, kind: 'manifest' | 'archive' | 'api') {
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  // The small manifest has a fixed deadline. Archives only time out when the transfer stalls.
  const deadline = setTimeout(() => {
    controller.abort();
    void reader?.cancel().catch(() => {});
  }, kind === 'archive' ? 90_000 : 20_000);
  try {
    const response = await request(url, {
      credentials: 'omit', cache: 'no-store', signal: controller.signal,
      ...(kind === 'api' && {redirect:'error'}),
    });
    reader = response.body?.getReader();
    controller.signal.throwIfAborted();
    if (response.url) {
      const {origin} = new URL(response.url);
      const api = origin === 'https://api.github.com' && response.url === url;
      if (kind === 'api' ? !api : !api &&
          !['https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(origin))
        throw new UpdateError('更新包来源不正确。');
    }
    if (!response.ok || !reader) throw new UpdateError('暂时无法从 GitHub 获取更新，请稍后重试。');
    let count = 0;
    for (;;) {
      const {done, value} = await reader.read();
      controller.signal.throwIfAborted();
      if (done) return;
      if (!value.length) continue;
      if (kind === 'archive') deadline.refresh();
      count += value.length;
      if (count > limit) throw new UpdateError('更新文件大小异常，已停止下载。');
      yield value;
    }
  } catch (error) {
    if (controller.signal.aborted) throw new UpdateError(kind === 'archive'
      ? '下载已 90 秒无进展，请检查网络后重试。' : '检查更新超时，请检查网络后重试。');
    throw error;
  } finally {
    clearTimeout(deadline);
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export async function readRelease(arch: string, request: FetchUpdate): Promise<Release> {
  if (arch !== 'arm64' && arch !== 'x64') throw new UpdateError('当前架构暂不支持更新。');
  const chunks: Uint8Array[] = [];
  for await (const part of githubBytes(request, releases + '/latest/download/WorkDay-mac-' + arch + '.json', 16384, 'manifest'))
    chunks.push(part);
  const release = manifest.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (release.arch !== arch) throw new UpdateError('更新包与这台 Mac 的架构不匹配。');
  return release;
}

export async function download(release: Release, file: string, request: FetchUpdate, progress: Progress) {
  const {version, arch} = release;
  const asset = '/download/v' + version + '/WorkDay-' + version + '-mac-' + arch + '.zip';
  return downloadVerified(releases + asset, release, file, request, progress);
}

export async function downloadVerified(url: string, {size, sha256}: Pick<Release,'size'|'sha256'>,
  file: string, request: FetchUpdate, progress?: Progress) {
  const hash = createHash('sha256');
  let total = 0, last = 0;
  const stream = async function* () {
    for await (const part of githubBytes(request, url, size, 'archive')) {
      hash.update(part);
      total += part.length;
      const percent = Math.floor(total * 100 / size);
      if (progress && percent !== last) progress(last = percent);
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
  private checking?: Promise<UpdateState>;
  private installing?: Promise<UpdateState>;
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
  check() {
    if (this.installing) return this.installing;
    if (this.state.status === 'installing') return Promise.resolve(this.state);
    return this.checking ??= this.refresh(false).finally(() => { this.checking = undefined; });
  }
  install() {
    if (this.installing) return this.installing;
    if (!this.state.version || this.state.status === 'installing') return this.checking ?? Promise.resolve(this.state);
    // A background check can overlap a click on an already visible card.
    // Queue one install, but only if the check still offers an update.
    const pending = this.checking
      ? this.checking.then(state => state.version ? this.refresh(true) : state)
      : this.refresh(true);
    this.installing = pending.finally(() => { this.installing = undefined; });
    return this.installing;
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
