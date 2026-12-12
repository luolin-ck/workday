import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Skill} from '../../src/shared/types';
import {readTree,treeHash} from '../../src/main/plugin/components';
import {SkillRegistry,discovery} from '../../src/main/skill/skill-registry';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
const document=(name:string,extra='',body='Body for '+name)=>`---\nname: ${name}\ndescription: Description for ${name}\n${extra}---\n${body}`;
async function pack(root:string,name:string,extra='',body?:string){const dir=path.join(root,name);await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'SKILL.md'),document(name,extra,body));return dir;}
async function fixture(){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-registry-')));roots.push(root);
 const builtin=path.join(root,'builtin'),global=path.join(root,'global'),project=path.join(root,'project'),directory=path.join(root,'data');
 await Promise.all([builtin,global,project,directory].map(p=>fs.mkdir(p,{recursive:true})));
 await pack(builtin,'workday-system','version: 1.0.0\nmetadata:\n  tier: L3\n  source: platform\n  policy-reason: Built-in operating entry\n');
 const registry=new SkillRegistry({builtinRoot:builtin,globalRoot:global});
 const scan=(installed:Skill[]=[])=>registry.scan({projectRoot:project,installed,directory});
 return {root,builtin,global,project,directory,registry,scan};
}
const stored=(name:string,content='User instructions'):Skill=>({id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),name,description:'Description for '+name,content,enabled:true,ownerPluginId:null});

it('reads a shared installed package once per scan and rechecks its contents and each entry binding on the next scan',async()=>{
 const f=await fixture(),owner=randomUUID(),relative='plugins/'+owner,root=path.join(f.directory,relative);
 const first=await pack(root,'one');await pack(root,'two');await fs.mkdir(path.join(first,'agents'));
 await fs.writeFile(path.join(first,'agents/openai.yaml'),'policy:\n  allow_implicit_invocation: false\n');
 const asset=path.join(root,'payload.txt');await fs.writeFile(asset,'old');
 const hash=treeHash(await readTree(root));
 const row=(name:string,treeHash=hash)=>({...stored(name),ownerPluginId:owner,installation:{root:relative,entry:name+'/SKILL.md',treeHash}});
 const inputs=[row('one'),row('two'),row('two','0'.repeat(64))],opened=vi.spyOn(fs,'open');
 try{
  const firstScan=await f.scan(inputs);
  expect(firstScan.skills.filter(s=>s.source==='installed').map(s=>[s.name,s.tier])).toEqual([['one','L1'],['two','L2']]);
  expect(firstScan.diagnostics).toHaveLength(1);
  expect(opened.mock.calls.filter(([file])=>file===asset)).toHaveLength(1);
  await fs.writeFile(asset,'new');opened.mockClear();
  const changed=await f.scan(inputs);
  expect(changed.skills.filter(s=>s.source==='installed')).toHaveLength(0);
  expect(opened.mock.calls.filter(([file])=>file===asset)).toHaveLength(1);
 }finally{opened.mockRestore();}
});

it('registers complete valid tiers but projects only L2 and approved L3 metadata',async()=>{
 const f=await fixture();
 await pack(f.global,'manual','metadata:\n  tier: L1\n  policy-reason: User chooses this operation\n');
 await pack(path.join(f.project,'.agents/skills'),'tasks');
 const snapshot=await f.scan();
 expect(snapshot.diagnostics).toEqual([]);
 expect(snapshot.skills.map(s=>[s.name,s.tier,s.source])).toEqual(expect.arrayContaining([['workday-system','L3','builtin'],['manual','L1','global'],['tasks','L2','project']]));
 const visible=discovery(snapshot);
 expect(visible.map(s=>s.name)).toEqual(['workday-system','tasks']);
 expect(visible.every(s=>Object.keys(s).sort().join(',')==='description,loadRef,name')).toBe(true);
 expect(JSON.stringify(visible)).not.toContain('Body for');
 const manual=snapshot.skills.find(s=>s.name==='manual')!;
 await expect(f.registry.read(manual,{path:'SKILL.md'})).rejects.toThrow(/选择|授权/);
 expect((await f.registry.read(manual,{path:'SKILL.md'},undefined,true)).text).toContain('Body for manual');
 expect(discovery(snapshot)).toEqual(visible);
});

