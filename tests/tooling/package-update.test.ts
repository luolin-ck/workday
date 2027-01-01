import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const workflow = new URL('../../.github/workflows/release.yml',import.meta.url);
const load = () => createRequire(import.meta.url)('../../scripts/release/package-update.cjs');

it('publishes from version tags only after both macOS architectures have passed their checks', () => {
  const release = existsSync(workflow) ? parse(readFileSync(workflow,'utf8')) : {};
  expect(release.on?.push?.tags).toEqual(['v*.*.*']);
  expect(release.on?.push?.branches).toEqual(['main']);
  expect(release.jobs.build.if).toContain('Publish existing tag ');
  expect(release.jobs.build.steps.find((step:{uses?:string})=>step.uses?.startsWith('actions/checkout@')).with.ref).toContain('steps.target.outputs.tag');
  expect(release.jobs.publish.steps.find((step:{uses?:string})=>step.uses?.startsWith('actions/checkout@')).with.ref).toContain('needs.build.outputs.tag');
  expect(release.permissions.contents).toBe('read');
  const {build,publish}=release.jobs;
  expect(build.strategy.matrix.include.map((item:{arch:string})=>item.arch).sort()).toEqual(['arm64','x64']);
  expect(publish.needs).toEqual(['build','sign']);
  expect(publish.permissions.contents).toBe('write');
  const commands = (job:typeof build) => job.steps.map((step:{run?:string})=>step.run).join('\n');
  const buildSteps=commands(build);
  // Both architectures must run the real versioned notes check below, then check the packaged notes.
  expect(buildSteps).toMatch(/npm test -- [^\n]*tests\/tooling\/package-update\.test\.ts[\s\S]*npm run build[\s\S]*node scripts\/release\/package-update\.cjs[\s\S]*node scripts\/smoke\/update-package-smoke\.cjs/);
  const upload=build.steps.findIndex((step:{with?:{name?:string}})=>step.with?.name?.startsWith('workday-mac-'));
  const verify=build.steps.findIndex((step:{run?:string})=>step.run?.includes('node scripts/smoke/update-package-smoke.cjs'));
  expect(upload).toBeGreaterThan(verify);
  const steps=commands(publish);
  expect(steps).toContain('--notes-file "docs/releases/$version.md"');
  expect(steps).not.toContain('--generate-notes');
  for (const flag of ['gh release create', '--verify-tag', 'WorkDay-mac-arm64.json', 'WorkDay-mac-x64.json']) {
    expect(steps).toContain(flag);
  }
});

it('builds deltas after the full package verification and uploads both formats for each architecture',()=>{
  const {build,publish}=parse(readFileSync(workflow,'utf8')).jobs;
  const scripts=build.steps.map((step:{run?:string})=>step.run||'').join('\n');
  expect(scripts).toMatch(/update-package-smoke\.cjs[\s\S]*gh api --paginate[\s\S]*gh release download[\s\S]*node scripts\/release\/package-delta\.cjs/);
  const upload=build.steps.find((step:{with?:{name?:string}})=>step.with?.name?.startsWith('workday-mac-'));
  expect(upload.if).toContain("steps.package.outcome == 'success'");
  for(const name of ['WorkDay-*-mac-${{ matrix.arch }}.zip','WorkDay-mac-${{ matrix.arch }}.json',
      'WorkDay-*-mac-${{ matrix.arch }}.delta.gz','WorkDay-mac-${{ matrix.arch }}.delta.json']){
    expect(upload.with.path).toContain('release/'+name);
  }
  expect(build.outputs.previous).toBe('${{ steps.base.outputs.previous }}');
  expect(publish.steps.at(-1).env.PREVIOUS_VERSION).toBe('${{ needs.sign.outputs.previous || needs.build.outputs.previous }}');
});

