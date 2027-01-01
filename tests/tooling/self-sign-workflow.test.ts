import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {parse} from 'yaml';

const {build,sign,publish}=parse(readFileSync('.github/workflows/release.yml','utf8')).jobs;
const fingerprint='A1'.repeat(32);
const team='ABCDE12345';
const tag='v1.2.3';
const shell=(script:string,env:Record<string,string>)=>spawnSync('/bin/bash',['-c',script],{
 encoding:'utf8',env:{PATH:'/usr/bin:/bin',...env}
});

it('accepts at most one signing mode and validates it before building',()=>{
 const target=build.steps.find((s:{id:string})=>s.id==='target');
 expect(target.env.SELF_SIGN_SHA256).toContain('vars.WORKDAY_MAC_SELF_SIGN_SHA256');
 const run=(pin:string,id='',ref=tag)=>shell(target.run,{TEAM:id,SELF_SIGN_SHA256:pin,GITHUB_EVENT_NAME:'push',
  GITHUB_REF_TYPE:'tag',GITHUB_REF_NAME:ref,GITHUB_OUTPUT:'/dev/null',GITHUB_ENV:'/dev/null'});
 expect(run(fingerprint).status).toBe(0);
 expect(target.run).toContain('echo "self_sign_sha256=$SELF_SIGN_SHA256" >> "$GITHUB_OUTPUT"');
 expect(run('').status).toBe(0);
 expect(run('',team).status).toBe(0);
 expect(run(fingerprint,team).status).not.toBe(0);
 expect(run('','invalid').status).not.toBe(0);
 expect(run('','','v1.2.3\nextra=evil').status).not.toBe(0);
 for(const invalid of [fingerprint.toLowerCase(),fingerprint.slice(1),fingerprint+'\n','G'.repeat(64)])
  expect(run(invalid).status).not.toBe(0);
});

it('does not let the official release silently go back to ad hoc signing',()=>{
 const target=build.steps.find((s:{id:string})=>s.id==='target');
 const run=(pin:string,id:string)=>shell(target.run,{TEAM:id,SELF_SIGN_SHA256:pin,GITHUB_EVENT_NAME:'push',
  GITHUB_REPOSITORY:'luolin-ck/workday',GITHUB_REF_TYPE:'tag',GITHUB_REF_NAME:tag,GITHUB_OUTPUT:'/dev/null',GITHUB_ENV:'/dev/null'});
 expect(run('','').status).not.toBe(0);
 expect(run(fingerprint,'').status).toBe(0);
 expect(run('',team).status).toBe(0);
});

it('routes both pinned architectures through the protected signer and rejects publishing after a failed or skipped signature',()=>{
 const configured="vars.WORKDAY_MAC_SELF_SIGN_SHA256 != ''";
 const unset="vars.WORKDAY_MAC_SELF_SIGN_SHA256 == ''";
 expect(build.outputs.self_sign_sha256).toContain('steps.target.outputs.self_sign_sha256');
 expect(sign.if).toContain(configured);
 expect(sign.env.WORKDAY_MAC_SELF_SIGN_SHA256).toContain('needs.build.outputs.self_sign_sha256');
 const pack=build.steps.find((s:{id:string})=>s.id==='package');
 const archive=build.steps.find((s:{run?:string})=>s.run?.includes('stage.tar'));
 const upload=build.steps.find((s:{with?:{name?:string}})=>s.with?.name?.startsWith('signing-input-'));
 expect(archive.if).toContain(configured);
 expect(upload.if).toContain(configured);
 expect(pack.if).toContain(unset);
 expect(pack.run).toContain('WORKDAY_MAC_SELF_SIGN_SHA256');
 expect(publish.if).toContain(unset);
 expect(publish.if).toContain(configured);
});

it('stops before publishing if a tag changed after the build',()=>{
 const guard=publish.steps[1];
 expect(guard.env?.EXPECTED_COMMIT).toContain('needs.build.outputs.commit');
 const check=(commit:string)=>shell('git() { echo verified; }\n'+guard.run,{EXPECTED_COMMIT:commit});
 expect(check('verified').status).toBe(0);
 expect(check('other').status).not.toBe(0);
});

