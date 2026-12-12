import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AppError} from '../validation';

async function syncDirectory(directory:string) {
 const handle=await fs.open(directory,'r');
 try {await handle.sync();} finally {await handle.close();}
}

async function verifyArchive(file:string,size:number,hash:string) {
 const reader=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try {
  const meta=await reader.stat();
  if(!meta.isFile()||meta.size!==size||(meta.mode&0o777)!==0o600)throw new Error('Invalid archive');
  const check=createHash('sha256');
  for await(const chunk of reader.createReadStream({autoClose:false}))check.update(chunk);
  if(check.digest('hex')!==hash)throw new Error('Archive verification failed');
 } finally {await reader.close();}
}

async function archive(directory:string,label:string,extension:string,bytes:Uint8Array) {
 const folder=path.join(directory,'migration-backups');
 const hash=createHash('sha256').update(bytes).digest('hex');
 const file=path.join(folder,label+'-'+hash+extension);
 const stage=path.join(folder,'.'+randomUUID()+'.tmp');
 try {
  await fs.mkdir(folder,{recursive:true,mode:0o700});
  if(!(await fs.lstat(folder)).isDirectory())throw new Error('Invalid archive directory');
  try {await verifyArchive(file,bytes.length,hash);}
  catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   const writer=await fs.open(stage,'wx',0o600);
   try {
    try {await writer.writeFile(bytes);await writer.sync();} finally {await writer.close();}
    try {await fs.link(stage,file);}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
   } finally {await fs.unlink(stage);}
   await verifyArchive(file,bytes.length,hash);
  }
  await syncDirectory(folder);
  await syncDirectory(directory);
  return file;
 } catch {
  throw new AppError('STORAGE','无法保存或校验升级前的资料副本，请检查磁盘空间和目录权限后重试：'+folder);
 }
}

export function preserveV1Database(file:string,originalBytes:Uint8Array) {
 return archive(path.dirname(file),'workday-v1','.sqlite',originalBytes);
}

/** Caller holds BEGIN IMMEDIATE. A separate reader can copy the last committed WAL snapshot. */
export async function preserveNativeV1(file:string,wal:boolean,sqlite:typeof import('node:sqlite')) {
 const walStat=wal?await fs.stat(file+'-wal').catch((error:NodeJS.ErrnoException)=>{
  if(error.code!=='ENOENT')throw error;
  return undefined;
 }):undefined;
 if(!walStat||walStat.size<=32)return preserveV1Database(file,await fs.readFile(file));
 const dir=await fs.mkdtemp(path.join(path.dirname(file),'.v1-snapshot-'));
 const snapshot=path.join(dir,'snapshot.sqlite');
 try{
  const source=new sqlite.DatabaseSync(file,{readOnly:true});
  try{await sqlite.backup(source,snapshot);}finally{source.close();}
  const result=new sqlite.DatabaseSync(snapshot);
  try{
   result.exec('PRAGMA journal_mode=DELETE');
   if(result.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||result.prepare('SELECT version FROM schema_version').get()?.version!==1)
    throw new Error('升级前的 WAL 副本未通过 SQLite 完整性检查');
  }finally{result.close();}
  return await preserveV1Database(file,await fs.readFile(snapshot));
 }finally{await fs.rm(dir,{recursive:true,force:true});}
}

export async function preserveLegacyKnowledge(directory:string,version:number,rows:Record<string,unknown[]>) {
 const tables=['knowledge','handbookCases','handbookClaims','handbookSources','handbookPredictions'];
 if(version>=6||!tables.some(table=>rows[table]?.length))return;
 const content=Object.fromEntries(tables.map(table=>[table,rows[table]??[]]));
 return archive(directory,'legacy-knowledge-v'+version,'.json',Buffer.from(JSON.stringify(content,null,2)));
}
