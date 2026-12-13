import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {ComposerText,DraftResult} from '../../shared/composer-drafts';
import {atomicWrite} from './store';

const id=z.string().uuid();
const scope=z.string().max(50).refine(key=>id.safeParse(key).success||
 /^(?:home|new):(?:none|[\da-f-]{36})$/i.test(key)&&(key.endsWith(':none')||id.safeParse(key.split(':')[1]).success));
const entry=z.object({scope,owner:id,text:z.string().max(30000)}).strict();
const command=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('list')}).strict(),entry.extend({kind:z.literal('write')})
]);
const limit=100;
const snapshot=z.object({version:z.literal(2),entries:z.array(entry).max(limit)}).strict();
const hidden=()=>({ok:false});
const owned=(stat:{uid:number;mode:number},mode:number)=>
 (process.getuid===undefined||stat.uid===process.getuid())&&(stat.mode&0o777)===mode;
const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';

const context=Buffer.from('WorkDay:composer-drafts:v2');
const maxFileSize=20*1024*1024;
// Binary layout: random nonce, GCM authentication tag, then ciphertext.
const nonceSize=12,tagSize=16,headerSize=nonceSize+tagSize;

async function readPrivate(file:string,maxSize:number){
 let handle:fs.FileHandle;
 try{handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(absent(error))return;throw error;}
 try{
  const stat=await handle.stat();
  if(!stat.isFile()||stat.nlink!==1||!owned(stat,0o600)||stat.size>maxSize)throw Error('Invalid private draft file');
  return await handle.readFile();
 }finally{await handle.close();}
}

// Kept outside database, backup and credential files. The main process receives
// edits immediately so a renderer disappearing cannot strand a debounce timer.
export class ComposerVault {
 private readonly directory:string;
 private readonly file:string;
 private readonly keyFile:string;
 private key?:Buffer;
 private readonly entries=new Map<string,ComposerText>();
 private readonly ready:Promise<boolean>;
 private batch?:{timer:NodeJS.Timeout;done:Promise<boolean>;complete:(value:Promise<boolean>)=>void};
 private writing=Promise.resolve(true);
 constructor(directory:string){
  this.directory=path.join(directory,'composer-private');
  // Leave the old system-encrypted drafts.bin untouched, even on first launch.
  this.file=path.join(this.directory,'drafts-v2.bin');
  this.keyFile=path.join(this.directory,'drafts-v2.key');
  this.ready=this.load().catch(()=>false);
 }
 private async draftKey(allowCreate:boolean){
  let key=await readPrivate(this.keyFile,32);
  if(!key&&allowCreate&&!this.key){
   // Exclusive creation prevents silently replacing a key after an I/O failure.
   const handle=await fs.open(this.keyFile,'wx',0o600);
   try{key=randomBytes(32);await handle.writeFile(key);await handle.sync();}
   finally{await handle.close();}
  }
  if(key?.length!==32||(this.key&&!this.key.equals(key)))throw Error('Unavailable local draft key');
  this.key=key;
  return key;
 }
 private async checkDirectory(){
  const stat=await fs.lstat(this.directory);
  return stat.isDirectory()&&!stat.isSymbolicLink()&&owned(stat,0o700);
 }
 private async load(){
  try{if(!await this.checkDirectory())return false;}
  catch(error){return absent(error);}
  const bytes=await readPrivate(this.file,maxFileSize);
  if(!bytes)return true;
  if(bytes.length<=headerSize)return false;
  const cipher=createDecipheriv('aes-256-gcm',await this.draftKey(false),bytes.subarray(0,nonceSize));
  cipher.setAAD(context);
  cipher.setAuthTag(bytes.subarray(nonceSize,headerSize));
  const result=Buffer.concat([cipher.update(bytes.subarray(headerSize)),cipher.final()]);
  const saved=snapshot.parse(JSON.parse(result.toString('utf8')));
  for(const draft of saved.entries){
   if(this.entries.has(draft.owner))return false;
   this.entries.set(draft.owner,draft);
  }
  return true;
 }
 private async save(entries:ComposerText[]){
  if(!entries.length){
   try{if(!await this.checkDirectory())return false;await fs.unlink(this.file);}
   catch(error){return absent(error);}
   return true;
  }
  await fs.mkdir(this.directory,{recursive:true,mode:0o700});
  if(!await this.checkDirectory())return false;
  const temporary=await fs.lstat(this.file+'.tmp').catch(error=>{if(!absent(error))throw error;});
  if(temporary&&(!temporary.isFile()||temporary.nlink!==1||!owned(temporary,0o600)))return false;
  const nonce=randomBytes(nonceSize);
  const cipher=createCipheriv('aes-256-gcm',await this.draftKey(true),nonce);
  cipher.setAAD(context);
  const bytes=cipher.update(JSON.stringify({version:2,entries}),'utf8');
  const final=cipher.final();
  await atomicWrite(this.file,Buffer.concat([nonce,cipher.getAuthTag(),bytes,final]));
  return true;
 }
 async invoke(input:unknown):Promise<DraftResult>{
  const parsed=command.safeParse(input);
  if(!parsed.success||!await this.ready)return hidden();
  if(parsed.data.kind==='list')return {ok:true,entries:[...this.entries.values()]};
  const {owner,scope,text}=parsed.data;
  const old=this.entries.get(owner);
  if(old&&old.scope!==scope)return hidden();
  if(!text)this.entries.delete(owner);
  else if(!old&&this.entries.size>=limit)return hidden();
  else this.entries.set(owner,{scope,owner,text});
  if(!this.batch){
   let complete!:(value:Promise<boolean>)=>void;
   const done=new Promise<boolean>(resolve=>{complete=resolve;});
   this.batch={timer:setTimeout(()=>void this.flush(),400),done,complete};
  }
  const {done}=this.batch;
  if(!text)void this.flush();
  return {ok:await done};
 }
 async shutdown(){
  // Bound shutdown even when the filesystem stops responding.
  let timeout:NodeJS.Timeout|undefined;
  try{
   return await Promise.race([this.flush(),new Promise<boolean>(resolve=>{timeout=setTimeout(()=>resolve(false),3000);})]);
  }finally{clearTimeout(timeout);}
 }
 async flush(){
  await this.ready;
  if(this.batch){
   const {timer,complete}=this.batch;
   clearTimeout(timer);this.batch=undefined;
   const entries=[...this.entries.values()];
   this.writing=this.writing.then(()=>this.save(entries)).catch(()=>false);
   complete(this.writing);
  }
  return this.writing;
 }
}
