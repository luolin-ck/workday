import {describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {createRequire} from 'node:module';
const {validateStage,developerSigningOptions}=createRequire(import.meta.url)('../../scripts/release/package-mac.cjs');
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
 it('packages and verifies both Mac architectures with the same signing configuration',()=>{
  const {jobs}=parse(readFileSync(new URL('../../.github/workflows/release.yml',import.meta.url),'utf8'));
  const steps=jobs.build.steps;
  const pack=steps.find((step:{run?:string})=>step.run?.includes('scripts/release/package-mac.cjs'));
  expect(pack.if).toBeUndefined();
  expect(pack.run).toMatch(/package-mac\.cjs[\s\S]*package-update\.cjs[\s\S]*update-package-smoke\.cjs/);
  const signer=steps.findIndex((step:{uses?:string})=>step.uses?.startsWith('apple-actions/import-codesign-certs@'));
  if(signer!==-1 || pack.env?.WORKDAY_MAC_TEAM_ID){
   expect(signer).toBeGreaterThan(0);
   expect(signer).toBeLessThan(steps.indexOf(pack));
   expect(steps[signer].if).toContain("vars.WORKDAY_MAC_TEAM_ID != ''");
   expect(pack.env.WORKDAY_MAC_TEAM_ID).toContain('vars.WORKDAY_MAC_TEAM_ID');
  }
 });
 it('includes the local diarizer license and verifies the microphone privacy client identifier',()=>{
  const pack=readFileSync('scripts/release/package-mac.cjs','utf8');
  expect(pack).toContain('FluidAudio-LICENSE.txt');
  expect(pack).toContain("[path.join(native,'meeting-input'),appId+'.meeting-input']");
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
