import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseDocument,isMap} from 'yaml';
import type {ComponentIntent,ComponentKind,Skill} from '../../shared/types';
import {platformCapabilityRoot} from '../platform/platform-capabilities';
import {readTree,treeHash,skillContent,PACKAGE_LIMITS,type PackageTree} from '../plugin/components';
import {AppError,requireThat} from '../validation';
import {readSkillResource,type SkillRead} from './skill-runtime';

export interface RegisteredSkill {id:string;name:string;description:string;tier:'L1'|'L2'|'L3';source:'builtin'|'installed'|'global'|'project';version:number;hash:string;entry:string;root?:string;content?:string;ownerPluginId?:string|null;ownerVersion?:number;storedId?:string}
export interface SkillSnapshot {skills:RegisteredSkill[];diagnostics:{source:string;message:string}[];version:string}
const LIMITS={packages:128,entries:512,catalogueCharacters:60000,textBytes:1024*1024,scanBytes:128*1024*1024};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const cancelled=(signal?:AbortSignal)=>requireThat(!signal?.aborted,'Skill 操作已取消','CANCELLED');
function stableId(value:string){const h=digest(value);return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);}
function relative(value:string){requireThat(typeof value==='string'&&value.length>0&&value.length<=4096&&!/[\0\r\n\\]/.test(value)&&!path.posix.isAbsolute(value)&&value.split('/').every(p=>p!==''&&p!=='.'&&p!=='..'),'Skill 相对路径无效');return value;}
async function ordinaryDirectory(value:string){
 requireThat(path.isAbsolute(value)&&path.normalize(value)===value&&!/[\0\r\n]/.test(value),'Skill 目录无效');
 let current=path.parse(value).root;
 for(const segment of value.slice(current.length).split('/').filter(Boolean)){current=path.join(current,segment);const stat=await fs.lstat(current);requireThat(stat.isDirectory()&&!stat.isSymbolicLink(),'Skill 目录或父目录不能是符号链接','CONFLICT');}
 requireThat(await fs.realpath(value)===value,'Skill 目录身份已变化','CONFLICT');
 return value;
}
function treeText(tree:PackageTree,entry:string){
 const file=tree[relative(entry)];requireThat(file,'Skill 入口不存在','NOT_FOUND');const bytes=Buffer.from(file.data,'base64');requireThat(bytes.length<=LIMITS.textBytes,'Skill 文本超过 1 MiB','LIMIT');
 try{const value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);requireThat(!/[\0-\x08\x0e-\x1f]/.test(value),'Skill 文本包含二进制内容');return value;}catch(error){if(error instanceof AppError)throw error;throw new AppError('INVALID','Skill 文本不是有效 UTF-8');}
}
export function inspectSkillEntry(raw:string,source:RegisteredSkill['source'],entry:string,tree?:PackageTree){
 requireThat(Buffer.byteLength(raw)<=LIMITS.textBytes,'Skill 文本超过 1 MiB','LIMIT');
 const parsed=skillContent(raw),header=raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)![1];
 // skillContent validates tags, aliases, map keys and depth before governance fields are read.
 const front=parseDocument(header,{schema:'core',uniqueKeys:true}).toJS({maxAliasCount:0}) as Record<string,unknown>;
 const extra=plain(front.metadata)?front.metadata:{};
 requireThat(extra.tier===undefined||['L1','L2','L3'].includes(extra.tier as string),'Skill tier 必须为 L1、L2 或 L3');
 requireThat(extra.source===undefined||typeof extra.source==='string'&&extra.source.length>0&&extra.source.length<=100,'Skill source 声明无效');
 requireThat(front.version===undefined||typeof front.version==='string'&&/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(front.version)||typeof front.version==='number'&&Number.isSafeInteger(front.version)&&front.version>0,'Skill version 声明无效');
 requireThat(front['disable-model-invocation']===undefined||typeof front['disable-model-invocation']==='boolean','Skill 显式调用声明无效');
 requireThat(extra['requires-tools']===undefined||Array.isArray(extra['requires-tools'])&&extra['requires-tools'].length<=128&&extra['requires-tools'].every(v=>typeof v==='string'&&v.length>0&&v.length<=200),'Skill requires-tools 声明无效');
 let explicit=front['disable-model-invocation']===true;
 const hintRef=path.posix.join(path.posix.dirname(entry),'agents/openai.yaml');
 if(tree?.[hintRef]){
  const hint=parseDocument(treeText(tree,hintRef),{schema:'core',uniqueKeys:true});
  requireThat(!hint.errors.length&&!hint.warnings.length&&isMap(hint.contents),'Skill 显式策略 YAML 无效');
  const value=hint.toJS({maxAliasCount:0});requireThat(plain(value)&&(!Object.hasOwn(value,'policy')||plain(value.policy)),'Skill 显式策略无效');
  const implicit=plain(value.policy)?value.policy.allow_implicit_invocation:undefined;requireThat(implicit===undefined||typeof implicit==='boolean','Skill 隐式调用策略无效');if(implicit===false)explicit=true;
 }
 const approved=source==='builtin'&&parsed.name==='workday-system'&&entry==='SKILL.md';
 requireThat(extra.tier!=='L3'||approved,'L3 Skill 未获平台批准','PERMISSION');
 if(extra.tier==='L1'||extra.tier==='L3')requireThat(typeof extra['policy-reason']==='string'&&extra['policy-reason'].trim().length>0&&extra['policy-reason'].length<=2000,'L1 / L3 Skill 缺少有效 policy-reason');
 if(approved)requireThat(!explicit&&(extra.tier===undefined||extra.tier==='L3'),'系统入口 Skill 的层级声明无效');
 const tier:RegisteredSkill['tier']=approved?'L3':explicit?'L1':extra.tier as 'L1'|'L2'|undefined??'L2';
 return {parsed,tier,license:front.license};
}
function metadata(raw:string,source:RegisteredSkill['source'],entry:string,tree?:PackageTree){
 const {parsed,tier}=inspectSkillEntry(raw,source,entry,tree);
 return {name:parsed.name,description:parsed.description,tier};
}
export function discovery(snapshot:SkillSnapshot){return snapshot.skills.filter(s=>s.tier!=='L1').map(s=>({name:s.name,description:s.description,loadRef:s.id}));}

