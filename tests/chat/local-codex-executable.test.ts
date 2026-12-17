import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {afterAll,afterEach,beforeAll,beforeEach,expect,it,vi} from 'vitest';
import {executablePath,localCodexExecutablePath} from '../../src/main/chat/codex-process';

let suite:string,root:string;
beforeAll(async()=>{
 suite=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cli-versions-'));
 const fixture=path.join(suite,'codex');
 await fs.writeFile(fixture,`#!${process.execPath}
if(process.argv[2]==='--fixture-ready')process.exit(0);
if(process.argv[2]!=='--version')process.exit(9);
const fs=require('node:fs'),file=fs.realpathSync(process.argv[1]);
fs.appendFileSync(file+'.probes','v');
const version=fs.readFileSync(file+'.version','utf8');
if(version==='hang')setInterval(()=>{},5000);
else console.log(version);
`,{mode:0o700});
 // macOS can serialize first launches of newly written executables. Prepare
 // one shared script before timing the independent --version processes.
 if(process.platform==='darwin')await promisify(execFile)(fixture,['--fixture-ready']);
});
afterAll(async()=>{if(suite)await fs.rm(suite,{recursive:true,force:true});});
beforeEach(async()=>{
 root=await fs.mkdtemp(path.join(suite,'home-'));
 vi.stubEnv('HOME',root);vi.stubEnv('WORKDAY_CODEX_CLI','');
});
afterEach(async()=>{vi.unstubAllEnvs();await fs.rm(root,{recursive:true,force:true});});

async function binary(dir:string,version:string|'hang'){
 const cwd=path.join(root,dir),file=path.join(cwd,'codex');
 await fs.mkdir(cwd,{recursive:true});
 await fs.link(path.join(suite,'codex'),file);
 await fs.writeFile(file+'.version',version);
 return file;
}
it.each([
 ['0.146.0','0.174.0-alpha.17',true],['1.0.0','1.0.0-rc.99',false],
 ['1.0.0-beta.9','1.0.0-beta.10',true],['1.0.0-beta.4','1.0.0-beta',false],
 ['1.0.0-alpha','1.0.0-9',false],['1.0.0+aaa','1.0.0+zzz',false],
] as const)('selects by SemVer between %s and %s',async(userVersion,bundleVersion,newerBundle)=>{
 const user=await binary('user bin','codex-cli '+userVersion),bundle=await binary('bundle','codex-cli '+bundleVersion);
 vi.stubEnv('PATH',path.dirname(user));
 expect(await localCodexExecutablePath([bundle])).toBe(newerBundle?bundle:user);
 expect(await executablePath()).toBe(user);
});

it('compares the first standalone with the app even when the app is also first on PATH; avoids other PATH probes',async()=>{
 const bundle=await binary('bundled','codex-cli 1.2.0'),user=await binary('standalone','codex-cli 1.4.0'),other=await binary('other','codex-cli 1.6.0');
 const alias=path.join(root,'alias');await fs.mkdir(alias);await fs.symlink(bundle,path.join(alias,'codex'));
 vi.stubEnv('PATH',[alias,path.dirname(user),path.dirname(other)].join(path.delimiter));
 expect(await localCodexExecutablePath([bundle,path.join(alias,'codex')])).toBe(user);
 expect(await fs.readFile(bundle+'.probes','utf8')).toBe('v');
 await expect(fs.access(other+'.probes')).rejects.toThrow();
});

it('honors an explicit override without launching a version process',async()=>{
 const explicit=await binary('old','hang'),bundle=await binary('new','codex-cli 1.0.0');
 vi.stubEnv('WORKDAY_CODEX_CLI',explicit);
 expect(await localCodexExecutablePath([bundle])).toBe(explicit);
 await expect(fs.access(explicit+'.probes')).rejects.toThrow();
 vi.stubEnv('WORKDAY_CODEX_CLI','relative');
 await expect(localCodexExecutablePath([bundle])).rejects.toThrow('绝对路径');
});

it('uses a newer WorkDay installation immediately, keeping a newer standalone and explicit overrides',async()=>{
 vi.stubEnv('WORKDAY_DATA_DIR',root);
 const standalone=await binary('standalone','codex-cli 0.99.0');
 vi.stubEnv('PATH',path.dirname(standalone));
 const app=await binary('app','codex-cli 0.95.0');
 expect(await localCodexExecutablePath([app])).toBe(standalone);
 const managed=await binary('codex-cli','codex-cli 0.100.0');
 expect(await localCodexExecutablePath([app])).toBe(managed);
 vi.stubEnv('WORKDAY_CODEX_CLI',standalone);
 expect(await localCodexExecutablePath([app])).toBe(standalone);
 vi.stubEnv('WORKDAY_CODEX_CLI','');
 const newer=await binary('newer','codex-cli 0.101.0');
 vi.stubEnv('PATH',path.dirname(newer));
 expect(await localCodexExecutablePath([app])).toBe(newer);
});

it('falls back promptly when version queries hang or return unrecognized output and ignores a missing bundle',async()=>{
 const user=await binary('standalone','unexpected version'),bad=await binary('bundle','hang');
 vi.stubEnv('PATH',path.dirname(user));
 expect(await localCodexExecutablePath([path.join(root,'missing'),bad])).toBe(user);
},3500);
