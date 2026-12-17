import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {z} from 'zod';
import type {CodexCliStatus} from '../../shared/local-codex-source';
import {downloadVerified,githubBytes,UpdateError,type FetchUpdate} from '../updates/client';
import {AppError,requireThat} from '../validation';
import {cliVersion,compareVersion,detectLocalCodex,managedCodexPath,type CliVersion} from './codex-process';

const run=promisify(execFile);
const latestUrl='https://api.github.com/repos/openai/codex/releases/latest';
const releaseSchema=z.object({
  draft:z.literal(false),prerelease:z.literal(false),
  tag_name:z.string().regex(/^rust-v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/),
  assets:z.array(z.object({id:z.number().int().positive().safe(),name:z.string(),size:z.number(),digest:z.string().nullish()})),
});
const format=(v:CliVersion)=>v.core.join('.')+(v.prerelease.length?'-'+v.prerelease.join('.'):'');

async function latestRelease(target:string,request:FetchUpdate){
  const chunks:Uint8Array[]=[];
  for await(const part of githubBytes(request,latestUrl,2*1024*1024,'api'))chunks.push(part);
  const release=releaseSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  const name='codex-'+target+'-apple-darwin';
  const asset=release.assets.find(item=>item.name===name+'.tar.gz');
  if(!asset||!Number.isSafeInteger(asset.size)||asset.size<1||asset.size>512*1024*1024||!asset.digest?.match(/^sha256:[a-f0-9]{64}$/))
    throw new UpdateError('缺少适用于这台 Mac 的可验证安装包。');
  return {name,version:release.tag_name.slice('rust-v'.length),size:asset.size,sha256:asset.digest.slice(7),
    url:'https://api.github.com/repos/openai/codex/releases/assets/'+asset.id};
}

async function verifyBinary(file:string,expected:string){
  // Verify OpenAI's Developer ID before running the downloaded program, even for --version.
  await run('/usr/bin/codesign',['--verify','--strict',
    '-R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',file],
    {timeout:30_000,maxBuffer:4096});
  const version=await cliVersion(file,10_000);
  requireThat(version&&format(version)===expected,'无法验证安装包的 CLI 版本，已停止安装。','UNAVAILABLE');
}

type Host={
  arch:string;platform:string;request:FetchUpdate;
  detect:typeof detectLocalCodex;verify:typeof verifyBinary;
};
const desktop:Host={
  arch:process.arch,platform:process.platform,detect:detectLocalCodex,verify:verifyBinary,
  request:(url,init)=>process.versions.electron?require('electron').net.fetch(url,init):fetch(url,init),
};

async function stage(directory:string,release:Awaited<ReturnType<typeof latestRelease>>,host:Host){
  const destination=managedCodexPath(directory),root=path.dirname(destination);
  await fs.mkdir(root,{recursive:true,mode:0o700});
  requireThat((await fs.lstat(root)).isDirectory(),'CLI 安装目录不可用。','UNAVAILABLE');
  const temp=await fs.mkdtemp(path.join(root,'.install-'));
  try{
    const archive=path.join(temp,'download.tar.gz'),file=path.join(temp,release.name);
    await downloadVerified(release.url,release,archive,(url,init)=>
      host.request(url,{...init,headers:{Accept:'application/octet-stream'}}));
    const options={timeout:120_000,maxBuffer:4096};
    const list=await run('/usr/bin/tar',['-tf',archive],options);
    requireThat(list.stdout.trimEnd()===release.name,'CLI 安装包内容异常。','UNAVAILABLE');
    await run('/usr/bin/tar',['-xkf',archive,'--no-same-owner','-C',temp,release.name],options);
    const info=await fs.lstat(file);
    requireThat(info.isFile()&&info.nlink===1&&info.size<1024*1024*1024,'CLI 安装包内容异常。','UNAVAILABLE');
    await fs.chmod(file,0o700);
    await host.verify(file,release.version);
    // A single same-volume rename leaves active processes and the previous CLI intact on failure.
    await fs.rename(file,destination);
  }finally{await fs.rm(temp,{recursive:true,force:true}).catch(()=>{});}
}

export class CodexCliManager {
  private checking?:Promise<CodexCliStatus>;
  private installing?:Promise<CodexCliStatus>;
  constructor(private directory:string,private host:Host=desktop){}

  check(){
    if(this.installing)return this.installing;
    return this.checking??=this.refresh(false).finally(()=>{this.checking=undefined;});
  }
  install(){
    if(this.installing)return this.installing;
    // Coalesce clicks and recheck the current stable release, even if the dialog was left open.
    const pending=this.checking??Promise.resolve();
    return this.installing=pending.then(()=>this.refresh(true)).finally(()=>{this.installing=undefined;});
  }

  private async refresh(install:boolean):Promise<CodexCliStatus>{
    const local=await this.host.detect(this.directory);
    const current:CodexCliStatus={installed:!!local,version:local?.version&&format(local.version),action:'none'};
    if(process.env.WORKDAY_CODEX_CLI)return {...current,message:local?.version
      ?'已通过 WORKDAY_CODEX_CLI 指定 CLI，请在原安装位置更新。':'请检查 WORKDAY_CODEX_CLI 指定的程序是否可用。'};
    if(local&&!local.version)return {...current,message:'无法读取 CLI 版本，请检查程序是否能正常运行。'};
    const target=this.host.arch==='arm64'?'aarch64':this.host.arch==='x64'?'x86_64':null;
    if(!target||this.host.platform!=='darwin')return {...current,message:'一键安装仅支持 Apple 芯片和 Intel 芯片的 Mac。'};
    let release:Awaited<ReturnType<typeof latestRelease>>;
    try{release=await latestRelease(target,this.host.request);}
    catch(error){
      const message=error instanceof UpdateError?error.message:'无法获取 Codex 最新版，请检查网络后重试。';
      if(install)throw new AppError('REMOTE',message);
      return {...current,action:local?'none':'install',message};
    }
    current.latest=release.version;
    if(local?.version){
      const diff=compareVersion(local.version,{core:release.version.split('.'),prerelease:[]});
      if(diff>=0)return diff?{...current,message:'当前版本比最新稳定版更新。'}:current;
    }
    if(!install)return {...current,action:local?'update':'install'};
    try{await stage(this.directory,release,this.host);}
    catch(error){
      if(error instanceof AppError)throw error;
      throw new AppError('UNAVAILABLE',error instanceof UpdateError?error.message:'下载或验证 Codex CLI 失败，未更改当前版本。');
    }
    return {installed:true,version:release.version,latest:release.version,action:'none'};
  }
}
