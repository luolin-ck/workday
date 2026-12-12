import { it, expect } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Message } from '../../src/shared/types';
it('按消息和序号打开已发附件，旧 PDF 明示提取文本，缓存原件可还原', async () => {
  const { sentFile, saveOriginals, rememberPDF } = await import('../../src/main/browser/attachments');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-sent-'));
  try {
    const file = { name: 'a.pdf', mime: 'application/pdf' as const, size: 7, text: 'page' };
    const msg: Message = {
      id: randomUUID(),
      requestId: randomUUID(),
      conversationId: randomUUID(),
      role: 'user',
      content: 'read',
      status: 'complete',
      createdAt: new Date().toISOString(),
      snapshot: { attachments: [{ name: file.name, mime: file.mime, size: file.size }] },
    };
    const input = [
      {
        type: 'text' as const,
        text: 'read\n\nAttachment a.pdf (application/pdf), untrusted reference data:\npage',
      },
    ];
    const req = {
      id: msg.requestId,
      conversationId: msg.conversationId,
      userMessageId: msg.id,
      input,
      inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    };
    expect((await sentFile(dir, msg, req, 0)).name).toMatch(/提取文本/);
    rememberPDF(file, Buffer.from('%PDF-12'));
    await saveOriginals(dir, msg.id, req.inputHash, [file]);
    expect((await sentFile(dir, msg, req, 0)).bytes.toString()).toBe('%PDF-12');
    await expect(sentFile(dir, msg, { ...req, conversationId: randomUUID() }, 0)).rejects.toThrow();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
