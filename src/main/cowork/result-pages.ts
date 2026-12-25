import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {child,exclusiveFile,pin,readFile,syncDirectory,unchanged} from './artifact-service';
import {AppError,parse,requireThat} from '../validation';
import type {RuntimeTool,ModelRoute,RuntimeToolCall,NativeItem} from './runtime-contracts';

const hash=(input:string|Buffer)=>createHash('sha256').update(input).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const filePattern=/^([a-f0-9-]{36})\.[a-f0-9]{64}\.[a-f0-9]{64}\.json$/;
const maxEnvelope=2*1024*1024, week=7*24*60*60*1000;
const pageArgs=z.object({ref:z.string().regex(/^[a-f0-9]{64}$/),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(6000).default(3000)}).strict();
const pageTool:RuntimeTool={name:'workday_result_read',effect:'read',description:'Read an authorized long tool result by its ref, offset and limit (Unicode characters). Follow nextOffset for remaining evidence.',
 parameters:{type:'object',properties:{ref:{type:'string',pattern:'^[a-f0-9]{64}$'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:6000}},required:['ref'],additionalProperties:false}};
const privateTools=new Set(['workday_attachment_read','workday_browser','workday_read_link','workday_web_search','workday_web_read','workday_skill_read','workday_skill_run','workday_media_generate','workday_working_memory',pageTool.name]);

