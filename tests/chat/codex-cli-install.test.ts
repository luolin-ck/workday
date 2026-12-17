import {afterEach,expect,it,vi} from 'vitest';
import path from 'node:path';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {CodexCliManager} from '../../src/main/chat/codex-cli-install';
import {fixture} from '../fixtures/chat-service';
import {OPERATIONS} from '../../src/shared/api';
import {schemas} from '../../src/main/schemas';

afterEach(()=>vi.unstubAllEnvs());

it.each(['sources.codexStatus','sources.codexInstall'] as const)('%s accepts no path, command, version or URL from the renderer',op=>{
 expect(OPERATIONS).toContain(op);
 expect(schemas[op].parse({})).toEqual({});
 for(const key of ['url','path','version','command'])expect(schemas[op].safeParse({[key]:'untrusted'}).success).toBe(false);
});

it('diagnoses a missing explicit CLI without installing a private copy that would never be used',async()=>{
 const {service,dir}=await fixture();
 vi.stubEnv('WORKDAY_CODEX_CLI',path.join(dir,'not-installed'));
 const request=vi.fn();
 vi.stubGlobal('fetch',request);
 for(const op of ['sources.codexStatus','sources.codexInstall'] as const){
  await expect(service.call(op,{})).resolves.toMatchObject({installed:false,action:'none',message:expect.stringContaining('WORKDAY_CODEX_CLI')});
 }
 expect(request).not.toHaveBeenCalled();
});

const latest='https://api.github.com/repos/openai/codex/releases/latest';
const name='codex-aarch64-apple-darwin';
const assetUrl='https://api.github.com/repos/openai/codex/releases/assets/12345';
const bytes=Buffer.from('fixture');
function release(data=bytes){
 return {tag_name:'rust-v0.100.0',draft:false,prerelease:false,assets:[{
  id:12345,name:name+'.tar.gz',size:data.length,digest:'sha256:'+createHash('sha256').update(data).digest('hex'),
  browser_download_url:'https://invalid.example/ignored',
 }]};
}
function setup(version?:string,directory='/unused',archive=bytes){
 vi.stubEnv('WORKDAY_CODEX_CLI','');
 const request=vi.fn(async(url:string,_init:RequestInit)=>{
  if(url===latest)return Response.json(release(archive));
  if(url===assetUrl)return new Response(new Uint8Array(archive));
  throw Error('Unexpected URL');
 });
 const detect=vi.fn(async()=>version?{file:'/fixture/codex',version:{core:version.split('-')[0].split('.'),prerelease:version.split('-')[1]?.split('.')??[]}}:undefined);
 const verify=vi.fn(async(_file:string,_version:string)=>{});
 const host={arch:'arm64',platform:'darwin',detect,request,verify};
 return {manager:new CodexCliManager(directory,host),request,verify,host};
}

it.each([
 [undefined,'install'],['0.99.1','update'],['0.100.0-beta.9','update'],['0.100.0','none'],['0.101.0-alpha.1','none']
] as const)('detects %s and offers %s without downloading or downgrading',async(version,action)=>{
 const {manager,request}=setup(version);
 const status=await manager.check();
 expect(status).toMatchObject({installed:!!version,latest:'0.100.0',action});
 expect(status.version).toBe(version);
 expect(request).toHaveBeenCalledWith(latest,expect.objectContaining({credentials:'omit',redirect:'error'}));
 if(action==='none')await manager.install();
 expect(request.mock.calls.every(([url])=>url===latest)).toBe(true);
});

