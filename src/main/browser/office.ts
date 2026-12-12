import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { AppError, requireThat } from '../validation';

const run = promisify(execFile);
// Runs only inside the isolated document. Turn Office XML into text nodes;
// never inject workbook HTML, external relationships, formulae or macros.
function renderOffice(files: Record<string, string>) {
  const add = (parent: Element, tag: string, value = '') => {
    const e = document.createElement(tag);
    e.textContent = value;
    parent.append(e);
    return e;
  };
  const xml = (file: string) => new DOMParser().parseFromString(files[file] ?? '<empty/>', 'application/xml');
  const all = (e: Element | Document, tag: string) => Array.from(e.getElementsByTagNameNS('*', tag));
  const text = (e: Element) =>
    all(e, 't')
      .map((t) => t.textContent)
      .join('');
  const shared = all(xml('xl/sharedStrings.xml'), 'si').map(text);
  const names = all(xml('xl/workbook.xml'), 'sheet');
  const relationships = all(xml('xl/_rels/workbook.xml.rels'), 'Relationship');
  const main = document.querySelector('main')!;
  let cells = 0;
  for (const file of Object.keys(files)) {
    const doc = xml(file);
    if (doc.querySelector('parsererror')) {
      add(main, 'p', '此部分无法解析');
      continue;
    }
    if (file === 'word/document.xml') {
      const block = (node: Element, parent: Element) => {
        if (node.localName === 'p') {
          add(parent, 'p', text(node));
          return;
        }
        const tag = ({ tbl: 'table', tr: 'tr', tc: 'td' } as Record<string, string>)[node.localName];
        const dest = tag ? add(parent, tag) : parent;
        for (const child of node.children) block(child, dest);
      };
      block(doc.documentElement, main);
    } else if (file.startsWith('ppt/slides/')) {
      add(main, 'h2', '幻灯片 ' + file.match(/\d+/)?.[0]);
      for (const p of all(doc, 'p')) add(main, 'p', text(p));
    } else if (file.startsWith('xl/worksheets/')) {
      const relation = relationships.find((r) =>
        file.endsWith((r.getAttribute('Target') ?? '!').replace(/^\/xl\//, '')),
      );
      const name = names
        .find((n) => n.getAttribute('r:id') === relation?.getAttribute('Id'))
        ?.getAttribute('name');
      add(main, 'h2', name || file.split('/').pop());
      const table = add(main, 'table');
      for (const row of all(doc, 'row')) {
        const tr = add(table, 'tr');
        add(tr, 'th', row.getAttribute('r') ?? '');
        let col = 0;
        for (const cell of all(row, 'c')) {
          const ref = cell.getAttribute('r') ?? '',
            letters = ref.match(/^[A-Z]+/)?.[0] ?? '';
          const index = [...letters].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0);
          if (index > 256 || ++cells > 50000) {
            add(main, 'p', '内容过大，已截断。请用原应用查看完整表格。');
            return;
          }
          while (col + 1 < index) {
            add(tr, 'td');
            col++;
          }
          const v = all(cell, 'v')[0]?.textContent ?? '',
            type = cell.getAttribute('t');
          add(tr, 'td', type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? text(cell) : v).title =
            ref;
          col++;
        }
      }
    }
  }
  if (!main.children.length) add(main, 'p', '此文件没有可提取的文字或表格。');
}

export async function office(ext: string, bytes: Buffer) {
  requireThat(process.platform === 'darwin', 'Office 内容预览目前仅支持 macOS');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-document-'));
  try {
    const file = path.join(dir, 'document.zip');
    await fs.writeFile(file, bytes, { mode: 0o600 });
    const options = {
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8' as const,
      env: { PATH: '/usr/bin:/bin' },
    };
    const list = (await run('/usr/bin/unzip', ['-Z1', file], options)).stdout.split('\n');
    const pattern =
      ext === '.docx'
        ? /^word\/document\.xml$/
        : ext === '.pptx'
          ? /^ppt\/slides\/slide\d+\.xml$/
          : /^xl\/(?:sharedStrings|workbook|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+)(?:\.xml)?$/;
    const entries = list
      .filter((s) => pattern.test(s))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    requireThat(entries.length > 0 && entries.length <= 200, '文档为空或页数过多');
    const files: Record<string, string> = {};
    let size = 0;
    for (const name of entries) {
      const data = (await run('/usr/bin/unzip', ['-p', file, name], options)).stdout;
      size += Buffer.byteLength(data);
      requireThat(size <= 16 * 1024 * 1024 && !/<!DOCTYPE/i.test(data), '文档过大或内容不受支持');
      files[name] = data;
    }
    return (
      '<aside>内容预览 · 仅展示文字、表格或缓存值，版式、图形和公式请在原应用查看。</aside><main></main><script>(' +
      renderOffice.toString() +
      ')(' +
      JSON.stringify(files).replace(/</g, '\\u003c') +
      ')</script>'
    );
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('PREVIEW', '无法预览此 Office 文档，请检查格式、大小或加密状态');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
