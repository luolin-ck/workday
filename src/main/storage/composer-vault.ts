import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {ComposerText,DraftResult} from '../../shared/composer-drafts';
import {atomicWrite} from './store';

type Cipher=Pick<Electron.SafeStorage,'isAsyncEncryptionAvailable'|'encryptStringAsync'|'decryptStringAsync'>&
 Partial<Pick<Electron.SafeStorage,'getSelectedStorageBackend'>>;
const id=z.string().uuid();
const scope=z.string().max(50).refine(key=>id.safeParse(key).success||
 /^(?:home|new):(?:none|[\da-f-]{36})$/i.test(key)&&(key.endsWith(':none')||id.safeParse(key.split(':')[1]).success));
const entry=z.object({scope,owner:id,text:z.string().max(30000)}).strict();
const command=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('list')}).strict(),entry.extend({kind:z.literal('write')})
]);
const limit=100;
const snapshot=z.object({version:z.literal(1),entries:z.array(entry).max(limit)}).strict();
const hidden=()=>({ok:false});
const owned=(stat:{uid:number;mode:number},mode:number)=>
 (process.getuid===undefined||stat.uid===process.getuid())&&(stat.mode&0o777)===mode;
const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';

// Kept outside database, backup and credential files. The main process receives
// edits immediately so a renderer disappearing cannot strand a debounce timer.
export class ComposerVault {
 private readonly directory:string;
 private readonly file:string;
 private readonly entries=new Map<string,ComposerText>();
 private readonly ready:Promise<boolean>;
 private batch?:{timer:NodeJS.Timeout;done:Promise<boolean>;complete:(value:Promise<boolean>)=>void};
 private writing=Promise.resolve(true);
 constructor(directory:string,private cipher:Cipher){
  this.directory=path.join(directory,'composer-private');
  this.file=path.join(this.directory,'drafts.bin');
  this.ready=this.load().catch(()=>false);
 }
 private encryption?:Promise<boolean>;
 private available(){
  // No system prompt on an empty launch or repeated attempts after denial.
  return this.encryption??=this.cipher.isAsyncEncryptionAvailable().then(available=>
   available&&(process.platform!=='linux'||this.cipher.getSelectedStorageBackend?.()!=='basic_text')
  ).catch(()=>false);
 }
 private async checkDirectory(){
  const stat=await fs.lstat(this.directory);
  return stat.isDirectory()&&!stat.isSymbolicLink()&&owned(stat,0o700);
 }
 private async load(){
  let handle:fs.FileHandle;
  try{
   if(!await this.checkDirectory())return false;
   handle=await fs.open(this.file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  }catch(error){return absent(error);}
  try{
   const stat=await handle.stat();
   if(!stat.isFile()||stat.nlink!==1||!owned(stat,0o600)||stat.size>20*1024*1024||!await this.available())return false;
   const {result}=await this.cipher.decryptStringAsync(await handle.readFile());
   const saved=snapshot.parse(JSON.parse(result));
   for(const draft of saved.entries){
    if(this.entries.has(draft.owner))return false;
    this.entries.set(draft.owner,draft);
   }
  }finally{await handle.close();}
  return true;
 }
 private async save(entries:ComposerText[]){
  if(!entries.length){
   try{if(!await this.checkDirectory())return false;await fs.unlink(this.file);}
   catch(error){return absent(error);}
   return true;
  }
  if(!await this.available())return false;
  const encrypted=await this.cipher.encryptStringAsync(JSON.stringify({version:1,entries})).catch(()=>{
   this.encryption=Promise.resolve(false);
  });
  if(!encrypted?.length)return false;
  await fs.mkdir(this.directory,{recursive:true,mode:0o700});
  if(!await this.checkDirectory())return false;
  const temporary=await fs.lstat(this.file+'.tmp').catch(error=>{if(!absent(error))throw error;});
  if(temporary&&(!temporary.isFile()||temporary.nlink!==1||!owned(temporary,0o600)))return false;
  await atomicWrite(this.file,encrypted);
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
  // A locked keychain may leave an OS request pending. Never block quit indefinitely.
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