it('preserves local status offline, allows retry and checks a withdrawn or invalid release again on click',async()=>{
 const {manager,request,host}=setup('0.99.0');
 request.mockRejectedValueOnce(Error('private URL'));
 const status=await manager.check();
 expect(status).toMatchObject({version:'0.99.0',action:'none',message:expect.stringContaining('网络')});
 expect(status.message).not.toContain('private');
 expect((await manager.check()).action).toBe('update');
 for(const patch of [{draft:true},{prerelease:true},{tag_name:'rust-v0.100.0/other'},{assets:[]},{assets:[{...release().assets[0],id:'../../'}]},{assets:[{...release().assets[0],digest:null}]}]){
  request.mockResolvedValueOnce(Response.json({...release(),...patch}));
  await expect(manager.install()).rejects.toThrow();
 }
 expect(request.mock.calls.every(([url])=>url===latest)).toBe(true);
 host.arch='x64';
 request.mockResolvedValueOnce(Response.json({...release(),assets:[{...release().assets[0],name:'codex-x86_64-apple-darwin.tar.gz'}]}));
 expect((await manager.check()).action).toBe('update');
});

it('keeps the install action available when no CLI is installed and the version check is offline',async()=>{
 const {manager,request}=setup();
 request.mockRejectedValueOnce(Error('offline'));
 expect(await manager.check()).toMatchObject({installed:false,action:'install',message:expect.stringContaining('网络')});
 expect(request).toHaveBeenCalledTimes(1);
});

it('distinguishes a failed version probe from a missing installation without offering a blind update',async()=>{
 const {host,request}=setup();
 const manager=new CodexCliManager('/unused',{...host,detect:async()=>({file:'/existing/codex'})});
 expect(await manager.check()).toMatchObject({installed:true,action:'none',message:expect.stringContaining('读取')});
 expect(request).not.toHaveBeenCalled();
});

async function archiveFixture(dir:string,entry=name){
 await fs.writeFile(path.join(dir,entry),'fixture only');
 await promisify(execFile)('/usr/bin/tar',['-czf',path.join(dir,'fixture.tar.gz'),'-C',dir,entry],{env:{...process.env,COPYFILE_DISABLE:'1'}});
 return fs.readFile(path.join(dir,'fixture.tar.gz'));
}
it.each([undefined,'0.99.0'])('installs from %s once, verifies before switching and cleans up staging',async(version)=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-install-'));
 try{
  const {manager,request,verify}=setup(version,dir,await archiveFixture(dir));
  const file=path.join(dir,'codex-cli','codex');
  if(version){await fs.mkdir(path.dirname(file));await fs.writeFile(file,'old');}
  verify.mockImplementation(async(temp,expected)=>{
   expect(expected).toBe('0.100.0');
   expect(await fs.readFile(temp,'utf8')).toBe('fixture only');
   if(version)expect(await fs.readFile(file,'utf8')).toBe('old');
  });
  const install=manager.install();
  const results=await Promise.all([install,manager.install(),manager.check()]);
  for(const result of results)expect(result).toMatchObject({installed:true,version:'0.100.0',action:'none'});
  expect(verify).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.map(([url])=>url)).toEqual([latest,assetUrl]);
  expect(request.mock.calls[1][1]).toMatchObject({credentials:'omit',headers:{Accept:'application/octet-stream'}});
  expect(await fs.readFile(file,'utf8')).toBe('fixture only');
  expect(await fs.readdir(path.dirname(file))).toEqual(['codex']);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

it('rejects damaged downloads, unexpected archive entries and failed signature checks without touching the old CLI',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-install-'));
 try{
  const file=path.join(dir,'codex-cli','codex');
  await fs.mkdir(path.dirname(file));await fs.writeFile(file,'old');
  const archive=await archiveFixture(dir);
  const {manager,verify,request}=setup('0.99.0',dir,archive);
  request.mockResolvedValueOnce(Response.json(release(archive))).mockResolvedValueOnce(new Response(new Uint8Array(archive.length)));
  await expect(manager.install()).rejects.toThrow(/校验/);
  expect(verify).not.toHaveBeenCalled();
  const unexpected=setup('0.99.0',dir,await archiveFixture(dir,'other'));
  await expect(unexpected.manager.install()).rejects.toThrow();
  expect(unexpected.verify).not.toHaveBeenCalled();
  verify.mockRejectedValueOnce(Error('sensitive path'));
  await expect(manager.install()).rejects.toThrow(/验证/);
  expect(await fs.readFile(file,'utf8')).toBe('old');
  expect(await fs.readdir(path.dirname(file))).toEqual(['codex']);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
