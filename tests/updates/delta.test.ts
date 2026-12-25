import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createHash, randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {applyDelta,bundleTree,treeDigest} from '../../src/main/updates/delta';
import {launchSwap} from '../../src/main/updates/swap';
import {stageUpdate} from '../../src/main/updates/install';
import {UpdateClient, type Release, type FetchUpdate} from '../../src/main/updates/client';

vi.mock('../../src/main/updates/swap',()=>({launchSwap:vi.fn()}));
const {writeDelta}=createRequire(import.meta.url)('../../scripts/release/package-delta.cjs');
const release:Release = {version:'1.2.3',arch:'arm64',size:100000,sha256:'a'.repeat(64),notes:''};
const base='https://github.com/luolin-ck/workday/releases/download/v1.2.3/';
const metadata=base+'WorkDay-mac-arm64.delta.json';
const patch=base+'WorkDay-1.2.3-mac-arm64.delta.gz';
const full=base+'WorkDay-1.2.3-mac-arm64.zip';
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
const delta={format:1,from:'1.2.2',version:'1.2.3',arch:'arm64',fullSha256:release.sha256,
  treeSha256:'b'.repeat(64),size:3,sha256:hash(Buffer.from('abc'))};
let root:string, live:string;
const lock={reserveUpdate:vi.fn(),cancelUpdate:vi.fn()};
beforeEach(async()=>{
  vi.clearAllMocks();
  root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-delta-')));
  live=path.join(root,'WorkDay.app');
  await fs.mkdir(path.join(live,'Contents'),{recursive:true});
  await fs.writeFile(path.join(live,'Contents/base'),'original');
});
afterEach(async()=>{await fs.rm(root,{force:true,recursive:true});});

async function fallback(request:FetchUpdate, signal?:AbortSignal) {
  await expect(stageUpdate(live,delta.from,release,request,vi.fn(),lock,signal)).rejects.toThrow();
  expect(lock.reserveUpdate).not.toHaveBeenCalled();
  expect(await fs.readdir(root)).toEqual(['WorkDay.app']);
  expect(await fs.readFile(path.join(live,'Contents/base'),'utf8')).toBe('original');
}

it.each([null,{arch:'x64'},{from:'1.2.1'},{from:'1.2.3'},{version:'1.3.0'},{fullSha256:'0'.repeat(64)},
  {url:'https://example.invalid'},{size:release.size},{format:2}])('falls back without fetching an unsuitable delta %#',async change=>{
  const request=vi.fn(async(url:string)=>url===metadata&&change?Response.json({...delta,...change}):new Response(null,{status:404}));
  await fallback(request);
  expect(request.mock.calls.map(call=>call[0])).toEqual([metadata,full]);
});

it.each(['bad','abc','interrupted'])('cleans up before a single full fallback (%s)',async data=>{
  let partial:string|undefined;
  let fullStage:string[]=[];
  const request=vi.fn(async(url:string)=>{
    if (url===metadata) return Response.json(delta);
    if (url===patch) {
      partial=(await fs.readdir(root)).find(name=>name.startsWith('.workday-update-'));
      if (data==='interrupted') throw new DOMException('connection closed','AbortError');
      return new Response(data);
    }
    fullStage=await fs.readdir(root);
    return new Response(null,{status:503});
  });
  await fallback(request,new AbortController().signal);
  expect(request.mock.calls.map(call=>call[0])).toEqual([metadata,patch,full]);
  expect(partial).toBeDefined();
  expect(fullStage).toHaveLength(2);
  expect(fullStage).not.toContain(partial);
});

it('does not download a full ZIP on quit during a delta transfer',async()=>{
  const quit=new AbortController();
  const request=vi.fn(async(url:string)=>{
    if(url===metadata) return Response.json(delta);
    quit.abort();
    throw new DOMException('quit','AbortError');
  });
  await fallback(request,quit.signal);
  expect(request.mock.calls.map(call=>call[0])).toEqual([metadata,patch]);
});

