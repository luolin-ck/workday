import {randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {HarnessBinding,HarnessDefinition,HarnessGraph,HarnessRef,HarnessTrial} from '../../shared/cowork';
import {Store} from '../storage/store';
import {AppError,requireThat} from '../validation';
import {skillContent} from '../plugin/components';
import {harnessGraphSchema} from './cowork-schemas';
import {BUILTIN_HARNESS_IDS,builtinHarnesses,currentBuiltinRef,directChatBinding,directChatId,harnessHash,validateHarness} from './harness-validator';

function requireCustomGraph(graph:HarnessGraph){
 requireThat(!graph.nodes.some(n=>n.type==='debate'),'双模型对抗仅支持内置流程','HARNESS_INVALID');
}

type Diagnostic={source:string;message:string};
type FileSnapshot={definitions:HarnessDefinition[];diagnostics:Diagnostic[]};
const reservedIds=new Set<string>([directChatId,BUILTIN_HARNESS_IDS.knowledge,BUILTIN_HARNESS_IDS.iteration]);
const publishedOnly=(d:HarnessDefinition):HarnessDefinition=>({...d,versions:d.versions.slice(-1)});
const builtins=builtinHarnesses().map(d=>({...publishedOnly(d),source:'builtin' as const,readOnly:true}));
const standard=builtins.find(d=>d.id===BUILTIN_HARNESS_IDS.standard)!;
const matches=(d:HarnessDefinition,ref?:HarnessRef)=>ref?.id===d.id&&d.versions.some(v=>v.version===ref.version&&v.hash===ref.hash);
const LIMITS={packages:128,entries:512,document:64*1024,graph:256*1024,bytes:4*1024*1024,scopes:32};
const empty=():FileSnapshot=>({definitions:[],diagnostics:[]});
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
function stableId(value:string){const h=sha(value);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);}
function absolute(value:string){requireThat(typeof value==='string'&&path.isAbsolute(value)&&path.normalize(value)===value&&!/[\0\r\n]/.test(value),'Harness 目录无效');return value;}
async function ordinaryDirectory(value:string){
 absolute(value);let current=path.parse(value).root;
 for(const segment of value.slice(current.length).split('/').filter(Boolean)){current=path.join(current,segment);const st=await fs.lstat(current);requireThat(st.isDirectory()&&!st.isSymbolicLink(),'Harness 目录或父目录不能是符号链接','CONFLICT');}
 requireThat(await fs.realpath(value)===value,'Harness 目录身份已变化','CONFLICT');return fs.lstat(value);
}
async function readText(file:string,limit:number){
 const original=await fs.lstat(file);requireThat(original.isFile()&&!original.isSymbolicLink(),'Harness 配置必须为普通文件','CONFLICT');requireThat(original.size<=limit,'Harness 配置超过大小上限','LIMIT');
 const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await handle.stat();requireThat(before.isFile()&&before.dev===original.dev&&before.ino===original.ino&&before.size<=limit,'Harness 配置身份已变化','CONFLICT');
  const buffer=Buffer.alloc(limit+1);let size=0;
  while(size<=limit){const read=await handle.read(buffer,size,buffer.length-size,null);if(!read.bytesRead)break;size+=read.bytesRead;}
  requireThat(size<=limit,'Harness 配置超过大小上限','LIMIT');const after=await handle.stat();requireThat(after.size===before.size&&after.mtimeMs===before.mtimeMs&&size===after.size,'Harness 配置读取时已变化','CONFLICT');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size));requireThat(!/[\0-\x08\x0e-\x1f]/.test(text),'Harness 配置必须为文本');return {text,bytes:size,mtime:after.mtimeMs};
 }finally{await handle.close();}
}
async function scanFiles(source:'global'|'project',root:string):Promise<FileSnapshot>{
 const snapshot=empty();let bytes=0,count=0;
 const report=(name:string,error:unknown)=>snapshot.diagnostics.push({source:source+(name?':'+name:''),message:error instanceof AppError?error.message:'Harness 包读取或解析失败'});
 try{
  await ordinaryDirectory(root);const entries=await fs.opendir(root),names:string[]=[];let seen=0;
  for await(const entry of entries){if(++seen>LIMITS.entries){report('',new AppError('LIMIT','Harness 来源目录项超过上限'));break;}if(entry.isDirectory()||entry.isSymbolicLink())names.push(entry.name);}
  for(const name of names.sort()){
   if(++count>LIMITS.packages||bytes>=LIMITS.bytes){report('',new AppError('LIMIT','Harness 包数量或总字节超过上限'));break;}
   try{
    const directory=path.join(root,name),identity=await ordinaryDirectory(directory),document=await readText(path.join(directory,'HARNESS.md'),LIMITS.document),json=await readText(path.join(directory,'harness.json'),LIMITS.graph);
    bytes+=document.bytes+json.bytes;requireThat(bytes<=LIMITS.bytes,'Harness 配置总字节超过上限','LIMIT');
    // The existing bounded YAML parser supplies descriptive metadata, never authority or executable code.
    const meta=skillContent(document.text);requireThat(meta.name.length<=100&&meta.description.length<=2000,'Harness 名称或描述超过上限','LIMIT');
    const parsed=harnessGraphSchema.safeParse(JSON.parse(json.text));requireThat(parsed.success,'Harness 图结构无效');const graph=parsed.data;requireCustomGraph(graph);const validation=validateHarness(graph);requireThat(validation.valid,'Harness 图无效：'+validation.issues.slice(0,3).map(i=>i.message).join('；'));
    const current=await ordinaryDirectory(directory);requireThat(current.dev===identity.dev&&current.ino===identity.ino,'Harness 包目录已变化','CONFLICT');
    const version=Number.parseInt(sha(JSON.stringify([document.text,json.text])).slice(0,12),16)+1,hash=harnessHash(graph),at=new Date(Math.max(document.mtime,json.mtime)).toISOString();
    snapshot.definitions.push({id:stableId(source+'\0'+directory),version,createdAt:at,updatedAt:at,name:meta.name,description:meta.description,builtin:false,source,readOnly:true,archived:false,versions:[{version,hash,graph,publishedAt:at}],draft:null});
   }catch(error){report(name,error);}
  }
 }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')report('',error);}
 return snapshot;
}

