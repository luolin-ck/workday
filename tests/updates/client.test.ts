import {afterEach, beforeEach, describe, it, expect, vi} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fixture} from '../fixtures/chat-service';
import {UpdateClient, readRelease, download, safeEntry, newer} from '../../src/main/updates/client';

const root = 'https://github.com/luolin-ck/workday/releases';
const release = {version:'0.10.0', arch:'arm64' as const, notes:'  新版本  ', size:3,
  sha256:createHash('sha256').update('abc').digest('hex')};
const reply = (data:unknown) => async () => Response.json(data);
it('uses the actual package version for the desktop and the update card',async()=>{
  const {service}=await fixture();
  expect((await service.call('state.get',{})).appVersion).toBe(require('../../package.json').version);
});
it('compares stable tags numerically and rejects prereleases or ambiguous fields',()=>{
  expect(newer('0.10.0','0.9.20')).toBe(true);
  expect(newer('1.0.0','1.0.0')).toBe(false);
  expect(newer('0.99.0','1.0.0')).toBe(false);
  for(const bad of ['0.10.1-rc.1','1.02.3','1.2','2.3.4/path','1.2.3000000000000000000']) expect(()=>newer(bad,'0.2.0')).toThrow();
});
it('uses the fixed version manifest and never accepts a download URL from its contents',async()=>{
  const request=vi.fn(reply(release));
  expect(await readRelease('arm64',request)).toMatchObject({notes:'新版本',version:'0.10.0'});
  expect(request).toHaveBeenCalledWith(root+'/latest/download/WorkDay-mac-arm64.json',expect.objectContaining({credentials:'omit'}));
  for(const entry of [{arch:'x64'},{version:'../../2'},{url:'https://outside.invalid/'},{size:-1},{size:2**32},{sha256:'abcd'},{notes:'a'.repeat(16000)}])
    await expect(readRelease('arm64',reply({...release,...entry}))).rejects.toThrow();
  await expect(readRelease('arm64',async()=>new Response('oops',{status:503}))).rejects.toThrow();
});
it('checks sizes and SHA-256 before unpacking the exact version and architecture',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'workday-release-test-'));
  const progress=vi.fn();
  try{
    const file=path.join(dir,'archive.zip');
    const request=vi.fn(async()=>new Response('abc'));
    await download(release,file,request,progress);
    expect(await readFile(file,'utf8')).toBe('abc');
    expect(request).toHaveBeenCalledWith(root+'/download/v0.10.0/WorkDay-0.10.0-mac-arm64.zip',expect.objectContaining({credentials:'omit'}));
    expect(progress).toHaveBeenLastCalledWith(100);
    for(const data of ['a','xyz','abcd'])await expect(download(release,path.join(dir,data+'.zip'),async()=>new Response(data),progress)).rejects.toThrow();
  }finally{await rm(dir,{recursive:true,force:true});}
});
it('accepts only entries under the fixed WorkDay bundle',()=>{
  expect(safeEntry('WorkDay.app/Contents/MacOS/Electron')).toBe(true);
  for (const entry of ['.DS_Store','../WorkDay.app','/WorkDay.app','WorkDay.app/../fake','WorkDay.app/Contents/../../escape','Other.app/Contents','WorkDay.app/x\\y']) expect(safeEntry(entry)).toBe(false);
});
it('announces only newer releases and refreshes the version before install, coalescing clicks', async()=>{
  const changes=vi.fn(), stage=vi.fn(async()=>{}), latest=vi.fn(async()=>({...release}));
  const client=new UpdateClient('0.2.0', latest, stage, changes);
  await client.install();
  expect(stage).not.toHaveBeenCalled();
  expect(await client.check()).toMatchObject({status:'available',version:'0.10.0'});
  expect(stage).not.toHaveBeenCalled();
  latest.mockResolvedValue({...release,version:'0.11.0'});
  await Promise.all([client.install(),client.install(),client.check()]);
  expect(stage).toHaveBeenCalledTimes(1);
  expect(stage.mock.calls[0]).toEqual([expect.objectContaining({version:'0.11.0'}),expect.any(Function)]);
  expect(client.state).toMatchObject({status:'installing',version:'0.11.0'});
  expect(changes).toHaveBeenCalledWith(expect.objectContaining({status:'downloading'}));
});
it('queues one intentional install behind a background check and rereads the latest version',async()=>{
  const latest=vi.fn(async()=>release), stage=vi.fn(async()=>{});
  const client=new UpdateClient('0.2.0',latest,stage,vi.fn());
  await client.check();
  latest.mockResolvedValueOnce({...release,version:'0.11.0'}).mockResolvedValueOnce({...release,version:'0.12.0'});
  const check=client.check();
  const clicks=[client.install(),client.install()];
  expect(latest).toHaveBeenCalledTimes(2);
  expect(await check).toMatchObject({status:'available',version:'0.11.0'});
  for(const pending of clicks)expect(await pending).toMatchObject({status:'installing',version:'0.12.0'});
  expect(latest).toHaveBeenCalledTimes(3);
  expect(stage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({version:'0.12.0'}),expect.any(Function));
});
it('drops an install when the background check withdraws the available version',async()=>{
  const latest=vi.fn(async()=>release), stage=vi.fn(async()=>{});
  const client=new UpdateClient('0.2.0',latest,stage,vi.fn());
  await client.check();
  latest.mockResolvedValueOnce({...release,version:'0.2.0'});
  await Promise.all([client.check(),client.install(),client.install()]);
  expect(client.state.status).toBe('current');
  expect(latest).toHaveBeenCalledTimes(2);
  expect(stage).not.toHaveBeenCalled();
});
it('never shows a downgrade or installs a retracted release, and recovers from an offline check',async()=>{
  const stage=vi.fn(), latest=vi.fn(async()=>release);
  const client=new UpdateClient('0.2.0',latest,stage,vi.fn());
  latest.mockRejectedValueOnce(Error('internal-only'));
  expect(await client.check()).toMatchObject({status:'error'});
  expect(client.state.error).not.toContain('internal-only');
  await client.check();
  latest.mockResolvedValue({...release,version:'0.2.0'});
  expect(await client.install()).toMatchObject({status:'current'});
  expect(client.state.version).toBeUndefined();
  expect(stage).not.toHaveBeenCalled();
});
it('identifies a failed release recheck before any file is downloaded',async()=>{
  const latest=vi.fn(async()=>release), stage=vi.fn();
  const client=new UpdateClient('0.1.0',latest,stage,vi.fn());
  await client.check();
  latest.mockRejectedValueOnce(new TypeError('private URL'));
  expect(await client.install()).toMatchObject({status:'error',version:'0.10.0',error:expect.stringMatching(/检查更新/)});
  expect(client.state.error).not.toContain('private');
  expect(stage).not.toHaveBeenCalled();
});