async function signed(app:string) {
  const contents=path.join(app,'Contents');
  await fs.mkdir(path.join(contents,'Resources/app'),{recursive:true});
  await fs.mkdir(path.join(contents,'MacOS'),{recursive:true});
  // The fixture is only signed and inspected, never executed.
  execFileSync('/usr/bin/cc',['-x','c','-','-o',path.join(contents,'MacOS/Electron')],{input:'int main(void){return 0;}'});
  await fs.writeFile(path.join(contents,'Resources/app/package.json'),JSON.stringify({
    name:'workday',version:release.version,main:'dist/main/index.js',
  }));
  await fs.writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>local.workday.desktop</string>
    <key>CFBundleExecutable</key><string>Electron</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1.2.3</string>
    <key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>`);
  await fs.writeFile(path.join(contents,'Resources/keep'),randomBytes(110000));
  await fs.symlink('app',path.join(contents,'Resources/current'));
  await fs.symlink('current/package.json',path.join(contents,'Resources/ref'));
  execFileSync('/usr/bin/codesign',['--force','--sign','-',app],{stdio:'pipe'});
}

async function packages() {
  const next=path.join(root,'next/WorkDay.app');
  await signed(next);
  await fs.mkdir(path.join(live,'Contents/Resources'));
  await fs.copyFile(path.join(next,'Contents/Resources/keep'),path.join(live,'Contents/Resources/keep'));
  const zip=path.join(root,'full.zip');
  execFileSync('/usr/bin/ditto',['-c','-k','--keepParent','--norsrc','--noextattr','--noacl',next,zip]);
  const complete=await fs.readFile(zip);
  const info={...release,arch:process.arch as Release['arch'],size:complete.length,sha256:hash(complete)};
  const tree=await bundleTree(next);
  const deltaFile=path.join(root,'test.delta.gz');
  await writeDelta(await bundleTree(live),tree,next,deltaFile);
  const bytes=await fs.readFile(deltaFile);
  const manifest={...delta,arch:process.arch,fullSha256:info.sha256,size:bytes.length,sha256:hash(bytes),treeSha256:treeDigest(tree)};
  const request=vi.fn(async(url:string)=>url.endsWith('.json')?Response.json(manifest):
    new Response(url.endsWith('.zip')?complete:bytes));
  lock.reserveUpdate.mockReturnValue(true);
  return {info,request,tree,manifest};
}

it.runIf(process.platform==='darwin').each([
  {version:'1.2.2',asset:'.gz',type:'delta'},
  {version:'1.1.0',asset:'.zip',type:'full'},
])('selects only $type before downloading on $version, even with identical reusable files',async ({version,asset,type})=>{
  const {info,request,tree}=await packages();
  const changed=vi.fn();
  const client=new UpdateClient(version,async()=>info,(release,progress)=>stageUpdate(live,version,release,request,progress,lock),changed);
  await client.check();
  expect(await client.install()).toMatchObject({status:'installing'});
  expect(request.mock.calls.map(call=>path.extname(call[0]))).toEqual(['.json',asset]);
  expect(new Set(changed.mock.calls.map(([state])=>state.packageType).filter(Boolean))).toEqual(new Set([type]));
  expect(launchSwap).toHaveBeenCalledOnce();
  const [original,staged]=vi.mocked(launchSwap).mock.calls[0];
  expect(original).toBe(live);
  expect(await fs.readdir(path.dirname(staged))).toEqual(['WorkDay.app']);
  expect(await bundleTree(staged)).toEqual(tree);
  expect(await fs.readFile(path.join(live,'Contents/base'),'utf8')).toBe('original');
  expect((await fs.stat(path.join(staged,'Contents/Resources/keep'))).ino)
    .not.toEqual((await fs.stat(path.join(live,'Contents/Resources/keep'))).ino);
});

it.runIf(process.platform==='darwin')('retries a mismatched reused file from a clean full ZIP and signals the switch',async()=>{
  const {info,request,tree}=await packages();
  const original=path.join(live,'Contents/Resources/keep');
  const corrupted=Buffer.alloc(110000,1);
  await fs.writeFile(original,corrupted);
  const changed=vi.fn();
  const client=new UpdateClient(delta.from,async()=>info,(release,progress)=>stageUpdate(live,delta.from,release,request,progress,lock),changed);
  await client.check();
  expect(await client.install()).toMatchObject({status:'installing'});
  expect(request.mock.calls.map(call=>path.extname(call[0]))).toEqual(['.json','.gz','.zip']);
  const [,staged]=vi.mocked(launchSwap).mock.calls[0];
  expect(await bundleTree(staged)).toEqual(tree);
  expect(await fs.readFile(original)).toEqual(corrupted);
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({packageType:'delta'}));
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({packageType:'full',progress:0}));
});

it.runIf(process.platform==='darwin')('never falls back after a task lock refusal or a failed handoff',async()=>{
  const {info,request}=await packages();
  lock.reserveUpdate.mockReturnValueOnce(false);
  await expect(stageUpdate(live,delta.from,info,request,vi.fn(),lock)).rejects.toThrow(/任务/);
  vi.mocked(launchSwap).mockRejectedValueOnce(Error('failed'));
  await expect(stageUpdate(live,delta.from,info,request,vi.fn(),lock)).rejects.toThrow(/启动更新/);
  expect(request.mock.calls.map(call=>path.extname(call[0]))).toEqual(['.json','.gz','.json','.gz']);
  expect(lock.cancelUpdate).toHaveBeenCalledOnce();
  expect((await fs.readdir(root)).some(name=>name.startsWith('.workday-update-'))).toBe(false);
});

const contents={kind:'dir',path:'Contents',mode:0o755};
const blank={kind:'file',mode:0o644,size:0,copy:false,path:'Contents/new'};
async function archive(entries:unknown[]) {
  const header=Buffer.from(JSON.stringify(entries));
  const size=Buffer.alloc(4);
  size.writeUInt32BE(header.length);
  const file=path.join(root,'input.gz');
  await fs.writeFile(file,gzipSync(Buffer.concat([size,header])));
  return file;
}
it.each([
  [{...blank,path:'Contents/../../outside'}],
  [{...blank,path:'Contents/archive.asar'}],
  [{...blank,path:'/tmp/other'}],
  [blank,blank],
  [{kind:'link',path:'Contents/link',target:'../../other'}],
  [{kind:'link',path:'Contents/link',target:'base'},{...blank,path:'Contents/link/extra'}],
  [{...blank,mode:0o4755}],
  [{...blank,size:100}],
])('rejects unsafe or inconsistent plans before constructing a bundle %#',async(...items)=>{
  const file=await archive([contents,...items]);
  const work=await fs.mkdtemp(path.join(root,'delta-'));
  await expect(applyDelta(live,file,work,delta.treeSha256)).rejects.toThrow();
  await expect(fs.stat(path.join(work,'WorkDay.app'))).rejects.toMatchObject({code:'ENOENT'});
});

it('does not reuse a file reached through a symlink outside the source app',async()=>{
  await fs.writeFile(path.join(root,'other'),'data');
  await fs.symlink(root,path.join(live,'Contents/alias'));
  const file=await archive([contents,{...contents,path:'Contents/alias'},
    {...blank,path:'Contents/alias/other',copy:true,size:4}]);
  const work=await fs.mkdtemp(path.join(root,'delta-'));
  await expect(applyDelta(live,file,work,delta.treeSha256)).rejects.toThrow(/本地应用/);
  await expect(fs.stat(path.join(work,'WorkDay.app/Contents/alias/other'))).rejects.toMatchObject({code:'ENOENT'});
});
