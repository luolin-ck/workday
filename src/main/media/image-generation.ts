import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {atomicWrite} from '../storage/store';
import {AppError,requireThat} from '../validation';
import type {AttachmentMaterial} from '../../shared/chat-context';
import type {MediaArtifact} from '../../shared/types';
import {isImageRequest} from '../../shared/image-request';
import {generateImageApi,ImageApiError} from './image-api';
const uuid=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/);
export const mediaSchema=z.object({id:uuid,jobId:uuid,name:z.enum(['source.png','animation.gif','comfy-2.png','comfy-3.png','comfy-4.png','comfy-5.png','comfy-6.png']),mime:z.enum(['image/png','image/gif']),bytes:z.number().int().positive().max(32*1024*1024),sha256:sha,width:z.number().int().positive().max(8192),height:z.number().int().positive().max(8192),frameCount:z.union([z.literal(1),z.literal(24)]),relativePath:z.string().regex(/^image-jobs\/[a-f0-9-]{36}\/(source\.png|comfy-[2-6]\.png|animation\.gif)$/)}).strict().refine(m=>m.relativePath===`image-jobs/${m.jobId}/${m.name}`&&(m.mime==='image/gif')===(m.name==='animation.gif')&&(m.name==='animation.gif'?m.frameCount===24:m.frameCount===1),'媒体类型或路径不匹配');
export interface ImageIntent {mode:'single'|'sheet';frameCount:1|24}
export function imageIntent(text:string):ImageIntent|null {
 if(!isImageRequest(text))return null;
 const frames=text.match(/(?:生成\s*)?(\d+)\s*帧|(?:generate\s*)?(\d+)\s*frames/i);if(frames){requireThat(Number(frames[1]??frames[2])===24||Number(frames[1]??frames[2])===1,'本轮支持单图或 24 帧 GIF，请指定 24 帧','LIMIT');if(Number(frames[1]??frames[2])===24){requireThat(/gif|动图/i.test(text),'24 帧请明确要求合成 GIF','INVALID');return {mode:'sheet',frameCount:24};}}
 return {mode:'single',frameCount:1};
}
const imageBindingSchema=z.object({sourceId:uuid,modelId:z.string().min(1).max(200),sourceVersion:z.number().int().positive()}).strict();
export type ImageModelBinding=z.infer<typeof imageBindingSchema>;
export interface ImageRouting {primary:ImageModelBinding;fallback:ImageModelBinding|null}
const routingSchema=z.object({adapter:z.literal('images-v1'),primary:imageBindingSchema,fallback:imageBindingSchema.nullable()}).strict();
const attemptSchema=z.object({number:z.number().int().min(1).max(2),role:z.enum(['primary','fallback']),model:imageBindingSchema,status:z.enum(['running','succeeded','failed','unknown']),startedAt:z.string(),endedAt:z.string().optional(),errorCode:z.string().max(80).optional()}).strict();
export const manifestSchema=z.object({version:z.literal(1),id:uuid,conversationId:uuid,userMessageId:uuid,prompt:z.string().max(30000),mode:z.enum(['single','sheet']),frameCount:z.union([z.literal(1),z.literal(24)]),stage:z.enum(['pending','generating','composing','complete','failed','cancelled','unknown']),generation:z.enum(['pending','running','complete','unknown']),createdAt:z.string(),updatedAt:z.string(),routing:routingSchema.optional(),attempts:z.array(attemptSchema).max(2).optional(),references:z.array(z.string().regex(/^references\/\d{3}\.(png|jpg)$/)).max(6),source:mediaSchema.optional(),media:z.array(mediaSchema).max(6),threadId:uuid.optional(),frames:z.array(z.object({index:z.number(),sha256:sha,x:z.number(),y:z.number(),width:z.number(),height:z.number()})).max(24).optional(),error:z.string().max(1000).optional()}).strict();
export type ImageManifest=z.infer<typeof manifestSchema>;
export type NativeImageResult={ok:boolean;code?:string;mime?:string;bytes?:number;sha256?:string;width?:number;height?:number;frameCount?:number;delayMs?:number;loop?:number;source?:any;frames?:any[];gif?:any};
const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
function abort(signal?:AbortSignal){requireThat(!signal?.aborted,'生图已停止；已发起的生成可能已计费','CANCELLED');}
async function realDirectory(directory:string){const stat=await fs.lstat(directory);requireThat(stat.isDirectory()&&!stat.isSymbolicLink()&&await fs.realpath(directory)===path.resolve(directory),'媒体目录无效','SECURITY');}
export async function readImageFile(root:string,relative:string,max=32*1024*1024){requireThat(relative.length<200&&!path.isAbsolute(relative)&&!relative.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'),'媒体路径无效','SECURITY');await realDirectory(root);const parts=relative.split('/');let current=root;for(const part of parts.slice(0,-1)){current=path.join(current,part);await realDirectory(current);}const file=path.join(root,relative),handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const before=await handle.stat();requireThat(before.isFile()&&before.size>0&&before.size<=max,'媒体文件超限或无效','LIMIT');const data=await handle.readFile();const after=await handle.stat();requireThat(data.length===before.size&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs,'媒体文件读取时发生变化','CONFLICT');return data;}finally{await handle.close();}}
export async function runImageNative(input:Record<string,unknown>,signal?:AbortSignal):Promise<NativeImageResult>{abort(signal);return new Promise((resolve,reject)=>{const child=spawn(path.resolve(__dirname,'../../../native/image-gif'),[],{stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}});let output='',failure:AppError|undefined,kill:ReturnType<typeof setTimeout>|undefined;const stop=(e:AppError)=>{failure??=e;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),500);};const cancel=()=>stop(new AppError('CANCELLED','媒体处理已停止'));signal?.addEventListener('abort',cancel,{once:true});const timer=setTimeout(()=>stop(new AppError('UNAVAILABLE','媒体处理超时')),60000);child.stdout.setEncoding('utf8');child.stdout.on('data',(s:string)=>{if(output.length+s.length>50000)stop(new AppError('LIMIT','媒体处理输出超限'));else output+=s;});child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>{failure??=new AppError('UNAVAILABLE','媒体处理程序不可用，请重新构建应用');});child.on('close',code=>{clearTimeout(timer);if(kill)clearTimeout(kill);signal?.removeEventListener('abort',cancel);if(failure){reject(failure);return;}try{const result=JSON.parse(output);requireThat(code===0&&result?.ok===true,'帧表或图片不符合要求（'+(['INVALID','LIMIT','BLANK','DUPLICATE','GEOMETRY'].includes(result?.code)?result.code:'INVALID')+'）；请查看源图后发送新的生图请求','IMAGE');resolve(result);}catch(error){reject(error instanceof AppError?error:new AppError('IMAGE','媒体处理返回无效结果'));}});child.stdin.end(JSON.stringify(input));if(signal?.aborted)cancel();});}
export interface ImageJobOptions {resolve?:(binding:ImageModelBinding)=>{baseUrl:string;secret:string};native?:(input:Record<string,unknown>,signal?:AbortSignal)=>Promise<NativeImageResult>;timeoutMs?:number}
export class ImageJobs {
 private running=new Set<string>();
 constructor(public directory:string,private options:ImageJobOptions={}){}
 private root(id:string){uuid.parse(id);return path.join(this.directory,'image-jobs',id);}
 private async save(job:ImageManifest){job.updatedAt=new Date().toISOString();manifestSchema.parse(job);await atomicWrite(path.join(this.root(job.id),'manifest.json'),JSON.stringify(job));}
 async load(id:string){const data=await readImageFile(this.directory,`image-jobs/${uuid.parse(id)}/manifest.json`,100000);return manifestSchema.parse(JSON.parse(data.toString('utf8')));}
 async create(owner:{conversationId:string;userMessageId:string},prompt:string,intent:ImageIntent,references:AttachmentMaterial[]=[],routing?:ImageRouting){const id=randomUUID(),root=this.root(id);await fs.mkdir(path.join(this.directory,'image-jobs'),{recursive:true,mode:0o700});await realDirectory(path.join(this.directory,'image-jobs'));await fs.mkdir(root,{mode:0o700});await fs.mkdir(path.join(root,'references'),{mode:0o700});const refs:string[]=[];for(const material of references.filter(a=>a.dataUrl)){requireThat(refs.length<6,'参考图片过多','LIMIT');const match=material.dataUrl!.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);requireThat(match,'参考图片格式无效');const bytes=Buffer.from(match[2],'base64');requireThat(bytes.length<=4*1024*1024&&bytes.toString('base64')===match[2],'参考图片超限或编码无效');requireThat(match[1]==='png'?bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0:bytes[0]===255&&bytes[1]===216&&bytes[2]===255,'参考图像数据无效','IMAGE');const name=`references/${String(refs.length+1).padStart(3,'0')}.${match[1]==='png'?'png':'jpg'}`;await atomicWrite(path.join(root,name),bytes);refs.push(name);}const time=new Date().toISOString();const job:ImageManifest={version:1,id,...owner,prompt,...intent,stage:'pending',generation:'pending',createdAt:time,updatedAt:time,references:refs,media:[],...(routing?{routing:{adapter:'images-v1',...structuredClone(routing)},attempts:[]}:{})};await this.save(job);return id;}
 async saveComfy(owner:{conversationId:string;userMessageId:string},images:Buffer[],signal:AbortSignal){
  requireThat(images.length>0&&images.length<=6,'ComfyUI 单次最多保存 6 张图片','LIMIT');
  const id=await this.create(owner,'',{mode:'single',frameCount:1});
  const job=await this.load(id);
  for(const [index,bytes] of images.entries()){
   abort(signal);
   requireThat(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),'工作流已执行，请使用 SaveImage 输出 PNG 以便在聊天中查看','IMAGE');
   const name=(['source.png','comfy-2.png','comfy-3.png','comfy-4.png','comfy-5.png','comfy-6.png'] as const)[index];
   await atomicWrite(path.join(this.root(id),name),bytes);
   job.media.push(await this.artifact(job,name,1,signal));
  }
  job.source=job.media[0];job.generation='complete';job.stage='complete';await this.save(job);
  return job;
 }
 async recover(){let names:string[];try{names=await fs.readdir(path.join(this.directory,'image-jobs'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}for(const id of names){if(!uuid.safeParse(id).success)continue;const job=await this.load(id);if(job.stage==='generating'||job.stage==='composing'){if(job.generation==='running'){job.generation='unknown';for(const attempt of job.attempts??[])if(attempt.status==='running'){attempt.status='unknown';attempt.endedAt=new Date().toISOString();attempt.errorCode='IMAGE_UNKNOWN';}}job.stage=job.generation==='unknown'?'unknown':'failed';job.error='应用退出造成中断；不会自动重新生图';await this.save(job);}}}
 async canRetry(id:string){const job=await this.load(id);requireThat(job.generation!=='running'&&job.generation!=='unknown','上次生图结果不确定，可能已经计费；请检查服务端生成记录后发送新请求','IMAGE_UNKNOWN');if(job.generation!=='complete')requireThat(job.routing&&!(job.attempts?.length),'此生图任务已结束或属于旧版，请发送新的生图请求','IMAGE_EXHAUSTED');return job;}
 private async native(input:Record<string,unknown>,signal?:AbortSignal){return (this.options.native??runImageNative)(input,signal);}
 private async artifact(job:ImageManifest,name:MediaArtifact['name'],frameCount:1|24,signal?:AbortSignal):Promise<MediaArtifact>{const data=await readImageFile(this.root(job.id),name);const result=await this.native({operation:'inspect',sourcePath:path.join(this.root(job.id),name),outputDir:this.root(job.id)},signal);requireThat(result.width&&result.height&&result.frameCount===frameCount&&result.sha256===digest(data)&&result.bytes===data.length,'生成图片校验失败','IMAGE');return mediaSchema.parse({id:randomUUID(),jobId:job.id,name,mime:name.endsWith('.gif')?'image/gif':'image/png',bytes:data.length,sha256:digest(data),width:result.width,height:result.height,frameCount,relativePath:`image-jobs/${job.id}/${name}`});}
 async run(id:string,signal:AbortSignal,progress:(text:string)=>Promise<void>=async()=>{}){
  requireThat(!this.running.has(id),'此生图任务正在执行','CONFLICT');this.running.add(id);
  try{return await this.runJob(id,signal,progress);}finally{this.running.delete(id);}
 }
 private async runJob(id:string,signal:AbortSignal,progress:(text:string)=>Promise<void>){const job=await this.canRetry(id),root=this.root(id);try{
   abort(signal);if(job.generation==='pending'){requireThat(job.routing&&this.options.resolve,'请配置默认生图模型后发送新请求','CONFIGURATION');job.stage='generating';delete job.error;await this.save(job);await this.generate(job,signal,progress);}else{requireThat(job.source,'生图来源记录缺失');await this.read(job.source);}
   abort(signal);if(job.mode==='sheet'){job.stage='composing';await this.save(job);await progress('AI 帧表已保存；正在裁切 24 帧并合成 GIF…');await this.cleanDerived(root);const result=await this.native({operation:'compose',sourcePath:path.join(root,'source.png'),outputDir:root,columns:6,rows:4,frameCount:24,delayMs:100,loop:0},signal);requireThat(result.frames?.length===24&&result.gif?.frameCount===24,'GIF 帧数校验失败','IMAGE');const hashes=new Set<string>();job.frames=[];for(let i=0;i<24;i++){const f=result.frames[i];requireThat(f.index===i+1&&f.path===path.join(root,`frames/frame-${String(i+1).padStart(3,'0')}.png`),'帧顺序无效','IMAGE');const data=await readImageFile(root,`frames/frame-${String(i+1).padStart(3,'0')}.png`);requireThat(f.sha256===digest(data)&&!hashes.has(f.sha256),'帧重复或校验失败','IMAGE');hashes.add(f.sha256);job.frames.push({index:f.index,sha256:f.sha256,x:f.x,y:f.y,width:f.width,height:f.height});}job.media=[job.source!,await this.artifact(job,'animation.gif',24,signal)];}
   abort(signal);job.stage='complete';await this.save(job);return job;
  }catch(error){if(job.generation==='running'){job.generation='unknown';for(const attempt of job.attempts??[])if(attempt.status==='running'){attempt.status='unknown';attempt.endedAt=new Date().toISOString();attempt.errorCode='IMAGE_UNKNOWN';}}job.stage=signal.aborted?'cancelled':job.generation==='unknown'?'unknown':'failed';job.error=error instanceof AppError?error.message:'图片保存或处理失败，请检查磁盘空间；不会重新生图';await this.save(job);throw error instanceof AppError?error:new AppError('IMAGE',job.error);}}
 private async cleanDerived(root:string){await realDirectory(root);for(const name of ['animation.gif','frames']){let stat;try{stat=await fs.lstat(path.join(root,name));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}requireThat(!stat.isSymbolicLink(),'派生媒体不能是符号链接','SECURITY');if(name==='frames'){await realDirectory(path.join(root,name));for(const entry of await fs.readdir(path.join(root,name))){requireThat(/^frame-(00[1-9]|01[0-9]|02[0-4])\.png$/.test(entry),'派生帧目录含未知文件','SECURITY');await readImageFile(root,'frames/'+entry);}await fs.rm(path.join(root,name),{recursive:true});}else{requireThat(stat.isFile(),'派生媒体文件无效','SECURITY');await fs.unlink(path.join(root,name));}}}
 async read(artifact:MediaArtifact){const media=mediaSchema.parse(artifact);requireThat(media.relativePath===`image-jobs/${media.jobId}/${media.name}`&&(media.mime==='image/gif')===(media.name==='animation.gif'),'媒体路径不匹配','SECURITY');const data=await readImageFile(this.directory,media.relativePath);requireThat(data.length===media.bytes&&digest(data)===media.sha256,'媒体文件校验失败','IMAGE');return data;}
 private async generate(job:ImageManifest,signal:AbortSignal,progress:(text:string)=>Promise<void>){
  const root=this.root(job.id),routing=job.routing!;
  const references=[];for(const name of job.references)references.push({name,bytes:await readImageFile(root,name,4*1024*1024)});
  const prompt=(job.mode==='sheet'?'Generate one 1536 by 1024 pixel animation sprite sheet: exactly 6 columns and 4 rows, 24 equal 256 by 256 pixel cells, row-major chronological order, no margins, no gutters, no grid lines, no labels, no text, each cell fills its entire rectangle. Maintain identical character, clothes, camera, scale, background and lighting across all 24 cells. Show 24 DISTINCT evenly spaced phases of one smooth seamless looping motion; the last cell leads naturally back into the first. Preserve the attached reference character and visual style. Critical layout: each of the FOUR rows must contain SIX complete character images, not five. Count six complete subject compositions across every row, twenty-four in total. Use these exact integer column bounds: column 1 x=0..255, column 2 x=256..511, column 3 x=512..767, column 4 x=768..1023, column 5 x=1024..1279, column 6 x=1280..1535. The six character centers are x=128,384,640,896,1152,1408. Row 1 y=0..255 contains frames 1..6; row 2 y=256..511 contains frames 7..12; row 3 y=512..767 contains frames 13..18; row 4 y=768..1023 contains frames 19..24. These are invisible layout guides: never draw the coordinates, frame numbers, borders or labels. Fit the requested subject and framing plus background into EACH 256 by 256 square; no subject may cross into an adjacent cell. Keep all 24 square compositions aligned so exact 256-pixel crops contain a complete composition. Only the generated sheet counts as output.\n':'Generate one image, preserving any attached visual reference.\n')+'User image request:\n'+job.prompt;
  for(const [index,binding]of [routing.primary,routing.fallback].entries()){
   if(!binding)break;abort(signal);if(index)this.options.resolve!(routing.primary);
   // Validate current authorization before reserving and again immediately before dispatch.
   this.options.resolve!(binding);
   const attempt:z.infer<typeof attemptSchema>={number:index+1,role:index?'fallback':'primary',model:binding,status:'running',startedAt:new Date().toISOString()};
   job.attempts??=[];requireThat(job.attempts.length===index&&index<2,'生图尝试预算已耗尽','IMAGE_EXHAUSTED');job.attempts.push(attempt);job.generation='running';await this.save(job);
   await progress((index?'主模型失败，正在使用备选：':'正在生图：')+binding.modelId+(job.mode==='sheet'?'（24 帧动作表）':''));
   try{
    abort(signal);if(index)this.options.resolve!(routing.primary);const config=this.options.resolve!(binding);
    const bytes=await generateImageApi(config,binding.modelId,prompt,job.mode,references,signal,this.options.timeoutMs);
    abort(signal);await atomicWrite(path.join(root,'source.png'),bytes);
    try{job.source=await this.artifact(job,'source.png',1,signal);}catch(error){if(error instanceof AppError&&error.code==='IMAGE')throw new ImageApiError('IMAGE_OUTPUT','生成图片未通过图像校验',true);throw error;}
    job.media=[job.source];job.generation='complete';attempt.status='succeeded';attempt.endedAt=new Date().toISOString();await this.save(job);return;
   }catch(error){
    const unknown=signal.aborted||error instanceof ImageApiError&&error.unknown||!(error instanceof AppError);
    attempt.status=unknown?'unknown':'failed';attempt.endedAt=new Date().toISOString();attempt.errorCode=error instanceof AppError?error.code:'STORAGE';job.generation=unknown?'unknown':'pending';await this.save(job);
    if(!signal.aborted&&index===0&&routing.fallback&&error instanceof ImageApiError&&error.retryable&&!error.unknown){this.options.resolve!(routing.fallback);continue;}
    throw error;
   }
  }
  throw new AppError('IMAGE_EXHAUSTED','生图尝试已结束，请发送新请求');
 }
}
