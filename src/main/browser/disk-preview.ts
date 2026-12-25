import path from 'node:path';
import { checkFile, openChecked, readSpan, textPage, type LocalFile } from '../local-file';
import { requireThat } from '../validation';
import { documentPage, esc, mime, preview, type Preview } from './files';
import { officeFile } from './office';
import { byteRange } from './policy';

const pageBytes = 64 * 1024;
const html = 'text/html;charset=utf-8';
type DiskPreview = { disk: LocalFile; mime: string; pages?: number };

export async function previewFile(name: string, disk: LocalFile): Promise<Preview | DiskPreview> {
  const ext = path.extname(name).toLowerCase();
  if (mime[ext]) return { disk, mime: mime[ext] };
  const handle = await openChecked(disk);
  try {
    if (['.docx', '.xlsx', '.pptx'].includes(ext)) {
      const body = await officeFile(ext, handle);
      await checkFile(handle, disk);
      return { bytes: Buffer.from(documentPage(name, body)), mime: html };
    }
    if (ext === '.html' || ext === '.htm') {
      await textPage(handle, disk, 0, pageBytes);
      return { disk, mime: html };
    }
    // Switch representation rather than loading an unbounded parser or DOM.
    const markdown = ['.md','.markdown','.mdx'].includes(ext);
    if (disk.size > (markdown ? 2 * 1024 * 1024 : 8 * pageBytes)) {
      await textPage(handle, disk, 0, pageBytes);
      return { disk, mime: html, pages: Math.ceil(disk.size / pageBytes) };
    }
    const bytes = await readSpan(handle, 0, disk.size);
    await checkFile(handle, disk);
    return preview(name, bytes);
  } finally { await handle.close(); }
}

export function pageNumber(search: string, pages: number) {
  if (!search) return 1;
  const number = /^\?page=([1-9]\d*)$/.exec(search)?.[1];
  return number && Number(number) <= pages ? Number(number) : 0;
}

async function renderPage(name: string, disk: LocalFile, index: number, pages: number) {
  const handle = await openChecked(disk);
  try {
    const text = await textPage(handle, disk, (index - 1) * pageBytes, pageBytes);
    const link = (target: number, label: string) =>
      target < 1 || target > pages || target === index ? '' : '<a href="?page='+target+'">'+label+'</a>';
    const controls = '<nav aria-label="原文分页">'+link(1, '首页')+link(index - 1, '上一页')+
      '<label>第 <input aria-label="页码" type="number" min="1" max="'+pages+'" value="'+index+
      '" onchange="if(this.value && this.checkValidity()) location.search=\'?page=\'+this.valueAsNumber"> / '+pages+' 页</label>'+
      link(index + 1, '下一页')+link(pages, '末页')+'</nav>';
    const styles = '<style>nav{position:sticky;top:0;display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 0;background:Canvas;font-size:13px}nav a{color:inherit}nav input{max-width:8em;font:inherit}@media(max-width:380px){nav{gap:6px;font-size:12px}}</style>';
    return Buffer.from(documentPage(name, styles + controls + '<pre><span>'+esc(text)+'</span></pre>'));
  } finally { await handle.close(); }
}

export async function diskResponse(data: DiskPreview, name: string, request: Request, closed: AbortSignal) {
  if (data.pages) {
    const page = pageNumber(new URL(request.url).search, data.pages);
    requireThat(page, '页码超出范围');
    return new Response(await renderPage(name, data.disk, page, data.pages), {
      headers: { 'Content-Type':html, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff' }
    });
  }
  const file = data.disk;
  const portion = byteRange(file.size, data.mime, request.headers.get('range'));
  if (portion instanceof Response) return portion;
  const { start, end, init } = portion;
  const handle = await openChecked(file);
  if (request.method === 'HEAD' || file.size === 0) {
    await handle.close();
    return new Response(null, init);
  }
  let cursor = start, done = false;
  const signal = AbortSignal.any([request.signal, closed]);
  const close = async () => {
    if (done) return;
    done = true;
    signal.removeEventListener('abort', abort);
    await handle.close();
  };
  let abort: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => { controller.error(signal.reason); void close(); };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    },
    async pull(controller) {
      try {
        const bytes = await readSpan(handle, cursor, Math.min(pageBytes, end - cursor + 1));
        await checkFile(handle, file);
        if (done) return;
        cursor += bytes.length;
        controller.enqueue(bytes);
        if (cursor > end) { controller.close(); await close(); }
      } catch (error) { await close(); throw error; }
    },
    cancel: close,
  });
  return new Response(body, init);
}