export class HarnessRegistry {
 private readonly globalRoot:string|null;
 private global:FileSnapshot=empty();
 private projects=new Map<string,FileSnapshot>();
 private refreshQueue:Promise<unknown>=Promise.resolve();
 constructor(private store:Store,options:{globalRoot?:string|null}={}){this.globalRoot=options.globalRoot===undefined?path.join(os.homedir(),'.agents','harnesses'):options.globalRoot;}
 async refresh(projectRoot?:string|null):Promise<HarnessDefinition[]>{
  const scope=projectRoot?absolute(projectRoot):null;
  // Serial refreshes cannot overwrite a later snapshot with an earlier read. Project state is keyed by root.
  const work=this.refreshQueue.then(async()=>{
   this.global=this.globalRoot?await scanFiles('global',this.globalRoot):empty();
   if(scope){const snapshot=await scanFiles('project',path.join(scope,'.agents','harnesses'));this.projects.delete(scope);this.projects.set(scope,snapshot);while(this.projects.size>LIMITS.scopes)this.projects.delete(this.projects.keys().next().value!);}
   return this.list(scope);
  });this.refreshQueue=work.catch(()=>{});return work;
 }
 private combined(projectRoot?:string|null){
  const project=projectRoot?this.projects.get(absolute(projectRoot)):undefined,diagnostics=[...this.global.diagnostics,...(project?.diagnostics??[])],definitions:HarnessDefinition[]=[],ids=new Set(reservedIds),names=new Map<string,HarnessDefinition[]>();
  const stored=this.store.list<HarnessDefinition>('harnesses').map(d=>({...d,builtin:false,source:'user' as const,readOnly:false}));
  for(const item of [...builtins,...stored,...this.global.definitions,...(project?.definitions??[])]){
   if(ids.has(item.id)){diagnostics.push({source:item.source??'user',message:'Harness ID 冲突，未替换已有注册：'+item.name});continue;}ids.add(item.id);definitions.push(item);const key=item.name.normalize('NFC').toLowerCase();names.set(key,[...(names.get(key)??[]),item]);
  }
  for(const group of names.values())if(group.length>1)diagnostics.push({source:group.map(d=>d.source).join('/'),message:'同名 Harness 请按来源和精确 ID 选择：'+group[0].name});
  return {definitions,diagnostics};
 }
 list(projectRoot?:string|null){return structuredClone(this.combined(projectRoot).definitions.map(publishedOnly));}
 diagnostics(projectRoot?:string|null){return structuredClone(this.combined(projectRoot).diagnostics);}
 get(id:string,projectRoot?:string|null){const d=this.list(projectRoot).find(d=>d.id===id);requireThat(d,'Harness 不存在','NOT_FOUND');return d;}
 currentRef<T extends HarnessRef|null|undefined>(ref:T):T{
  if(!ref)return ref;
  if(reservedIds.has(ref.id)||builtins.some(d=>d.id===ref.id))return currentBuiltinRef(ref);
  // Old backups can still contain several publications until the next save.
  const stored=this.store.get<HarnessDefinition>('harnesses',ref.id);
  if(!stored||!matches(stored,ref))return ref;
  const {version,hash}=stored.versions.at(-1)!;
  return {...ref,version,hash};
 }
 private configuredBinding(projectRoot?:string|null){
  const configured=this.store.get<{ref:HarnessRef}>('settings','default-harness')?.ref;
  if(configured&&configured.id!==BUILTIN_HARNESS_IDS.knowledge)try{return this.bind(configured,projectRoot);}catch{}
 }
 standardRef():HarnessRef{
  const {version,hash}=standard.versions.at(-1)!;
  return {id:standard.id,version,hash};
 }
 defaultRef(projectRoot?:string|null){
  return this.configuredBinding(projectRoot)?.ref??this.standardRef();
 }
 bindChat(ref?:HarnessRef,projectRoot?:string|null,component=false):HarnessBinding{
  if(component)return directChatBinding();
  return ref?this.bind(ref,projectRoot):this.configuredBinding(projectRoot)??directChatBinding();
 }
 bind(ref?:HarnessRef,projectRoot?:string|null):HarnessBinding{
  const selected=this.currentRef(ref)??this.defaultRef(projectRoot),d=this.get(selected.id,projectRoot);
  const version=d.versions.find(v=>v.version===selected.version&&v.hash===selected.hash);
  requireThat(!d.archived&&version,'Harness 版本不存在或已归档','CONFLICT');
  const validation=validateHarness(version.graph);
  requireThat(validation.valid&&validation.hash===selected.hash,'Harness 配置损坏','INVALID');
  if(!d.builtin)requireCustomGraph(version.graph);
  return {ref:{...selected},name:d.name,graph:structuredClone(version.graph)};
 }
 private editable(id:string,projectRoot?:string|null){
  const d=this.get(id,projectRoot);
  requireThat(!d.builtin&&!d.readOnly,'只读 Harness 请复制后编辑');
  // Keep the original hashes available for verifying pre-upgrade choices on publication.
  return this.store.get<HarnessDefinition>('harnesses',id)!;
 }
 save(p:{id?:string;expectedVersion?:number;name:string;description:string;graph:HarnessGraph},projectRoot?:string|null){
  requireCustomGraph(p.graph);
  const old=p.id?this.editable(p.id,projectRoot):null;
  requireThat(!old||old.version===p.expectedVersion,'Harness 已变化','CONFLICT');
  const at=new Date().toISOString(),d:HarnessDefinition={
   id:old?.id??randomUUID(),version:(old?.version??0)+1,createdAt:old?.createdAt??at,updatedAt:at,
   name:p.name,description:p.description,builtin:false,source:'user',readOnly:false,archived:old?.archived??false,
   versions:old?.versions??[],draft:{nodes:structuredClone(p.graph.nodes)}
  };
  this.store.put('harnesses',d);return publishedOnly(d);
 }
 validate(id:string,projectRoot?:string|null){const d=this.editable(id,projectRoot);requireThat(d.draft,'没有可校验的草稿');requireCustomGraph(d.draft);const v=validateHarness(d.draft);this.store.put('harnesses',{...d,validatedHash:v.valid?v.hash:undefined});return v;}
 trial(id:string,projectRoot?:string|null):HarnessTrial{const d=this.editable(id,projectRoot);requireThat(d.draft,'没有可试运行的草稿');requireCustomGraph(d.draft);const v=validateHarness(d.draft),trace:HarnessTrial['trace']=[];if(v.valid)for(const n of d.draft.nodes){if(n.type==='loop'){for(let i=1;i<=n.iterations;i++)for(const b of n.body)trace.push({nodeId:b.id,iteration:i,role:b.type});}else trace.push({nodeId:n.id,iteration:1,role:n.type});}this.store.put('harnesses',{...d,trialHash:v.valid?v.hash:undefined});return {...v,trace};}
 publish(id:string,expectedVersion:number,projectRoot?:string|null){
  const d=this.editable(id,projectRoot);
  requireThat(d.version===expectedVersion&&d.draft,'Harness 已变化','CONFLICT');
  requireCustomGraph(d.draft);const v=validateHarness(d.draft);
  requireThat(v.valid&&d.validatedHash===v.hash&&d.trialHash===v.hash,'请先校验并试运行当前草稿');
  // A restored draft may have been checked before budgets were retired. Check the
  // original hash first, then publish only the executable nodes under their own hash.
  const graph={nodes:structuredClone(d.draft.nodes)},at=new Date().toISOString();
  const version={version:(d.versions.at(-1)?.version??0)+1,hash:harnessHash(graph),graph,publishedAt:at};
  const next={...d,version:d.version+1,updatedAt:at,draft:null,versions:[version]};
  // Move saved choices in the publication transaction, leaving running work alone.
  if(d.versions.length){
   const ref={id,version:version.version,hash:version.hash};
   if(matches(d,this.store.get<{ref:HarnessRef}>('settings','default-harness')?.ref))this.store.put('settings',{id:'default-harness',ref});
   for(const table of ['conversations','schedules'] as const){
    for(const row of this.store.list<{id:string;version:number;harness?:HarnessRef}>(table)){
     if(matches(d,row.harness))this.store.put(table,{...row,harness:ref,version:row.version+1});
    }
   }
  }
  this.store.put('harnesses',next);return next;
 }
 archive(id:string,expectedVersion:number,archived:boolean,projectRoot?:string|null){
  const d=this.editable(id,projectRoot);requireThat(d.version===expectedVersion,'Harness 已变化','CONFLICT');
  const next={...d,version:d.version+1,updatedAt:new Date().toISOString(),archived};this.store.put('harnesses',next);
  if(archived&&this.store.get<{ref:HarnessRef}>('settings','default-harness')?.ref.id===id)this.store.remove('settings','default-harness');
  return publishedOnly(next);
 }
 setDefault(ref:HarnessRef,projectRoot?:string|null){
  requireThat(!reservedIds.has(ref.id),'此工作流已停用，请选择其他工作流','PERMISSION');
  const bound=this.bind(ref,projectRoot);
  this.store.put('settings',{id:'default-harness',ref:bound.ref});return bound.ref;
 }
}
