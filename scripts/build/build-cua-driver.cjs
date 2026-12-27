const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');

// Official cua-driver-rs-v0.87.0 release hashes, checked before extraction and on each cache hit.
const release='0.87.0';
const builds={
 arm64:{arch:'arm64',archive:'83cd50380a000016da3e90df7fb8a4c69337634d8572573c60f4ae667858dc59',worker:'4fccde6aa6fe9bc2f5fb281b480160051939d74dbc401d1d30262be36b0e25b1'},
 x64:{arch:'x86_64',archive:'1b36ea98599927da5903ead11ea936316f4ca5415325ff102840eb5464e7b370',worker:'d6185b9b1b72a06abe5dd6df9a395c56d9ee913d5812e0d1369359f8b565d947'}
};
function buildFor(arch){
 if(!Object.hasOwn(builds,arch))throw Error('Cua Driver 不支持此架构');
 return builds[arch];
}
function digest(bytes){return createHash('sha256').update(bytes).digest('hex');}
function verifyWorker(arch,bytes){
 if(digest(bytes)!==buildFor(arch).worker)throw Error('Cua Driver 可执行文件校验失败');
}
async function buildCuaDriver(){
 if(process.platform!=='darwin')throw Error('Cua Driver 仅支持 macOS 构建');
 const build=buildFor(process.arch);
 const root=path.resolve(__dirname,'../..');
 const binary=path.join(root,'native/cua-driver');
 for(const name of ['cua-driver','cua-driver-darwin-'+process.arch]){
  if(require(path.join(root,'node_modules/@trycua',name,'package.json')).version!==release)throw Error('Cua Driver 与 SDK 版本不一致');
 }
 const existing=await fs.lstat(binary).catch(error=>{if(error.code!=='ENOENT')throw error;});
 if(existing&&!existing.isFile())throw Error('Cua Driver 构建路径必须为普通文件');
 if(existing&&digest(await fs.readFile(binary))===build.worker){
  await fs.access(binary,fs.constants.X_OK);
  return binary;
 }
 const url='https://github.com/trycua/cua/releases/download/cua-driver-rs-v'+release+'/cua-driver-rs-'+release+'-darwin-'+build.arch+'-binary.tar.gz';
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cua-'));
 try{
  const archive=path.join(temp,'release.tar.gz');
  execFileSync('/usr/bin/curl',['-q','--proto','=https','-fsSL','--max-time','120','--retry','2','-o',archive,url],{stdio:'inherit'});
  if(digest(await fs.readFile(archive))!==build.archive)throw Error('Cua Driver 下载包校验失败');
  execFileSync('/usr/bin/tar',['-xzf',archive,'-C',temp,'cua-driver']);
  const file=path.join(temp,'cua-driver');
  verifyWorker(process.arch,await fs.readFile(file));
  execFileSync('/usr/bin/codesign',['--verify','--strict','-R=anchor apple generic and identifier "cua-driver" and certificate leaf[subject.OU] = "YCK386LBJ7"',file],{stdio:'inherit'});
  await fs.rename(file,binary);
  return binary;
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}
module.exports={buildCuaDriver,verifyWorker};
if(require.main===module)buildCuaDriver().catch(error=>{console.error(error.message);process.exitCode=1;});
