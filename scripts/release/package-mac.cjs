const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {X509Certificate}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const appId='local.workday.desktop';
const calendarId=appId+'.calendar';
const nativeDir='Contents/Resources/app/native';
const helpers=['calendar-events','project-files','chat-attachments','image-gif','desktop-window','cua-driver','meeting-input',...(process.arch==='arm64'?['meeting-speakers']:[])];
const sdkDir='Contents/Resources/app/node_modules';
function driverLibraries(app,arch){
 const driver=path.join(app,sdkDir,'@trycua','cua-driver-darwin-'+arch);
 return [path.join(driver,'libcua_driver_sdk.dylib'),path.join(driver,'cua_driver_node_runtime.node'),
  path.join(app,sdkDir,'@ubjs','node-darwin-'+arch,'uniffi-runtime-napi.darwin-'+arch+'.node'),
  ...['libonnxruntime.dylib','libsherpa-onnx-c-api.dylib','sherpa-onnx.node'].map(name=>path.join(app,sdkDir,'sherpa-onnx-darwin-'+arch,name))];
}

function developerSigningOptions(app,team,lookup=()=>execFileSync('/usr/bin/security',['find-identity','-v','-p','codesigning'],{encoding:'utf8'})){
 if(!team)return null;
 if(!/^[A-Z0-9]{10}$/.test(team))throw Error('WorkDay 的 Apple Team ID 格式无效');
 const identities=lookup().matchAll(/^\s*\d+\) ([A-Fa-f0-9]{40}) "Developer ID Application: [^"\n]+ \(([A-Z0-9]{10})\)"/gm);
 const match=Array.from(identities).find(identity=>identity[2]===team);
 if(!match)throw Error('未找到指定团队的 Developer ID Application 签名证书，已停止打包');
 return signingOptions(app,match[1].toUpperCase());
}

function signingOptions(app,identity){
 const calendar=path.join(app,nativeDir,'calendar-events');
 const input=path.join(app,nativeDir,'meeting-input'),audio='com.apple.security.device.audio-input';
 const libraries=new Set(['arm64','x64'].flatMap(arch=>driverLibraries(app,arch)));
 const jit='com.apple.security.cs.allow-jit',events='com.apple.security.personal-information.calendars';
 return {
  app,platform:'darwin',type:'distribution',identity,
  preAutoEntitlements:false,preEmbedProvisioningProfile:false,
  // Resource files (including SQLite WASM) are sealed by the bundle signature.
  ignore:[file=>file.startsWith(path.join(app,'Contents/Resources/'))&&!file.startsWith(path.join(app,nativeDir)+'/')&&!libraries.has(file)],
  optionsForFile(file){
   if(file===calendar)return {entitlements:[events],additionalArguments:['--identifier',calendarId]};
   if(file===input)return {entitlements:[audio],additionalArguments:['--identifier',appId+'.meeting-input']};
   if(file===app)return {entitlements:[jit,events,audio]};
   return {entitlements:file.endsWith('.app')?[jit]:[]};
  }
 };
}

function validateSigningMode(team,pin){
 if(team&&pin)throw Error('Developer ID 与固定自签名配置互斥');
 if(pin&&!/^[0-9A-F]{64}$/.test(pin))throw Error('自签名证书 SHA-256 格式无效');
}

function pinnedCertificate(cert,pin){
 if(!cert||cert.fingerprint256.replaceAll(':','')!==pin)throw Error('自签名证书 SHA-256 不匹配');
 if(cert.ca||cert.issuer!==cert.subject||!cert.verify(cert.publicKey)||!cert.keyUsage?.includes('1.3.6.1.5.5.7.3.3')||
    cert.validFromDate>Date.now()||cert.validToDate<=Date.now())throw Error('需要有效的自签名代码签名证书');
 // codesign uses SHA-1 as a keychain selector. The independent pin above is SHA-256.
 return cert.fingerprint.replaceAll(':','');
}

function nativeId(name){return name==='calendar-events'?calendarId:appId+'.'+name;}