it('does not trust package source claims and rejects unapproved L3 without losing valid peers',async()=>{
 const f=await fixture();
 await pack(f.global,'copied-l2','metadata:\n  tier: L2\n  source: platform\n');
 await pack(f.global,'forged-l3','metadata:\n  tier: L3\n  source: platform\n  policy-reason: Claimed platform authority\n');
 await pack(f.global,'invalid-tier','metadata:\n  tier: L9\n');
 await pack(f.global,'workday-system');
 const s=await f.scan();
 expect(s.skills.map(v=>v.name).sort()).toEqual(['copied-l2','workday-system']);
 expect(s.skills.find(v=>v.name==='copied-l2')?.source).toBe('global');
 expect(s.diagnostics).toHaveLength(3);
});

it('preserves explicit-only compatibility hints and rejects malformed governance metadata',async()=>{
 const f=await fixture();
 await pack(f.global,'explicit','disable-model-invocation: true\n');
 const hinted=await pack(f.global,'hinted');await fs.mkdir(path.join(hinted,'agents'));await fs.writeFile(path.join(hinted,'agents/openai.yaml'),'policy:\n  allow_implicit_invocation: false\n');
 await pack(f.global,'bad-flag','disable-model-invocation: "false"\n');
 await pack(f.global,'unsafe','metadata:\n  tier: &x L2\n');
 const s=await f.scan();
 expect(s.skills.filter(v=>v.tier==='L1').map(v=>v.name).sort()).toEqual(['explicit','hinted']);
 expect(s.diagnostics).toHaveLength(2);
});

it('invalidates old bindings and refreshes full package identity when a reference changes',async()=>{
 const f=await fixture(),dir=await pack(f.global,'research');
 await fs.mkdir(path.join(dir,'references'));await fs.writeFile(path.join(dir,'references/guide.md'),'version one');
 const before=await f.scan(),old=before.skills.find(s=>s.name==='research')!;
 expect((await f.registry.read(old,{path:'references/guide.md'})).text).toBe('version one');
 await fs.writeFile(path.join(dir,'references/guide.md'),'version two');
 await expect(f.registry.read(old,{path:'references/guide.md'})).rejects.toThrow(/变化/);
 const after=await f.scan(),current=after.skills.find(s=>s.name==='research')!;
 expect(current.id).toBe(old.id);expect(current.hash).not.toBe(old.hash);expect(current.version).not.toBe(old.version);
 expect(()=>f.registry.validate(old,after)).toThrow(/变化|版本/);
 expect(f.registry.validate(current,after)).toEqual(current);
 expect((await f.registry.read(current,{path:'references/guide.md'})).text).toBe('version two');
 expect(after.version).not.toBe(before.version);
});

it('rejects package and parent-directory links without traversing outside project scope',async()=>{
 const f=await fixture(),outside=path.join(f.root,'outside');await pack(outside,'foreign');
 await fs.symlink(outside,path.join(f.project,'.agents'));
 await fs.symlink(path.join(outside,'foreign'),path.join(f.global,'linked-package'));
 const s=await f.scan();
 expect(s.skills.map(v=>v.name)).toEqual(['workday-system']);expect(s.diagnostics).toHaveLength(2);
 await fs.unlink(path.join(f.project,'.agents'));await fs.mkdir(path.join(f.project,'.agents'));
 await fs.symlink(outside,path.join(f.project,'.agents/skills'));
 const next=await f.scan();expect(next.skills.map(v=>v.name)).toEqual(['workday-system']);expect(next.diagnostics).toHaveLength(2);
});

