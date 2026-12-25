import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { addressBarIntent } from '../../shared/browser';
import { id, requireThat, AppError } from '../validation';

const url = z.string().trim().min(1).max(8192),
  coordinate = z.number().finite().min(-1e5).max(1e5);
const target = z.union([
  z.object({ kind: z.literal('link'), url }).strict(),
  z
    .object({ kind: z.enum(['attachment', 'media']), messageId: id, index: z.number().int().min(0).max(99) })
    .strict(),
  z.object({ kind: z.enum(['fileDraft','taskDraft']), draftId: id, version: z.number().int().positive() }).strict(),
  z.object({
    kind: z.literal('artifact'), workId: id, artifactId: id,
    fragment: z.string().startsWith('#').max(8192).optional(),
  }).strict(),
]);
export const commandSchema = z.union([
  z.object({ type: z.enum(['state', 'new', 'pick', 'hide', 'obscure', 'leave']) }).strict(),
  z.object({ type: z.literal('open'), target }).strict(),
  z
    .object({
      type: z.enum(['select', 'close', 'back', 'forward', 'reload', 'stop', 'release']),
      id,
    })
    .strict(),
  z.object({ type: z.literal('navigate'), id, url }).strict(),
  z
    .object({ type: z.literal('bounds'), id, x: coordinate, y: coordinate, width: coordinate, height: coordinate })
    .strict(),
]);

export function address(input: string) {
  const raw = input.trim(),
    local = /^(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/?#]|$)/i.test(raw);
  requireThat(
    raw &&
      !/[\s\\\u0000-\u001f]/.test(raw) &&
      (!/^[a-z][\w+.-]*:/i.test(raw) || /^https?:\/\//i.test(raw) || /^[\w.-]+:\d+(?:[/?#]|$)/.test(raw)),
    '请输入有效的 HTTP 或 HTTPS 地址',
  );
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : (local ? 'http://' : 'https://') + raw);
  } catch {
    throw new AppError('URL', '网址格式无效');
  }
  requireThat(
    ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !!u.hostname,
    '仅能打开不含账号密码的网页地址',
  );
  return u.href;
}
export function addressBarDestination(input: string) {
  const intent = addressBarIntent(input);
  requireThat(intent !== 'invalid', '请输入网址或公开搜索词，请勿填写文件路径、账号或密钥');
  if (intent === 'url') return address(input);
  const search = new URL('https://www.google.com/search');
  search.searchParams.set('q', input.trim());
  requireThat(search.href.length <= 8192, '搜索词太长，请缩短后重试');
  return search.href;
}

export function webURL(raw: string) {
  try {
    return /^https?:\/\//i.test(raw) && !!address(raw);
  } catch {
    return false;
  }
}
export async function projectFile(directory: string | null, link: string) {
  requireThat(directory, '此文件未关联项目目录，请用右栏的打开文件按钮选择');
  const requested = link.startsWith('file:') ? fileURLToPath(link) : decodeURIComponent(link.split('#')[0]);
  const root = await fs.realpath(directory),
    file = await fs.realpath(path.resolve(directory, requested));
  const relative = path.relative(root, file);
  requireThat(
    relative && !path.isAbsolute(relative) && !relative.split(path.sep).some((part) => part.startsWith('.')),
    '仅可直接预览项目内的普通文件，其他文件请手动选择',
  );
  return file;
}
export class PageAccess {
  private token: string | null = null;
  current() {
    return this.token;
  }
  allow() {
    return (this.token = randomUUID());
  }
  revoke() {
    this.token = null;
  }
  valid(value: string) {
    return this.token === value;
  }
}
export function byteRange(size: number, mime: string, range: string | null) {
  const headers = new Headers({
    'Content-Type': mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Referrer-Policy': 'no-referrer',
  });
  let start = 0,
    end = size - 1;
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    }
    if (!match || !(match[1] || match[2]) || start > end || start >= size)
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  }
  headers.set('Content-Length', String(end - start + 1));
  return { start, end, init: { status: range ? 206 : 200, headers } };
}
export function rangeResponse(bytes: Buffer, mime: string, range: string | null) {
  const portion = byteRange(bytes.length, mime, range);
  if (portion instanceof Response) return portion;
  const { start, end, init } = portion;
  return new Response(new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset + start, end - start + 1), init);
}
