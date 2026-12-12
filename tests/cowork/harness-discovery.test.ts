import {afterEach,expect,it} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {HarnessDefinition,HarnessGraph,HarnessRef} from '../../src/shared/cowork';
import {HarnessRegistry} from '../../src/main/cowork/harness-registry';
import {builtinHarnesses,harnessHash} from '../../src/main/cowork/harness-validator';
import {Store} from '../../src/main/storage/store';

const fixtures:{root:string;store:Store}[]=[];
afterEach(async()=>{for(const f of fixtures.splice(0)){f.store.close();await fs.rm(f.root,{recursive:true,force:true});}});
const graph=():HarnessGraph=>structuredClone(builtinHarnesses()[0].versions[0].graph);
const reference=(d:HarnessDefinition):HarnessRef=>({id:d.id,version:d.versions[0].version,hash:d.versions[0].hash});
async function pack(root:string,id:string,name=id,g=graph()){
 const directory=path.join(root,id);await fs.mkdir(directory,{recursive:true});
 await fs.writeFile(path.join(directory,'HARNESS.md'),`---\nname: ${name}\ndescription: File workflow for ${name}\n---\nGeneric execution instructions.\n`);
 await fs.writeFile(path.join(directory,'harness.json'),JSON.stringify(g));return directory;
}
async function fixture(){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-harness-discovery-'))),global=path.join(root,'global'),first=path.join(root,'first'),second=path.join(root,'second');
 await Promise.all([global,first,second].map(p=>fs.mkdir(p,{recursive:true})));
 const store=await Store.open(path.join(root,'fixture.sqlite'));fixtures.push({root,store});
 const registry=new HarnessRegistry(store,{globalRoot:global});return {root,global,first,second,store,registry};
}
const projectPackages=(root:string)=>path.join(root,'.agents','harnesses');

it('binds the knowledge reader only by explicit selection, including after settings restoration',async()=>{
 const {registry,store}=await fixture();
 const reader=registry.list().find(d=>d.name==='读知识库');
 expect(reader).toMatchObject({source:'builtin',readOnly:true});
 const ref=reference(reader!);
 const binding=registry.bind(ref);
 expect(binding.graph.nodes).toMatchObject([{type:'agent',instructions:expect.stringContaining('workday_knowledge')},{type:'verify'}]);
 expect(registry.bind().name).toBe('标准执行');
 await expect(store.transaction(()=>registry.setDefault(ref))).rejects.toThrow(/选择/);
 await store.transaction(()=>store.put('settings',{id:'default-harness',ref}));
 expect(registry.bind().name).toBe('标准执行');
 expect(registry.bind(ref)).toEqual(binding);
});

it('automatically discovers scoped read-only file graphs with stable source identities',async()=>{
 const f=await fixture();await pack(f.global,'shared');await pack(projectPackages(f.first),'local');
 const items=await f.registry.refresh(f.first),shared=items.find(d=>d.name==='shared')!,local=items.find(d=>d.name==='local')!;
 expect(shared).toMatchObject({source:'global',readOnly:true,builtin:false,draft:null});
 expect(local).toMatchObject({source:'project',readOnly:true,builtin:false,draft:null});
 expect(items.filter(d=>d.builtin).every(d=>d.source==='builtin'&&d.readOnly)).toBe(true);
 expect(shared.id).toMatch(/^[a-f0-9-]{36}$/);expect(Number.isSafeInteger(shared.version)&&shared.version>0).toBe(true);
 expect(reference(shared).hash).toBe(harnessHash(graph()));
 expect(f.registry.bind(reference(local),f.first).graph).toEqual(graph());
 const restarted=new HarnessRegistry(f.store,{globalRoot:f.global});await restarted.refresh(f.first);
 expect(reference(restarted.get(local.id,f.first))).toEqual(reference(local));
 expect(f.registry.diagnostics(f.first)).toEqual([]);
});

it('keeps two interleaved project refreshes isolated while global templates remain shared',async()=>{
 const f=await fixture();await pack(f.global,'shared');await pack(projectPackages(f.first),'local','First local');await pack(projectPackages(f.second),'local','Second local');
 await Promise.all([f.registry.refresh(f.first),f.registry.refresh(f.second),f.registry.refresh(f.first)]);
 const first=f.registry.list(f.first).find(d=>d.name==='First local')!,second=f.registry.list(f.second).find(d=>d.name==='Second local')!;
 expect(first).toBeDefined();expect(second).toBeDefined();expect(first.id).not.toBe(second.id);
 expect(f.registry.list().map(d=>d.name)).not.toContain('First local');expect(f.registry.list(f.first).map(d=>d.name)).not.toContain('Second local');
 expect(()=>f.registry.get(first.id,f.second)).toThrow(/不存在/);expect(()=>f.registry.bind(reference(second),f.first)).toThrow();
 expect(f.registry.bind(reference(first),f.first).name).toBe('First local');expect(f.registry.bind(reference(second),f.second).name).toBe('Second local');
});

