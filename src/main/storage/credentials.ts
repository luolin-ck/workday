import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {atomicWrite,type Store} from './store';
import {AppError,requireThat} from '../validation';
// Kept only for explicit import of old records. Normal storage never calls it.
export interface CryptoStorage {isEncryptionAvailable():boolean;encryptString(text:string):Buffer;decryptString(bytes:Buffer):string}
type LocalState={version:1;values:Record<string,string>;handled:string[]};
type Journal={version:2;mode:'database'|'file'|'external';tx:string;priorReceipt:string|null;previous:LocalState;nextHash:string};
const receiptId='local-credential-commit';
const stateHash=(state:LocalState)=>createHash('sha256').update(JSON.stringify(state)).digest('hex');
const offlineNotice='本地待办、聊天记录和业务备份可用。凭证已停用。请退出 WorkDay，从同一份本机备份恢复匹配的数据库与凭证文件，或按 README 的「离线恢复凭证」重新配置。';
const empty=():LocalState=>({version:1,values:{},handled:[]});
const validId=(id:string)=>id.length>0&&id.length<=256&&!['__proto__','constructor','prototype'].includes(id);
const validBase64=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=65536&&Buffer.from(value,'base64').toString('base64')===value;
const error=(message='本机凭证文件不可用，请检查文件权限或恢复本机备份；原文件已保留')=>new AppError('CREDENTIAL',message);
export class Credentials {
 private legacy:Record<string,string>={};
 private state=empty();
 private key!:Buffer;
 private ready=false;
 private recoveryNeeded=false;
 private store?:Store;
 private commitContext=new AsyncLocalStorage<{tx:string;recorded:boolean}>();
 private busyIds=new Set<string>();
 private queue:Promise<unknown>=Promise.resolve();
 private migration?:Promise<{imported:number;pending:number}>;
 private directory:string;
 private localFile:string;
 private keyFile:string;
 private recoveryFile:string;
 constructor(private file:string,private crypto:CryptoStorage){
  this.directory=path.join(path.dirname(file),'credentials-private');this.localFile=path.join(this.directory,'credentials-v1.json');this.keyFile=path.join(this.directory,'master-key');this.recoveryFile=path.join(this.directory,'rollback.json');
 }
 private owner(stat:{uid:number;mode:number;nlink:number},mode:number){return (process.getuid===undefined||stat.uid===process.getuid())&&(stat.mode&0o777)===mode&&stat.nlink===1;}
 private async privateDirectory(){const s=await fs.lstat(this.directory);requireThat(s.isDirectory()&&!s.isSymbolicLink()&&(s.mode&0o777)===0o700&&(process.getuid===undefined||s.uid===process.getuid()),'本机凭证目录权限应为当前账号独占（0700）；请恢复正确权限','CREDENTIAL');}
 private async readPrivate(file:string):Promise<Buffer|undefined>{
  let handle;try{handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);const s=await handle.stat();requireThat(s.isFile()&&this.owner(s,0o600)&&s.size<=16*1024*1024,'本机凭证文件权限或结构异常；原文件已保留','CREDENTIAL');return await handle.readFile();}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error();}finally{await handle?.close();}
 }
 private parseValues(value:unknown):Record<string,string>{requireThat(!!value&&typeof value==='object'&&!Array.isArray(value),'凭证格式损坏；原文件已保留','CREDENTIAL');for(const [id,encoded]of Object.entries(value))requireThat(validId(id)&&validBase64(encoded),'凭证格式损坏；原文件已保留','CREDENTIAL');return value as Record<string,string>;}
 private parseState(value:unknown):LocalState{
  const v=value as LocalState;requireThat(!!v&&v.version===1&&Object.keys(v).sort().join(',')==='handled,values,version'&&Array.isArray(v.handled)&&v.handled.every(id=>typeof id==='string'&&validId(id))&&new Set(v.handled).size===v.handled.length,'本机凭证格式损坏；原文件已保留','CREDENTIAL');this.parseValues(v.values);requireThat(Object.keys(v.values).every(id=>v.handled.includes(id)),'本机凭证状态损坏；原文件已保留','CREDENTIAL');return v;
 }
 attachStore(store:Store){this.store=store;}
 recordBusinessCommit(store:Store){
  const active=this.commitContext.getStore();
  if(store!==this.store||!active||active.recorded)return;
  store.put('settings',{id:receiptId,tx:active.tx});active.recorded=true;
 }
 private async recoverJournal(bytes:Buffer){
  const data=JSON.parse(bytes.toString('utf8'));
  const journal:Journal|undefined=data.version===2?data:undefined;
  const previous=this.parseState(journal?journal.previous:data);
  for(const [id,value]of Object.entries(previous.values))this.decrypt(id,value);
  const current=stateHash(this.state),before=stateHash(previous);
  if(journal){
   requireThat(['database','file','external'].includes(journal.mode)&&typeof journal.tx==='string'&&/^[a-f0-9-]{36}$/.test(journal.tx)&&
    (journal.priorReceipt===null||typeof journal.priorReceipt==='string')&&/^[a-f0-9]{64}$/.test(journal.nextHash)&&
    (current===before||current===journal.nextHash),'凭证事务记录与本机文件不一致','CREDENTIAL');
   if(journal.mode==='database'){
    requireThat(this.store,'凭证事务缺少对应业务库','CREDENTIAL');
    const receipt=this.store.get<{tx:string}>('settings',receiptId)?.tx??null;
    if(receipt===journal.tx)requireThat(current===journal.nextHash,'凭证与业务提交不一致','CREDENTIAL');
    else {
     requireThat(receipt===journal.priorReceipt,'凭证事务与业务库不匹配','CREDENTIAL');
     if(current!==before){await this.writePrivate(this.localFile,previous);this.state=previous;}
    }
   }else if(journal.mode==='external'&&current!==before)throw error('凭证事务的提交状态不明，原件已保留');
  }else if(current!==before)throw error('旧版凭证事务的提交状态不明，原件已保留');
  await fs.unlink(this.recoveryFile);
 }
 async init(options:{store?:Store;allowOffline?:boolean}={}){
  if(options.store)this.attachStore(options.store);
  try{await this.load();}
  catch(e){if(!options.allowOffline)throw e;this.recoveryNeeded=true;this.ready=false;}
 }
 private async load(){
  try{
   const legacy=await this.readPrivate(this.file);if(legacy)this.legacy=this.parseValues(JSON.parse(legacy.toString('utf8')));
   await fs.mkdir(this.directory,{mode:0o700});
  }catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e instanceof AppError?e:error();}
  try{
   await this.privateDirectory();const recovery=await this.readPrivate(this.recoveryFile);
   const local=await this.readPrivate(this.localFile);let key=await this.readPrivate(this.keyFile);
   if(!key){requireThat(!local&&!recovery,'本机凭证密钥缺失，请恢复本机备份；不会重建或覆盖原凭证','CREDENTIAL');const handle=await fs.open(this.keyFile,'wx',0o600);try{key=randomBytes(32);await handle.writeFile(key);await handle.sync();}finally{await handle.close();}}
   requireThat(key.length===32,'本机凭证密钥损坏；原文件已保留','CREDENTIAL');this.key=key;
   if(local)this.state=this.parseState(JSON.parse(local.toString('utf8')));
   for(const [id,value]of Object.entries(this.state.values))this.decrypt(id,value);
   if(recovery)await this.recoverJournal(recovery);
   this.ready=true;
  }catch(e){throw e instanceof AppError?e:error();}
 }
 private usable(){requireThat(this.ready&&!this.recoveryNeeded,'凭证存储需要恢复，请检查私有回滚记录或恢复本机备份','CREDENTIAL');}
 private enqueue<T>(fn:()=>Promise<T>):Promise<T>{const run=this.queue.then(fn);this.queue=run.catch(()=>undefined);return run;}
 status(id:string):'local'|'legacy'|'missing'{if(this.recoveryNeeded)return 'missing';if(Object.hasOwn(this.state.values,id))return 'local';return !this.state.handled.includes(id)&&Object.hasOwn(this.legacy,id)?'legacy':'missing';}
 configured(id:string){return this.status(id)!=='missing';}
 migrationStatus(){return {pending:Object.keys(this.legacy).filter(id=>this.status(id)==='legacy').length,...(this.recoveryNeeded?{recovery:offlineNotice}:{})};}
 get(id:string){this.usable();requireThat(!this.busyIds.has(id),'凭证正在保存，请稍后重试','CREDENTIAL');const status=this.status(id);if(status==='missing')return '';requireThat(status!=='legacy','旧凭证尚未导入，请在设置的模型源中点击「导入已有密钥」，或重新填写此凭证','CREDENTIAL');return this.decrypt(id,this.state.values[id]);}
 private encrypt(id:string,secret:string){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);cipher.setAAD(Buffer.from(id));const bytes=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');}
 private decrypt(id:string,value:string){try{const bytes=Buffer.from(value,'base64');if(bytes.length<29)throw Error();const cipher=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));cipher.setAAD(Buffer.from(id));cipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8');}catch{throw error('本机凭证认证失败，请恢复本机备份；原文件已保留');}}
 private async writePrivate(file:string,state:LocalState|Journal){
  try{await this.privateDirectory();for(const candidate of [file,file+'.tmp']){const s=await fs.lstat(candidate).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});if(s&&(!s.isFile()||!this.owner(s,0o600)))throw error();}await atomicWrite(file,JSON.stringify(state));}
  catch{throw error('本机凭证保存失败，请检查磁盘空间和私有文件权限');}
 }
 async set(id:string,secret:string){await this.replace(id,secret,async()=>undefined,'file');}
 async remove(id:string){await this.set(id,'');}
 removeWithRollback<T>(id:string,commit:()=>Promise<T>){return this.replaceWithRollback(id,'',commit);}
 // Serialize the credential and business commit. Snapshots remain encrypted,
 // including legacy suppression IDs; no rollback ever reads an old plaintext.
 replaceWithRollback<T>(id:string,secret:string|undefined,commit:()=>Promise<T>):Promise<T>{return this.replace(id,secret,commit,this.store?'database':'external');}
 private replace<T>(id:string,secret:string|undefined,commit:()=>Promise<T>,mode:Journal['mode']):Promise<T>{return this.enqueue(async()=>{
  this.usable();requireThat(validId(id)&& (secret===undefined||secret.length<=4096),'凭证参数无效');if(secret===undefined)return commit();
  const previous=this.state,next:LocalState={version:1,values:{...previous.values},handled:[...new Set([...previous.handled,id])]};
  if(secret)next.values[id]=this.encrypt(id,secret);else delete next.values[id];
  const tx=randomUUID(),priorReceipt=this.store?.get<{tx:string}>('settings',receiptId)?.tx??null;
  await this.writePrivate(this.recoveryFile,{version:2,mode,tx,priorReceipt,previous,nextHash:stateHash(next)});
  try{await this.writePrivate(this.localFile,next);}catch(e){try{await fs.rm(this.recoveryFile);}catch{this.recoveryNeeded=true;}throw e;}
  this.state=next;this.busyIds.add(id);let result:T;
  try{result=mode==='database'?await this.commitContext.run({tx,recorded:false},commit):await commit();}catch(e){
   if(mode==='database'&&this.store?.get<{tx:string}>('settings',receiptId)?.tx===tx){this.recoveryNeeded=true;throw error('业务已提交。请重新打开 WorkDay 以核对凭证事务');}
   try{await this.writePrivate(this.localFile,previous);this.state=previous;await fs.rm(this.recoveryFile);}
   catch{this.recoveryNeeded=true;throw error('业务保存未完成，凭证回滚失败；已保留私有恢复记录，请恢复本机备份');}
   throw e;
  }finally{this.busyIds.delete(id);}
  try{await fs.rm(this.recoveryFile);}catch{this.recoveryNeeded=true;throw error('数据已保存，但凭证事务清理失败；已保留私有恢复记录');}
  return result;
 });}
 importLegacy():Promise<{imported:number;pending:number}>{
  if(this.migration)return this.migration;
  const run=this.enqueue(async()=>{
   this.usable();const ids=Object.keys(this.legacy).filter(id=>this.status(id)==='legacy');if(!ids.length)return {imported:0,pending:0};
   const next:LocalState={version:1,values:{...this.state.values},handled:[...new Set([...this.state.handled,...ids])]};
   try{
    requireThat(this.crypto.isEncryptionAvailable(),'系统未允许导入旧凭证','CREDENTIAL');
    for(const id of ids){const secret=this.crypto.decryptString(Buffer.from(this.legacy[id],'base64'));requireThat(secret.length>0&&secret.length<=4096,'旧凭证内容无效','CREDENTIAL');next.values[id]=this.encrypt(id,secret);}
   }catch{throw error('未导入已有密钥：系统授权已取消或读取失败。原密钥保留，不会自动重试；可重新点击导入或填写凭证');}
   await this.writePrivate(this.localFile,next);this.state=next;return {imported:ids.length,pending:this.migrationStatus().pending};
  });
  this.migration=run.finally(()=>{this.migration=undefined;});return this.migration;
 }
}
