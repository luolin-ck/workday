import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {ExternalSkillList,ExternalSkillPreview,SkillOrigin} from '../../shared/external-skills';
import type {Skill} from '../../shared/types';
import {safeFetch} from '../network';
import {assertSafeTree} from '../platform/component-authoring';
import {digest} from '../plugin/component-migration';
import {treeHash,type PackageTree,type readSkill} from '../plugin/components';
import {readGitHubResponse} from '../projects/github';
import {atomicWrite} from '../storage/store';
import {requireThat,strictUtf8} from '../validation';
import {decodeSkillArchive} from './github-skill-archive';
import {inspectSkillEntry} from './skill-registry';

export const SKILL_SOURCE_URL='https://github.com/huggingface/skills';
const archiveUrl='https://codeload.github.com/huggingface/skills/tar.gz/refs/heads/main';
const maxArchive=8*1024*1024;
const manifest=z.object({plugins:z.array(z.object({
 name:z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
 source:z.string(),skills:z.literal('./'),
 descriptionZh:z.string().max(20000).optional(),description_zh:z.string().max(20000).optional()
})).max(256)});
type Candidate={
 data:Awaited<ReturnType<typeof readSkill>>;
 original:string;
 sourceKey:string;
 origin:SkillOrigin;
 reason?:string;
};
type Snapshot={revision:string;syncedAt:string;entries:Map<string,Candidate>};

function text(tree:PackageTree,file:string){
 requireThat(Object.hasOwn(tree,file),'来源缺少文件');
 return strictUtf8(Buffer.from(tree[file].data,'base64'));
}

// One archive covers the upstream index and all referenced bytes at the same commit.
// Do not follow links, commands, marketplace URLs or paths supplied by the renderer.
function snapshot(bytes:Buffer,syncedAt:string):Snapshot{
 const {revision,tree}=decodeSkillArchive(bytes);
 const {plugins}=manifest.parse(JSON.parse(text(tree,'.claude-plugin/marketplace-internal.json')));
 const entries=new Map<string,Candidate>();
 const apache=Object.hasOwn(tree,'LICENSE')&&/^\s*Apache License\s+Version 2\.0, January 2004/.test(text(tree,'LICENSE'));
 requireThat(!tree['.gitmodules'],'不支持子模块');
 const files=Object.entries(tree);
 for(const item of plugins){
  const {name}=item;
  requireThat(item.source==='./skills/'+name&&!entries.has(name),'来源清单路径或名称无效');
  const prefix='skills/'+name+'/';
  const material:PackageTree=Object.create(null);
  for(const [ref,file] of files)if(ref.startsWith(prefix))material[ref.slice(prefix.length)]=file;
  try{
   assertSafeTree(material);
   const original=text(material,'SKILL.md');
   const {parsed,license}=inspectSkillEntry(original,'installed','SKILL.md',material);
   requireThat(parsed.name===name&&parsed.content.trim(),'Skill 内容与来源不符');
   const descriptionZh=parsed.descriptionZh||item.descriptionZh?.trim()||item.description_zh?.trim()||undefined;
   const declared=typeof license==='string'?license.trim():'';
   const ambiguous=!apache||license!==undefined&&declared.toLowerCase()!=='apache-2.0'||
    Object.keys(material).some(ref=>/(^|\/)(licen[cs]e|copying)(\.|$)/i.test(ref));
   const origin:SkillOrigin={repository:'huggingface/skills',revision,
    license:declared.slice(0,100)||(apache?'Apache-2.0':'未标明')};
   entries.set(name,{data:{...parsed,descriptionZh,tree:material,entry:'SKILL.md'},original,
    sourceKey:digest(SKILL_SOURCE_URL+'/'+prefix),origin,
    reason:ambiguous?'此技能的许可需要单独核对，目前仅供浏览。':undefined});
  }catch{
   // A malformed or unsafe entry must not prevent browsing the other skills.
  }
 }
 requireThat(!plugins.length||entries.size,'未取得有效的技能清单');
 return {revision,syncedAt,entries};
}

