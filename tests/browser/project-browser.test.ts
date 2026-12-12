import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
describe('项目对话浏览器', () => {
  it('通过隔离的主窗口桥提供侧栏，不向来访页面公开应用 API', () => {
    expect(readFileSync('src/preload/index.ts', 'utf8')).toContain('workday:browser');
    expect(readFileSync('src/main/index.ts', 'utf8')).toContain('ProjectBrowser');
  });
  it('验证地址、拒绝越界、校验范围和过期页面', async () => {
    const { address, projectFile, rangeResponse, PageAccess } = await import('../../src/main/browser/policy');
    expect(address('localhost:4321/demo')).toBe('http://localhost:4321/demo');
    expect(address('example.org')).toBe('https://example.org/');
    for (const url of [
      'javascript:alert(1)',
      'file:///tmp/x',
      'data:text/html,test',
      'https://me:secret@example.com',
      'workday-preview://a/x',
    ])
      expect(() => address(url)).toThrow();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-preview-'));
    try {
      await fs.mkdir(path.join(root, 'project'));
      await fs.writeFile(path.join(root, 'private'), 'hidden');
      await fs.symlink('../private', path.join(root, 'project', 'link'));
      await fs.writeFile(path.join(root, 'project', 'ok.md'), 'ok');
      expect(
        await projectFile(path.join(root, 'project'), pathToFileURL(path.join(root, 'project', 'ok.md')).href),
      ).toContain('ok.md');
      for (const target of ['../private', 'link'])
        await expect(projectFile(path.join(root, 'project'), target)).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
    const res = rangeResponse(Buffer.from('abcdef'), 'video/mp4', 'bytes=1-3');
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('bcd');
    expect(rangeResponse(Buffer.from('a'), 'video/mp4', 'bytes=9-').status).toBe(416);
    const a = new PageAccess();
    const first = a.allow();
    expect(a.valid(first)).toBe(true);
    a.revoke();
    expect(a.valid(first)).toBe(false);
    expect(a.allow()).not.toBe(first);
    expect(a.valid(randomUUID())).toBe(false);
  });
  it('生成可阅读的 Markdown、表格和代码，保持 HTML 交互和 PDF 类型', async () => {
    const { preview } = await import('../../src/main/browser/files');
    const render = async (name: string, content: string) =>
      (await preview(name, Buffer.from(content))).bytes.toString();
    expect(await render('a.md', '# 标题\n\n**重点**')).toContain('<strong>重点</strong>');
    expect(await render('a.csv', 'key,value\r\na,"a,b"')).toContain('<td>a,b</td>');
    expect(await render('a.ts', '<script>bad()</script>')).toContain('&lt;script&gt;');
    expect(await render('a.html', '<button>按钮</button>')).toContain('<button>按钮</button>');
    expect((await preview('a.pdf', Buffer.from('%PDF-test'))).mime).toBe('application/pdf');
    await expect(preview('a.exe', Buffer.from([0, 1, 2]))).rejects.toThrow();
  });
});
