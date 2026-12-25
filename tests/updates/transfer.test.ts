import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {download, downloadVerified, UpdateClient} from '../../src/main/updates/client';
import {stageUpdate} from '../../src/main/updates/install';

const release = {version:'0.2.19', arch:'arm64' as const, notes:'', size:3,
  sha256:createHash('sha256').update('abc').digest('hex')};
let dir:string, file:string;
beforeEach(async()=>{
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-transfer-'));
  file=path.join(dir,'archive.zip');
});
afterEach(async()=>{await fs.rm(dir,{recursive:true,force:true});});

function interrupted(data:string, error:Error = new TypeError('connection reset')) {
  let sent=false;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) controller.error(error);
      else { sent=true; controller.enqueue(Buffer.from(data)); }
    },
  }));
}

it('accepts a late stream error only after all bytes are written and verified',async()=>{
  const progress=vi.fn();
  const request=vi.fn(async()=>interrupted('abc'));
  await download(release,file,request,progress);
  expect(await fs.readFile(file,'utf8')).toBe('abc');
  expect(request).toHaveBeenCalledOnce();
  expect(progress.mock.calls).toEqual([[100]]);
});

it.each(['bad','abcd'])('never reports completion for a bad digest or oversized ZIP (%s)',async data=>{
  const progress=vi.fn(), request=vi.fn(async()=>new Response(data));
  await expect(download(release,file,request,progress)).rejects.toThrow();
  expect(progress).not.toHaveBeenCalledWith(100);
  expect(request).toHaveBeenCalledOnce();
});

it.each(['error','eof'])('requests only the missing suffix after a partial %s',async end=>{
  const request=vi.fn(async(_url:string, _init:RequestInit)=>new Response('c',{
    status:206, headers:{'Content-Range':'bytes 2-2/3'},
  })).mockResolvedValueOnce(end==='error'?interrupted('ab'):new Response('ab'));
  const progress=vi.fn();
  await download(release,file,request,progress);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toBe(request.mock.calls[0][0]);
  expect(new Headers(request.mock.calls[1][1].headers).get('Range')).toBe('bytes=2-');
  expect(await fs.readFile(file,'utf8')).toBe('abc');
  expect(progress.mock.calls).toEqual([[66],[100]]);
});

it('does not append a second copy when the server ignores Range',async()=>{
  const request=vi.fn(async()=>new Response('abc')).mockResolvedValueOnce(interrupted('ab'));
  await download(release,file,request,vi.fn());
  expect(await fs.readFile(file,'utf8')).toBe('abc');
});

it.each(['bytes 1-2/3','bytes 2-2/4',null])('refuses a mismatched range %s before appending',async range=>{
  const request=vi.fn(async()=>new Response('c',{status:206,headers:range?{'Content-Range':range}:{}}))
    .mockResolvedValueOnce(interrupted('ab'));
  await expect(download(release,file,request,vi.fn())).rejects.toThrow(/续传/);
  expect(request).toHaveBeenCalledTimes(2);
});

it('still rejects a corrupt ZIP on a late stream failure and an explicit abort on a complete ZIP',async()=>{
  for (const [data,error] of [['bad',new TypeError()],['abc',new DOMException('quit','AbortError')]] as const) {
    const progress=vi.fn(), request=vi.fn(async()=>interrupted(data,error));
    await expect(download(release,file+data,request,progress)).rejects.toThrow();
    expect(progress).not.toHaveBeenCalledWith(100);
    expect(request).toHaveBeenCalledOnce();
  }
});

it('keeps the one-shot transfer used for the separate CLI installer',async()=>{
  const request=vi.fn(async()=>interrupted('ab'));
  await expect(downloadVerified('https://github.com/fixture',release,file,request)).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});

it('reports the actual unpack step, removes staging, and leaves work unlocked on a malformed archive',async()=>{
  const lock={reserveUpdate:vi.fn(),cancelUpdate:vi.fn()};
  const currentVersion='0.2.18';
  const client=new UpdateClient(currentVersion,async()=>release,(asset,progress)=>
    stageUpdate(path.join(dir,'WorkDay.app'),currentVersion,asset,async()=>new Response('abc'),progress,lock),vi.fn());
  await client.check();
  expect(await client.install()).toMatchObject({status:'error',error:expect.stringMatching(/解压|读取更新包/)});
  expect(client.state.error).not.toContain(dir);
  expect(lock.reserveUpdate).not.toHaveBeenCalled();
  expect(await fs.readdir(dir)).toEqual([]);
});

it.each(['ab','abc'])('does not resume or finish when quitting ends the stream after %s',async data=>{
  const quit=new AbortController(), progress=vi.fn();
  const request=vi.fn(async()=>{
    quit.abort();
    return interrupted(data,Error('net::ERR_ABORTED'));
  });
  await expect(download(release,file,request,progress,quit.signal)).rejects.toMatchObject({name:'AbortError'});
  expect(request).toHaveBeenCalledOnce();
  expect(progress).not.toHaveBeenCalledWith(100);
});

it('validates the source again before accepting a resumed response',async()=>{
  const reply=new Response('c',{status:206,headers:{'Content-Range':'bytes 2-2/3'}});
  Object.defineProperty(reply,'url',{value:'https://example.invalid/zip'});
  const request=vi.fn(async()=>reply).mockResolvedValueOnce(interrupted('ab'));
  await expect(download(release,file,request,vi.fn())).rejects.toThrow(/来源/);
  expect(request).toHaveBeenCalledTimes(2);
});

it('stops after two incomplete resumes even if each request advanced',async()=>{
  const request=vi.fn(async(_url:string,init:RequestInit)=>{
    const start=Number(new Headers(init.headers).get('Range')?.slice(6,-1)??0);
    return new Response(String(start),{status:206,headers:{'Content-Range':`bytes ${start}-3/4`}});
  });
  await expect(download({...release,size:4},file,request,vi.fn())).rejects.toThrow(/中断/);
  expect(request).toHaveBeenCalledTimes(3);
});
