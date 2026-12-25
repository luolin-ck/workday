import {afterEach,expect,it} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {HarnessDefinition,HarnessGraph,HarnessRef} from '../../src/shared/cowork';
import {HarnessRegistry} from '../../src/main/cowork/harness-registry';
import {BUILTIN_HARNESS_IDS,builtinHarnesses,harnessHash} from '../../src/main/cowork/harness-validator';
import {harnessTools,readHarness,writeHarness} from '../../src/main/cowork/harness-tools';
import {harnessBackupSchema} from '../../src/main/cowork/backup-schemas';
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
const oldLimits={maxModelCalls:32,maxToolCalls:64,maxDurationMs:600000,maxAgentRounds:12};

it('accepts only exact former built-in v1 bindings and uses the current graph for new work',async()=>{
 const {registry,store}=await fixture();
 const definitions=builtinHarnesses();
 for(const d of definitions){
  const current=reference(d),legacy={...current,hash:harnessHash({nodes:d.versions[0].graph.nodes,budget:oldLimits})};
  expect(d.versions[0].graph).not.toHaveProperty('budget');
  expect(registry.bind(legacy)).toEqual(registry.bind(current));
  expect(()=>registry.bind({...legacy,version:2})).toThrow(/版本/);
  expect(()=>registry.bind({...legacy,hash:'0'.repeat(64)})).toThrow(/版本/);
  expect(()=>registry.bind({...legacy,id:definitions.find(other=>other.id!==d.id)!.id})).toThrow(/版本/);
  await store.transaction(()=>store.put('settings',{id:'default-harness',ref:legacy}));
  const latest={id:d.id,version:d.versions.at(-1)!.version,hash:d.versions.at(-1)!.hash};
  expect(registry.get(d.id).versions).toEqual(d.versions.slice(-1));
  expect(registry.bind(current).ref).toEqual(latest);
  expect(registry.defaultRef()).toEqual(latest);
  expect(await store.transaction(()=>registry.setDefault(legacy))).toEqual(latest);
 }
});

it('preserves old file and backup hashes but drops retired limits from model tools, drafts and copies',async()=>{
 const f=await fixture(),old={...graph(),budget:oldLimits};
 await pack(f.global,'legacy','Legacy file',old);
 const file=(await f.registry.refresh()).find(d=>d.name==='Legacy file')!;
 const original=reference(file);
 expect(original.hash).toBe(harnessHash(old));
 expect(f.registry.bind(original).graph).toEqual(old);
 expect(harnessBackupSchema.parse(file).versions[0].graph).toEqual(old);
 const read=readHarness(f.registry,{operation:'get',id:file.id},null);
 expect(read).toMatchObject({ref:original});
 expect(read).toHaveProperty('graph',{nodes:old.nodes});
 const write=harnessTools.find(tool=>tool.name==='workday_harness_write')!;
 expect(JSON.stringify(write.parameters)).not.toMatch(/budget|maxModelCalls|maxToolCalls|maxAgentRounds|maxDurationMs/);
 const copy=await f.store.transaction(()=>f.registry.save({name:'Legacy draft',description:'',graph:old}));
 expect(copy.draft).toEqual({nodes:old.nodes});
 const saved=await f.store.transaction(()=>writeHarness(f.registry,{operation:'save',name:'Copy',description:'',graph:{nodes:old.nodes}},null));
 if(!('ref' in saved)||!saved.ref)throw Error('Missing published reference');
 expect(f.registry.bind(saved.ref).graph).toEqual({nodes:old.nodes});
 expect(f.registry.bind(original).graph).toEqual(old);
});

it('replaces a restored publication, moves saved bindings and preserves the existing work snapshot',async()=>{
 const {registry,store}=await fixture();
 const legacy={nodes:graph().nodes,budget:oldLimits};
 const before=harnessHash(legacy);
 const draft=await store.transaction(()=>registry.save({name:'Restored',description:'',graph:legacy}));
 const old={version:1,hash:before,graph:legacy,publishedAt:draft.createdAt};
 const ref={id:draft.id,version:1,hash:before};
 await store.transaction(()=>store.put('harnesses',{...draft,draft:legacy,versions:[old],validatedHash:before,trialHash:before}));
 const snapshot=registry.bind(ref);
 await store.transaction(()=>{
  registry.setDefault(ref);
  store.put('conversations',{id:'chat',version:5,harness:ref});
  store.put('schedules',{id:'schedule',version:6,harness:ref});
  store.put('schedules',{id:'invalid',version:7,harness:{...ref,hash:'0'.repeat(64)}});
  store.put('workSessions',{id:'running',harness:snapshot});
 });
 const updated=await store.transaction(()=>registry.publish(draft.id,draft.version));
 expect(updated.versions).toHaveLength(1);
 const current=updated.versions[0];
 const latest={id:draft.id,version:2,hash:current.hash};
 expect(registry.defaultRef()).toEqual(latest);
 expect(store.get('conversations','chat')).toMatchObject({harness:latest});
 expect(store.get('schedules','schedule')).toMatchObject({harness:latest});
 expect(store.get('schedules','invalid')).toMatchObject({harness:{hash:'0'.repeat(64)}});
 expect(store.get('workSessions','running')).toMatchObject({harness:snapshot});
 expect(()=>registry.bind(ref)).toThrow(/版本/);
 expect(current.graph).toEqual({nodes:legacy.nodes});
 expect(current.hash).toBe(harnessHash(current.graph));
 expect(()=>registry.bind({...ref,hash:current.hash})).toThrow(/版本/);
 expect(()=>registry.bind({...ref,version:2})).toThrow(/版本/);
 expect(harnessBackupSchema.parse(updated).versions).toEqual(updated.versions);
});