it('retries a failed installation without losing the available version',async()=>{
  const install=vi.fn().mockRejectedValueOnce(Error('private')).mockResolvedValueOnce(undefined);
  const client=new UpdateClient('0.1.0',async()=>release,install,vi.fn());
  await client.check();
  expect(await client.install()).toMatchObject({status:'error',version:'0.10.0'});
  expect(await client.install()).toMatchObject({status:'installing'});
});

it('prevents restarts during active work and blocks new work only while committing a swap',async()=>{
  const {service,store,chat}=await fixture();
  await store.transaction(()=>store.put('conversations',{...chat,activeRequestId:'active'}));
  expect(service.reserveUpdate()).toBe(false);
  await store.transaction(()=>store.put('conversations',chat));
  expect(service.reserveUpdate()).toBe(true);
  expect(service.reserveUpdate()).toBe(false);
  await expect(service.call('projects.save',{name:'Example',description:'',directory:null})).rejects.toThrow(/更新/);
  service.cancelUpdate();
  await expect(service.call('state.get',{})).resolves.toBeDefined();
});

function timedBody() {
  const cancel=vi.fn();
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const response=new Response(new ReadableStream<Uint8Array>({start(controller){body=controller;},cancel}));
  let signal!: AbortSignal;
  return {
    body, cancel,
    request:async (_url:string,init:RequestInit)=>{signal=init.signal!;return response;},
    aborted:()=>signal.aborted,
  };
}

describe('release transfer deadlines',()=>{
  let dir:string;
  beforeEach(async()=>{
    dir=await mkdtemp(path.join(tmpdir(),'workday-timed-update-'));
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    // Include native AbortSignal.timeout in the same virtual clock.
    vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{
      const controller=new AbortController();
      setTimeout(()=>controller.abort(),ms);
      return controller.signal;
    });
  });
  afterEach(async()=>{
    vi.restoreAllMocks();
    vi.useRealTimers();
    await rm(dir,{recursive:true,force:true});
  });

  it('keeps downloading for over an hour while bytes arrive between percentage changes',async()=>{
    const file=path.join(dir,'archive.zip');
    const data=Buffer.alloc(240,97);
    const asset={...release,size:data.length,sha256:createHash('sha256').update(data).digest('hex')};
    const slow=timedBody();
    const pending=download(asset,file,slow.request,vi.fn()).catch(error=>error);
    for(const byte of data){
      await vi.advanceTimersByTimeAsync(20_000);
      if(slow.aborted())break;
      slow.body.enqueue(Uint8Array.of(byte));
    }
    if(!slow.cancel.mock.calls.length)slow.body.close();
    const result=await pending;
    expect(slow.aborted()).toBe(false);
    expect(result).toBeUndefined();
    expect(await readFile(file)).toEqual(data);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts and cancels a ZIP only after 90 seconds without any new bytes',async()=>{
    const stalled=timedBody();
    const result=download(release,path.join(dir,'archive.zip'),stalled.request,vi.fn()).catch(error=>error);
    await vi.advanceTimersByTimeAsync(60_000);
    stalled.body.enqueue(Buffer.from('a'));
    await vi.advanceTimersByTimeAsync(60_000);
    stalled.body.enqueue(new Uint8Array());
    await vi.advanceTimersByTimeAsync(29_999);
    expect(stalled.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    if(!stalled.cancel.mock.calls.length)stalled.body.close();
    expect(await result).toMatchObject({message:expect.stringMatching(/下载.*超时|下载.*无进展/)});
    expect(stalled.aborted()).toBe(true);
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a 20 second overall deadline for manifests, even if bytes keep arriving',async()=>{
    const slow=timedBody();
    const result=readRelease('arm64',slow.request).catch(error=>error);
    await vi.advanceTimersByTimeAsync(15_000);
    slow.body.enqueue(Buffer.from('{'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(slow.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    if(!slow.cancel.mock.calls.length)slow.body.close();
    expect(await result).toBeInstanceOf(Error);
    expect(slow.aborted()).toBe(true);
    expect(slow.cancel).toHaveBeenCalledOnce();
  });
});
