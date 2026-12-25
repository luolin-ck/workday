import { constants, type Stats } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import { requireThat } from './validation';

// Keep the original path in the main process. A pathname alone must not grant
// access to a replacement file on the next page or media seek.
export type LocalFile = Pick<Stats, 'dev' | 'ino' | 'mtimeMs' | 'ctimeMs' | 'size'> & { path: string };
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

export function localIdentity(path: string, stat: Stats): LocalFile {
  requireThat(stat.isFile() && Number.isSafeInteger(stat.size), '请选择普通文件', 'FILE');
  const { dev, ino, mtimeMs, ctimeMs, size } = stat;
  return { path, dev, ino, mtimeMs, ctimeMs, size };
}

export async function identifyFile(path: string): Promise<LocalFile> {
  const handle = await fs.open(path, flags);
  try { return localIdentity(path, await handle.stat()); }
  finally { await handle.close(); }
}

export async function checkFile(handle: FileHandle, file: LocalFile) {
  const stat = await handle.stat();
  requireThat(stat.isFile() && stat.dev === file.dev && stat.ino === file.ino && stat.size === file.size &&
    stat.mtimeMs === file.mtimeMs && stat.ctimeMs === file.ctimeMs, '文件已发生变化，请重新选择', 'CONFLICT');
}

export async function openChecked(file: LocalFile) {
  const handle = await fs.open(file.path, flags);
  try { await checkFile(handle, file); return handle; }
  catch (error) { await handle.close(); throw error; }
}

export async function readSpan(handle: FileHandle, start: number, length: number) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const read = await handle.read(bytes, offset, length - offset, start + offset);
    requireThat(read.bytesRead > 0, '文件已发生变化，请重新选择', 'CONFLICT');
    offset += read.bytesRead;
  }
  return bytes;
}

// If a UTF-8 character straddles a page boundary, it belongs to the earlier page.
export async function textPage(handle: FileHandle, file: LocalFile, start: number, length: number) {
  const bytes = await readSpan(handle, start, Math.min(length + 3, file.size - start));
  await checkFile(handle, file);
  const boundary = (offset: number) => {
    while (offset < bytes.length && (bytes[offset] & 0xc0) === 0x80) offset++;
    return offset;
  };
  const from = start ? boundary(0) : 0, to = boundary(Math.min(bytes.length, length));
  const text = new TextDecoder('utf-8', {ignoreBOM: start !== 0}).decode(bytes.subarray(from, to));
  requireThat(!text.includes('\0'), '暂不支持这种二进制文件', 'FILE');
  return text;
}