it('retires the reader from discovery but resolves only its two exact historical bindings for new work',async()=>{
 const {registry,store}=await fixture(),id=BUILTIN_HARNESS_IDS.knowledge;
 const standard=reference(registry.get(BUILTIN_HARNESS_IDS.standard));
 expect(registry.list().some(d=>d.id===id||d.name==='读知识库')).toBe(false);
 expect(()=>registry.get(id)).toThrow(/不存在/);
 for(const hash of ['56c50d51f41f275cc3478165b773de342af8a4f25002a32cc86c7ee917db36f7','c7ac91678f2e029fa071dd6abb1a84fbf5d6cafd1417e393a26a05811875ce98']){
  const ref={id,version:1,hash};
  expect(registry.bind(ref)).toEqual(registry.bind(standard));
  expect(()=>registry.bind({...ref,version:2})).toThrow();
  await expect(store.transaction(()=>registry.setDefault(ref))).rejects.toThrow(/选择/);
  await store.transaction(()=>store.put('settings',{id:'default-harness',ref}));
  expect(registry.defaultRef()).toEqual(standard);
 }
 // Restored or user-defined workflows cannot take over a retired built-in identity.
 await store.transaction(()=>store.put('harnesses',{...registry.get(standard.id),id,name:'Collision',builtin:false}));
 expect(()=>registry.bind({...standard,id})).toThrow();
 expect(registry.diagnostics().some(d=>d.message.includes('ID 冲突'))).toBe(true);
});

it('resolves only exact retired iteration defaults and new bindings to the current dual-model flow',async()=>{
 const {registry,store}=await fixture(),id=BUILTIN_HARNESS_IDS.iteration;
 expect(registry.list().some(d=>d.id===id)).toBe(false);
 const review=registry.get(BUILTIN_HARNESS_IDS.adversarial);
 const next=reference(review);
 expect(next.version).toBe(3);
 expect(registry.bind({id:review.id,version:2,hash:'f8ac769ec392464d4542f573a005f626e987896bb6fb481a7e75eaeb7c395a7f'}).ref).toEqual(next);
 expect(registry.bind(reference(review)).ref).toEqual(reference(review));
 expect(harnessBackupSchema.parse(review).versions).toEqual(review.versions);
 for(const hash of ['4c5fd40c7eec9165cc91c26763ab4d8f41c6cfd0e565f097f53641cade346bc5','c71f602868b0b205cf736f7e70e908efd1c93504d8cffc8742c8de8297d1d225']){
  const ref={id,version:1,hash};
  expect(registry.bind(ref)).toEqual(registry.bind(next));
  expect(()=>registry.bind({...ref,version:2})).toThrow();
  await expect(store.transaction(()=>registry.setDefault(ref))).rejects.toThrow(/选择/);
  await store.transaction(()=>store.put('settings',{id:'default-harness',ref}));
  expect(registry.defaultRef()).toEqual(next);
 }
 await store.transaction(()=>store.put('harnesses',{...review,id,name:'Collision',builtin:false}));
 expect(()=>registry.get(id)).toThrow(/不存在/);
 expect(()=>registry.bind({...reference(review),id})).toThrow();
 expect(registry.diagnostics().some(d=>d.message.includes('ID 冲突'))).toBe(true);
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
 const changed=graph();changed.nodes[0].label='Updated author';await fs.writeFile(path.join(directory,'harness.json'),JSON.stringify(changed));await f.registry.refresh(f.first);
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

it('reserves two-model dispatch for the exact built-in, including files and restored copies',async()=>{
 const f=await fixture(),review=f.registry.get(BUILTIN_HARNESS_IDS.adversarial),latest=review.versions.at(-1)!;
 expect(latest.version).toBe(3);
 const ref={id:review.id,version:latest.version,hash:latest.hash};
 expect(f.registry.bind(ref).graph).toEqual(latest.graph);
 await pack(f.global,'debate-copy','File copy',latest.graph);
 expect((await f.registry.refresh()).some(d=>d.name==='File copy')).toBe(false);
 expect(()=>f.registry.save({name:'Copy',description:'',graph:latest.graph})).toThrow(/内置/);
 const restored={...review,id:'fake',builtin:false,name:'Restored'};
 await f.store.transaction(()=>f.store.put('harnesses',restored));
 expect(()=>f.registry.bind({...ref,id:restored.id})).toThrow();
});

it('projects multiple legacy publications to one current graph without accepting invalid refs or exposing the draft',async()=>{
 const {store,registry}=await fixture(),graph1=graph(),graph2=graph(),draft=graph();
 graph2.nodes[0].label='Second';
 draft.nodes[0].label='Unpublished';
 const saved=await store.transaction(()=>registry.save({name:'Imported',description:'',graph:draft}));
 const versions=[graph1,graph2].map((graph,i)=>({version:i+1,hash:harnessHash(graph),publishedAt:saved.createdAt,graph}));
 await store.transaction(()=>store.put('harnesses',{...saved,versions}));
 const old={id:saved.id,version:1,hash:versions[0].hash};
 expect(registry.get(saved.id).versions).toEqual([versions[1]]);
 expect(registry.bind(old).graph).toEqual(graph2);
 expect(()=>registry.bind({...old,hash:versions[1].hash})).toThrow();
 expect(readHarness(registry,{operation:'get',id:saved.id},null)).toMatchObject({graph:graph2,draft:false,ref:{version:2}});
 expect(()=>readHarness(registry,{operation:'get',id:saved.id,publishedVersion:1},null)).toThrow();
 expect(JSON.stringify(harnessTools)).not.toContain('publishedVersion');
});
