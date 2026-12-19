import {randomUUID, createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {it, expect, afterEach, vi} from 'vitest';
import {AppService} from '../../src/main/service';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {OPERATIONS} from '../../src/shared/api';
import {readTree, treeHash, type PackageTree} from '../../src/main/plugin/components';

const {decode}=vi.hoisted(()=>({decode:vi.fn()}));
vi.mock('../../src/main/skill/github-skill-archive',()=>({decodeSkillArchive:decode}));
const root='skills/huggingface-papers/';
const source='---\nname: huggingface-papers\ndescription: Read papers\nmetadata:\n  description_zh: 阅读论文\n---\n# How to read\n`hf papers`\n';
const revision='a'.repeat(40);
function file(value:string|Buffer,mode=0o644){
 const bytes=Buffer.from(value);
 return {encoding:'base64' as const,data:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex'),mode};
}
function archive(changes:PackageTree={},sha=revision){
 return {revision:sha,tree:{
  LICENSE:file('Apache License\nVersion 2.0, January 2004\n'),
  '.claude-plugin/marketplace-internal.json':file(JSON.stringify({plugins:[
   {name:'huggingface-papers',source:'./skills/huggingface-papers',skills:'./',description:'Papers'},
   {name:'hf-cli',source:'./skills/hf-cli',skills:'./',description:'Tools'},
  ]})),
  [root+'SKILL.md']:file(source),[root+'scripts/read.sh']:file('echo untouched\n',0o755),
  [root+'assets/example.bin']:file(Buffer.from([0,255,3])),
  'skills/hf-cli/SKILL.md':file('---\nname: hf-cli\ndescription: Use the CLI\n---\nOriginal.'),
  'other/ignored/SKILL.md':file(source),...changes
 }};
}
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();vi.unstubAllGlobals();vi.restoreAllMocks();decode.mockReset();});
async function fixture(){
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-hf-')));
 const store=await Store.open(path.join(dir,'workday.sqlite'));
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});
 await credentials.init();
 const backup=path.join(dir,'backup.json'),openExternal=vi.fn();
 const start=()=>new AppService(store,credentials,{
  openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,
  openBackup:async()=>backup,saveBackup:async()=>backup,openExternal,openDirectory:async()=>{}
 },dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 const network=vi.fn(async()=>new Response('fixture'));
 vi.stubGlobal('fetch',network);
 decode.mockImplementation(()=>archive());
 const service=start();
 cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const refresh=()=>service.call('skills.externalList',{refresh:true});
 const preview=()=>service.call('skills.externalPreview',{name:'huggingface-papers',revision});
 return {dir,store,service,network,openExternal,start,refresh,preview};
}

it('allows only the official source, keeps browsing separate and returns Chinese or original text',async()=>{
 const {service,network,refresh,preview,openExternal}=await fixture();
 expect(OPERATIONS).toContain('skills.externalList');
 await expect(service.call('skills.externalList',{refresh:true,url:'https://example.org'})).rejects.toThrow();
 expect(await service.call('skills.externalList',{refresh:false})).toEqual({items:[],revision:null,syncedAt:null});
 expect(network).not.toHaveBeenCalled();
 const list=await refresh();
 expect(network).toHaveBeenCalledWith('https://codeload.github.com/huggingface/skills/tar.gz/refs/heads/main',expect.objectContaining({credentials:'omit',redirect:'error'}));
 expect(list.items).toHaveLength(2);
 expect(list.items).toContainEqual(expect.objectContaining({name:'huggingface-papers',descriptionZh:'阅读论文',description:'Read papers',installed:false,conflict:false}));
 expect(list.items.find(s=>s.name==='hf-cli')).toMatchObject({description:'Use the CLI'});
 expect(list.revision).toEqual(revision);
 expect(Date.parse(list.syncedAt!)).toBeGreaterThan(0);
 expect(await preview()).toMatchObject({original:source,content:expect.stringContaining('hf papers'),token:expect.any(String),license:'Apache-2.0'});
 expect((await service.call('state.get',{})).skills).toHaveLength(0);
 await service.call('skills.externalOpen',{});
 expect(openExternal).toHaveBeenCalledWith('https://github.com/huggingface/skills');
 await expect(service.call('skills.externalPreview',{name:'../bad',revision})).rejects.toThrow();
});

it('falls back silently to empty or the last successful snapshot, including after restart',async()=>{
 const {refresh,network,start}=await fixture();
 network.mockRejectedValueOnce(Error('offline'));
 expect(await refresh()).toEqual({items:[],revision:null,syncedAt:null});
 const cached=await refresh();
 expect(cached.items.length).toBe(2);
 network.mockResolvedValueOnce(new Response(null,{status:429}));
 expect(await refresh()).toEqual(cached);
 decode.mockImplementationOnce(()=>{throw Error('corrupt');});
 expect(await refresh()).toEqual(cached);
 const restarted=start();
 try{
  expect(await restarted.call('skills.externalList',{refresh:false})).toEqual(cached);
  expect(network).toHaveBeenCalledTimes(4);
 }finally{await restarted.dispose();}
});

