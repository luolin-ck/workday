import {describe,expect,it,vi} from 'vitest';
import {parse} from 'yaml';
import {createRequire} from 'node:module';
import {execFileSync,spawnSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {validateStage,developerSigningOptions,selfSigningOptions,validateSigningMode,checkSelfRequirement}=createRequire(import.meta.url)('../../scripts/release/package-mac.cjs');
describe('macOS stage destination safety',()=>{
 const root='/project/WorkDay';
 it('accepts only a named stage directly in release',()=>{
  expect(validateStage(root,root+'/release/WorkDay-meetings-stage.app')).toBe(root+'/release/WorkDay-meetings-stage.app');
 });
 it.each(['/project/WorkDay/release/WorkDay.app','/project/WorkDay/release/previous-stage.app','/project/WorkDay/release/Other.app','/project/WorkDay/release/WorkDay-stage.app/child','/tmp/WorkDay-stage.app','/project/WorkDay/release/../WorkDay-stage.app'])('rejects deleting an unsafe destination %s',destination=>{
  expect(()=>validateStage(root,destination)).toThrow();
 });
 it('refuses to replace a running stage and ignores unrelated processes',()=>{
  const destination=root+'/release/WorkDay-meetings-stage.app';
  expect(()=>validateStage(root,destination,destination+'/Contents/MacOS/Electron')).toThrow('运行');
  expect(validateStage(root,destination,root+'/release/WorkDay.app/Contents/MacOS/Electron')).toBe(destination);
 });
});

describe('stable WorkDay signing',()=>{
 const app='/project/release/WorkDay-test-stage.app';
 const team='ABC123XYZ0';
 const fingerprint='B'.repeat(40);
 const identities=()=>[
  '  1) '+'A'.repeat(40)+' "Apple Development: Example ('+team+')"',
  '  2) '+fingerprint+' "Developer ID Application: Example ('+team+')"',
  '  3) '+'C'.repeat(40)+' "Developer ID Application: Example (OTHERTEAM1)"',
 ].join('\n');
 it('does not inspect the keychain for an unconfigured local build',()=>{
  const lookup=vi.fn();
  expect(developerSigningOptions(app,'',lookup)).toBeNull();
  expect(lookup).not.toHaveBeenCalled();
 });
 it('never falls back to a temporary signature for an invalid or missing team',()=>{
  expect(()=>developerSigningOptions(app,'invalid',identities)).toThrow('Team ID');
  expect(()=>developerSigningOptions(app,'NOTMYTEAM0',identities)).toThrow('Developer ID Application');
  expect(()=>developerSigningOptions(app,team,()=>identities().split('\n')[0])).toThrow('Developer ID Application');
 });
 it('selects only the specified team and keeps calendar access scoped to the app and calendar helper',()=>{
  const options=developerSigningOptions(app,team,identities);
  expect(options).toMatchObject({app,identity:fingerprint,platform:'darwin',type:'distribution'});
  const calendar='com.apple.security.personal-information.calendars';
  const input='com.apple.security.device.audio-input';
  expect(options.optionsForFile(app).entitlements).toEqual(['com.apple.security.cs.allow-jit',calendar,input]);
  const native=app+'/Contents/Resources/app/native/';
  expect(options.optionsForFile(native+'meeting-input')).toMatchObject({
   entitlements:[input],additionalArguments:['--identifier','local.workday.desktop.meeting-input']
  });
  expect(options.optionsForFile(native+'meeting-speakers').entitlements).toEqual([]);
  for (const name of ['sherpa-onnx.node','libsherpa-onnx-c-api.dylib','libonnxruntime.dylib'])
   expect(options.ignore[0](app+'/Contents/Resources/app/node_modules/sherpa-onnx-darwin-arm64/'+name)).toBe(false);
  expect(options.optionsForFile(native+'calendar-events')).toMatchObject({
   entitlements:[calendar],additionalArguments:['--identifier','local.workday.desktop.calendar']
  });
  expect(options.optionsForFile(native+'project-files').entitlements).toEqual([]);
  expect(options.optionsForFile(app+'/Contents/Frameworks/Electron Helper (Renderer).app').entitlements).toEqual(['com.apple.security.cs.allow-jit']);
 });
 it('rejects ambiguous signing modes, malformed pins and a missing dedicated keychain',()=>{
  const pin='B'.repeat(64);
  expect(()=>validateSigningMode(team,pin)).toThrow(/互斥/);
  for(const bad of ['A'.repeat(40),'X'.repeat(64),pin.toLowerCase(),pin+' ']){
   expect(()=>validateSigningMode('',bad)).toThrow(/SHA-256/);
  }
  const lookup=vi.fn();
  expect(()=>selfSigningOptions(app,pin,'',lookup)).toThrow(/钥匙串/);
  expect(lookup).not.toHaveBeenCalled();
 });
 it.runIf(process.platform==='darwin')('pins the exact certificate DER and preserves stable identifiers without relying on system trust',()=>{
  const cert=execFileSync('/usr/bin/openssl',['req','-new','-x509','-nodes','-newkey','rsa:2048','-days','1','-config','/dev/stdin','-keyout','/dev/null'],{
   input:'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=WorkDay Test\n[ext]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n',
   encoding:'utf8',stdio:'pipe'
  });
  const publicCert=new X509Certificate(cert);
  const pin=publicCert.fingerprint256.replaceAll(':',''),keychain='/tmp/workday-test.keychain-db';
  const lookup=vi.fn(()=>cert);
  const options=selfSigningOptions(app,pin,keychain,lookup);
  expect(lookup).toHaveBeenCalledWith(keychain);
  expect(options).toMatchObject({keychain,identity:publicCert.fingerprint.replaceAll(':',''),identityValidation:false});
  for(const [name,id] of [['calendar-events','calendar'],['meeting-input','meeting-input']]){
   expect(options.optionsForFile(app+'/Contents/Resources/app/native/'+name)).toMatchObject({
    timestamp:'none',hardenedRuntime:false,additionalArguments:['--identifier','local.workday.desktop.'+id]
   });
  }
  expect(()=>selfSigningOptions(app,'0'.repeat(64),keychain,lookup)).toThrow(/SHA-256/);
  expect(()=>selfSigningOptions(app,pin,keychain,()=>'')).toThrow(/SHA-256/);
 });
 it('accepts only an exact identifier and a stable designated requirement tied to the pinned certificate',()=>{
  const id='local.workday.desktop';
  const good='designated => identifier "'+id+'" and certificate root = H"'+fingerprint.toLowerCase()+'"';
  expect(()=>checkSelfRequirement(good,id,fingerprint)).not.toThrow();
  for(const bad of ['designated => cdhash H"'+fingerprint+'"',good+' or true',good.replace(id,'other'),good.replace('bbb','aaa')]){
   expect(()=>checkSelfRequirement(bad,id,fingerprint)).toThrow(/签名要求/);
  }
 });
 it('isolates optional Developer ID signing from both builds and publishes only the checked output',()=>{
  const {jobs}=parse(readFileSync(new URL('../../.github/workflows/release.yml',import.meta.url),'utf8'));
  const {build,sign,publish}=jobs;
  expect(sign).toMatchObject({needs:'build',environment:'macos-signing',strategy:build.strategy});
  expect(sign.if).toContain("vars.WORKDAY_MAC_TEAM_ID != ''");
  expect(build.outputs.commit).toContain('steps.source.outputs.commit');
  expect(sign.steps[0].with.ref).toContain('needs.build.outputs.commit');
  expect(JSON.stringify([build,publish,sign.env])).not.toContain('secrets.');
  const step=sign.steps.find((s:{id?:string})=>s.id==='codesign');
  expect(step.env.WORKDAY_MAC_CERTIFICATE_P12_BASE64).toContain('secrets.WORKDAY_MAC_CERTIFICATE_P12_BASE64');
  expect(step.env.WORKDAY_MAC_CERTIFICATE_PASSWORD).toContain('secrets.WORKDAY_MAC_CERTIFICATE_PASSWORD');
  expect(step.run).toContain('sign-mac.sh');
  expect(JSON.stringify(sign.steps.filter((s:unknown)=>s!==step))).not.toContain('secrets.');
  expect(JSON.stringify(sign.steps)).not.toMatch(/npm (exec|test|run build)|package-mac\.cjs/);
  expect(sign.steps.slice(0,sign.steps.indexOf(step)).some((s:{run?:string})=>s.run?.includes('npm ci --ignore-scripts'))).toBe(true);
  const pack=build.steps.find((s:{id?:string})=>s.id==='package');
  expect(pack.if).toContain("vars.WORKDAY_MAC_TEAM_ID == ''");
  expect(pack.if).toContain("steps.codesign.outcome == 'success'");
  expect(sign.steps.slice(sign.steps.indexOf(step)+1)).toEqual(build.steps.slice(build.steps.indexOf(pack)));
  expect(publish.if).toContain("needs.sign.result == 'success'");
  expect(publish.if).toContain("vars.WORKDAY_MAC_TEAM_ID == '' && needs.sign.result == 'skipped'");
 });
 it('includes the local diarizer license and verifies the microphone privacy client identifier',()=>{
  const pack=readFileSync('scripts/release/package-mac.cjs','utf8');
  expect(pack).toContain('FluidAudio-LICENSE.txt');
  expect(pack).toContain("[path.join(native,'meeting-input'),appId+'.meeting-input']");
 });
 it.runIf(process.platform==='darwin')('aborts on missing secrets or failed import and never gives the signer certificate secrets',()=>{
  const source=readFileSync('scripts/release/sign-mac.sh','utf8').replaceAll('/usr/bin/security','mock_security');
  const dir=mkdtempSync(join(tmpdir(),'workday-sign-test-'));
  try{
   const script='mock_security() { echo "$1"; [[ "$1" != "$FAIL" ]]; }\n'+source;
   writeFileSync(join(dir,'node'),'#!/bin/bash\nset -e\n[[ -z "$WORKDAY_MAC_CERTIFICATE_PASSWORD$WORKDAY_MAC_CERTIFICATE_P12_BASE64" ]]\necho signing\n',{mode:0o700});
   const run=(changes:Record<string,string>)=>spawnSync('/bin/bash',['-c',script],{encoding:'utf8',env:{
    PATH:dir+':/usr/bin:/bin',RUNNER_TEMP:dir,HOME:dir,WORKDAY_MAC_TEAM_ID:team,
    WORKDAY_MAC_CERTIFICATE_P12_BASE64:'Zml4dHVyZQ==',WORKDAY_MAC_CERTIFICATE_PASSWORD:'pass-test-value',FAIL:'',...changes}});
   for(const key of ['WORKDAY_MAC_CERTIFICATE_P12_BASE64','WORKDAY_MAC_CERTIFICATE_PASSWORD','WORKDAY_MAC_TEAM_ID']){
    const fail=run({[key]:''});
    expect(fail.status).not.toBe(0);
    expect(fail.stdout).not.toContain('signing');
   }
   const failure=run({FAIL:'import'});
   expect(failure.status).not.toBe(0);
   expect(failure.stdout).toContain('delete-keychain');
   expect(failure.stdout).not.toContain('signing');
   expect(run({FAIL:'delete-keychain'}).status).not.toBe(0);
   const success=run({});
   expect(success.status).toBe(0);
   expect(success.stdout).toMatch(/signing[\s\S]*delete-keychain/);
   expect(success.stdout+success.stderr+failure.stdout+failure.stderr).not.toMatch(/Zml4dHVyZQ==|pass-test-value/);
   expect(readdirSync(dir)).toEqual(['node']);
  }finally{rmSync(dir,{recursive:true,force:true});}
 });
 it('ships speech runtime licenses and third-party notices as public resources on both architectures',()=>{
  const notices = [
   ['sherpa-onnx-LICENSE.txt','Apache License'],
   ['onnxruntime-LICENSE.txt','Copyright (c) Microsoft Corporation'],
   ['onnxruntime-ThirdPartyNotices.txt','THIRD PARTY SOFTWARE NOTICES AND INFORMATION']
  ];
  for(const [name,header] of notices)expect(readFileSync('public/'+name,'utf8')).toContain(header);
 });
});
