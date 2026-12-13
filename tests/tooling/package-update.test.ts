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
  expect(publish.needs).toBe('build');
  expect(publish.permissions.contents).toBe('write');
  const steps=publish.steps.map((step:{run?:string})=>step.run).join('\n');
  for (const flag of ['gh release create', '--verify-tag', '--generate-notes', 'docs/releases/', 'WorkDay-mac-arm64.json', 'WorkDay-mac-x64.json']) {
    expect(steps).toContain(flag);
  }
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

  it('round-trips the executable and links under exactly WorkDay.app while preserving the stage',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    const zip=await packageUpdate(root,'v1.2.3',stage);
    expect(zip).toBe(path.join(root,'release/WorkDay-1.2.3-mac-'+process.arch+'.zip'));
    const manifest=JSON.parse(await fs.readFile(path.join(root,'release','WorkDay-mac-'+process.arch+'.json'),'utf8'));
    const bytes=await fs.readFile(zip);
    expect(manifest).toEqual({version:'1.2.3',arch:process.arch,notes:'',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex')});
    const check=path.join(root,'unpacked');
    execFileSync('/usr/bin/ditto',['-x','-k',zip,check]);
    expect(await fs.readdir(check)).toEqual(['WorkDay.app']);
    expect(await fs.readlink(path.join(check,'WorkDay.app/Contents/Resources/link'))).toBe('app/package.json');
    for(const app of [stage,path.join(check,'WorkDay.app')]){
      execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app]);
    }
  });

  it('emits up to 1,000 characters of notes in the stable per-architecture manifest',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    const notes='新版说明'.repeat(300);
    await fs.mkdir(path.join(root,'docs/releases'),{recursive:true});
    await fs.writeFile(path.join(root,'docs/releases/1.2.3.md'),notes);
    await packageUpdate(root,'v1.2.3',stage);
    const file=path.join(root,'release','WorkDay-mac-'+process.arch+'.json');
    const manifest=JSON.parse(await fs.readFile(file,'utf8'));
    expect(manifest.notes).toBe(notes.slice(0,1000));
    await expect(packageUpdate(root,'v1.2.3',stage)).rejects.toMatchObject({code:'EEXIST'});
    expect(JSON.parse(await fs.readFile(file,'utf8'))).toEqual(manifest);
  });

  it('refuses stale and modified stages without leaving a publishable zip',async()=>{
    const {packageUpdate}=load();
    const {root,stage}=await fixture();
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.2.4'}));
    await expect(packageUpdate(root,'v1.2.4',stage)).rejects.toThrow();
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({version:'1.2.3'}));
    await fs.appendFile(path.join(stage,'Contents/Resources/app/package.json'),' ');
    await expect(packageUpdate(root,'v1.2.3',stage)).rejects.toThrow();
    expect(await fs.readdir(path.join(root,'release'))).toEqual([path.basename(stage)]);
  });
});
