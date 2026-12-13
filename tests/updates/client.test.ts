import {it, expect, vi} from 'vitest';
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
