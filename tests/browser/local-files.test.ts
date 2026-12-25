import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isolatedSession, localFile, registerFile } from '../../src/main/browser/resources';

let serve: (request: Request) => Promise<Response>;
vi.mock('electron', () => ({
  session: { fromPartition: () => ({
    setPermissionRequestHandler(){}, setPermissionCheckHandler(){}, setDevicePermissionHandler(){}, on(){},
    webRequest:{onBeforeRequest(){}},
    protocol:{handle:(_scheme:string, handler:typeof serve)=>{serve=handler;}},
  }) },
}));
const roots:string[]=[];
const opened:Awaited<ReturnType<typeof registerFile>>[]=[];
async function fixture(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wd-preview-disk-'));
  roots.push(dir);
  isolatedSession('local-test',true);
  return dir;
}
async function open(file:string,assets=false){
  const entry=await registerFile(await localFile(file,assets));
  opened.push(entry);
  return entry;
}
afterEach(async()=>{
  for(const entry of opened.splice(0))entry.dispose();
  for(const dir of roots.splice(0))await fs.rm(dir,{recursive:true,force:true});
});
const request=(url:string,range?:string,method='GET')=>serve(new Request(url,{method,headers:range?{range}:{}}));

it('serves a sparse multi-GiB local file on demand, bounds each chunk and stops after closing the tab',async()=>{
  const file=path.join(await fixture(),'sample.mp4'), size=2**32+17;
  const handle=await fs.open(file,'w');
  try{await handle.write(Buffer.from('TRAILER'),0,7,size-7);}finally{await handle.close();}
  const entry=await open(file);
  const head=await request(entry.url,undefined,'HEAD');
  expect(head.headers.get('content-length')).toBe(String(size));
  expect(head.body).toBeNull();
  const end=await request(entry.url,'bytes=-7');
  expect(end.status).toBe(206);
  expect(end.headers.get('content-range')).toBe('bytes '+(size-7)+'-'+(size-1)+'/'+size);
  expect(await end.text()).toBe('TRAILER');
  for(const value of ['bytes=-','bytes='+size+'-','bytes=5-3','bytes=1-2,4-5'])
    expect((await request(entry.url,value)).status).toBe(416);
  const reader=(await request(entry.url)).body!.getReader();
  expect((await reader.read()).value!.length).toBeLessThanOrEqual(128*1024);
  await reader.cancel();
  const abandoned=(await request(entry.url)).body!.getReader();
  await abandoned.read();
  entry.dispose();
  await expect(abandoned.read()).rejects.toThrow();
  expect((await request(entry.url)).status).toBe(404);
});

it('streams HTML and project assets, rejects path changes, symlinks and outside files',async()=>{
  const root=await fixture(),dir=path.join(root,'web');
  await fs.mkdir(dir);
  const file=path.join(dir,'index.html'),media=path.join(dir,'clip.mp4');
  await fs.writeFile(file,'<h1>Title</h1>'+' '.repeat(13*1024*1024));
  await fs.writeFile(media,'abc');await fs.truncate(media,20*1024*1024);
  await fs.writeFile(path.join(root,'outside.mp4'),'outside');
  await fs.symlink(path.join(root,'outside.mp4'),path.join(dir,'link.mp4'));
  const entry=await open(file,true);
  const page=await request(entry.url,'bytes=0-13');
  expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await page.text()).toBe('<h1>Title</h1>');
  expect(await (await request(new URL('clip.mp4',entry.url).href,'bytes=0-2')).text()).toBe('abc');
  expect((await request(new URL('link.mp4',entry.url).href)).status).toBe(404);
  await fs.rename(file,file+'.old');await fs.writeFile(file,'replacement');
  expect((await request(entry.url)).status).toBe(404);
  await expect(open(path.join(dir,'link.mp4'))).rejects.toThrow();
});

it.each(['txt','md','csv','json'])('lets a large %s preview reach every byte, including split UTF-8, as escaped text',async ext=>{
  const file=path.join(await fixture(),'notes.'+ext);
  const original='a'.repeat(65535)+'🌿<script>not markup</script>'+'节'.repeat(750000)+'文件末尾';
  await fs.writeFile(file,original);
  const entry=await open(file);
  const first=await (await request(entry.url)).text();
  expect(first).toContain('下一页');
  expect(first).not.toContain('<script>not markup');
  const last=Number(first.match(/max="(\d+)"/)?.[1]);
  expect(last).toBeGreaterThan(1);
  const parts=[];
  for(let i=1;i<=last;i++){
    const url=entry.url+'?page='+i;
    expect(entry.allows(url)).toBe(true);
    const body=await (await request(url)).text();
    parts.push(body.match(/<pre><span>([\s\S]*?)<\/span><\/pre>/)?.[1]);
  }
  expect(parts.join('')).toBe(original.replaceAll('<','&lt;').replaceAll('>','&gt;'));
  expect(entry.allows(entry.url+'?page=0')).toBe(false);
  expect(entry.allows(entry.url+'?page=2&other=1')).toBe(false);
  expect((await request(entry.url+'?page='+(last+1))).status).toBe(404);
});
it('preserves medium-sized CSV tables and Markdown formatting before switching to paged text',async()=>{
 const root=await fixture();
 for(const [ext,body,tag] of [['csv','A,B\n'+'Item name,42\n'.repeat(6000),'<table>'],['md','# Title\n\n'+'a'.repeat(530000),'<h1>Title</h1>']]){
  const file=path.join(root,'sample.'+ext);
  await fs.writeFile(file,body);
  const page=await (await request((await open(file)).url)).text();
  expect(page.includes(tag)).toBe(true);
 }
});