describe.runIf(process.platform==='darwin')('release workflow with an offline GitHub CLI',()=>{
  const {build,publish}=parse(readFileSync(workflow,'utf8')).jobs;
  const roots:string[]=[];
  afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
  async function sandbox(){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'workday-ci-'));
    roots.push(root);
    const run=(script:string,env:Record<string,string>)=>execFileSync('/bin/bash',['-c',`
      gh() {
        if [[ "$1" == api ]]; then echo "$PAGES"; return "$API_STATUS"; fi
        printf '%s\\n' "$@"
      }
      ${script}
    `],{cwd:root,encoding:'utf8',stdio:'pipe',env:{PATH:'/usr/bin:/bin',RUNNER_TEMP:root,GITHUB_OUTPUT:path.join(root,'output'),
      VERSION_TAG:'v1.11.0',ARCH:'arm64',GH_REPO:'fixture/workday',API_STATUS:'0',...env}});
    return {root,run};
  }

  it('selects the highest earlier stable version numerically across pages and fails on API errors',async()=>{
    const {root,run}=await sandbox();
    const base=build.steps.find((step:{id?:string})=>step.id==='base');
    expect(base).toBeDefined();
    const stable=(tag_name:string)=>({tag_name,draft:false,prerelease:false});
    const pages=[[stable('v1.9.99'),stable('v1.11.0'),stable('v1.12.0'),stable('v1.10.8-beta')],
      [stable('v1.10.4'),{...stable('v1.10.5'),draft:true},{...stable('v1.10.6'),prerelease:true},stable('v1.10.7/other')]];
    expect(()=>run(base.run,{PAGES:'[[]]',API_STATUS:'1'})).toThrow();
    expect(run(base.run,{PAGES:'[[]]'})).not.toContain('download');
    const args=run(base.run,{PAGES:JSON.stringify(pages)});
    expect(args).toContain('WorkDay-1.10.4-mac-arm64.zip');
    expect(args).toContain('WorkDay-mac-arm64.json');
    expect(await fs.readFile(path.join(root,'output'),'utf8')).toBe('previous=none\nprevious=1.10.4\n');
  });

  it('requires both pairs of deltas when a base exists, always keeping both full downloads',async()=>{
    const {root,run}=await sandbox();
    const release=publish.steps.at(-1).run;
    const write=(name:string,text:string)=>fs.writeFile(path.join(root,'release',name),text);
    await fs.mkdir(path.join(root,'docs/releases'),{recursive:true});
    await fs.writeFile(path.join(root,'docs/releases/1.11.0.md'),'notes');
    await fs.mkdir(path.join(root,'release'));
    const assets:string[]=[];
    for(const arch of ['arm64','x64']){
      const info={arch,version:'1.11.0',size:4,sha256:createHash('sha256').update('full').digest('hex')};
      const delta={format:1,arch,version:info.version,from:'1.10.4',fullSha256:info.sha256,
        size:5,sha256:createHash('sha256').update('delta').digest('hex'),treeSha256:'a'.repeat(64)};
      const files=[`WorkDay-1.11.0-mac-${arch}.zip`,`WorkDay-mac-${arch}.json`,
        `WorkDay-1.11.0-mac-${arch}.delta.gz`,`WorkDay-mac-${arch}.delta.json`];
      assets.push(...files);
      await write(files[0],'full');
      await write(files[1],JSON.stringify(info));
      await write(files[2],'delta');
      await write(files[3],JSON.stringify(delta));
    }
    const publishWith=(PREVIOUS_VERSION:string)=>run(release,{PREVIOUS_VERSION});
    const all=publishWith('1.10.4');
    for(const name of assets)expect(all).toContain('release/'+name);
    expect(()=>publishWith('1.10.3')).toThrow();
    await write('WorkDay-1.11.0-mac-arm64.delta.gz','changed');
    expect(()=>publishWith('1.10.4')).toThrow();
    await write('WorkDay-1.11.0-mac-arm64.delta.gz','delta');
    await fs.unlink(path.join(root,'release','WorkDay-mac-x64.delta.json'));
    expect(()=>publishWith('1.10.4')).toThrow();
    expect(()=>publishWith('none')).toThrow();
    for(const name of assets.filter(a=>a.includes('.delta.')))await fs.rm(path.join(root,'release',name),{force:true});
    const first=publishWith('none');
    for(const name of assets.filter(a=>!a.includes('.delta.')))expect(first).toContain('release/'+name);
    expect(first).not.toContain('.delta.');
  });
});

