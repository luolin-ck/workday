import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {WorkArtifact,WorkArtifactValidation} from '../../shared/cowork';
import {AppError,requireThat,strictUtf8} from '../validation';

export const ARTIFACT_LIMITS={fileBytes:1024*1024,workBytes:32*1024*1024,artifactsPerWork:200,manifestBytes:16384} as const;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const missing=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT';
const occupied=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='EEXIST';
type Pin={path:string;dev:number;ino:number};
const queues=new Map<string,Promise<void>>();
function workIdentity(workId:string){requireThat(typeof workId==='string'&&uuid.test(workId),'产物工作 ID 无效','SECURITY');}
function fileType(name:string){
 requireThat(typeof name==='string'&&name.length>0&&name.length<=120&&Buffer.byteLength(name)<=240&&name===name.normalize('NFC')&&name===name.trim()&&!/^[.]/.test(name)&&!/[\\/<>:"|?*\u0000-\u001f\u007f]/.test(name),'产物文件名无效','SECURITY');
 const extension=path.extname(name).toLowerCase();const mime:WorkArtifact['mime']=extension==='.html'?'text/html':extension==='.md'?'text/markdown':'text/plain';requireThat(['.html','.md','.txt'].includes(extension),'首版产物仅支持 HTML、Markdown 和纯文本','INVALID');return {extension,mime};
}
function metadata(workId:string,value:WorkArtifact):WorkArtifact{
 workIdentity(workId);requireThat(value&&typeof value==='object'&&value.workId===workId&&uuid.test(value.id),'产物所属工作或 ID 不匹配','SECURITY');const {extension,mime}=fileType(value.name);
 requireThat(value.mime===mime&&value.relativePath===`work-artifacts/${workId}/${value.id}/content${extension}`,'产物类型或相对路径不匹配','SECURITY');
 requireThat(Number.isSafeInteger(value.revision)&&value.revision>0&&value.revision<=1000000&&Number.isSafeInteger(value.bytes)&&value.bytes>=0&&value.bytes<=ARTIFACT_LIMITS.fileBytes&&typeof value.sha256==='string'&&/^[a-f0-9]{64}$/.test(value.sha256),'产物元数据无效','INVALID');
 requireThat(typeof value.createdAt==='string'&&value.createdAt.length<=64&&Number.isFinite(Date.parse(value.createdAt)),'产物创建时间无效','INVALID');
 return {id:value.id,workId,name:value.name,revision:value.revision,mime,relativePath:value.relativePath,bytes:value.bytes,sha256:value.sha256,createdAt:value.createdAt,validation:{status:'pending',checks:[],errors:[]}};
}
function sameMetadata(a:WorkArtifact,b:WorkArtifact){return ['id','workId','name','revision','mime','relativePath','bytes','sha256','createdAt'].every(key=>a[key as keyof WorkArtifact]===b[key as keyof WorkArtifact]);}
function bytesForBackup(workId:string,artifact:WorkArtifact,base64:string){
 const safe=metadata(workId,artifact);requireThat(typeof base64==='string'&&base64.length<=Math.ceil(ARTIFACT_LIMITS.fileBytes/3)*4&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64),'产物备份编码无效或超过上限','INVALID');
 const bytes=Buffer.from(base64,'base64');requireThat(bytes.toString('base64')===base64&&bytes.length===safe.bytes&&digest(bytes)===safe.sha256,'产物备份内容与元数据不匹配','ARTIFACT_INTEGRITY');strictUtf8(bytes);return {artifact:safe,bytes};
}
/** Read-only backup preview; callers must additionally bound the complete bundle. */
export function validateArtifactBackup(workId:string,artifact:WorkArtifact,base64:string):void{bytesForBackup(workId,artifact,base64);}

function decodeEntities(value:string){return value.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|Tab|NewLine|colon);/gi,(_whole,name:string)=>{if(name.startsWith('#')){const code=name[1].toLowerCase()==='x'?parseInt(name.slice(2),16):parseInt(name.slice(1),10);return code>=0&&code<=0x10ffff?String.fromCodePoint(code):'\ufffd';}return ({amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',tab:'\t',newline:'\n',colon:':'} as Record<string,string>)[name.toLowerCase()]??_whole;});}
/** Conservative supported-subset inspection, never a browser or script execution. */
function htmlErrors(html:string):string[]{
 const errors=new Set<string>(),ids=new Set<string>(),fragments:string[]=[];const add=(message:string)=>{if(errors.size<20)errors.add(message);};
 const clean=html.replace(/<!--[\s\S]*?-->/g,'');if(!/^\s*<!doctype\s+html\s*>/i.test(clean)||!/<html(?:\s|>)/i.test(clean)||!/<body(?:\s|>)/i.test(clean)||!/<\/body\s*>/i.test(clean)||!/<\/html\s*>\s*$/i.test(clean))add('HTML 需要完整的 doctype、html 与 body 文档结构');
 const reference=(raw:string,navigation=false)=>{
  const value=decodeEntities(raw).trim();if(value.startsWith('#')){if(value.length>1){try{fragments.push(decodeURIComponent(value.slice(1)));}catch{add('HTML 内部锚点编码无效');}}return;}
  if(navigation&&/^https?:\/\//i.test(value)){try{const url=new URL(value);if(url.username||url.password)add('HTML 外部超链接不得含凭证');}catch{add('HTML 外部超链接格式无效');}return;}
  const inline=value.match(/^data:(?:image\/(?:png|jpeg|gif|webp)|font\/(?:woff2?|ttf|otf));base64,([A-Za-z0-9+/]*={0,2})$/i);
  if(inline){const bytes=Buffer.from(inline[1],'base64');if(!bytes.length||bytes.length>ARTIFACT_LIMITS.fileBytes||bytes.toString('base64')!==inline[1])add('HTML 内联资源编码无效');return;}
  add('HTML 资源必须内联，且本地链接只能指向本文档内部锚点');
 };
 const css=(source:string)=>{const value=source.replace(/\/\*[\s\S]*?\*\//g,'');if(/\\|@import\b|image-set\s*\(|expression\s*\(|behavior\s*:|-moz-binding\s*:/i.test(value))add('HTML 样式包含不支持的动态内容或外部依赖');for(const match of value.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi))reference(match[1]??match[2]??match[3]);};
 const activeTags=new Set(['script','iframe','frame','frameset','object','embed','base','form','portal','fencedframe','foreignobject','animate','animatemotion','animatetransform','set']);
 const resourceAttrs=new Set(['src','href','xlink:href','poster','background','action','formaction','cite','codebase','data','manifest','profile']);
 let cursor=0,tags=0;
 while(cursor<html.length){const start=html.indexOf('<',cursor);if(start<0)break;if(html.startsWith('<!--',start)){const end=html.indexOf('-->',start+4);if(end<0){add('HTML 注释未闭合');break;}cursor=end+3;continue;}
  let end=start+1,quote='';for(;end<html.length;end++){const char=html[end];if(quote){if(char===quote)quote='';}else if(char==='"'||char==="'")quote=char;else if(char==='>')break;}
  if(end===html.length){add('HTML 标签未闭合');break;}const token=html.slice(start+1,end);cursor=end+1;if(/^!doctype\s+html\s*$/i.test(token))continue;
  const match=token.match(/^(\/?)([A-Za-z][A-Za-z0-9:-]*)([\s\S]*)$/);if(!match){add('HTML 含不支持的标签结构');continue;}if(++tags>10000){add('HTML 标签数量超过上限');break;}const closing=!!match[1],tag=match[2].toLowerCase();if(activeTags.has(tag))add('HTML 含主动内容，首版仅允许静态文档');if(closing)continue;
  let attributes=match[3].replace(/\/\s*$/,'').trim();const attrs=new Map<string,string>();
  while(attributes){const attr=attributes.match(/^([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/);if(!attr){add('HTML 属性结构无效');break;}const name=attr[1].toLowerCase(),value=decodeEntities(attr[2]??attr[3]??attr[4]??'');if(attrs.has(name))add('HTML 属性重复');attrs.set(name,value);attributes=attributes.slice(attr[0].length).trim();}
  for(const [name,value] of attrs){if(/^on/i.test(name)||['srcdoc','ping','srcset','imagesrcset'].includes(name))add('HTML 含不支持的事件或动态资源属性');if(resourceAttrs.has(name))reference(value,tag==='a'&&name==='href');if(name==='style')css(value);if(name==='id')ids.add(value);}
  if(tag==='meta'){const equivalent=attrs.get('http-equiv')?.toLowerCase();if(equivalent&&!['content-type','content-security-policy'].includes(equivalent))add('HTML 不支持自动刷新等主动元数据');const charset=attrs.get('charset');if(charset&&!/^utf-?8$/i.test(charset))add('HTML 字符编码必须为 UTF-8');}
  if(['style','title','textarea','script'].includes(tag)){const tail=html.slice(cursor),close=new RegExp('</'+tag+'\\s*>','i').exec(tail);if(!close){add('HTML 文本或样式标签未闭合');break;}if(tag==='style')css(tail.slice(0,close.index));cursor+=close.index+close[0].length;}
 }
 for(const fragment of fragments)if(!ids.has(fragment))add('HTML 内部链接没有对应锚点');return [...errors];
}
/** Check a proposed HTML file before dispatching the existing artifact write. */
export function validateHtmlDraft(name:string,content:string):void{
 requireThat(fileType(name).mime==='text/html','HTML 草稿文件名必须以 .html 结尾','INVALID');
 requireThat(content.trim()&&Buffer.byteLength(content)<=ARTIFACT_LIMITS.fileBytes,'HTML 草稿为空或超过大小上限','LIMIT');
 requireThat(!htmlErrors(content).length,'HTML 草稿未通过文档结构、资源或主动内容检查','INVALID');
}
function inspectContent(artifact:WorkArtifact,bytes:Buffer):WorkArtifactValidation{
 const text=strictUtf8(bytes),checks=['已核对工作归属与受管路径','已核对真实字节数与 SHA-256','UTF-8 文本可解码'],errors:string[]=[];
 if(!text.trim())errors.push('产物内容为空');else checks.push('内容非空');
 if(artifact.mime==='text/html'){errors.push(...htmlErrors(text));checks.push('已静态检查 HTML 文档结构、资源范围与主动内容；未执行脚本或联网');}
 return {status:errors.length?'invalid':'valid',checks,errors,checkedAt:new Date().toISOString()};
}

export async function pin(directory:string):Promise<Pin>{const stat=await fs.lstat(directory);requireThat(stat.isDirectory()&&!stat.isSymbolicLink()&&await fs.realpath(directory)===directory,'产物目录含链接或不是普通目录','SECURITY');return {path:directory,dev:stat.dev,ino:stat.ino};}
export async function unchanged(reference:Pin){const current=await pin(reference.path);requireThat(current.dev===reference.dev&&current.ino===reference.ino,'产物目录身份已变化','CONFLICT');}
export async function child(parent:Pin,name:string,create:boolean){await unchanged(parent);const target=path.join(parent.path,name);if(create){try{await fs.mkdir(target,{mode:0o700});}catch(error){if(!occupied(error))throw error;}}const result=await pin(target);await unchanged(parent);return result;}
export async function readFile(directory:Pin,name:string,max:number){
 await unchanged(directory);const handle=await fs.open(path.join(directory.path,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const before=await handle.stat();requireThat(before.isFile()&&before.nlink===1&&before.size<=max,'产物文件类型或大小无效','ARTIFACT_INTEGRITY');const chunks:Buffer[]=[];let total=0;
  for(;;){const chunk=Buffer.alloc(Math.min(65536,max+1-total)),part=await handle.read(chunk,0,chunk.length,total);if(!part.bytesRead)break;total+=part.bytesRead;requireThat(total<=max,'产物文件超过上限','LIMIT');chunks.push(chunk.subarray(0,part.bytesRead));}
  const after=await handle.stat();requireThat(total===before.size&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'产物文件在读取期间改变','CONFLICT');await unchanged(directory);const now=await fs.lstat(path.join(directory.path,name));requireThat(!now.isSymbolicLink()&&now.dev===before.dev&&now.ino===before.ino,'产物文件身份已变化','CONFLICT');return Buffer.concat(chunks,total);
 }finally{await handle.close();}
}
export async function exclusiveFile(directory:Pin,name:string,data:Buffer|string){await unchanged(directory);const handle=await fs.open(path.join(directory.path,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await handle.writeFile(data);await handle.sync();await unchanged(directory);}finally{await handle.close();}}
export async function syncDirectory(directory:Pin){await unchanged(directory);const handle=await fs.open(directory.path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await handle.sync();}catch(error){if(!['EINVAL','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??''))throw error;}finally{await handle.close();}}

export class ArtifactService {
 private basePromise?:Promise<Pin>;
 constructor(public directory:string){}
 private async base(){this.basePromise??=(async()=>{requireThat(path.isAbsolute(this.directory)&&!this.directory.includes('\0'),'产物数据根无效','SECURITY');const original=await fs.lstat(this.directory);requireThat(original.isDirectory()&&!original.isSymbolicLink(),'产物数据根不得为链接','SECURITY');return pin(await fs.realpath(this.directory));})();const base=await this.basePromise;await unchanged(base);return base;}
 private async root(workId:string,create=false){workIdentity(workId);const base=await this.base(),managed=await child(base,'work-artifacts',create),work=await child(managed,workId,create);return {base,managed,work};}
 private async mutate<T>(workId:string,fn:()=>Promise<T>):Promise<T>{workIdentity(workId);const base=await this.base(),key=base.path+'/'+workId,prior=queues.get(key)??Promise.resolve();const run=prior.catch(()=>undefined).then(fn),tail=run.then(()=>undefined,()=>undefined);queues.set(key,tail);try{return await run;}finally{if(queues.get(key)===tail)queues.delete(key);}}
 private async manifest(workId:string,artifactDirectory:Pin){const bytes=await readFile(artifactDirectory,'manifest.json',ARTIFACT_LIMITS.manifestBytes);let parsed:unknown;try{parsed=JSON.parse(bytes.toString('utf8'));}catch{throw new AppError('ARTIFACT_INTEGRITY','产物清单无法解析');}const record=parsed as {version?:unknown;artifact?:WorkArtifact};requireThat(record?.version===1&&record.artifact,'产物清单无效','ARTIFACT_INTEGRITY');const result=metadata(workId,record.artifact);requireThat(result.id===path.basename(artifactDirectory.path),'产物清单身份不匹配','ARTIFACT_INTEGRITY');return result;}
 private async list(workId:string,work:Pin){const names=await fs.readdir(work.path);requireThat(names.length<=ARTIFACT_LIMITS.artifactsPerWork*2+10,'产物目录条目超过上限','LIMIT');const artifacts:WorkArtifact[]=[];for(const name of names){if(uuid.test(name))artifacts.push(await this.manifest(workId,await child(work,name,false)));else requireThat(name==='.revisions'||/^\.staging-[a-f0-9-]{36}$/.test(name),'产物目录包含未知条目','SECURITY');}return artifacts;}
 private async reserve(work:Pin,artifact:WorkArtifact,allocate:boolean){
  const revisions=await child(work,'.revisions',true),nameRoot=await child(revisions,digest(artifact.name.normalize('NFC').toLowerCase()),true),names=await fs.readdir(nameRoot.path);requireThat(names.length<=1000&&names.every(name=>/^[1-9]\d{0,6}\.json$/.test(name)),'产物版本记录无效或超过上限','LIMIT');
  if(allocate)artifact.revision=Math.max(0,...names.map(name=>Number(name.slice(0,-5))))+1;
  for(let attempt=0;attempt<20;attempt++){
   requireThat(artifact.revision<=1000000,'产物版本号达到上限','LIMIT');
   const filename=artifact.revision+'.json',reservation=JSON.stringify({id:artifact.id,name:artifact.name,sha256:artifact.sha256,bytes:artifact.bytes});
   try{await exclusiveFile(nameRoot,filename,reservation);await syncDirectory(nameRoot);return;}catch(error){if(!occupied(error))throw error;if(allocate){artifact.revision++;continue;}const existing=(await readFile(nameRoot,filename,4096)).toString('utf8');requireThat(existing===reservation,'产物名称与版本已归属其他内容','CONFLICT');return;}
  }
  throw new AppError('CONFLICT','产物版本并发冲突，请稍后重试');
 }
 private async publish(workId:string,artifact:WorkArtifact,bytes:Buffer,allocate:boolean){
  const roots=await this.root(workId,true),artifacts=await this.list(workId,roots.work);requireThat(artifacts.length<ARTIFACT_LIMITS.artifactsPerWork&&artifacts.reduce((sum,item)=>sum+item.bytes,0)+bytes.length<=ARTIFACT_LIMITS.workBytes,'工作产物数量或总大小达到上限','LIMIT');
  await this.reserve(roots.work,artifact,allocate);const stage=await child(roots.work,'.staging-'+randomUUID(),true),extension=fileType(artifact.name).extension;
  // Content and manifest become visible as one directory rename. A failed write
  // leaves only an unreferenced staging directory and a reserved version gap.
  await exclusiveFile(stage,'content'+extension,bytes);await exclusiveFile(stage,'manifest.json',JSON.stringify({version:1,artifact}));await syncDirectory(stage);await unchanged(roots.base);await unchanged(roots.managed);await unchanged(roots.work);
  const destination=path.join(roots.work.path,artifact.id);try{await fs.lstat(destination);throw new AppError('CONFLICT','产物 ID 已存在，不覆盖已有内容');}catch(error){if(!missing(error))throw error;}
  await fs.rename(stage.path,destination);await syncDirectory(roots.work);await unchanged(roots.base);await unchanged(roots.managed);return artifact;
 }
 private async load(workId:string,raw:WorkArtifact){
  const expected=metadata(workId,raw),roots=await this.root(workId),directory=await child(roots.work,expected.id,false),stored=await this.manifest(workId,directory);requireThat(sameMetadata(expected,stored),'产物引用与受管清单不匹配','ARTIFACT_INTEGRITY');
  const bytes=await readFile(directory,'content'+fileType(stored.name).extension,ARTIFACT_LIMITS.fileBytes);requireThat(bytes.length===stored.bytes&&digest(bytes)===stored.sha256,'产物文件与 SHA-256 或字节元数据不匹配','ARTIFACT_INTEGRITY');strictUtf8(bytes);await unchanged(roots.base);await unchanged(roots.managed);await unchanged(roots.work);return {artifact:stored,bytes,file:path.join(directory.path,'content'+fileType(stored.name).extension)};
 }
 async write(workId:string,input:{name:string;content:string}):Promise<WorkArtifact>{
  workIdentity(workId);const type=fileType(input.name);requireThat(typeof input.content==='string'&&Buffer.byteLength(input.content)<=ARTIFACT_LIMITS.fileBytes,'产物文本超过 1 MiB 上限','LIMIT');const bytes=Buffer.from(input.content,'utf8');requireThat(strictUtf8(bytes)===input.content,'产物包含无效 Unicode','INVALID');
  return this.mutate(workId,async()=>{const id=randomUUID(),artifact:WorkArtifact={id,workId,name:input.name,revision:1,mime:type.mime,relativePath:`work-artifacts/${workId}/${id}/content${type.extension}`,bytes:bytes.length,sha256:digest(bytes),createdAt:new Date().toISOString(),validation:{status:'pending',checks:[],errors:[]}};return this.publish(workId,artifact,bytes,true);});
 }
 async read(workId:string,artifact:WorkArtifact):Promise<{text:string;mime:WorkArtifact['mime']}>{const loaded=await this.load(workId,artifact);return {text:strictUtf8(loaded.bytes),mime:loaded.artifact.mime};}
 async validate(workId:string,artifact:WorkArtifact):Promise<WorkArtifact>{const loaded=await this.load(workId,artifact);return {...loaded.artifact,validation:inspectContent(loaded.artifact,loaded.bytes)};}
 async path(workId:string,artifact:WorkArtifact):Promise<string>{const loaded=await this.load(workId,artifact),validation=inspectContent(loaded.artifact,loaded.bytes);requireThat(validation.status==='valid','产物尚未通过静态检查：'+validation.errors.join('；'),'ARTIFACT_INVALID');return loaded.file;}
 async export(workId:string,artifact:WorkArtifact):Promise<{artifact:WorkArtifact;base64:string}>{const loaded=await this.load(workId,artifact);return {artifact:{...loaded.artifact,validation:inspectContent(loaded.artifact,loaded.bytes)},base64:loaded.bytes.toString('base64')};}
 async import(workId:string,artifact:WorkArtifact,base64:string):Promise<void>{
  const checked=bytesForBackup(workId,artifact,base64);checked.artifact.validation=inspectContent(checked.artifact,checked.bytes);
  await this.mutate(workId,async()=>{const roots=await this.root(workId,true);let exists=false;try{await fs.lstat(path.join(roots.work.path,checked.artifact.id));exists=true;}catch(error){if(!missing(error))throw error;}if(exists){const existing=await this.load(workId,checked.artifact);requireThat(existing.bytes.equals(checked.bytes),'产物 ID 已有不同内容，不能覆盖','CONFLICT');return;}await this.publish(workId,checked.artifact,checked.bytes,false);});
 }
}