function selfSigningOptions(app,pin,keychain,lookup=chain=>execFileSync('/usr/bin/security',
 ['find-certificate','-a','-p',chain],{encoding:'utf8'})){
 validateSigningMode('',pin);
 if(!keychain||!path.isAbsolute(keychain))throw Error('自签名需要专用钥匙串');
 const certs=lookup(keychain).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)||[];
 const signer=certs.map(pem=>new X509Certificate(pem)).find(cert=>cert.fingerprint256.replaceAll(':','')===pin);
 const options=signingOptions(app,pinnedCertificate(signer,pin));
 // System trust is not required. Keep Electron's existing local runtime mode:
 // no Apple Team ID is available for Hardened Runtime library validation.
 return {...options,keychain,identityValidation:false,optionsForFile(file){
  const name=path.basename(file);
  const additionalArguments=path.dirname(file)===path.join(app,nativeDir)&&helpers.includes(name)
   ?['--identifier',nativeId(name)]:[];
  return {timestamp:'none',hardenedRuntime:false,entitlements:[],additionalArguments};
 }};
}

function checkSelfRequirement(requirement,id,identity){
 const prefix='designated => identifier "'+id+'" and certificate ';
 const hash=' = H"'+identity.toLowerCase()+'"';
 if(!['root','leaf','0'].some(slot=>requirement.trim()===prefix+slot+hash))
  throw Error('自签名要求不稳定或应用标识不匹配：'+id);
}

async function verifySelfSigned(app,pin){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'workday-signature-'));
 try{
  const targets=[[app,appId],...helpers.map(name=>[path.join(app,nativeDir,name),nativeId(name)]),
   ...driverLibraries(app,process.arch).map(file=>[file])];
  for(const [i,[file,id]] of targets.entries()){
   const prefix=path.join(temp,i+'-');
   const requirement=execFileSync('/usr/bin/codesign',['--display','-r-','--extract-certificates='+prefix,file],
    {encoding:'utf8',stdio:'pipe'});
   const bytes=await fs.readFile(prefix+'0').catch(error=>{if(error.code!=='ENOENT')throw error;});
   const identity=pinnedCertificate(bytes&&new X509Certificate(bytes),pin);
   if(id)checkSelfRequirement(requirement,id,identity);
   execFileSync('/usr/bin/codesign',['--verify','--strict','-R=certificate leaf = H"'+identity+'"',file],{stdio:'pipe'});
  }
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}

function developerRequirement(team,id){
 if(!/^[A-Z0-9]{10}$/.test(team))throw Error('WorkDay 的 Apple Team ID 格式无效');
 return '-R=anchor apple generic and certificate leaf[subject.OU] = "'+team+'" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'+(id?' and identifier "'+id+'"':'');
}

async function signStage(destination,team,options,pin){
 const native=path.join(destination,nativeDir);
 const runtime=[...helpers.map(name=>path.join(native,name)),...driverLibraries(destination,process.arch)];
 const codesign=(...args)=>execFileSync('/usr/bin/codesign',args,{stdio:'inherit'});
 if(options){
  const {sign}=await import('@electron/osx-sign');
  await sign(options);
  // Check the privacy clients without overriding Apple's designated requirements.
  if(pin)await verifySelfSigned(destination,pin);
  else for(const [file,id] of [[destination,appId],[path.join(native,'calendar-events'),calendarId],[path.join(native,'meeting-input'),appId+'.meeting-input']]){
   codesign('--verify','--strict',developerRequirement(team,id),file);
  }
 }else{
  for(const file of runtime)codesign('--force','--sign','-',file);
  codesign('--force','--deep','--sign','-',destination);
 }
 if(!pin)for(const file of runtime){
  const requirement=options?[developerRequirement(team)]:[];
  codesign('--verify','--strict',...requirement,file);
 }
 codesign('--verify','--deep','--strict',destination);
}

// The protected runner signs the stage from the build runner. Do not load
// application modules, build helpers or npm while the keychain is unlocked.
async function signOnly(keychain){
 const team=process.env.WORKDAY_MAC_TEAM_ID,pin=process.env.WORKDAY_MAC_SELF_SIGN_SHA256;
 validateSigningMode(team,pin);
 if(!(team||pin)||!keychain||!path.isAbsolute(keychain))throw Error('签名需要指定身份和专用钥匙串');
 const root=await fs.realpath(path.resolve(__dirname,'../..'));
 const stage=path.join(root,'release','WorkDay-update-stage.app');
 if(await fs.realpath(stage)!==stage)throw Error('签名路径不能包含符号链接');
 const links=execFileSync('/usr/bin/find',[stage,'-type','l','-print0'],{encoding:'utf8'});
 for(const file of links.split('\0').filter(Boolean)){
  if(path.isAbsolute(await fs.readlink(file))||!(await fs.realpath(file)).startsWith(stage+'/'))throw Error('签名包包含无效链接');
 }
 const options=pin?selfSigningOptions(stage,pin,keychain):developerSigningOptions(stage,team,()=>execFileSync('/usr/bin/security',
  ['find-identity','-v','-p','codesigning',keychain],{encoding:'utf8'}));
 if(!options)throw Error('找不到正式签名身份');
 await signStage(stage,team,{...options,keychain},pin);
}