it('requires a canonical release tag matching the app and a supported architecture', () => {
  const {assetName}=load();
  for (const arch of ['arm64','x64']) {
    expect(assetName('v1.12.3','1.12.3',arch)).toBe('WorkDay-1.12.3-mac-'+arch+'.zip');
  }
  for (const tag of ['v1.0.0','v1.02.3','v1.12.3-beta','1.12.3','v1.12.3/other']) {
    expect(()=>assetName(tag,'1.12.3','arm64')).toThrow();
  }
  expect(()=>assetName('v1.02.3','1.02.3','arm64')).toThrow();
  expect(()=>assetName('v1.2.3','1.2.3','ia32')).toThrow();
});

describe('release notes',()=>{
  const loadNotes = () => createRequire(import.meta.url)('../../scripts/release/check-release-notes.cjs');
  it('validates the current version and preserves one to three highlights, notices and optional details',async()=>{
    const {readReleaseNotes,validateReleaseNotes}=loadNotes();
    const root=path.resolve(import.meta.dirname,'../..');
    const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
    expect(await readReleaseNotes(root,version)).toBe(await fs.readFile(path.join(root,'docs/releases',version+'.md'),'utf8'));
    for (const notes of ['- '+ '新'.repeat(20)+'🎉', '一\n二\n三\n\n注意：保留本地文件\n\n'+ '文'.repeat(80),
      '• 一\r\n\r\n'+ '文'.repeat(120), '一\n\n'+ '文'.repeat(997)]) {
      expect(()=>validateReleaseNotes(notes)).not.toThrow();
    }
  });

  it.each([
    ['  \n', /摘要/], ['注意：提醒', /摘要/], ['- ', /第 1 行/],
    ['- 一\n- 二\n- 三\n- 四', /第 4 行.*3/],
    ['一\n- '+ '长'.repeat(22), /第 2 行.*21/],
    ['一\n\n注意： ', /第 3 行.*注意/], ['一\n注意:先备份', /第 2 行.*注意：/],
    ['一\n\n详情。注意：先备份', /第 3 行.*注意：/],
    ['一\n\n'+ '文'.repeat(998), /1000/]
  ] as const)('rejects malformed notes %#',(notes,error)=>{
    expect(()=>loadNotes().validateReleaseNotes(notes)).toThrow(error);
  });

  it('fails on missing notes with the exact versioned path',async()=>{
    await expect(loadNotes().readReleaseNotes(import.meta.dirname,'1.2.3')).rejects.toThrow('docs/releases/1.2.3.md');
  });
});

