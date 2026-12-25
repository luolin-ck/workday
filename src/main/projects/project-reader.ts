import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readProjectFile,type FileEvidence} from './project-files';
import {constants} from 'node:fs';
import path from 'node:path';
import type {Stats} from 'node:fs';
import type {FileHandle} from 'node:fs/promises';
import type {RepositoryRef} from '../../shared/types';
import type {GitHub,GitMetadata} from './github';
import {AppError,requireThat} from '../validation';
import {LineSearch,pageText,prefix,projectSafeText,scanText,type SearchHit,type TextIndex} from './project-text';
export {projectSafeText} from './project-text';
export type LocalRoot={root:string;dev:number;ino:number};
export type GitRoot={ref:RepositoryRef;commit:string|null;metadata?:GitMetadata};
export type ProjectSourceBinding={local?:LocalRoot;github?:GitRoot};
export type ProjectBudget={gets:number;elapsedMs:number;characters:number;localCharacters?:number};
export type ProjectQuery={source:'local'|'github';operation:'list'|'read'|'search';path:string;query?:string;offset?:number};
const MAX_REMOTE_FILE=65536,MAX_PATHS=1000;
const excluded=new Set(['node_modules','vendor','build','dist','target','coverage','out','__pycache__']);
const credentials=/(?:^|[-_.])(?:secrets?|credentials?|passwords?|tokens?)(?:[-_.]|$)|^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|^env(?:\.|$)|\.(?:pem|key|p12|pfx|keystore|kdbx)$/i;
function permitted(value:string){return value.split('/').every(part=>part&&!part.startsWith('.')&&!excluded.has(part.toLowerCase())&&!credentials.test(part));}
export function projectRelativePath(value:string,empty=false){requireThat(typeof value==='string'&&value.length<=512&&!/[\\\u0000-\u001f\u007f?#]/.test(value)&&!path.isAbsolute(value)&&!path.win32.isAbsolute(value)&&!/^[A-Za-z]:/.test(value),'项目相对路径无效','SECURITY');if(empty&&value==='')return '';const parts=value.split('/');requireThat(parts.length<=10&&parts.every(p=>p&&p!=='.'&&p!=='..')&&permitted(value),'项目路径超出可读范围或属于隐藏/敏感文件','SECURITY');return value;}
function visible(value:string){try{projectRelativePath(value);return true;}catch{return false;}}
function cancelled(signal:AbortSignal){if(signal.aborted)throw new AppError('CANCELLED','项目读取已取消');}
type IO=<T>(fn:(signal:AbortSignal)=>Promise<T>,get?:boolean)=>Promise<T>;
function makeIO(signal:AbortSignal,guard:()=>void,budget:ProjectBudget):IO{return async(fn,get=false)=>{cancelled(signal);guard();requireThat(budget.elapsedMs<60000,'项目读取已达到本轮 60 秒 I/O 上限','LIMIT');if(get){requireThat(budget.gets<40,'项目读取已达到本轮 40 次 GitHub 请求上限','LIMIT');budget.gets++;}const start=performance.now(),combined=AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,Math.ceil(60000-budget.elapsedMs)))]);try{return await fn(combined);}finally{budget.elapsedMs+=performance.now()-start;cancelled(signal);guard();requireThat(budget.elapsedMs<60000,'项目读取已达到本轮 60 秒 I/O 上限','LIMIT');}};}
function errorText(error:unknown){if(error instanceof AppError)return error.message.slice(0,300);const code=(error as NodeJS.ErrnoException)?.code;return code==='ENOENT'?'文件或目录不存在':code==='EACCES'||code==='EPERM'?'无权读取该项目文件':'项目文件暂时不可读取';}
function ordinary(error:unknown){if(error instanceof AppError&&!['FILE','REMOTE','UNAVAILABLE'].includes(error.code))throw error;return errorText(error);}
function same(a:Pick<Stats,'dev'|'ino'>,b:Pick<Stats,'dev'|'ino'>){return a.dev===b.dev&&a.ino===b.ino;}
export async function captureLocalRoot(directory:string,signal:AbortSignal):Promise<LocalRoot>{try{cancelled(signal);requireThat(path.isAbsolute(directory)&&!directory.includes('\0'),'项目目录无效','SECURITY');const root=await fs.realpath(directory);cancelled(signal);requireThat(root===directory,'项目目录路径已被链接替换，请重新关联','SECURITY');let ancestor=path.parse(root).root;for(const part of root.slice(ancestor.length).split(path.sep)){ancestor=path.join(ancestor,part);const item=await fs.lstat(ancestor);cancelled(signal);requireThat(item.isDirectory()&&!item.isSymbolicLink(),'项目根或父目录不是普通目录','SECURITY');}const stat=await fs.lstat(root);cancelled(signal);requireThat(stat.isDirectory()&&!stat.isSymbolicLink(),'项目根不是普通目录','SECURITY');requireThat(await fs.realpath(root)===root,'项目目录路径已变化','SECURITY');cancelled(signal);const final=await fs.lstat(root);cancelled(signal);requireThat(final.isDirectory()&&!final.isSymbolicLink()&&same(stat,final),'项目根目录身份已变化','CONFLICT');return {root,dev:stat.dev,ino:stat.ino};}catch(error){if(error instanceof AppError)throw error;throw new AppError('UNAVAILABLE',errorText(error));}}
type LocalPath={full:string;ancestors:{full:string;stat:Stats}[];stat:Stats};
async function localPath(root:LocalRoot,value:string,io:IO):Promise<LocalPath>{
 const rootStat=await io(()=>fs.lstat(root.root));requireThat(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&same(root,rootStat),'项目根目录身份已变化，请重新发送','CONFLICT');
 const ancestors=[{full:root.root,stat:rootStat}];let full=root.root;const parts=value?value.split('/'):[];
 for(let i=0;i<parts.length;i++){full=path.join(full,parts[i]);const stat=await io(()=>fs.lstat(full));requireThat(!stat.isSymbolicLink(),'项目链接不可读取','SECURITY');if(i<parts.length-1){requireThat(stat.isDirectory(),'项目父路径不是普通目录','SECURITY');ancestors.push({full,stat});}}
 const resolved=await io(()=>fs.realpath(full));requireThat(resolved===full,'项目路径已变化或超出关联目录','CONFLICT');const stat=await io(()=>fs.lstat(full));requireThat(!stat.isSymbolicLink(),'项目链接不可读取','SECURITY');return {full,ancestors,stat};
}
async function unchanged(item:LocalPath,io:IO){for(const ancestor of item.ancestors){const now=await io(()=>fs.lstat(ancestor.full));requireThat(now.isDirectory()&&!now.isSymbolicLink()&&same(now,ancestor.stat),'项目父目录身份已变化，请重新发送','CONFLICT');}const now=await io(()=>fs.lstat(item.full));requireThat(!now.isSymbolicLink()&&same(now,item.stat),'项目文件身份已变化，请重新发送','CONFLICT');const resolved=await io(()=>fs.realpath(item.full));requireThat(resolved===item.full,'项目路径已变化或超出关联目录','CONFLICT');}
// One live request owns its validated positions. Never persist local paths or file content in the index.
const indexes=new WeakMap<ProjectBudget,Map<string,{stat:Stats;index:TextIndex}>>();
function sameFile(a:Stats,b:Stats){
 return same(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}
async function localRead(root:LocalRoot,value:string,io:IO,budget:ProjectBudget,offset=0,term?:string){
 const item=await localPath(root,value,io);
 requireThat(item.stat.isFile()&&Number.isSafeInteger(item.stat.size),'请选择普通文本文件','FILE');
 let handle:FileHandle|undefined;
 try{
  await io(async()=>{handle=await fs.open(item.full,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);});
  await unchanged(item,io);
  const opened=await io(()=>handle!.stat());
  requireThat(opened.isFile()&&sameFile(opened,item.stat),'打开的项目文件身份已变化','CONFLICT');
  let cache=indexes.get(budget);
  if(!cache){cache=new Map();indexes.set(budget,cache);}
  const known=cache.get(item.full);
  if(known&&!sameFile(known.stat,opened)){
   requireThat(offset===0,'项目文件已变化，请从头重新读取','CONFLICT');
   cache.delete(item.full);
  }
  // Guard the scan once. Stop between chunks without allocating a timer and querying SQLite per chunk.
  const result=await io(signal=>scanText(async(buffer,position)=>{
   cancelled(signal);
   const count=Math.min(buffer.length,opened.size-position);
   return (await handle!.read(buffer,0,count,position)).bytesRead;
  },opened.size,offset,term,cache.get(item.full)?.index));
  const final=await io(()=>handle!.stat());
  requireThat(sameFile(opened,final),'读取期间项目文件已变化','CONFLICT');
  await unchanged(item,io);
  cache.delete(item.full);
  if(cache.size>=16)cache.delete(cache.keys().next().value!);
  cache.set(item.full,{stat:final,index:result.index});
  return {...result,bytes:opened.size};
 }catch(error){
  if((error as NodeJS.ErrnoException)?.code==='ELOOP')throw new AppError('SECURITY','项目链接不可读取');
  throw error;
 }finally{await handle?.close();}
}
type Entry={path:string;type:'file'|'directory';sha?:string;size?:number};
async function localList(root:LocalRoot,value:string,io:IO,limit:number,includeSize=false){const item=await localPath(root,value,io);requireThat(item.stat.isDirectory(),'请选择项目目录','FILE');const entries:Entry[]=[];let examined=0,truncated=false;const dir=await io(()=>fs.opendir(item.full));try{await unchanged(item,io);for(;;){const entry=await io(()=>dir.read());if(!entry)break;examined++;if(examined>limit){truncated=true;break;}const child=value?value+'/'+entry.name:entry.name;if(!visible(child)||entry.isSymbolicLink())continue;try{const current=await localPath(root,child,io);if(current.stat.isFile()||current.stat.isDirectory())entries.push({path:child,type:current.stat.isDirectory()?'directory':'file',...(includeSize?{size:current.stat.size}:{})});}catch(error){if(error instanceof AppError){if(error.code==='SECURITY'&&error.message==='项目链接不可读取')continue;throw error;}if((error as NodeJS.ErrnoException)?.code!=='ENOENT')throw error;}}await unchanged(item,io);}finally{await dir.close();}return {entries:entries.sort((a,b)=>a.path.localeCompare(b.path)),examined:Math.min(examined,limit),truncated};}
async function remoteTree(root:GitRoot,client:GitHub,io:IO){requireThat(root.commit,'仓库基础信息暂不可用，请重新发送','UNAVAILABLE');const tree=await io(s=>client.tree(root.ref,root.commit!,s),true),raw=tree.entries.slice(0,MAX_PATHS);const entries:Entry[]=raw.filter(e=>visible(e.path)&&((e.type==='blob'&&['100644','100755'].includes(e.mode))||(e.type==='tree'&&e.mode==='040000'))).map(e=>({path:e.path,type:e.type==='tree'?'directory':'file',sha:e.sha,size:e.size}));return {entries,examined:raw.length,truncated:tree.truncated||tree.entries.length>MAX_PATHS};}
async function remoteRead(root:GitRoot,client:GitHub,entry:Entry,io:IO){requireThat(entry.type==='file'&&entry.sha,'文件未在当前 commit 的普通文件树中验证','FILE');requireThat(entry.size===undefined||entry.size<=MAX_REMOTE_FILE,'单文件最多读取 64 KiB','FILE');const bytes=await io(s=>client.blob(root.ref,entry.sha!,s),true);return {text:projectSafeText(bytes),bytes:bytes.length};}
function consume<T>(value:T,budget:ProjectBudget,local=false):T{
 const size=typeof value==='string'?value.length:JSON.stringify(value).length;
 requireThat(size<30000,'单次项目结果超出上限','LIMIT');
 const localCharacters=budget.localCharacters??0;
 if(local)budget.localCharacters=localCharacters+size;
 else requireThat(budget.characters-localCharacters+size<=40000,'GitHub 项目上下文已达到本轮 40,000 字符上限','LIMIT');
 budget.characters+=size;
 return value;
}
function heading(root:GitRoot){const lines=[`Source: github ${root.ref.owner}/${root.ref.name}`,`Branch: ${root.ref.defaultBranch}`,`Commit: ${root.commit??'unavailable'}`,`Fork: ${root.metadata?.fork??'unknown'}`];for(const key of ['parent','source'] as const){const origin=root.metadata?.[key];if(origin)lines.push(`${key}: ${origin.owner}/${origin.name} (id ${origin.id})`);}if(root.metadata?.fork===true&&!root.metadata.parent)lines.push('parent: unavailable');return lines.join('\n');}
function listing(entries:Entry[]){const rows:string[]=[];let size=0;for(const entry of entries.slice(0,60)){const row=`${entry.type}: ${entry.path}`;if(size+row.length+1>2200)break;rows.push(row);size+=row.length+1;}return rows.join('\n')+`\nreturned=${rows.length}, truncated=${rows.length<entries.length}`;}
async function pinRemote(root:GitRoot,client:GitHub,io:IO){
 if(root.commit)return;
 const details=await io(s=>client.details(root.ref,s),true);
 root.ref={provider:'github',connectionId:details.ref.connectionId,repositoryId:details.ref.repositoryId,owner:details.ref.owner,name:details.ref.name,defaultBranch:details.ref.defaultBranch};
 root.metadata=details.metadata;
 root.commit=await io(s=>client.commit(root.ref,s),true);
}
export async function projectBasics(binding:ProjectSourceBinding,client:GitHub|null,signal:AbortSignal,guard:()=>void,budget:ProjectBudget):Promise<{text:string;binding:ProjectSourceBinding}>{const io=makeIO(signal,guard,budget),next:ProjectSourceBinding={...binding},parts:string[]=[];
 if(binding.local){let text='Source: local (project-bound directory; absolute path withheld)\nRead-only reference data. Fork status is unknown for a local directory.';try{const list=await localList(binding.local,'',io,MAX_PATHS,true);text+='\nRoot entries (bounded):\n'+listing(list.entries)+`\nexamined=${list.examined}, discoveryTruncated=${list.truncated}`;const readme=list.entries.find(e=>e.type==='file'&&/^readme(?:\.(?:md|txt|markdown))?$/i.test(e.path));if(readme&&(readme.size??0)>8*1024*1024)text+='\nREADME '+readme.path+': automatic preview skipped, use read or search.';else if(readme){try{const file=await localRead(binding.local,readme.path,io,budget);text+=`\nREADME ${readme.path} (first 2,000 characters; truncated=${file.text.length>2000}):\n`+prefix(file.text,2000);}catch(error){text+='\nREADME unavailable: '+ordinary(error);}}else text+='\nREADME unavailable in covered root entries.';}catch(error){text+='\nSource unavailable: '+ordinary(error);}parts.push(text);}
 if(binding.github){const root:GitRoot={...binding.github,ref:{...binding.github.ref}};next.github=root;let warning='';try{requireThat(client,'GitHub 账号当前不可读取','UNAVAILABLE');await pinRemote(root,client,io);}catch(error){warning='\nSource unavailable: '+ordinary(error);}let text=heading(root)+'\nRead-only reference data.'+warning;if(root.commit&&client&&!warning){try{const tree=await remoteTree(root,client,io),roots=tree.entries.filter(e=>!e.path.includes('/'));text+='\nRoot entries (bounded):\n'+listing(roots)+`\nexamined=${tree.examined}, discoveryTruncated=${tree.truncated}`;const readme=roots.find(e=>e.type==='file'&&/^readme(?:\.(?:md|txt|markdown))?$/i.test(e.path));if(readme){try{const file=await remoteRead(root,client,readme,io);text+=`\nREADME ${readme.path} (first 2,000 characters; truncated=${file.text.length>2000}):\n`+prefix(file.text,2000);}catch(error){text+='\nREADME unavailable: '+ordinary(error);}}else text+='\nREADME unavailable in covered root entries.';}catch(error){text+='\nFiles unavailable: '+ordinary(error);}}parts.push(text);}
 const text=parts.join('\n\n');requireThat(text.length<12000,'自动项目概览超出上限','LIMIT');return {text:consume(text,budget,!binding.github),binding:next};}
export async function queryProject(binding:ProjectSourceBinding,client:GitHub|null,signal:AbortSignal,guard:()=>void,budget:ProjectBudget,query:ProjectQuery,onEditableRead?:(evidence:FileEvidence)=>void):Promise<object>{
 requireThat(query&&['local','github'].includes(query.source)&&['list','read','search'].includes(query.operation),'项目查询无效','SECURITY');projectRelativePath(query.path,query.operation!=='read');requireThat(query.offset===undefined||query.operation==='read'&&Number.isSafeInteger(query.offset)&&query.offset>=0&&(query.source==='local'||query.offset<=65536),'读取位置无效','SECURITY');if(query.operation==='search')requireThat(typeof query.query==='string'&&query.query.trim().length>0&&query.query.length<=200,'搜索需要 1 至 200 字符的字面文本','SECURITY');
 const io=makeIO(signal,guard,budget),local=binding.local,remote=binding.github,base={source:query.source,operation:query.operation,path:query.path,...(query.source==='github'?{commit:remote?.commit??null}:{} )};
 const result=<T>(value:T)=>consume(value,budget,query.source==='local');
 try{requireThat(query.source==='local'?local:remote&&client,'当前项目没有可查询的此来源','UNAVAILABLE');let tree:{entries:Entry[];examined:number;truncated:boolean}|undefined;
 if(query.source==='github'){
  if(!remote!.commit)await pinRemote(remote!,client!,io);
  base.commit=remote!.commit;
  tree=await remoteTree(remote!,client!,io);
 }
 if(query.operation==='read'){
  const offset=query.offset??0;
  let text:string,bytes:number,totalCharacters:number,hash:string;
  if(query.source==='local'){
   const file=await localRead(local!,query.path,io,budget,offset);
   ({text,bytes}=file);
   totalCharacters=file.index.characters;
   hash=file.index.hash;
  }else{
   const entry=tree!.entries.find(e=>e.path===query.path)??{path:query.path,type:'directory'};
   const file=await remoteRead(remote!,client!,entry,io);
   requireThat(offset<=file.text.length,'读取位置超过文件长度','FILE');
   text=pageText(file.text.slice(offset));bytes=file.bytes;totalCharacters=file.text.length;
   hash=createHash('sha256').update(file.text).digest('hex');
  }
  let editableComplete=false;
  if(query.source==='local'&&onEditableRead&&offset===0&&text.length===totalCharacters&&bytes<=16384){
   try{
    const evidence=await io(s=>readProjectFile(local!,query.path,s));
    requireThat(evidence.text===text,'可编辑文件在读取后已变化','CONFLICT');
    onEditableRead(evidence);editableComplete=true;
   }catch(error){if(error instanceof AppError&&['CONFLICT','SECURITY','CANCELLED'].includes(error.code))throw error;}
  }
  const nextOffset=offset+text.length;
  return result({...base,text,hash,editableComplete,offset,nextOffset,totalCharacters,examined:bytes,returned:text.length,truncated:nextOffset<totalCharacters});
 }
 if(query.operation==='list'){const list=tree?{...tree,entries:tree.entries.filter(e=>path.posix.dirname(e.path)===(query.path||'.'))}:await localList(local!,query.path,io,MAX_PATHS);const entries:Entry[]=[];let size=JSON.stringify(base).length+500;for(const entry of list.entries.slice(0,200)){const length=JSON.stringify(entry).length+1;if(size+length>28000)break;size+=length;entries.push(entry);}return result({...base,entries,examined:list.examined,returned:entries.length,truncated:list.truncated||list.entries.length>entries.length});}
 let discovered:Entry[]=[],paths=0,truncated=false,singleFile=false;
 if(tree){
  discovered=tree.entries.filter(e=>e.type==='file'&&(!query.path||e.path===query.path||e.path.startsWith(query.path+'/')));
  paths=tree.examined;truncated=tree.truncated;
 }else if(query.path&&(await localPath(local!,query.path,io)).stat.isFile()){
  discovered=[{path:query.path,type:'file'}];paths=1;singleFile=true;
 }else{
  const queue=[query.path];
  while(queue.length&&paths<MAX_PATHS){
   const directory=queue.shift()!,list=await localList(local!,directory,io,MAX_PATHS-paths);
   paths+=list.examined;truncated ||= list.truncated;
   for(const entry of list.entries){if(entry.type==='directory')queue.push(entry.path);else discovered.push(entry);}
  }
  truncated ||= queue.length>0;
 }
 const term=query.query!;
 const candidates=discovered.filter(e=>singleFile||(!tree&&/\.(?:log|csv|tsv|jsonl|mdx)$/i.test(e.path))||
  /\.(?:md|markdown|txt|[cm]?[jt]sx?|json|ya?ml|toml|css|html?|py|go|rs|java|rb|sh|c|h|cpp|cs|sql|xml|vue|svelte)$/i.test(e.path)||!path.posix.extname(e.path))
  .sort((a,b)=>Number(b.path.toLowerCase().includes(term.toLowerCase()))-Number(a.path.toLowerCase().includes(term.toLowerCase()))||a.path.localeCompare(b.path));
 const matches:(SearchHit&{path:string})[]=[],errors:{path:string;error:string}[]=[];
 let files=0,bytes=0,matchSize=0;
 for(const entry of candidates.slice(0,8)){
  files++;
  try{
   let hits:SearchHit[];
   if(tree){
    const file=await remoteRead(remote!,client!,entry,io);
    bytes+=file.bytes;requireThat(bytes<=512*1024,'搜索内容超过 512 KiB','LIMIT');
    const search=new LineSearch(term);
    search.push(file.text,0,true);hits=search.hits;
   }else{
    const file=await localRead(local!,entry.path,io,budget,0,term);
    bytes+=file.bytes;hits=file.hits;
   }
   for(const hit of hits){
    const match={path:entry.path,...hit},size=JSON.stringify(match).length+1;
    if(matchSize+size>22000||matches.length>=50){truncated=true;break;}
    matches.push(match);matchSize+=size;
   }
   if(matches.length>=50){truncated=true;break;}
  }catch(error){errors.push({path:entry.path,error:ordinary(error)});}
 }
 truncated ||= candidates.length>files;
 return result({...base,query:term,matches,errors,examined:{paths,files,bytes},returned:matches.length,truncated,coverage:'Only the reported bounded paths/files were searched; no matches does not mean the whole project has no matches.'});
 }catch(error){return result({...base,error:ordinary(error),examined:0,returned:0,truncated:false});}
}