it('checks the version tag and main ancestry on the signing runner before installing dependencies',()=>{
 const guard=sign.steps[1].run;
 expect(sign.steps[0].with['fetch-depth']).toBe(0);
 expect(guard).toContain('git merge-base --is-ancestor');
 const run=(ref:string,wrongTag=false,diverged=false)=>shell(`
 git() {
   case "$*" in
     "rev-parse HEAD") echo version ;;
     "rev-parse --verify refs/tags/v1.2.3^{commit}") echo ${wrongTag?'other':'version'} ;;
     "merge-base --is-ancestor HEAD origin/main") return ${diverged?1:0} ;;
     *) return 127 ;;
   esac
 }
 ${guard}`,{VERSION_TAG:tag,GITHUB_REF:ref});
 for(const ref of ['refs/heads/main','refs/tags/'+tag]){
  expect(run(ref).status).toBe(0);
  expect(run(ref,true).status).not.toBe(0);
  expect(run(ref,false,true).status).not.toBe(0);
 }
 expect(run('refs/heads/feature').status).not.toBe(0);
 expect(run('refs/tags/v1.0.0').status).not.toBe(0);
});

it('uses the reviewed workflow signer for main retries without changing tagged application sources',()=>{
 const retry=sign.steps.find((s:{id?:string})=>s.id==='retry-signer');
 expect(retry?.if).toBe("github.ref == 'refs/heads/main'");
 const run=(fail:string)=>shell(`
  git() {
    if [[ "$1" == merge-base ]]; then [[ "$3" != "$FAIL" ]]; return; fi
    echo "$*"
  }
  ${retry.run}`,{GITHUB_SHA:'reviewed',FAIL:fail});
 expect(run('').stdout.trim()).toBe('restore --source=reviewed -- scripts/release/sign-mac.sh');
 for (const fail of ['HEAD','reviewed']) expect(run(fail).status).not.toBe(0);
});

it.runIf(process.platform==='darwin')('passes only the self-sign pin and temporary keychain to the signer, without changing trust',()=>{
 const script=readFileSync('scripts/release/sign-mac.sh','utf8');
 expect(script).not.toMatch(/add-trusted-cert|trust-settings-import|trustAsRoot/);
 const dir=mkdtempSync(join(tmpdir(),'workday-self-sign-'));
 try{
  writeFileSync(join(dir,'node'),`#!/bin/bash
set -e
[[ -z "$WORKDAY_MAC_CERTIFICATE_PASSWORD$WORKDAY_MAC_CERTIFICATE_P12_BASE64$WORKDAY_MAC_TEAM_ID" ]] || exit 1
[[ "$2" == --sign-only && "$3" == "$HOME/"*"/sign.keychain-db" ]] || exit 1
echo "$WORKDAY_MAC_SELF_SIGN_SHA256"
`,{mode:0o700});
  const run=(pin:string,id='',runner='')=>shell('mock_security() { echo "$1"; }\n'+script.replaceAll('/usr/bin/security','mock_security'),{
   WORKDAY_SIGNING_RUNNER:runner,
   PATH:dir+':/usr/bin:/bin',RUNNER_TEMP:dir,HOME:dir,WORKDAY_MAC_TEAM_ID:id,WORKDAY_MAC_SELF_SIGN_SHA256:pin,
   WORKDAY_MAC_CERTIFICATE_P12_BASE64:'dGVzdA==',WORKDAY_MAC_CERTIFICATE_PASSWORD:'fixture-only'});
  const result=run(fingerprint);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(fingerprint+'\ndelete-keychain');
  expect(result.stdout).not.toContain('list-keychains');
  const hosted=run(fingerprint,'','github-hosted');
  expect(hosted.stdout).toContain('list-keychains\n'+fingerprint);
  expect(hosted.status).toBe(0);
  expect(sign.steps.find((s:{id?:string})=>s.id==='codesign').env.WORKDAY_SIGNING_RUNNER).toContain('runner.environment');
  for(const invalid of [run(fingerprint,team),run('invalid')]){
   expect(invalid.status).not.toBe(0);
   expect(invalid.stdout).not.toContain('create-keychain');
  }
  expect(readdirSync(dir)).toEqual(['node']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