describe.runIf(process.platform==='darwin')('macOS release zip',()=>{
  const roots:string[]=[];
  afterEach(async()=>{for (const root of roots.splice(0)) await fs.rm(root,{recursive:true,force:true});});
  async function fixture() {
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-release-test-')));
    roots.push(root);
    const stage=path.join(root,'release/WorkDay-test-stage.app');
    const contents=path.join(stage,'Contents');
    await fs.mkdir(path.join(contents,'MacOS'),{recursive:true});
    await fs.mkdir(path.join(contents,'Resources/app'),{recursive:true});
    const pkg=JSON.stringify({name:'workday',version:'1.2.3'});
    await fs.writeFile(path.join(root,'package.json'),pkg);
    await fs.mkdir(path.join(root,'docs/releases'),{recursive:true});
    await fs.writeFile(path.join(root,'docs/releases/1.2.3.md'),'- 支持快捷键\n');
    await fs.writeFile(path.join(contents,'Resources/app/package.json'),pkg);
    await fs.writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>local.workday.desktop</string>
      <key>CFBundleExecutable</key><string>Electron</string>
      <key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleVersion</key><string>1.2.3</string>
      <key>CFBundleShortVersionString</key><string>1.2.3</string>
    </dict></plist>`);
    execFileSync('/usr/bin/cc',['-x','c','-','-o',path.join(contents,'MacOS/Electron')],{input:'int main(void){return 0;}'});
    await fs.symlink('app/package.json',path.join(contents,'Resources/link'));
    execFileSync('/usr/bin/codesign',['--force','--sign','-',stage],{stdio:'pipe'});
    return {root,stage};
  }

  it('rejects an ad-hoc stage before archiving a Developer ID release',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    await expect(packageUpdate(root,'v1.2.3',stage,'ABC123XYZ0')).rejects.toThrow();
    expect(await fs.readdir(path.join(root,'release'))).toEqual([path.basename(stage)]);
  });

  it('rejects ad-hoc or conflicting identities before publishing a pinned self-signed update',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    await expect(packageUpdate(root,'v1.2.3',stage,'','D'.repeat(64))).rejects.toThrow(/自签名/);
    await expect(packageUpdate(root,'v1.2.3',stage,'ABC123XYZ0','D'.repeat(64))).rejects.toThrow(/互斥/);
    expect(await fs.readdir(path.join(root,'release'))).toEqual([path.basename(stage)]);
  });

  it('round-trips the executable and links under exactly WorkDay.app while preserving the stage',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    const zip=await packageUpdate(root,'v1.2.3',stage);
    expect(zip).toBe(path.join(root,'release/WorkDay-1.2.3-mac-'+process.arch+'.zip'));
    const manifest=JSON.parse(await fs.readFile(path.join(root,'release','WorkDay-mac-'+process.arch+'.json'),'utf8'));
    const bytes=await fs.readFile(zip);
    expect(manifest).toEqual({version:'1.2.3',arch:process.arch,notes:'- 支持快捷键\n',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex')});
    const check=path.join(root,'unpacked');
    execFileSync('/usr/bin/ditto',['-x','-k',zip,check]);
    expect(await fs.readdir(check)).toEqual(['WorkDay.app']);
    expect(await fs.readlink(path.join(check,'WorkDay.app/Contents/Resources/link'))).toBe('app/package.json');
    for(const app of [stage,path.join(check,'WorkDay.app')]){
      execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app]);
    }
  });

  it('rejects invalid notes before archiving and publishes all 1,000 characters at the limit',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    const notes='一\n\n'+'文'.repeat(997);
    const notesPath=path.join(root,'docs/releases/1.2.3.md');
    await fs.writeFile(notesPath,notes+'长');
    await expect(packageUpdate(root,'v1.2.3',stage)).rejects.toThrow('1000');
    expect(await fs.readdir(path.join(root,'release'))).toEqual([path.basename(stage)]);
    await fs.writeFile(notesPath,notes);
    await packageUpdate(root,'v1.2.3',stage);
    const file=path.join(root,'release','WorkDay-mac-'+process.arch+'.json');
    const manifest=JSON.parse(await fs.readFile(file,'utf8'));
    expect(manifest.notes).toBe(notes);
    await expect(packageUpdate(root,'v1.2.3',stage)).rejects.toMatchObject({code:'EEXIST'});
    expect(JSON.parse(await fs.readFile(file,'utf8'))).toEqual(manifest);
  });

  it('refuses stale and modified stages without leaving a publishable zip',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.2.4'}));
    await fs.writeFile(path.join(root,'docs/releases/1.2.4.md'),'新版本');
    await expect(packageUpdate(root,'v1.2.4',stage)).rejects.toThrow();
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.2.3'}));
    await fs.appendFile(path.join(stage,'Contents/Resources/app/package.json'),' ');
    await expect(packageUpdate(root,'v1.2.3',stage)).rejects.toThrow();
    expect(await fs.readdir(path.join(root,'release'))).toEqual([path.basename(stage)]);
  });
});