it('retains installed IDs and versions while verifying the complete installed tree',async()=>{
 const f=await fixture(),skill=stored('installed');
 const relative='plugins/'+randomUUID(),root=path.join(f.directory,relative);
 await pack(path.join(root,'skills'),'installed');
 await fs.mkdir(path.join(root,'references'));await fs.writeFile(path.join(root,'references/shared.md'),'shared resource');
 skill.installation={root:relative,entry:'skills/installed/SKILL.md',treeHash:treeHash(await readTree(root))};
 const snapshot=await f.scan([skill]),registered=snapshot.skills.find(v=>v.storedId===skill.id)!;
 expect(registered).toMatchObject({id:skill.id,version:1,entry:skill.installation.entry,root,source:'installed'});
 expect((await f.registry.read(registered,{path:'references/shared.md'})).text).toBe('shared resource');
 await fs.writeFile(path.join(root,'references/shared.md'),'tampered');
 expect((await f.scan([skill])).skills.some(s=>s.id===skill.id)).toBe(false);
});

it('supports bounded text-only skills and honors disabled installed records',async()=>{
 const f=await fixture(),skill=stored('plain','abcdef'),disabled={...stored('disabled'),enabled:false};
 const snapshot=await f.scan([skill,disabled]),item=snapshot.skills.find(s=>s.id===skill.id)!;
 expect(snapshot.skills.some(s=>s.name==='disabled')).toBe(false);
 expect(item.source).toBe('installed');expect(item.tier).toBe('L2');
 const first=await f.registry.read(item,{path:'SKILL.md',limit:3});
 expect(first.nextOffset).toBe(3);expect(first.text).toHaveLength(3);
 expect((await f.registry.read(item,{path:'.'})).entries).toEqual(['SKILL.md']);
 await expect(f.registry.read(item,{path:'../secrets'})).rejects.toThrow();
 await expect(f.registry.read(item,{path:'SKILL.md',offset:99999})).rejects.toThrow();
 expect(()=>f.registry.validate(item,awaitSnapshot(snapshot,item.id))).toThrow();
});
function awaitSnapshot(snapshot:Awaited<ReturnType<SkillRegistry['scan']>>,id:string){return {...snapshot,skills:snapshot.skills.filter(s=>s.id!==id)};}

it('keeps exact identities across sources and reports ambiguous names',async()=>{
 const f=await fixture();await pack(f.global,'same');await pack(path.join(f.project,'.agents/skills'),'same');
 const s=await f.scan(),items=s.skills.filter(v=>v.name==='same');
 expect(items).toHaveLength(2);expect(new Set(items.map(v=>v.id)).size).toBe(2);expect(s.diagnostics.some(d=>d.message.includes('同名'))).toBe(true);
 await fs.rm(path.join(f.global,'same'),{recursive:true});
 const next=await f.scan();expect(()=>f.registry.validate(items.find(v=>v.source==='global')!,next)).toThrow();
 expect(next.skills.filter(v=>v.name==='same')).toHaveLength(1);
});

it('rejects traversal, changed parent links, and cancelled resource reads',async()=>{
 const f=await fixture(),dir=await pack(path.join(f.project,'.agents/skills'),'local');
 const s=await f.scan(),item=s.skills.find(v=>v.name==='local')!;
 await expect(f.registry.read(item,{path:'../SKILL.md'})).rejects.toThrow();
 const controller=new AbortController();controller.abort();await expect(f.registry.read(item,{path:'SKILL.md'},controller.signal)).rejects.toThrow();
 const relocated=path.join(f.root,'relocated');await fs.rename(path.dirname(dir),relocated);await fs.symlink(relocated,path.dirname(dir));
 await expect(f.registry.read(item,{path:'SKILL.md'})).rejects.toThrow(/符号链接|变化/);
});
