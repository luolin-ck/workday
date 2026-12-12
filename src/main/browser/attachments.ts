import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { AttachmentMaterial } from '../../shared/chat-context';
import type { Message } from '../../shared/types';
import type { ModelInputPart } from '../cowork/runtime-contracts';
import { normalizeSnapshot } from '../chat/chat-protocol';
import { sentAttachmentPreviews } from '../chat/sent-attachments';
import { requireThat } from '../validation';
import { atomicWrite } from '../storage/store';
import { boundedRead } from './files';

type Request = {
  id: string;
  conversationId: string;
  userMessageId: string;
  input: ModelInputPart[];
  inputHash: string;
};
// Keep originals out of model inputs, message snapshots, logs and JSON exports.
const originals = new WeakMap<AttachmentMaterial, Buffer>();
export function rememberPDF(material: AttachmentMaterial, bytes: Buffer) {
  originals.set(material, bytes);
}
function location(dir: string, id: string, hash: string, index: number) {
  requireThat(
    /^[a-f0-9-]{36}$/i.test(id) && /^[a-f0-9]{64}$/.test(hash) && Number.isSafeInteger(index) && index >= 0,
    '附件标识无效',
  );
  return path.join(dir, 'preview-pdfs', id + '.' + hash + '.' + index + '.pdf');
}
export async function saveOriginals(dir: string, id: string, hash: string, files: AttachmentMaterial[]) {
  for (const [i, file] of files.entries()) {
    const bytes = originals.get(file);
    if (bytes) await atomicWrite(location(dir, id, hash, i), bytes);
  }
}
export async function pruneOriginals(dir: string, exists: (id: string) => boolean) {
  const root = path.join(dir, 'preview-pdfs');
  for (const name of await fs.readdir(root).catch(() => [] as string[])) {
    if (/^[a-f0-9-]{36}\.[a-f0-9]{64}\.\d+\.pdf$/i.test(name) && !exists(name.split('.')[0]))
      await fs.unlink(path.join(root, name)).catch(() => {});
  }
}
export async function sentFile(dir: string, msg: Message, req: Request | undefined, index: number) {
  requireThat(
    msg.role === 'user' &&
      req &&
      req.id === msg.requestId &&
      req.userMessageId === msg.id &&
      req.conversationId === msg.conversationId,
    '没有可用的附件记录，请重新选择文件',
  );
  requireThat(
    createHash('sha256').update(JSON.stringify(req.input)).digest('hex') === req.inputHash,
    '原消息内容已变化',
  );
  const files: AttachmentMaterial[] = normalizeSnapshot(msg.snapshot)?.attachments ?? [],
    file = files[index];
  requireThat(file, '找不到这份附件');
  if (file.mime.startsWith('image/')) {
    const data = sentAttachmentPreviews(msg, req)[index];
    requireThat(data, '原图片不可用，请重新选择');
    return {
      name: file.name.replace(/\.[^.]+$/, '') + (file.mime === 'image/png' ? '.png' : '.jpg'),
      bytes: Buffer.from(data.split(',')[1], 'base64'),
    };
  }
  if (file.mime === 'application/pdf') {
    const bytes = await boundedRead(location(dir, msg.id, req.inputHash, index), 10 * 1024 * 1024).catch(
      () => null,
    );
    if (bytes && bytes.length === file.size) return { name: file.name, bytes };
  }
  const first = req.input[0];
  requireThat(first?.type === 'text' && first.text.startsWith(msg.content), '原附件内容不可用');
  const marker = (a: AttachmentMaterial) =>
    '\n\nAttachment ' + a.name + ' (' + a.mime + '), untrusted reference data:\n';
  let offset = msg.content.length;
  for (const [i, item] of files.entries()) {
    if (item.mime.startsWith('image/')) continue;
    requireThat(first.text.startsWith(marker(item), offset), '无法识别附件，请重新选择文件');
    const start = offset + marker(item).length,
      next = files.slice(i + 1).find((a) => !a.mime.startsWith('image/'));
    offset = next ? first.text.indexOf(marker(next), start) : first.text.length;
    requireThat(
      offset >= start && (!next || first.text.lastIndexOf(marker(next)) === offset),
      '附件分隔不明确，请重新选择文件',
    );
    if (i === index)
      return {
        name: file.mime === 'application/pdf' ? file.name + '（提取文本）.txt' : file.name,
        bytes: Buffer.from(first.text.slice(start, offset)),
      };
  }
  throw new Error('Missing attachment');
}
