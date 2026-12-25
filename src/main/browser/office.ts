import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Parser } from 'htmlparser2';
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
  const sheets = Object.keys(files).filter(name => name.startsWith('xl/worksheets/')).length;
  const pageSize = Math.min(5000, Math.floor(50000 / Math.max(sheets, 1)));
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
      const rows = all(doc, 'row');
      const pages = [0];
      let count = 0;
      for (const [i, row] of rows.entries()) {
        const cells = row.getElementsByTagNameNS('*', 'c').length + 1;
        if (count && (count + cells > pageSize || i - pages[pages.length - 1] >= 250)) {
          pages.push(i);
          count = 0;
        }
        count += cells;
      }
      const nav = pages.length > 1 ? add(main, 'nav') : null;
      const table = add(main, 'table');
      const drawRow = (row: Element) => {
        const tr = add(table, 'tr');
        add(tr, 'th', row.getAttribute('r') ?? '');
        let col = 0;
        const cells = row.getElementsByTagNameNS('*', 'c');
        // An Excel row has at most 16,384 columns. Avoid allocating a DOM node for every blank.
        if (cells.length > 16384) {
          add(tr, 'td', '此行超出 Excel 列范围');
          return;
        }
        for (const cell of Array.from(cells)) {
          const ref = cell.getAttribute('r') ?? '',
            letters = ref.match(/^[A-Z]{1,3}/)?.[0] ?? '';
          const index = [...letters].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0);
          while (index > col + 1) {
            const span = Math.min(1000, index - col - 1);
            add(tr, 'td').setAttribute('colspan', String(span));
            col += span;
          }
          const v = all(cell, 'v')[0]?.textContent ?? '',
            type = cell.getAttribute('t');
          add(tr, 'td', type === 's' && v ? (shared[Number(v)] ?? '（文本未展开）') : type === 'inlineStr' ? text(cell) : v).title =
            ref;
          col++;
        }
      };
      if (nav) {
        let page = 0;
        const button = (label: string, target: () => number) => {
          const control = add(nav, 'button', label) as HTMLButtonElement;
          control.onclick = () => draw(target());
          return control;
        };
        const first = button('首页', () => 0), previous = button('上一页', () => page - 1);
        const status = add(nav, 'span');
        const next = button('下一页', () => page + 1), last = button('末页', () => pages.length - 1);
        function draw(index: number) {
          page = index;
          first.disabled = previous.disabled = page === 0;
          last.disabled = next.disabled = page === pages.length - 1;
          status.textContent = ' ' + (page + 1) + ' / ' + pages.length + ' ';
          table.replaceChildren();
          rows.slice(pages[page], pages[page + 1]).forEach(drawRow);
        }
        draw(0);
      } else rows.forEach(drawRow);
    }
  }
  if (!main.children.length) add(main, 'p', '此文件没有可提取的文字或表格。');
}

// Keep the caller's descriptor open and its cursor unchanged. Never reopen the user path.
async function* chunks(handle: FileHandle) {
  const stat = await handle.stat();
  requireThat(stat.isFile() && Number.isSafeInteger(stat.size), '只能预览普通文件');
  const buffer = Buffer.alloc(256 * 1024);
  let offset = 0;
  while (offset < stat.size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
    requireThat(bytesRead > 0, '文件已发生变化，请重新打开', 'CONFLICT');
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}
export function officeFile(ext: string, handle: FileHandle) {
  return office(ext, chunks(handle));
}

// A decompression limit can cut a row, paragraph or shared string in half.
// Keep only complete elements and close their original namespace-bearing parents.
function completePrefix(xml: string) {
  const stack: string[] = [];
  let end = 0, parents: string[] = [];
  const parser = new Parser({
    onopentagname(name) {
      requireThat(stack.length < 256 && name.length < 512, '文档结构不受支持');
      stack.push(name);
    },
    onclosetag(name, implied) {
      stack.pop();
      if (!implied && /(?:^|:)(row|p|si)$/.test(name)) {
        end = parser.endIndex + 1;
        parents = stack.slice();
      }
    },
  }, { xmlMode: true, decodeEntities: false });
  parser.write(xml);
  return xml.slice(0, end) + parents.reverse().map(name => '</' + name + '>').join('');
}

export async function office(ext: string, bytes: Buffer | AsyncIterable<Uint8Array>) {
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
    requireThat(entries.length > 0, '文档为空或格式不受支持');
    const files: Record<string, string> = {};
    let remaining = 16 * 1024 * 1024;
    let partial = entries.length > 200;
    for (const name of entries.slice(0, 200)) {
      if (remaining <= 0) { partial = true; break; }
      const maxBuffer = Math.min(options.maxBuffer, remaining);
      let data: string, cut = false;
      try {
        data = (await run('/usr/bin/unzip', ['-p', file, name], { ...options, maxBuffer })).stdout;
      } catch (e) {
        const error = e as { code?: string; stdout?: string };
        if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || typeof error.stdout !== 'string') throw e;
        data = error.stdout;
        partial = cut = true;
      }
      remaining -= Buffer.byteLength(data);
      requireThat(!/<!DOCTYPE/i.test(data), '文档内容不受支持');
      const xml = cut ? completePrefix(data) : data;
      if (xml) files[name] = xml;
    }
    return (
      (partial ? '<aside>当前仅展示部分内容。请在原应用中查看完整文档。</aside>' :
        '<aside>内容预览 · 仅展示文字、表格或缓存值，版式、图形和公式请在原应用查看。</aside>') + '<main></main><script>(' +
      renderOffice.toString() +
      ')(' +
      JSON.stringify(files).replace(/</g, '\\u003c') +
      ')</script>'
    );
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('PREVIEW', '无法预览此 Office 文档，请检查格式、可用磁盘空间或加密状态');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
