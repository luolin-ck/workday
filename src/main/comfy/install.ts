import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {safeFetch} from '../network';
import {AppError,requireThat} from '../validation';

const run=promisify(execFile);
// ComfyUI v0.48.0 and the official macOS arm64 uv wheel. Never use renderer-provided URLs or paths.
const source={
 url:'https://codeload.github.com/Comfy-Org/ComfyUI/tar.gz/96489a738aa2b10cf8505d63348543d5d9e0595a',
 sha256:'9b4a4aafa495b98bc79633f1125d9f5c6b8fe42c797c5a1834dc39d2e06f9e06',size:13151285,
};
const wheel={
 url:'https://files.pythonhosted.org/packages/ce/db/c41ace81b8ef5d5952433df38e321c0b6e5f88ce210c508b14f84817963f/uv-0.10.12-py3-none-macosx_11_0_arm64.whl',
 sha256:'551f799d53e397843b6cde7e3c61de716fb487da512a21a954b7d0cbc06967e0',size:20454594,
};

export async function linkedRuntime(directory:string){
 const link=path.join(directory,'comfy-runtime');
 const stat=await fs.lstat(link).catch(error=>{if(error.code!=='ENOENT')throw error;});
 if(!stat)return;
 const root=stat.isSymbolicLink()&&await fs.realpath(link).catch(()=>null);
 requireThat(root,'ComfyUI 运行目录链接无效，请检查 comfy-runtime 后重试','COMFY');
 return root;
}

async function download(asset:typeof source,file:string,signal:AbortSignal){
 const deadline=AbortSignal.any([signal,AbortSignal.timeout(10*60*1000)]);
 const response=await safeFetch(asset.url,{signal:deadline});
 const reader=response.body?.getReader();
 requireThat(response.ok&&reader,'下载 ComfyUI 安装文件失败，请检查网络后重试','COMFY');
 const chunks:Uint8Array[]=[];
 let bytes=0;
 const invalid='安装文件校验失败，已停止安装';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   bytes+=value.length;
   requireThat(bytes<=asset.size,invalid,'COMFY');
   chunks.push(value);
  }
 }finally{await reader.cancel().catch(()=>{});}
 const data=Buffer.concat(chunks);
 requireThat(bytes===asset.size&&createHash('sha256').update(data).digest('hex')===asset.sha256,invalid,'COMFY');
 await fs.writeFile(file,data,{flag:'wx',mode:0o600});
}

export async function installComfy(directory:string,signal:AbortSignal){
 if(await linkedRuntime(directory))return false;
 signal.throwIfAborted();
 const root=await fs.mkdtemp(path.join(directory,'comfy-local-'));
 const options={cwd:root,signal,env:{
  HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8',PATH:'/usr/bin:/bin',
  UV_HTTP_TIMEOUT:'180',PYTHONNOUSERSITE:'1',
 }};
 let step='下载 ComfyUI 安装文件';
 try{
  const archive=path.join(root,'source.tar.gz');
  await download(source,archive,signal);
  await fs.mkdir(path.join(root,'ComfyUI'));
  await run('/usr/bin/tar',['-xkf',archive,'-C','ComfyUI','--strip-components','1','--no-same-owner'],options);
  await fs.unlink(archive);
  await fs.access(path.join(root,'ComfyUI/main.py'));

  step='准备 Python 环境';
  let uv='/opt/homebrew/bin/uv';
  if(!await fs.access(uv,fs.constants.X_OK).then(()=>true,()=>false)){
   const file=path.join(root,'uv.whl');
   await download(wheel,file,signal);
   await run('/usr/bin/tar',['-xkf',file,'--strip-components','2','uv-0.10.12.data/scripts/uv'],options);
   await fs.unlink(file);
   uv=path.join(root,'uv');
  }
  await run(uv,['--no-config','--no-progress','venv','--python','3.12','.venv'],options);
  step='安装 ComfyUI 依赖';
  await run(uv,['--no-config','--no-progress','pip','install','--python','.venv/bin/python',
   '--index-url','https://pypi.org/simple','--only-binary',':all:','--require-hashes',
   '-r',path.join(__dirname,'macos-arm64.lock')],options);
  signal.throwIfAborted();
  step='保存 ComfyUI 运行环境';
  // Publish only a complete installation. An existing link always wins.
  await fs.symlink(root,path.join(directory,'comfy-runtime'));
  return true;
 }catch(error){
  await fs.rm(root,{recursive:true,force:true}).catch(()=>{});
  if(error instanceof AppError)throw error;
  throw new AppError('COMFY',step+'失败，请检查网络和可用磁盘空间后重试');
 }
}
