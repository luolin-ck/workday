const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {constants}=require('node:fs');
const {execFileSync}=require('node:child_process');
async function buildProjectFiles(destination,testing=false){
 if(process.platform!=='darwin')throw new Error('项目文件操作原生程序仅支持 macOS');
 const root=path.resolve(__dirname,'../..'),temporary=await fs.mkdtemp(path.join(os.tmpdir(),'workday-files-build-'));
 try{
  const sdk=execFileSync('/usr/bin/xcrun',['--sdk','macosx','--show-sdk-path'],{encoding:'utf8'}).trim(),swift=execFileSync('/usr/bin/xcrun',['--sdk','macosx','--find','swiftc'],{encoding:'utf8'}).trim(),binary=path.join(temporary,'project-files');
  execFileSync(swift,['-sdk',sdk,'-target',`${process.arch==='arm64'?'arm64':'x86_64'}-apple-macosx12.0`,'-O','-module-cache-path',path.join(temporary,'modules'),...(testing?['-D','PROJECT_FILES_TESTING']:[]),path.join(root,'native/project-files.swift'),'-o',binary],{stdio:'inherit'});
  execFileSync('/usr/bin/codesign',['--force','--sign','-',binary],{stdio:'inherit'});
  await fs.mkdir(path.dirname(destination),{recursive:true});
  const staged=path.join(path.dirname(destination),'.project-files-'+randomUUID());
  try{await fs.copyFile(binary,staged,constants.COPYFILE_EXCL);await fs.chmod(staged,0o755);await fs.rename(staged,destination);}finally{await fs.rm(staged,{force:true});}
  return destination;
 }finally{await fs.rm(temporary,{recursive:true,force:true});}
}
module.exports={buildProjectFiles};
if(require.main===module){if(process.argv.length>2)throw new Error('用法：node scripts/build/build-project-files.cjs');buildProjectFiles(path.resolve(__dirname,'../../native/project-files')).catch(error=>{console.error(error.message);process.exitCode=1;});}