function validateStage(root,destination,processes=''){
 const release=path.join(root,'release'),resolved=path.resolve(destination);
 if(destination!==resolved||path.dirname(resolved)!==release||!/^WorkDay(?:-[a-z0-9]+)*-stage\.app$/.test(path.basename(resolved)))throw new Error('只能生成 release 下的 WorkDay-*-stage.app，不能覆盖 live 或回滚包');
 if(processes.includes(resolved+'/Contents/'))throw new Error('目标 stage 正在运行，请正常退出后重试');
 return resolved;
}
async function main(){
 if(process.platform!=='darwin')throw new Error('该本地产物脚本仅支持 macOS');
 if(process.argv[2]==='--sign-only')return signOnly(process.argv[3]);
 validateSigningMode(process.env.WORKDAY_MAC_TEAM_ID,process.env.WORKDAY_MAC_SELF_SIGN_SHA256);
 if(process.env.WORKDAY_MAC_SELF_SIGN_SHA256)throw Error('固定自签名应在独立的 --sign-only 步骤执行');
 const {buildProjectFiles}=require('../build/build-project-files.cjs');
 const {buildChatAttachments}=require('../build/build-chat-attachments.cjs');
 const {buildImageGif}=require('../build/build-image-gif.cjs');
 const {buildCuaDriver}=require('../build/build-cua-driver.cjs');
 const root=await fs.realpath(path.resolve(__dirname,'../..'));
 if(process.argv.length>3)throw new Error('用法：node scripts/release/package-mac.cjs [release 中的 stage 绝对路径]');
 const destination=validateStage(root,process.argv[2]??path.join(root,'release','WorkDay-meetings-stage.app'),execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8'}));
 const team=process.env.WORKDAY_MAC_TEAM_ID;
 const signing=developerSigningOptions(destination,team);
 const release=path.dirname(destination),icon=path.join(root,'assets','branding','workday.icns');
 await fs.mkdir(release,{recursive:true});
 if(await fs.realpath(release)!==release)throw new Error('release 不能是符号链接');
 try{if((await fs.lstat(destination)).isSymbolicLink())throw new Error('stage 不能是符号链接');}catch(error){if(error.code!=='ENOENT')throw error;}
 await fs.access(path.join(root,'dist','main','index.js'));await fs.access(path.join(root,'dist','renderer','index.html'));await fs.access(icon);
 const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'workday-calendar-build-'));
 try{
  const binary=path.join(temporary,'calendar-events');
  const projectFiles=await buildProjectFiles(path.join(temporary,'project-files'));
  const chatAttachments=await buildChatAttachments(path.join(temporary,'chat-attachments'));
  const imageGif=await buildImageGif(path.join(temporary,'image-gif'));
  const {buildDesktopWindow}=require('../build/build-desktop-window.cjs');
  const desktopWindow=await buildDesktopWindow(path.join(temporary,'desktop-window'));
  const cuaDriver=await buildCuaDriver();
  const input=await require('../build/build-meeting-input.cjs').buildMeetingInput(path.join(temporary,'meeting-input'));
  const speakers=await require('../build/build-meeting-speakers.cjs').buildMeetingSpeakers(path.join(temporary,'meeting-speakers'));
  const sdk=execFileSync('/usr/bin/xcrun',['--sdk','macosx','--show-sdk-path'],{encoding:'utf8'}).trim();
  const swift=execFileSync('/usr/bin/xcrun',['--sdk','macosx','--find','swiftc'],{encoding:'utf8'}).trim();
  execFileSync(swift,['-sdk',sdk,'-target',`${process.arch==='arm64'?'arm64':'x86_64'}-apple-macosx12.0`,'-O','-module-cache-path',path.join(temporary,'modules'),path.join(root,'native/calendar-events.swift'),'-Xlinker','-sectcreate','-Xlinker','__TEXT','-Xlinker','__info_plist','-Xlinker',path.join(root,'native/calendar-events-Info.plist'),'-o',binary],{stdio:'inherit'});
  // Validate again immediately before replacing the explicitly named stage.
  validateStage(root,destination,execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8'}));
  await fs.rm(destination,{recursive:true,force:true});
  await fs.cp(path.join(root,'node_modules/electron/dist/Electron.app'),destination,{recursive:true,verbatimSymlinks:true});
  await fs.copyFile(icon,path.join(destination,'Contents/Resources/workday.icns'));
  const resource=path.join(destination,'Contents/Resources/app');await fs.mkdir(resource,{recursive:true});
  const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  await fs.writeFile(path.join(resource,'package.json'),JSON.stringify({name:pkg.name,version:pkg.version,main:pkg.main,dependencies:pkg.dependencies},null,2));
  await fs.cp(path.join(root,'dist'),path.join(resource,'dist'),{recursive:true,verbatimSymlinks:true});
  await fs.mkdir(path.join(resource,'native'),{recursive:true});await fs.copyFile(binary,path.join(resource,'native/calendar-events'));await fs.copyFile(projectFiles,path.join(resource,'native/project-files'));await fs.copyFile(chatAttachments,path.join(resource,'native/chat-attachments'));await fs.copyFile(imageGif,path.join(resource,'native/image-gif'));
  await fs.copyFile(desktopWindow,path.join(resource,'native/desktop-window'));
  await fs.copyFile(cuaDriver,path.join(resource,'native/cua-driver'));
  await fs.copyFile(input,path.join(resource,'native/meeting-input'));
  if(speakers){
   await fs.copyFile(speakers,path.join(resource,'native/meeting-speakers'));
   await fs.copyFile(path.join(root,'native/meeting-speakers-swift/.build-local/FluidAudio-LICENSE.txt'),path.join(resource,'FluidAudio-LICENSE.txt'));
  }
  const npm=process.env.npm_execpath||path.join(path.dirname(process.execPath),'../lib/node_modules/npm/bin/npm-cli.js');let output;
  try{output=execFileSync(process.execPath,[npm,'ls','--omit=dev','--all','--parseable'],{cwd:root,encoding:'utf8'});}catch(error){if(!error.stdout)throw error;output=error.stdout.toString();}
  const dirs=output.trim().split('\n').filter(p=>p.startsWith(path.join(root,'node_modules')+path.sep));
  for(const dir of dirs){const relative=path.relative(root,dir);await fs.mkdir(path.dirname(path.join(resource,relative)),{recursive:true});await fs.cp(dir,path.join(resource,relative),{recursive:true,verbatimSymlinks:true});}
  const plist=path.join(destination,'Contents/Info.plist');
  const microphone='点击录制后使用当前麦克风，在本机实时转写会议。只保存文字，不保存录音文件。';
  const hasMic=require('node:child_process').spawnSync('/usr/libexec/PlistBuddy',['-c','Print :NSMicrophoneUsageDescription',plist]).status===0;
  execFileSync('/usr/libexec/PlistBuddy',['-c',(hasMic?'Set :NSMicrophoneUsageDescription ':'Add :NSMicrophoneUsageDescription string ')+microphone,plist]);
  for(const [key,value] of Object.entries({CFBundleName:'WorkDay',CFBundleDisplayName:'WorkDay',CFBundleIdentifier:appId,CFBundleShortVersionString:pkg.version,CFBundleVersion:pkg.version,CFBundleIconFile:'workday.icns'}))execFileSync('/usr/libexec/PlistBuddy',['-c',`Set :${key} ${value}`,plist]);
  const permission='只读取「我的日历（钉钉）」中的会议，显示在 WorkDay 月历中。不会修改日历或发送给 AI。';
  for(const key of ['NSCalendarsFullAccessUsageDescription','NSCalendarsUsageDescription'])execFileSync('/usr/libexec/PlistBuddy',['-c',`Add :${key} string ${permission}`,plist]);
  await fs.rm(path.join(destination,'Contents/Resources/default_app.asar'),{force:true});
  await signStage(destination,team,signing);
  console.log('macOS stage 已生成：'+destination+(signing?'（Developer ID 签名，未公证）':'（临时签名，未公证）'));
 }finally{await fs.rm(temporary,{recursive:true,force:true});}
}
module.exports={validateStage,developerSigningOptions,developerRequirement,validateSigningMode,selfSigningOptions,checkSelfRequirement,verifySelfSigned};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