export class ExternalSkills {
 private current?:Snapshot;
 private pending?:{token:string;name:string;revision:string;hash:string;expires:number};
 private cached?:Promise<void>;
 private refreshing?:Promise<void>;
 private shutdown=new AbortController();
 private file:string;
 constructor(directory:string,private installed:()=>Skill[]){
  this.file=path.join(directory,'hf-skills-cache.json');
 }

 private async loadCache(){
  const handle=await fs.open(this.file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();
   requireThat(stat.isFile()&&stat.size<=12*1024*1024,'无效的来源缓存');
   const record=z.object({syncedAt:z.string().datetime(),archive:z.string(),sha256:z.string()})
    .parse(JSON.parse(await handle.readFile('utf8')));
   const bytes=Buffer.from(record.archive,'base64');
   requireThat(record.sha256===digest(bytes),'来源缓存已变化');
   this.current=snapshot(bytes,record.syncedAt);
  }finally{await handle.close();}
 }

 private async update(){
  const signal=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(20000)]);
  signal.throwIfAborted();
  const response=await safeFetch(archiveUrl,{signal,cache:'no-store'});
  const bytes=await readGitHubResponse(response,maxArchive,signal);
  const syncedAt=new Date().toISOString();
  const next=snapshot(bytes,syncedAt);
  signal.throwIfAborted();
  this.current=next;
  await atomicWrite(this.file,JSON.stringify({syncedAt,archive:bytes.toString('base64'),sha256:digest(bytes)}));
 }

 private status(candidate:Candidate,skills:Skill[]){
  const installed=skills.some(s=>!s.ownerPluginId&&s.installation?.sourceKey===candidate.sourceKey);
  const conflict=!installed&&skills.some(s=>s.name.normalize('NFC').toLowerCase()===candidate.data.name);
  return {installed,conflict};
 }

 async list(refresh:boolean):Promise<ExternalSkillList>{
  await (this.cached??=this.loadCache().catch(()=>{}));
  if(refresh){
   // Quiet fallback to the last good snapshot. Never timestamp a failed request.
   await (this.refreshing??=this.update().catch(()=>{}).finally(()=>{this.refreshing=undefined;}));
  }
  if(this.shutdown.signal.aborted)return {items:[],syncedAt:null,revision:null};
  const skills=this.installed(),current=this.current;
  const items=Array.from(current?.entries.values()??[],candidate=>{
   const {name,description,descriptionZh}=candidate.data;
   return {name,description,descriptionZh,...this.status(candidate,skills)};
  });
  return {items,syncedAt:current?.syncedAt??null,revision:current?.revision??null};
 }

 preview(name:string,revision:string):ExternalSkillPreview|null{
  const current=this.current,entry=current?.entries.get(name);
  if(!entry||current?.revision!==revision)return null;
  const {data,original,origin}=entry;
  const {installed,conflict}=this.status(entry,this.installed());
  const reason=installed?'此技能已加入。':conflict?'已有同名技能，不会覆盖。':entry.reason;
  const token=reason?null:randomUUID();
  this.pending=token?{token,name,revision,hash:treeHash(data.tree),expires:Date.now()+15*60_000}:undefined;
  return {name,revision,token,reason,original,description:data.description,descriptionZh:data.descriptionZh,
   content:data.content,files:Object.keys(data.tree).sort(),license:origin.license};
 }

 take(token:string){
  const pending=this.pending;
  requireThat(pending?.token===token&&pending.expires>Date.now(),'请重新查看技能后再加入','CONFLICT');
  this.pending=undefined;
  const current=this.current,entry=current?.entries.get(pending.name);
  requireThat(entry&&current?.revision===pending.revision&&!entry.reason&&treeHash(entry.data.tree)===pending.hash,
   '来源已变化，请重新查看技能','CONFLICT');
  const {installed,conflict}=this.status(entry,this.installed());
  requireThat(!installed&&!conflict,'此技能已加入或与已有技能重名','CONFLICT');
  return entry;
 }

 async dispose(){
  this.shutdown.abort();
  this.pending=undefined;
  await this.refreshing;
 }
}
