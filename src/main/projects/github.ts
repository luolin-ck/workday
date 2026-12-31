import {z} from 'zod';
import type {RepoSummary,RepositoryRef} from '../../shared/types';
import {AppError,requireThat,strictUtf8} from '../validation';
import {safeFetch} from '../network';
const owner=z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/);
const name=z.string().min(1).max(100).regex(/^[A-Za-z0-9_.-]+$/).refine(v=>v!=='.'&&v!=='..');
const branch=z.string().min(1).max(255).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
const repository=z.object({id:z.number().int().positive().safe(),name,owner:z.object({login:owner}),default_branch:branch,private:z.boolean(),description:z.string().max(2000).nullable()});
const origin=z.object({id:z.number().int().positive().safe(),owner:z.object({login:owner}),name});
export type GitMetadata={fork:boolean|null;parent?:{id:number;owner:string;name:string};source?:{id:number;owner:string;name:string}};
export type GitTreeEntry={path:string;mode:string;type:string;sha:string;size?:number};
function valid<T>(schema:z.ZodType<T>,value:unknown):T {const parsed=schema.safeParse(value);requireThat(parsed.success,'GitHub 返回的数据格式不兼容','REMOTE');return parsed.data;}
export function gitPath(value:string){requireThat(value.length>0&&value.length<=512&&!/[\\\u0000-\u001f\u007f?#]/.test(value),'仓库文件路径无效');const segments=value.split('/');requireThat(segments.length<=10&&segments.every(v=>v&&v!=='.'&&v!=='..'),'请填写相对仓库文件路径');return segments.map(encodeURIComponent).join('/');}
function gitUrl(value:string){const u=new URL(value);requireThat(u.origin==='https://api.github.com'&&!u.username&&!u.password&&!u.hash,'GitHub 请求地址无效');return u;}
export async function readGitHubResponse(response:Response,maximum=2*1024*1024,signal?:AbortSignal){requireThat(response.body,'GitHub 响应为空','REMOTE');const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0,complete=false;const abort=()=>{void reader.cancel().catch(()=>undefined);};signal?.addEventListener('abort',abort,{once:true});try{for(;;){signal?.throwIfAborted();const next=await reader.read();signal?.throwIfAborted();if(next.done)break;size+=next.value.length;requireThat(size<=maximum,'GitHub 响应过大，请缩小读取范围','LIMIT');parts.push(next.value);}complete=true;return Buffer.concat(parts);}finally{signal?.removeEventListener('abort',abort);if(!complete)await reader.cancel().catch(()=>undefined);reader.releaseLock();}}
export class GitHub {
 constructor(private secret:string){}
 private async request(route:string,sha=false,external?:AbortSignal){const signal=external?AbortSignal.any([external,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);try{signal.throwIfAborted();const response=await safeFetch('https://api.github.com'+route,{method:'GET',headers:{Authorization:'Bearer '+this.secret,Accept:sha?'application/vnd.github.sha':'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10'},signal},gitUrl);const bytes=await readGitHubResponse(response,sha?128:2*1024*1024,signal);if(sha)return bytes.toString('utf8');try{return JSON.parse(bytes.toString('utf8'));}catch{throw new AppError('REMOTE','GitHub 响应不是有效 JSON');}}catch(e){if(external?.aborted)throw new AppError('CANCELLED','项目读取已取消');if(e instanceof AppError){const status=e.message.match(/^远端返回 HTTP (\d+)$/)?.[1];if(status){const messages:Record<string,string>={'401':'GitHub 授权已失效，请重新关联账号','403':'GitHub 权限不足或请求受限，请检查令牌权限、组织审批后重试','404':'GitHub 仓库、分支或文件不存在，或当前账号无权读取','429':'GitHub 请求过于频繁，请稍后重试'};throw new AppError('REMOTE',messages[status]??'GitHub 服务暂时不可用，请稍后重试');}throw e;}throw new AppError('REMOTE',e instanceof Error&&['AbortError','TimeoutError'].includes(e.name)?'读取 GitHub 超时，请稍后重试':'无法连接 GitHub，请检查网络后重试');}}
 async user(){return valid(z.object({id:z.number().int().positive().safe(),login:owner}),await this.request('/user'));}
 private ref(raw:z.infer<typeof repository>,connectionId:string):RepoSummary{return {provider:'github',connectionId,repositoryId:raw.id,owner:raw.owner.login,name:raw.name,defaultBranch:raw.default_branch,private:raw.private,description:raw.description};}
 async repositories(connectionId:string,page:number){requireThat(Number.isInteger(page)&&page>0&&page<=10000,'分页无效');const raw=valid(z.array(repository).max(100),await this.request('/user/repos?per_page=100&page='+page));return {items:raw.map(r=>this.ref(r,connectionId)),hasMore:raw.length===100};}
 private base(ref:Pick<RepositoryRef,'owner'|'name'>){valid(owner,ref.owner);valid(name,ref.name);return '/repos/'+encodeURIComponent(ref.owner)+'/'+encodeURIComponent(ref.name);}
 async repository(ref:RepositoryRef){const raw=valid(repository,await this.request(this.base(ref)));requireThat(raw.id===ref.repositoryId,'GitHub 仓库身份已变化，请重新选择','CONFLICT');return this.ref(raw,ref.connectionId);}
 async details(ref:RepositoryRef,signal:AbortSignal){const raw=valid(repository.extend({fork:z.boolean().optional(),parent:origin.nullable().optional(),source:origin.nullable().optional()}),await this.request(this.base(ref),false,signal));requireThat(raw.id===ref.repositoryId,'GitHub 仓库身份已变化，请重新选择','CONFLICT');const metadata:GitMetadata={fork:raw.fork??null};for(const key of ['parent','source'] as const){const value=raw[key];if(value)metadata[key]={id:value.id,owner:value.owner.login,name:value.name};}return {ref:this.ref(raw,ref.connectionId),metadata};}
 async commit(ref:RepositoryRef,signal:AbortSignal){const commit=await this.request(this.base(ref)+'/commits/'+encodeURIComponent(valid(branch,ref.defaultBranch)),true,signal);requireThat(typeof commit==='string'&&/^[0-9a-f]{40}$/.test(commit.trim()),'GitHub 分支没有有效 commit','REMOTE');return commit.trim();}
 async tree(ref:RepositoryRef,commit:string,signal:AbortSignal):Promise<{entries:GitTreeEntry[];truncated:boolean}>{requireThat(/^[0-9a-f]{40}$/.test(commit),'GitHub commit 无效');try{const raw=valid(z.object({tree:z.array(z.object({path:z.string().min(1).max(4096),mode:z.string().max(10),type:z.string().max(20),sha:z.string().regex(/^[0-9a-f]{40}$/),size:z.number().int().nonnegative().safe().optional()})).max(100000),truncated:z.boolean()}),await this.request(this.base(ref)+'/git/trees/'+commit+'?recursive=1',false,signal));return {entries:raw.tree,truncated:raw.truncated};}catch(error){if(error instanceof AppError&&error.code==='LIMIT')throw new AppError('FILE','仓库目录响应超过 2 MiB，当前目录覆盖不可用');throw error;}}
 async blob(ref:RepositoryRef,sha:string,signal:AbortSignal){requireThat(/^[0-9a-f]{40}$/.test(sha),'GitHub blob 无效');const raw=valid(z.object({encoding:z.literal('base64'),size:z.number().int().nonnegative().max(65536),content:z.string().max(100000)}),await this.request(this.base(ref)+'/git/blobs/'+sha,false,signal));const encoded=raw.content.replace(/\n/g,'');requireThat(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded),'GitHub 文件编码无效','REMOTE');const bytes=Buffer.from(encoded,'base64');requireThat(bytes.length<=65536&&bytes.length===raw.size,'GitHub 文件过大或长度不符','REMOTE');return bytes;}
 /** Pin one immutable history for the whole read. Never advance past a gap. */
 async briefCommits(ref:RepositoryRef,previous:string|undefined,since:string,signal:AbortSignal){
  signal.throwIfAborted();
  const base=this.base(ref);
  const info=valid(repository,await this.request(base,false,signal));
  requireThat(info.id===ref.repositoryId,'GitHub 仓库身份已变化，请重新选择','CONFLICT');
  const head=valid(z.string().trim().regex(/^[0-9a-f]{40}$/),await this.request(base+'/commits/'+encodeURIComponent(valid(branch,ref.defaultBranch)),true,signal));
  const items:{sha:string;title:string;at:string}[]=[];
  if(head===previous)return {head,items,gap:false};
  const seen=new Set<string>();
  const schema=z.array(z.object({sha:z.string().regex(/^[0-9a-f]{40}$/),commit:z.object({
   message:z.string(),committer:z.object({date:z.string().datetime({offset:true})})
  })})).max(30);
  for(let page=1;page<=5;page++){
   signal.throwIfAborted();
   const from=previous?'':'&since='+encodeURIComponent(since);
   const list=valid(schema,await this.request(base+'/commits?sha='+head+'&per_page=30&page='+page+from,false,signal));
   for(const c of list){
    if(c.sha===previous)return {items,head,gap:false};
    if(seen.has(c.sha))continue;
    seen.add(c.sha);
    items.push({sha:c.sha,title:c.commit.message.split(/[\r\n]/,1)[0].slice(0,180),at:c.commit.committer.date});
   }
   if(list.length<30)return {items,head,gap:!!previous};
  }
  return {items,head,gap:true};
 }
 async preview(ref:RepositoryRef,paths:string[]){requireThat(paths.length>0&&paths.length<=5&&new Set(paths).size===paths.length,'每次选择 1 至 5 个不同文件');const encoded=paths.map(gitPath),base=this.base(ref),commit=await this.request(base+'/commits/'+encodeURIComponent(valid(branch,ref.defaultBranch)),true);requireThat(typeof commit==='string'&&/^[0-9a-f]{40}$/.test(commit.trim()),'GitHub 分支没有有效 commit','REMOTE');const pinned=commit.trim(),parts=[`GitHub ${ref.owner}/${ref.name}\nCommit: ${pinned}\nRead-only reference data.`];for(let i=0;i<paths.length;i++){const raw=await this.request(base+'/contents/'+encoded[i]+'?ref='+pinned);requireThat(raw&&raw.type==='file'&&!raw.submodule_git_url,'请选择普通文本文件，不支持目录、子模块或不可读取的链接','INVALID');requireThat(typeof raw.size==='number'&&raw.size<=65536,'GitHub 文件太大，请选择 64 KiB 内的文本','LIMIT');const file=valid(z.object({type:z.literal('file'),encoding:z.literal('base64'),size:z.number().int().min(0),content:z.string().max(100000)}),raw);const encodedText=file.content.replace(/\n/g,'');requireThat(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encodedText),'GitHub 文件编码无效','REMOTE');const bytes=Buffer.from(encodedText,'base64');requireThat(bytes.length<=65536&&bytes.length===file.size,'GitHub 文件太大或内容长度不符，请选择 64 KiB 内的文本','LIMIT');let content:string;try{content=strictUtf8(bytes);}catch{throw new AppError('INVALID','仓库文件不是可读取的 UTF-8 文本');}requireThat(!content.startsWith('version https://git-lfs.github.com/spec/v1'),'暂不支持 Git LFS 文件');parts.push(`File: ${paths[i]}\n${content}`);requireThat(parts.join('\n\n').length<=40000,'仓库上下文超过 40,000 字符，请减少文件或选择较小文件','LIMIT');}return {repository:ref.owner+'/'+ref.name,commit:pinned,paths:[...paths],content:parts.join('\n\n')};}
}
