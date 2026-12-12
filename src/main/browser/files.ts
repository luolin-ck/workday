import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { requireThat } from '../validation';
import { office } from './office';

export type Preview = { bytes: Buffer; mime: string };
const mime: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
};
export const assetMime: Record<string, string> = {
  ...mime,
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};
export async function boundedRead(file: string, max = 96 * 1024 * 1024) {
  const f = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await f.stat();
    requireThat(
      s.isFile() && s.size <= max,
      '只支持普通文件，文件大小不能超过 ' + Math.floor(max / 1048576) + ' MiB',
    );
    const bytes = Buffer.alloc(s.size);
    let offset = 0;
    while (offset < s.size) {
      const read = await f.read(bytes, offset, s.size - offset, offset);
      requireThat(read.bytesRead > 0, '文件已发生变化，请重新打开');
      offset += read.bytesRead;
    }
    return bytes;
  } finally {
    await f.close();
  }
}
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function table(s: string, separator: string) {
  let quoted = false,
    field = '',
    row = 0,
    col = 0,
    html = '<table><tr>',
    cells = 0;
  const cell = () => {
    const tag = row ? 'td' : 'th';
    html += '<' + tag + '>' + esc(field) + '</' + tag + '>';
    field = '';
    col++;
    cells++;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && (quoted || !field)) {
      if (quoted && s[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && c === separator) cell();
    else if (!quoted && (c === '\n' || c === '\r')) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      cell();
      html += '</tr><tr>';
      row++;
      col = 0;
    } else field += c;
    if (cells >= 50000) return html + '</tr></table><p>仅预览前 50,000 个单元格。</p>';
  }
  if (field || col) cell();
  return html + '</tr></table>';
}
function documentPage(name: string, body: string) {
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    esc(name) +
    '</title><style>body{color-scheme:light dark;background:Canvas;color:CanvasText;margin:0 auto;padding:24px;max-width:1100px;font:15px/1.7 system-ui;overflow-wrap:anywhere}pre,code{font:13px/1.65 ui-monospace,monospace;white-space:pre-wrap}img,video{max-width:100%}table{border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{white-space:pre;vertical-align:top;padding:5px 10px;border:1px solid #8886}th{position:sticky;top:0;background:Canvas;text-align:left}aside,blockquote{border-left:3px solid #8292a5;padding-left:14px;opacity:.8}</style><body>' +
    body +
    '</body></html>'
  );
}
export function draftComparison(name:string,before:string|null,after:string){
  return Buffer.from(documentPage('文件修改 · '+name,'<h1>'+esc(name)+'</h1><h2>原文</h2><pre>'+esc(before??'新建文件')+'</pre><h2>新文</h2><pre>'+esc(after)+'</pre>'));
}
export async function preview(name: string, bytes: Buffer): Promise<Preview> {
  const ext = path.extname(name).toLowerCase();
  if (mime[ext]) return { bytes, mime: mime[ext] };
  const html = (content: string) => ({ bytes: Buffer.from(content), mime: 'text/html;charset=utf-8' });
  if (['.docx', '.xlsx', '.pptx'].includes(ext)) return html(documentPage(name, await office(ext, bytes)));
  requireThat(bytes.length <= 12 * 1024 * 1024, '文本预览最多 12 MiB');
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
  requireThat(!text.includes('\0'), '暂不支持这种二进制文件');
  if (ext === '.html' || ext === '.htm') return html(text);
  let body: string;
  if (['.md', '.markdown', '.mdx'].includes(ext)) {
    requireThat(bytes.length <= 2 * 1024 * 1024, 'Markdown 预览最多 2 MiB');
    const [{ micromark }, { gfm, gfmHtml }] = await Promise.all([
      import('micromark'),
      import('micromark-extension-gfm'),
    ]);
    body = micromark(text, { extensions: [gfm()], htmlExtensions: [gfmHtml()] });
  } else if (ext === '.csv' || ext === '.tsv') body = table(text, ext === '.csv' ? ',' : '\t');
  else {
    let source = text;
    if (ext === '.json')
      try {
        source = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* Preserve invalid JSON as source. */
      }
    body = '<pre>' + esc(source) + '</pre>';
  }
  return html(documentPage(name, body));
}