export class SkillRegistry {
 private readonly globalRoot:string|null;
 private readonly builtinRoot:string;
 constructor(options:{globalRoot?:string|null;builtinRoot?:string}={}){this.globalRoot=options.globalRoot===undefined?path.join(os.homedir(),'.agents','skills'):options.globalRoot;this.builtinRoot=options.builtinRoot??path.join(__dirname,'../cowork/capability');}
 async scan(input?:{projectRoot?:string|null;installed:Skill[];directory:string},guide?:{kind:ComponentKind;intent:ComponentIntent}):Promise<SkillSnapshot>{
  const skills:RegisteredSkill[]=[],diagnostics:SkillSnapshot['diagnostics']=[];let bytes=0,packages=0,characters=0;
  const report=(source:string,error:unknown)=>diagnostics.push({source,message:error instanceof AppError?error.message:'读取 Skill 来源失败'});
  const capacity=()=>requireThat(packages<LIMITS.packages&&bytes<LIMITS.scanBytes,'Skill 扫描数量或总字节已达上限','LIMIT');
  const charge=(size:number)=>{bytes+=size;requireThat(bytes<=LIMITS.scanBytes,'Skill 扫描总字节超过上限','LIMIT');};
  const loadTree=async(root:string)=>{capacity();packages++;await ordinaryDirectory(root);let tree:PackageTree;try{tree=await readTree(root);}catch(error){bytes+=PACKAGE_LIMITS.bytes;throw error;}charge(Object.values(tree).reduce((sum,f)=>sum+Buffer.byteLength(f.data,'base64'),0));return tree;};
  // A plugin can register several entries from one package. Keep the verified hash
  // and only the metadata files for this scan; each later scan reads the package again.
  const installedPackages=new Map<string,{hash:string;tree:PackageTree;size:number}>();
  const installedPackage=async(root:string)=>{
   const cached=installedPackages.get(root);
   if(cached){capacity();packages++;charge(cached.size);return cached;}
   const before=bytes,tree=await loadTree(root);
   const files=Object.entries(tree).filter(([file])=>path.posix.basename(file)==='SKILL.md'||file==='agents/openai.yaml'||file.endsWith('/agents/openai.yaml'));
   const snapshot={hash:treeHash(tree),tree:Object.fromEntries(files),size:bytes-before};
   installedPackages.set(root,snapshot);return snapshot;
  };
  const add=(skill:RegisteredSkill)=>{const size=skill.name.length+skill.description.length+skill.id.length;requireThat(characters+size<=LIMITS.catalogueCharacters,'Skill 目录描述总长度超过上限','LIMIT');characters+=size;skills.push(skill);};
  const registerFolder=async(source:'builtin'|'global'|'project',folder:string)=>{
   const tree=await loadTree(folder),entry='SKILL.md',fields=metadata(treeText(tree,entry),source,entry,tree);
   requireThat(source!=='builtin'||fields.name!=='workday-system'||folder===path.join(this.builtinRoot,'workday-system'),'系统 Skill 必须来自固定内置目录','PERMISSION');
   const hash=treeHash(tree);
   add({id:stableId(source+'\0'+folder+'\0'+entry),...fields,source,version:Number.parseInt(hash.slice(0,12),16)+1,hash,entry,root:folder});
  };
  const folders=async(source:'builtin'|'global'|'project',root:string)=>{
   try{
    await ordinaryDirectory(root);const names:string[]=[];const entries=await fs.opendir(root);let count=0;
    for await(const entry of entries){if(++count>LIMITS.entries){report(source,new AppError('LIMIT','Skill 来源目录项超过上限'));break;}if(entry.isDirectory()||entry.isSymbolicLink())names.push(entry.name);}
    for(const name of names.sort()){
     if(packages>=LIMITS.packages||bytes>=LIMITS.scanBytes){report(source,new AppError('LIMIT','Skill 扫描数量或总字节已达上限'));break;}
     try{await registerFolder(source,path.join(root,name));}
     catch(error){report(source+':'+name,error);}
    }
   }catch(error){if(source==='builtin'||(error as NodeJS.ErrnoException).code!=='ENOENT')report(source,error);}
  };
  await folders('builtin',this.builtinRoot);
  if(guide)await registerFolder('builtin',platformCapabilityRoot(guide.kind,guide.intent));
  if(input)for(const stored of input.installed){
   if(!stored.enabled)continue;
   try{
    capacity();requireThat(typeof stored.id==='string'&&/^[0-9a-f-]{36}$/i.test(stored.id)&&Number.isSafeInteger(stored.version)&&stored.version>0,'已安装 Skill 身份无效');
    if(stored.installation){
     const install=stored.installation,relativeRoot=relative(install.root),entry=relative(install.entry);requireThat(path.posix.basename(entry)==='SKILL.md','Skill 入口必须为 SKILL.md');
     const root=path.join(input.directory,relativeRoot),{tree,hash}=await installedPackage(root);requireThat(hash===install.treeHash,'已安装 Skill 文件或版本已变化','CONFLICT');
     const fields=metadata(treeText(tree,entry),'installed',entry,tree);add({id:stored.id,...fields,source:'installed',version:stored.version,hash,entry,root,storedId:stored.id,ownerPluginId:stored.ownerPluginId});
    }else{
     packages++;const content=stored.content.startsWith('---\n')||stored.content.startsWith('---\r\n')?stored.content:'---\nname: '+JSON.stringify(stored.name)+'\ndescription: '+JSON.stringify(stored.description||stored.name)+'\n---\n'+stored.content;
     bytes+=Buffer.byteLength(content);requireThat(bytes<=LIMITS.scanBytes,'Skill 扫描总字节超过上限','LIMIT');const fields=metadata(content,'installed','SKILL.md');add({id:stored.id,...fields,source:'installed',version:stored.version,hash:digest(content),entry:'SKILL.md',content,storedId:stored.id,ownerPluginId:stored.ownerPluginId});
    }
   }catch(error){report('installed:'+stored.id,error);}
  }
  if(input&&this.globalRoot)await folders('global',this.globalRoot);
  if(input?.projectRoot)await folders('project',path.join(input.projectRoot,'.agents','skills'));
  const rejected=new Set<RegisteredSkill>(),groups=new Map<string,RegisteredSkill[]>();
  for(const skill of skills){const key=skill.name.normalize('NFC').toLowerCase();groups.set(key,[...(groups.get(key)??[]),skill]);}
  for(const group of groups.values()){
   if(group.length<2)continue;
   const builtin=group.find(s=>s.source==='builtin');
   if(builtin){for(const other of group)if(other!==builtin){rejected.add(other);report(other.source,new AppError('CONFLICT','同名 Skill 不能覆盖内置能力：'+other.name));}continue;}
   const sources=new Set(group.map(s=>s.source));
   for(const source of sources){const same=group.filter(s=>s.source===source);if(same.length>1)for(const item of same)rejected.add(item);}
   report([...sources].join('/'),new AppError('CONFLICT','同名 Skill 请使用精确来源 ID：'+group[0].name));
  }
  const effective=skills.filter(s=>!rejected.has(s)),ids=new Set(effective.map(s=>s.id));requireThat(ids.size===effective.length,'Skill 注册身份冲突','CONFLICT');
  return {skills:effective,diagnostics,version:digest(JSON.stringify(effective.map(s=>[s.id,s.version,s.hash,s.tier,s.source])))};
 }
 discovery(snapshot:SkillSnapshot){return discovery(snapshot);}
 validate(skill:RegisteredSkill,snapshot:SkillSnapshot){const current=snapshot.skills.find(s=>s.id===skill.id);requireThat(current&&current.version===skill.version&&current.hash===skill.hash&&current.tier===skill.tier&&current.source===skill.source&&current.entry===skill.entry&&current.root===skill.root&&current.ownerPluginId===skill.ownerPluginId&&current.ownerVersion===skill.ownerVersion,'Skill 已停用或版本已变化','CONFLICT');return current;}
 async read(skill:RegisteredSkill,query:SkillRead,signal?:AbortSignal,authorized=false):Promise<Awaited<ReturnType<typeof readSkillResource>>>{
  cancelled(signal);requireThat(skill&&typeof skill.hash==='string'&&/^[a-f0-9]{64}$/.test(skill.hash),'Skill 绑定无效');requireThat(skill.tier!=='L1'||authorized,'此 Skill 需要用户明确选择授权','PERMISSION');
  if(skill.root){await ordinaryDirectory(skill.root);return readSkillResource({requestId:'registry:'+skill.id,skillId:skill.id,skillVersion:skill.version,ownerPluginId:skill.ownerPluginId??null,root:skill.root,entry:skill.entry,treeHash:skill.hash,projectId:null,projectRoot:null},query,signal);}
  requireThat(typeof skill.content==='string'&&digest(skill.content)===skill.hash,'Skill 内容或版本已变化','CONFLICT');requireThat(query&&typeof query.path==='string','Skill 读取参数无效');if(query.path!=='.')relative(query.path);
  const offset=query.offset??0,limit=query.limit??(query.path==='.'?100:6000);requireThat(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=(query.path==='.'?200:6000),'Skill 分页参数无效');
  if(query.path==='.'){requireThat(offset<=1,'Skill 分页位置越界');return {path:'.',offset,nextOffset:null,total:1,entries:offset===0?[skill.entry]:[]};}
  requireThat(query.path===skill.entry,'Skill 资源不存在','NOT_FOUND');const text=skill.content;requireThat(offset<=text.length&&(offset===text.length||!/[\uDC00-\uDFFF]/.test(text[offset])),'Skill 分页位置越界');let end=Math.min(text.length,offset+limit);if(end<text.length&&end>offset&&/[\uD800-\uDBFF]/.test(text[end-1]))end++;cancelled(signal);return {path:query.path,offset,nextOffset:end<text.length?end:null,total:text.length,text:text.slice(offset,end)};
 }
}