it('requires a one-use preview, installs the full original tree disabled, and never overwrites it on refresh',async()=>{
 const {dir,service,refresh,preview}=await fixture();
 await refresh();
 await expect(service.call('skills.externalConfirm',{token:randomUUID()})).rejects.toThrow();
 const p=await preview();
 expect(p!.files.sort()).toEqual(['SKILL.md','assets/example.bin','scripts/read.sh']);
 await expect(service.call('skills.externalConfirm',{token:p!.token,enabled:true})).rejects.toThrow();
 const skill=await service.call('skills.externalConfirm',{token:p!.token});
 expect(skill).toMatchObject({name:'huggingface-papers',enabled:false,descriptionZh:'阅读论文',description:'Read papers',installation:{origin:{repository:'huggingface/skills',revision}}});
 const tree=await readTree(path.join(dir,skill.installation!.root));
 expect(tree).toEqual({'SKILL.md':file(source),'assets/example.bin':file(Buffer.from([0,255,3])),'scripts/read.sh':file('echo untouched\n',0o755)});
 expect(skill.installation!.treeHash).toEqual(treeHash(tree));
 expect((await service.call('skills.catalog',{})).skills.some(s=>s.id===skill.id)).toBe(false);
 await expect(service.call('skills.externalConfirm',{token:p!.token})).rejects.toThrow();
 expect((await preview())?.token).toBeNull();
 decode.mockReturnValueOnce(archive({[root+'SKILL.md']:file(source+'Changed')},'b'.repeat(40)));
 expect((await refresh()).items.find(s=>s.name===skill.name)?.installed).toBe(true);
 expect((await service.call('state.get',{})).skills).toEqual([skill]);
 await service.call('data.backup',{});
 expect(await service.call('data.validate',{})).toHaveProperty('token');
 await service.call('skills.uninstall',{id:skill.id,expectedVersion:skill.version});
 expect((await service.call('state.get',{})).skills).toHaveLength(0);
});

it('rejects stale previews, conflicting local names, and packages with credentials',async()=>{
 const {refresh,service,preview}=await fixture();
 await refresh();
 const old=await preview();
 decode.mockReturnValueOnce(archive({},'b'.repeat(40)));
 await refresh();
 expect(await preview()).toBeNull();
 await expect(service.call('skills.externalConfirm',{token:old!.token})).rejects.toThrow();
 await refresh();
 const fresh=await preview();
 await service.call('skills.save',{name:'HuggingFace-Papers',description:'Mine',content:'Own'});
 await expect(service.call('skills.externalConfirm',{token:fresh!.token})).rejects.toThrow();
 expect((await preview())?.token).toBeNull();
 expect((await service.call('state.get',{})).skills.map(s=>s.content)).toEqual(['Own']);
 decode.mockReturnValueOnce(archive({'skills/hf-cli/.env':file('fixture')},'c'.repeat(40)));
 const next=await refresh();
 expect((await service.call('skills.externalPreview',{name:'hf-cli',revision:next.revision}))?.token??null).toBeNull();
});

it('can confirm the cached version while a slow background refresh is in flight',async()=>{
 const {network,refresh,preview,service}=await fixture();
 await refresh();
 let release!:()=>void;
 network.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(new Response('fixture'));}));
 const updating=refresh();
 await vi.waitFor(()=>expect(network).toHaveBeenCalledTimes(2));
 try{
  const p=await preview();
  await expect(service.call('skills.externalConfirm',{token:p!.token})).resolves.toMatchObject({enabled:false});
 }finally{release();await updating;}
 expect((await preview())?.token).toBeNull();
});

it('allows viewing, without import, when an entry overrides the repository license or it is missing',async()=>{
 const {refresh,preview}=await fixture();
 decode.mockReturnValueOnce(archive({[root+'SKILL.md']:file(source.replace('metadata:', 'license: mit\nmetadata:'))}));
 await refresh();
 expect(await preview()).toMatchObject({license:'mit',token:null,reason:expect.stringContaining('许可')});
 const unlicensed=archive();
 Reflect.deleteProperty(unlicensed.tree,"LICENSE");
 decode.mockReturnValueOnce(unlicensed);
 await refresh();
 expect(await preview()).toMatchObject({license:'未标明',token:null});
});

it('does not trust corrupt disk cache or an oversized response',async()=>{
 const {dir,refresh,network,start}=await fixture();
 await refresh();
 const file=path.join(dir,'hf-skills-cache.json');
 const cached=JSON.parse(await fs.readFile(file,'utf8'));
 await fs.writeFile(file,JSON.stringify({...cached,archive:'aW52YWxpZA=='}));
 const opened=start();
 try{
  network.mockResolvedValueOnce(new Response(new Uint8Array(8*1024*1024+1)));
  expect(await opened.call('skills.externalList',{refresh:true})).toEqual({items:[],revision:null,syncedAt:null});
  expect(decode).toHaveBeenCalledTimes(1);
 }finally{await opened.dispose();}
});
