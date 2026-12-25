import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { office, officeFile } from '../../src/main/browser/office';

// All unzip output comes from these synthetic parts. Never run a system utility.
const unzip = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util');
  return { execFile: Object.assign(() => { throw Error('unexpected child process'); }, { [promisify.custom]: unzip }) };
});
afterEach(() => { unzip.mockReset(); vi.restoreAllMocks(); });

const sheet = 'xl/worksheets/sheet1.xml';
function parts(files: Record<string,string>, partial = '') {
  unzip.mockImplementation(async (_bin:string, args:string[]) => {
    if (args[0] === '-Z1') return { stdout: Object.keys(files).join('\n') };
    const stdout = files[args[2]];
    if (args[2] === partial) throw Object.assign(new Error('maxBuffer'), { code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',stdout });
    return { stdout };
  });
}

it('streams a pinned large file in bounded reads, preserves the caller handle and removes the private copy', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wd-office-fixture-'));
  const file = path.join(dir,'original.docx');
  const size = 97 * 1024 * 1024;
  const handle = await fs.open(file,'w+');
  try {
    await handle.write(Buffer.from('end'),0,3,size - 3);
    await fs.rename(file,file + '.old');
    await fs.writeFile(file,'different file');
    const read = vi.spyOn(handle,'read');
    const whole = vi.spyOn(handle,'readFile');
    let staged = '';
    unzip.mockImplementation(async (_bin:string, args:string[]) => {
      staged = args[1];
      if (args[0] === '-Z1') {
        const stat = await fs.stat(staged);
        expect(stat.size).toBe(size);
        expect(stat.mode & 0o077).toBe(0);
        return { stdout: 'word/document.xml\nword/media/large.png\nword/vbaProject.bin' };
      }
      expect(args[2]).toBe('word/document.xml');
      return { stdout:'<document><body><p><t>report</t></p></body></document>' };
    });
    expect(await officeFile('.docx',handle)).toContain('report');
    expect(whole).not.toHaveBeenCalled();
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(read.mock.calls.every(([chunk]) => Buffer.isBuffer(chunk) && chunk.byteLength <= 1024 * 1024)).toBe(true);
    expect((await handle.stat()).size).toBe(size);
    await expect(fs.stat(staged)).rejects.toMatchObject({code:'ENOENT'});
    expect(unzip).toHaveBeenCalledTimes(2);
  } finally {
    await handle.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});

it('keeps complete rows of a decompression-limited sheet and marks the partial preview',async()=>{
  parts({[sheet]:'<x:worksheet xmlns:x="urn:xl"><x:sheetData><x:row><x:c><x:v>visible</x:v></x:c></x:row><x:row><x:c><x:v>incomplete'},sheet);
  const html = await office('.xlsx',Buffer.from('fixture'));
  expect(html).toContain('部分内容');
  expect(html).toContain('visible');
  expect(html).not.toContain('incomplete');
  expect(html).toContain('\\u003c/x:row>\\u003c/x:sheetData>\\u003c/x:worksheet>');
});

it('renders a large slide deck up to the extraction budget and reports the omitted slides',async()=>{
  parts(Object.fromEntries(Array.from({length:201},(_,i)=>['ppt/slides/slide'+(i+1)+'.xml','<slide/>'])));
  const html = await office('.pptx',Buffer.from('fixture'));
  expect(html).toContain('部分内容');
  expect(html).toContain('ppt/slides/slide200.xml');
  expect(html).not.toContain('ppt/slides/slide201.xml');
  expect(unzip).toHaveBeenCalledTimes(201);
});

it('blocks DTDs even in incomplete XML and prevents embedded script termination',async()=>{
  for (const partial of ['',sheet]) {
    parts({[sheet]:'<!DOCTYPE worksheet><worksheet/>'},partial);
    await expect(office('.xlsx',Buffer.from('fixture'))).rejects.toMatchObject({code:'INVALID'});
  }
  parts({[sheet]:'<worksheet><![CDATA[</script><script>bad()</script>]]></worksheet>'});
  expect((await office('.xlsx',Buffer.from('fixture'))).match(/<\/script>/g)).toHaveLength(1);
});

it('allows moving beyond 50,000 cells and back without mounting the entire worksheet',async()=>{
  parts({[sheet]:'<worksheet/>'});
  const html = await office('.xlsx',Buffer.from('fixture'));
  class Node {
    children: Node[] = [];
    textContent = '';
    onclick?: () => void;
    constructor(public name:string){}
    append(child:Node){this.children.push(child);}
    replaceChildren(){this.children=[];}
  }
  const main = new Node('main');
  const rows = Array.from({length:501},(_,i)=>({
    getAttribute:()=>String(i+1),
    getElementsByTagNameNS:()=>Array.from({length:100},()=>({
      getAttribute:()=>null, getElementsByTagNameNS:()=>[{textContent:String(i+1)}]
    })),
  }));
  class Parser {
    parseFromString(data:string) {
      return { querySelector:()=>null, getElementsByTagNameNS:(_:string,tag:string)=>data==='<worksheet/>'&&tag==='row'?rows:[] };
    }
  }
  const document = {querySelector:()=>main,createElement:(name:string)=>new Node(name)};
  runInNewContext(html.split('<script>')[1].split('</script>')[0],{document,DOMParser:Parser});
  const table = main.children.find(node=>node.name==='table')!;
  const controls = main.children.find(node=>node.name==='nav')!;
  const button = (name:string)=>controls.children.find(node=>node.textContent===name)!;
  expect(table.children.length).toBeLessThan(rows.length);
  button('末页').onclick!();
  expect(table.children.at(-1)?.children[1].textContent).toBe('501');
  button('首页').onclick!();
  expect(table.children[0].children[1].textContent).toBe('1');
});
