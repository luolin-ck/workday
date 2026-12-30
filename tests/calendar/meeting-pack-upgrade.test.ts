import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingModels } from '../../src/main/meetings/pack';

vi.mock(import('node:fs'), async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

const oldWeight = 'Nemotron3Diarizer_fast.mlmodelc/weights/weight.bin';
const fixtureFile = (name: string) => ({
  name, url: 'https://example.org/' + name, size: name.length,
  sha: createHash('sha256').update(name).digest('hex')
});
const files = ['tokens.txt', 'extra.onnx', 'Nemotron3Diarizer_fast32.mlmodelc/weights/weight.bin']
  .map(fixtureFile);
const temp: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of temp.splice(0)) await fs.rm(dir, { force: true, recursive: true });
});

async function legacy() {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'workday-upgrade-'));
  temp.push(dir);
  const fetch = vi.fn(async (url: string) => new Response(files.find(f => f.url === url)!.name));
  const probe = vi.fn(async (_stage: string) => {});
  const models = new MeetingModels(dir, fetch, probe, files, true);
  const weight = path.join(models.root, oldWeight);
  const tokens = path.join(models.root, files[0].name);
  await fs.mkdir(path.dirname(weight), { recursive: true });
  await fs.writeFile(weight, 'old');
  await fs.writeFile(tokens, files[0].name);
  await models.init();
  return { models, fetch, probe, weight, tokens };
}