it('refreshes changed graphs, rejects stale explicit refs and leaves existing bindings immutable',async()=>{
 const f=await fixture(),directory=await pack(projectPackages(f.first),'local');await f.registry.refresh(f.first);
 const old=f.registry.list(f.first).find(d=>d.name==='local')!,ref=reference(old),bound=f.registry.bind(ref,f.first);
 await f.store.transaction(()=>f.registry.setDefault(ref,f.first));
 expect(f.registry.bind(undefined,f.first).ref).toEqual(ref);
 expect(f.registry.bind(undefined,f.second).ref.id).toBe(builtinHarnesses()[0].id);
 const changed=graph();changed.budget.maxModelCalls=19;await fs.writeFile(path.join(directory,'harness.json'),JSON.stringify(changed));await f.registry.refresh(f.first);
 const next=f.registry.get(old.id,f.first);expect(next.id).toBe(old.id);expect(next.version).not.toBe(old.version);expect(reference(next).hash).not.toBe(ref.hash);
 expect(()=>f.registry.bind(ref,f.first)).toThrow(/版本|变化/);expect(bound.graph).toEqual(graph());
 expect(f.registry.bind(undefined,f.first).ref.id).toBe(builtinHarnesses()[0].id);
 expect(f.registry.bind(reference(next),f.first).graph).toEqual(changed);
 await fs.rm(directory,{recursive:true});await f.registry.refresh(f.first);expect(()=>f.registry.bind(reference(next),f.first)).toThrow(/不存在/);
});

it('protects file templates from mutation while copy, validate, trial, publish and archive use SQLite',async()=>{
 const f=await fixture();await pack(projectPackages(f.first),'local');await f.registry.refresh(f.first);const file=f.registry.list(f.first).find(d=>d.name==='local')!;
 for(const edit of [()=>f.registry.save({id:file.id,expectedVersion:file.version,name:'changed',description:'changed',graph:graph()},f.first),()=>f.registry.validate(file.id,f.first),()=>f.registry.trial(file.id,f.first),()=>f.registry.publish(file.id,file.version,f.first),()=>f.registry.archive(file.id,file.version,true,f.first)])expect(edit).toThrow(/复制|只读/);
 const copy=await f.store.transaction(()=>f.registry.save({name:'Editable copy',description:file.description,graph:file.versions[0].graph}));
 expect(copy).toMatchObject({source:'user',readOnly:false,builtin:false,versions:[]});
 await f.store.transaction(()=>{expect(f.registry.validate(copy.id).valid).toBe(true);expect(f.registry.trial(copy.id).valid).toBe(true);});
 const published=await f.store.transaction(()=>f.registry.publish(copy.id,copy.version));expect(f.registry.bind(reference(published)).name).toBe('Editable copy');
 await f.store.transaction(()=>f.registry.setDefault(reference(published)));await f.store.transaction(()=>f.registry.archive(published.id,published.version,true));
 expect(()=>f.registry.bind(reference(published))).toThrow(/归档/);expect(f.registry.defaultRef().id).toBe(builtinHarnesses()[0].id);
 file.versions[0].graph.nodes.length=0;expect(f.registry.bind(reference(f.registry.get(file.id,f.first)),f.first).graph.nodes).toHaveLength(2);
});

it('isolates malformed, oversized and invalid graph packages and reports bounded diagnostics',async()=>{
 const f=await fixture();await pack(f.global,'good');const invalid=await pack(f.global,'invalid'),oversized=await pack(f.global,'oversized'),yaml=await pack(f.global,'yaml');
 await fs.writeFile(path.join(invalid,'harness.json'),JSON.stringify({...graph(),nodes:[{id:'review',type:'review',label:'Review',instructions:'Review first',model:null},{id:'verify',type:'verify',label:'Verify'}]}));
 await fs.writeFile(path.join(oversized,'harness.json'),' '.repeat(1024*1024));await fs.writeFile(path.join(yaml,'HARNESS.md'),'---\nname: yaml\ndescription: unsafe\nmetadata:\n  tier: &anchor L2\n---\n');
 const items=await f.registry.refresh();expect(items.filter(d=>d.source==='global').map(d=>d.name)).toEqual(['good']);
 expect(f.registry.diagnostics()).toHaveLength(3);expect(f.registry.diagnostics().some(d=>/上限|超过/.test(d.message))).toBe(true);
});

it('rejects root, ancestor, package and graph symlinks without traversing them',async()=>{
 const f=await fixture(),outside=path.join(f.root,'outside');const foreign=await pack(outside,'foreign');await pack(f.global,'good');
 await fs.symlink(outside,path.join(f.first,'.agents'));await fs.symlink(foreign,path.join(f.global,'linked'));
 const graphLink=await pack(f.global,'linked-graph');await fs.unlink(path.join(graphLink,'harness.json'));await fs.symlink(path.join(foreign,'harness.json'),path.join(graphLink,'harness.json'));
 await f.registry.refresh(f.first);expect(f.registry.list(f.first).filter(d=>!d.builtin).map(d=>d.name)).toEqual(['good']);expect(f.registry.diagnostics(f.first)).toHaveLength(3);
 const rootLink=path.join(f.root,'global-link');await fs.symlink(f.global,rootLink);const linked=new HarnessRegistry(f.store,{globalRoot:rootLink});await linked.refresh();expect(linked.list().every(d=>d.builtin)).toBe(true);expect(linked.diagnostics()).toHaveLength(1);
});

it('reports same-name sources without replacing or falling back from an exact identity',async()=>{
 const f=await fixture();await pack(f.global,'common','Shared name');const directory=await pack(projectPackages(f.first),'common','Shared name');
 await f.registry.refresh(f.first);const items=f.registry.list(f.first).filter(d=>d.name==='Shared name');expect(items).toHaveLength(2);expect(new Set(items.map(d=>d.id)).size).toBe(2);
 expect(f.registry.diagnostics(f.first).some(d=>/同名/.test(d.message))).toBe(true);
 const local=items.find(d=>d.source==='project')!;await fs.rm(directory,{recursive:true});await f.registry.refresh(f.first);
 expect(()=>f.registry.bind(reference(local),f.first)).toThrow();expect(f.registry.list(f.first).filter(d=>d.name==='Shared name')).toHaveLength(1);
});