/** Only opaque, authenticated references travel in checkpoints. Files are private to one work and role. */
export class ResultPages {
 private lastCleanup=0;
 private queue:Promise<unknown>=Promise.resolve();
 constructor(private directory:string){}
 private locked<T>(fn:()=>Promise<T>):Promise<T>{
  const next=this.queue.then(fn);this.queue=next.catch(()=>{});return next;
 }
 private async root(create:boolean){
  const base=await pin(await fs.realpath(this.directory));
  return child(base,'work-results',create);
 }
 async clear(workId:string){
  requireThat(uuid.test(workId),'工作 ID 无效');
  await this.prune(id=>id===workId);
 }
 async prune(remove:(workId:string)=>boolean){
  return this.locked(async()=>{
   let root;try{root=await this.root(false);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
   for(const file of await fs.readdir(root.path)){
    const parsed=filePattern.exec(file),temp=/^\.pending-[a-f0-9-]{36}$/.test(file);
    if(!parsed&&!temp)continue;
    const target=path.join(root.path,file),stat=await fs.lstat(target);
    if(stat.isFile()&&!stat.isSymbolicLink()&&(temp||remove(parsed![1])||Date.now()-stat.mtimeMs>week)){
     await unchanged(root);await fs.unlink(target);
    }
   }
  });
 }
 forRole(workId:string,node:string,route:ModelRoute){
  requireThat(uuid.test(workId)&&node.length>0,'工作或角色无效');
  const identity=hash(JSON.stringify([workId,node,route.sourceId,route.sourceVersion,route.modelId,route.protocol]));
  const prefix=workId+'.'+identity+'.';
  const capture=async(value:string,call:RuntimeToolCall,tool:RuntimeTool,signal:AbortSignal):Promise<string>=>{
   const bytes=Buffer.byteLength(value);
   if(bytes<=8192||privateTools.has(tool.name)||tool.interactiveGeneration)return value;
   // Browser observations and binary model input must never acquire a durable page.
   if(/data:(?:image|video|audio)\/|"(?:type|mimeType)"\s*:\s*"(?:image|image\/|audio\/|video\/)/i.test(value))return value;
   const args=JSON.parse(call.arguments) as Record<string,unknown>;
   const envelope=JSON.stringify({source:tool.name,args,value}),ref=hash(envelope),filename=prefix+ref+'.json';
   signal.throwIfAborted();
   try{
    if(Date.now()-this.lastCleanup>=24*60*60*1000){
     this.lastCleanup=Date.now();
     await this.prune(()=>false);
    }
    requireThat(Buffer.byteLength(envelope)<=maxEnvelope,'中间结果超过单文件限额','LIMIT');
    await this.locked(async()=>{
     signal.throwIfAborted();const root=await this.root(true);
     const files=await fs.readdir(root.path);
     if(files.includes(filename)){requireThat(hash(await readFile(root,filename,maxEnvelope))===ref,'中间结果完整性校验失败');return;}
     requireThat(files.length<1024,'中间结果文件数量达到上限','LIMIT');
     let total=0,local=0;
     for(const file of files.filter(name=>filePattern.test(name))){
      const stat=await fs.lstat(path.join(root.path,file));requireThat(stat.isFile()&&!stat.isSymbolicLink(),'中间结果目录无效');
      total+=stat.size;if(file.startsWith(workId+'.'))local+=stat.size;
     }
     const added=Buffer.byteLength(envelope);requireThat(local+added<=8*1024*1024&&total+added<=128*1024*1024,'中间结果空间已满','LIMIT');
     const temporary='.pending-'+randomUUID(),target=path.join(root.path,temporary);
     try{
      await exclusiveFile(root,temporary,envelope);signal.throwIfAborted();await unchanged(root);
      await fs.rename(target,path.join(root.path,filename));await syncDirectory(root);
     }finally{await fs.unlink(target).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    });
    return JSON.stringify({tool:pageTool.name,ref,source:tool.name,sha256:hash(value),bytes,characters:[...value].length});
   }catch(error){
    signal.throwIfAborted();
    return JSON.stringify({source:tool.name,error:{code:'RESULT_UNAVAILABLE',message:error instanceof AppError?error.message:'中间结果保存失败'},instruction:'The original tool has already returned. Do not repeat a write; report the missing result.'});
   }
  };
  const read=async(input:Record<string,unknown>,authorize:(name:string,args:Record<string,unknown>)=>Promise<void>,signal:AbortSignal)=>{
   const {ref,offset=0,limit=3000}=parse(pageArgs,input);signal.throwIfAborted();
   const root=await this.root(false),data=await readFile(root,prefix+ref+'.json',maxEnvelope);
   requireThat(hash(data)===ref,'中间结果完整性校验失败','CONFLICT');
   const stored=JSON.parse(data.toString('utf8')) as {source:string;args:Record<string,unknown>;value:string};
   await authorize(stored.source,stored.args);signal.throwIfAborted();
   const chars=[...stored.value];requireThat(offset<=chars.length,'中间结果位置超出范围');
   const end=Math.min(offset+limit,chars.length);
   return JSON.stringify({ref,source:stored.source,sha256:hash(stored.value),offset,nextOffset:end<chars.length?end:null,text:chars.slice(offset,end).join('')});
  };
  type AuthorizePage=Parameters<typeof read>[1];
  const receipt=async(args:Record<string,unknown>,authorize:AuthorizePage,signal:AbortSignal)=>{
   const {text,...metadata}=JSON.parse(await read(args,authorize,signal));
   return JSON.stringify({...metadata,managedPage:true});
  };
  const hydrate=async(history:NativeItem[],authorize:AuthorizePage,signal:AbortSignal):Promise<NativeItem[]>=>{
   const calls=new Map<string,string>();
   for(const item of history){
    if(item.type==='function_call'&&item.name===pageTool.name&&typeof item.call_id==='string'&&typeof item.arguments==='string')calls.set(item.call_id,item.arguments);
    if(item.role==='assistant'&&Array.isArray(item.tool_calls))for(const call of item.tool_calls){
     if(call?.function?.name===pageTool.name&&typeof call.id==='string'&&typeof call.function.arguments==='string')calls.set(call.id,call.function.arguments);
    }
   }
   const result:NativeItem[]=[];
   for(const item of history){
    const key=item.type==='function_call_output'?'output':item.role==='tool'?'content':null;
    const args=key&&calls.get(String(item.call_id??item.tool_call_id));
    if(!key||!args||typeof item[key]!=='string'){result.push(item);continue;}
    let content:string;
    try{content=await read(JSON.parse(args),authorize,signal);}
    catch{signal.throwIfAborted();content=JSON.stringify({error:'PAGE_UNAVAILABLE',message:'原权限、工作范围或文件已变化，本页无法取回。'});}
    result.push({...item,[key]:content});
   }
   return result;
  };
  return {tool:pageTool,capture,read,receipt,hydrate};
 }
}