describe('single meeting pack upgrade', () => {
  it('streams every installed file in large blocks and rejects a same-size change on the next check', async () => {
    const { models } = await legacy();
    await models.install();
    const read = vi.mocked(createReadStream).mockClear();
    const { signal } = new AbortController();
    await models.verify(signal);
    expect(read.mock.calls).toEqual(files.map(file => [
      path.join(models.root, file.name), expect.objectContaining({ signal, highWaterMark: 1024 * 1024 })
    ]));
    const last = files.at(-1)!;
    await fs.writeFile(path.join(models.root, last.name), Buffer.alloc(last.size));
    await expect(models.verify()).rejects.toThrow('校验失败');
    expect(models.state.status).toBe('failed');
  });

  it('cancels a pending check before opening the first model and allows a fresh check', async () => {
    const { models } = await legacy();
    await models.install();
    const read = vi.mocked(createReadStream).mockClear();
    const cancel = new AbortController();
    const pending = models.verify(cancel.signal);
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
    expect(models.state.status).toBe('installed');
    await models.verify();
    expect(read).toHaveBeenCalledTimes(files.length);
  });

  it('waits for an explicit update, reuses valid bytes and swaps only after the probe', async () => {
    const { models, fetch, probe, weight } = await legacy();
    expect(models.state).toMatchObject({ status: 'outdated', version: '3' });
    await expect(models.verify()).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    probe.mockImplementationOnce(async stage => {
      expect(await fs.readFile(weight, 'utf8')).toBe('old');
      for (const f of files) expect(await fs.readFile(path.join(stage, f.name), 'utf8')).toBe(f.name);
    });
    await models.install();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(files.slice(1).map(f => f.url));
    expect(probe).toHaveBeenCalledOnce();
    expect(models.state.status).toBe('installed');
    await models.verify();
    await expect(fs.stat(weight)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(models.root + '.previous')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('updates a v2 pack only on request and downloads just the new speaker files', async () => {
    const { models: previous } = await legacy();
    await previous.install();
    const added = ['Embedding.mlmodelc/weights/weight.bin', 'plda-parameters.json'].map(fixtureFile);
    const fetch = vi.fn(async (url: string) => new Response(added.find(f => f.url === url)!.name));
    const probe = vi.fn(async () => {}).mockRejectedValueOnce(new Error());
    const upgraded = new MeetingModels(path.dirname(previous.root), fetch, probe, [...files, ...added], true);
    await upgraded.init();
    expect(upgraded.state).toMatchObject({ status: 'outdated', version: '3' });
    expect(fetch).not.toHaveBeenCalled();
    await expect(upgraded.verify()).rejects.toThrow();
    await upgraded.install();
    expect(upgraded.state.status).toBe('outdated');
    await previous.verify();
    await expect(fs.stat(path.join(previous.root, added[0].name))).rejects.toMatchObject({ code: 'ENOENT' });
    await upgraded.install();
    await upgraded.verify();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(added.map(file => file.url));
    expect(probe).toHaveBeenCalledTimes(2);
    await fs.unlink(path.join(upgraded.root, added[1].name));
    await upgraded.init();
    expect(upgraded.state.status).toBe('failed');
  });

  it.each(['wrong hash', 'symlink'])('downloads an unsafe local copy again (%s)', async reason => {
    const { models, tokens, weight, fetch } = await legacy();
    if (reason === 'symlink') {
      await fs.unlink(tokens);
      await fs.writeFile(weight, files[0].name);
      await fs.symlink(weight, tokens);
    } else await fs.writeFile(tokens, 'xxxxxx.txt');
    await models.install();
    expect(fetch).toHaveBeenCalledTimes(files.length);
    await models.verify();
  });

  it('keeps the old files on failure and rechecks the staged files before a local retry', async () => {
    const { models, weight, probe, fetch } = await legacy();
    probe.mockRejectedValueOnce(new Error());
    await models.install();
    expect(models.state.error).toContain('重试');
    expect(await fs.readFile(weight, 'utf8')).toBe('old');
    await expect(models.verify()).rejects.toThrow();
    await models.install();
    expect(fetch).toHaveBeenCalledTimes(files.length - 1);
    await models.verify();
  });

  it('returns to the upgrade prompt on cancel and allows removing the old files', async () => {
    const { models, weight } = await legacy();
    const installation = models.install();
    models.cancel();
    await installation;
    expect(models.state.status).toBe('outdated');
    expect(await fs.readFile(weight, 'utf8')).toBe('old');
    await models.remove();
    expect(models.state.status).toBe('absent');
    await expect(fs.stat(weight)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reuses complete files from a failed transfer, discards truncated files and checks remaining disk space', async () => {
    const { models, weight, fetch, probe } = await legacy();
    fetch.mockResolvedValueOnce(new Response(files[1].name)).mockResolvedValueOnce(new Response('partial'));
    await models.install();
    expect(models.state).toMatchObject({ status: 'outdated', error: expect.stringContaining('下载失败') });
    expect(await fs.readFile(weight, 'utf8')).toBe('old');
    expect(probe).not.toHaveBeenCalled();
    vi.spyOn(fs, 'statfs').mockResolvedValue({ bsize: 1, bavail: 64 * 1024 * 1024 + files[2].size } as Awaited<ReturnType<typeof fs.statfs>>);
    await models.install();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([files[1].url, files[2].url, files[2].url]);
    await models.verify();
  });

  it('removes partial retry files on quit and leaves the old files intact', async () => {
    const { models, weight, fetch } = await legacy();
    fetch.mockResolvedValueOnce(new Response(files[1].name)).mockRejectedValueOnce(new Error());
    await models.install();
    expect(await fs.readFile(path.join(models.root + '.part', files[1].name), 'utf8')).toBe(files[1].name);
    await models.dispose();
    await expect(fs.stat(models.root + '.part')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(weight, 'utf8')).toBe('old');
  });

  it('fails before a transfer when there is no space to stage an upgrade', async () => {
    const { models, fetch, weight } = await legacy();
    vi.spyOn(fs, 'statfs').mockResolvedValue({ bsize: 4096, bavail: 0 } as Awaited<ReturnType<typeof fs.statfs>>);
    await models.install();
    expect(fetch).not.toHaveBeenCalled();
    expect(models.state.error).toContain('磁盘空间不足');
    expect(await fs.readFile(weight, 'utf8')).toBe('old');
  });
});
