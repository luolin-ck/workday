import {retireLegacyKnowledge} from './retire-knowledge';
import {preserveNativeV1,preserveV1Database} from './migration-archive';
import {AppError} from '../validation';
import type {DatabaseSync} from 'node:sqlite';
import {constants} from 'node:fs';
import type {Message,MessageMetrics,ScheduleRun,Task} from '../../shared/types';
import initSqlJs, {type Database} from 'sql.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';
export const TABLES=['tasks','localMeetings','projects','conversations','messages','sources','knowledge','skills','mcpServers','grants','plugins','drafts','schedules','runs','requests','settings','harnesses','workSessions','handbookCases','handbookClaims','handbookSources','handbookPredictions','distillations','knowledgeArticles'] as const;
export type Table=(typeof TABLES)[number];
export async function atomicWrite(file:string,data:Uint8Array|string) {
 await fs.mkdir(path.dirname(file),{recursive:true});
 const temporary=file+'.tmp';const handle=await fs.open(temporary,'w',0o600);
 try {await handle.writeFile(data);await handle.sync();} finally {await handle.close();}
 try {await fs.rename(temporary,file);} catch(error){await fs.rm(temporary,{force:true});throw error;}
 // Rename is the commit point; directory sync is best effort after the committed file exists.
 try{const dir=await fs.open(path.dirname(file),'r');try{await dir.sync();}finally{await dir.close();}}catch{}
}
type Persist = (file:string,data:Uint8Array)=>Promise<void>;
type Row = Record<string,unknown>;
const messageIndex = "CREATE INDEX IF NOT EXISTS messages_conversation ON messages(json_extract(payload,'$.conversationId'))";

const scheduleIndexes = {
 // Legacy history can contain duplicate triggers. Only new assistant deliveries participate.
 assistant_trigger: "CREATE UNIQUE INDEX IF NOT EXISTS assistant_trigger ON runs(json_extract(payload,'$.assistantKey')) WHERE json_type(payload,'$.assistantKey')='text'",
 runs_by_trigger: "CREATE INDEX IF NOT EXISTS runs_by_trigger ON runs(json_extract(payload,'$.scheduleId'),json_extract(payload,'$.triggerId'),json_extract(payload,'$.scheduledFor'))",
 runs_by_status: "CREATE INDEX IF NOT EXISTS runs_by_status ON runs(json_extract(payload,'$.scheduleId'),json_extract(payload,'$.status'))"
};

export abstract class Store {
 private readonly transactionContext=new AsyncLocalStorage<{active:boolean;changed:Set<Table>}>();
 private readonly revisions=new Map<Table,number>();
 // In-process read caches must observe committed changes only, including restore.
 revision(table:Table){return this.revisions.get(table)??0;}
 protected invalidate(tables:Iterable<Table>){
  for(const table of tables)this.revisions.set(table,this.revision(table)+1);
 }
 protected inTransaction(){return this.transactionContext.getStore()?.active===true;}
 private queue:Promise<unknown>=Promise.resolve();
 protected constructor(public readonly file:string){}
 static async open(file:string,persist:Persist=atomicWrite):Promise<Store>{
  const sqlite=process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite')|undefined;
  if(sqlite && persist===atomicWrite)return FileStore.openFile(file,sqlite);
  return SnapshotStore.openFile(file,persist);
 }
 protected abstract rows(sql:string,params?:string[]):Iterable<Row>;
 protected abstract write(sql:string,params?:string[]):void;
 protected abstract commitTransaction<T>(fn:()=>T|Promise<T>,compact:boolean):Promise<T>;
 abstract replaceBytes(bytes:Uint8Array):Promise<void>;
 abstract close():void;
 private payloads<T>(sql:string,params?:string[]):T[]{
  return Array.from(this.rows(sql,params),row=>JSON.parse(row.payload as string) as T);
 }
 list<T>(table:Table):T[]{return this.payloads<T>(`SELECT payload FROM ${table} ORDER BY rowid`);}
 projectTasks(projectId:string){
  return this.payloads<Omit<Task,'notes'>>(`SELECT json_remove(payload,'$.notes') AS payload FROM tasks
   WHERE json_extract(payload,'$.projectId')=? AND json_extract(payload,'$.deletedAt') IS NULL ORDER BY rowid`,[projectId]);
 }
 activeProjectTask(projectId:string,id:string){
  for(const _ of this.rows(`SELECT 1 FROM tasks WHERE id=? AND json_extract(payload,'$.projectId')=?
    AND json_extract(payload,'$.deletedAt') IS NULL`,[id,projectId]))return true;
  return false;
 }
 scheduleHistory(id:string){
  return this.payloads<ScheduleRun>("SELECT payload FROM runs WHERE json_extract(payload,'$.scheduleId')=? ORDER BY rowid",[id]);
 }
 runningSchedule(id:string){
  return this.payloads<ScheduleRun>("SELECT payload FROM runs WHERE json_extract(payload,'$.scheduleId')=? AND json_extract(payload,'$.status')='running' LIMIT 1",[id])[0];
 }
 scheduledRun(id:string,trigger:{triggerId:string}|{scheduledFor:string}){
  const query="SELECT payload FROM runs WHERE json_extract(payload,'$.scheduleId')=? AND json_extract(payload,'$.triggerId')";
  return 'triggerId' in trigger
   ?this.payloads<ScheduleRun>(query+"=? LIMIT 1",[id,trigger.triggerId])[0]
   :this.payloads<ScheduleRun>(query+" IS NULL AND json_extract(payload,'$.scheduledFor')=? LIMIT 1",[id,trigger.scheduledFor])[0];
 }
 conversationMessages(id:string):Message[]{
  return this.payloads<Message>("SELECT payload FROM messages WHERE json_extract(payload,'$.conversationId')=? ORDER BY rowid",[id]);
 }
 latestRequestId(conversationId:string,userMessageId:string){
  for(const row of this.rows("SELECT id FROM requests WHERE json_extract(payload,'$.conversationId')=? AND json_extract(payload,'$.userMessageId')=? ORDER BY rowid DESC LIMIT 1",[conversationId,userMessageId]))return row.id as string;
 }
 hasUnfinishedWork(id:string){
  for(const _ of this.rows("SELECT 1 FROM workSessions WHERE json_extract(payload,'$.conversationId')=? AND json_extract(payload,'$.status') IN ('running','paused','waiting_user','interrupted') LIMIT 1",[id]))return true;
  return false;
 }
 *assistantMetrics(){
  for(const {sourceId,metrics} of this.rows(`SELECT json_extract(payload,'$.snapshot.model.sourceId') AS sourceId, json_extract(payload,'$.metrics') AS metrics
   FROM messages WHERE json_extract(payload,'$.role')='assistant' AND json_type(payload,'$.metrics')='object'`)){
   yield {sourceId:typeof sourceId==='string'?sourceId:undefined,metrics:JSON.parse(metrics as string) as MessageMetrics};
  }
 }
 get<T>(table:Table,id:string):T|undefined{
  for(const row of this.rows(`SELECT payload FROM ${table} WHERE id=?`,[id]))return JSON.parse(row.payload as string) as T;
 }
 put<T extends {id:string}>(table:Table,item:T){
  if(!this.inTransaction())throw new Error('数据库写入需要有效事务');
  this.write(`INSERT INTO ${table}(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`,[item.id,JSON.stringify(item)]);
  this.transactionContext.getStore()!.changed.add(table);
 }
 remove(table:Table,id:string){
  if(!this.inTransaction())throw new Error('数据库写入需要有效事务');
  this.write(`DELETE FROM ${table} WHERE id=?`,[id]);
  this.transactionContext.getStore()!.changed.add(table);
 }
 protected enqueue<T>(fn:()=>Promise<T>):Promise<T>{
  const run=this.queue.then(fn);
  this.queue=run.catch(()=>undefined);
  return run;
 }
 transaction<T>(fn:()=>T|Promise<T>,options:{compact?:boolean}={}):Promise<T>{
  return this.enqueue(async()=>{
   const scope={active:true,changed:new Set<Table>()};
   const result=await this.commitTransaction(async()=>{
    try{return await this.transactionContext.run(scope,fn);}finally{scope.active=false;}
   },!!options.compact);
   this.invalidate(scope.changed);
   return result;
  });
 }
 async settled(){await this.queue;}
 exportRows(){return Object.fromEntries(TABLES.map(t=>[t,this.list(t)])) as Record<Table,any[]>;}
}

function initializeSchema(exec:(sql:string)=>void,version:unknown){
 if(version!==undefined&&version!==1&&version!==2)throw new Error('数据库版本不兼容');
 exec('CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL)');
 if(version===undefined)exec('INSERT INTO schema_version VALUES (2)');
 for(const table of TABLES)exec(`CREATE TABLE IF NOT EXISTS ${table}(id TEXT PRIMARY KEY NOT NULL,payload TEXT NOT NULL)`);
 exec(messageIndex);
 for(const sql of Object.values(scheduleIndexes))exec(sql);
}

// The disk reader sees the last commit while an async writer is still inside its transaction.
class FileStore extends Store {
 private constructor(file:string,private db:DatabaseSync,private committed:DatabaseSync){super(file);}
 static async openFile(file:string,sqlite:typeof import('node:sqlite')){
  const Database=sqlite.DatabaseSync;
  await fs.mkdir(path.dirname(file),{recursive:true});
  const handle=await fs.open(file,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try{if(((await handle.stat()).mode & 0o077)!==0)await handle.chmod(0o600);}finally{await handle.close();}
  const db=new Database(file);
  let reader:DatabaseSync|undefined;
  try{
   db.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON');
   const store=new FileStore(file,db,db);
   const objects=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all().map(row=>row.name));
   const initialized=objects.has('schema_version')&&objects.has('messages_conversation')&&Object.keys(scheduleIndexes).every(k=>objects.has(k))&&TABLES.every(t=>objects.has(t))&&
      db.prepare('SELECT version FROM schema_version').get()?.version===2;
   if(!initialized)await store.transaction(async()=>{
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").get();
    const version=exists?db.prepare('SELECT version FROM schema_version').get()?.version:undefined;
    if(version===1)await preserveNativeV1(file,db.prepare('PRAGMA journal_mode').get()?.journal_mode==='wal',sqlite);
    initializeSchema(sql=>db.exec(sql),version);
    if(version===1){retireLegacyKnowledge(store);db.exec('UPDATE schema_version SET version=2');}
   });
   // Mode changes may checkpoint WAL pages and rewrite the header. Archive and migrate first.
   if(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode!=='delete')throw new Error('无法切换 SQLite 日志模式');
   reader=new Database(file,{readOnly:true});
   store.committed=reader;
   return store;
  }catch(error){reader?.close();db.close();throw error;}
 }
 protected *rows(sql:string,params:string[]=[]):Iterable<Row>{
  const statement=(this.inTransaction()?this.db:this.committed).prepare(sql);
  yield* typeof statement.iterate==='function'?statement.iterate(...params):statement.all(...params);
 }
 protected write(sql:string,params:string[]=[]){this.db.prepare(sql).run(...params);}
 private async persist(){this.db.exec('COMMIT');}
 protected async commitTransaction<T>(fn:()=>T|Promise<T>,compact:boolean):Promise<T>{
  this.db.exec('BEGIN IMMEDIATE');
  let value:T;
  try{value=await fn();await this.persist();}
  catch(error){
   // A failed SQLite commit can already have rolled back the transaction.
   try{this.db.exec('ROLLBACK');}catch{}
   throw error;
  }
  if(compact)this.db.exec('VACUUM');
  return value;
 }
 async replaceBytes(bytes:Uint8Array){
  await this.enqueue(async()=>{
   const dir=await fs.mkdtemp(path.join(path.dirname(this.file),'.restore-')),source=path.join(dir,'snapshot.sqlite');
   try{
    await fs.writeFile(source,bytes,{flag:'wx',mode:0o600});
    this.db.prepare('ATTACH DATABASE ? AS saved').run(source);
    try{
     await this.commitTransaction(()=>{
      for(const table of TABLES){
       this.db.exec(`DELETE FROM main.${table}; INSERT INTO main.${table}(id,payload) SELECT id,payload FROM saved.${table} ORDER BY rowid`);
      }
      this.db.exec('DELETE FROM main.schema_version; INSERT INTO main.schema_version SELECT version FROM saved.schema_version');
    },false);
    this.invalidate(TABLES);
    }finally{this.db.exec('DETACH DATABASE saved');}
   }finally{await fs.rm(dir,{recursive:true,force:true});}
  });
 }
 close(){this.committed.close();this.db.close();}
}

// Custom persistence (including fault-injection tests) and runtimes without node:sqlite.
class SnapshotStore extends Store {
 private committed:Database;
 private constructor(file:string,private db:Database,private SQL:Awaited<ReturnType<typeof initSqlJs>>,private persist:Persist){
  super(file);this.committed=new SQL.Database(db.export());
 }
 static async openFile(file:string,persist:Persist){
  const SQL=await initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});
  let bytes:Buffer|undefined;try{bytes=await fs.readFile(file);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(bytes?.[18]===2&&bytes[19]===2){
   const pageField=bytes.readUInt16BE(16),pageSize=pageField===1?65536:pageField;
   try{
    const wal=await fs.stat(file+'-wal');
    // Even checkpointed frames may replay over the replacement file written by sql.js.
    if(wal.size>=32+24+pageSize)throw new AppError('STORAGE','此 SQLite WAL 日志仍有数据页。请先用桌面版 WorkDay 打开此数据目录并正常退出，再使用兼容模式。');
   }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  const db=bytes?new SQL.Database(bytes):new SQL.Database();
  let store:SnapshotStore|undefined;
  try{
   db.run('PRAGMA foreign_keys=ON');
   const exists=db.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").length;
   const version=exists?db.exec('SELECT version FROM schema_version')[0]?.values[0]?.[0]:undefined;
   if(version===1)await preserveV1Database(file,bytes!);
   initializeSchema(sql=>{db.run(sql);},version);
   store=new SnapshotStore(file,db,SQL,persist);
   if(version===1){const current=store;await store.transaction(()=>{retireLegacyKnowledge(current);db.run('UPDATE schema_version SET version=2');},{compact:true});}
   else await persist(file,db.export());
   return store;
  }catch(error){if(store)store.close();else db.close();throw error;}
 }
 protected *rows(sql:string,params:string[]=[]):Iterable<Row>{
  const statement=(this.inTransaction()?this.db:this.committed).prepare(sql,params);
  try{while(statement.step())yield statement.getAsObject();}finally{statement.free();}
 }
 protected write(sql:string,params:string[]=[]){this.db.run(sql,params);}
 protected async commitTransaction<T>(fn:()=>T|Promise<T>,compact:boolean):Promise<T>{
  const before=this.db.export();let candidate:Database|undefined;
  try{
   this.db.run('BEGIN IMMEDIATE');const value=await fn();this.db.run('COMMIT');
   if(compact)this.db.run('VACUUM');
   const bytes=this.db.export();candidate=new this.SQL.Database(bytes);await this.persist(this.file,bytes);
   const old=this.committed;this.committed=candidate;candidate=undefined;old.close();return value;
  }catch(error){candidate?.close();this.db.close();this.db=new this.SQL.Database(before);this.db.run('PRAGMA foreign_keys=ON');throw error;}
 }
 async replaceBytes(bytes:Uint8Array){
  await this.enqueue(async()=>{
   const next=new this.SQL.Database(bytes);
   try{
    for(const table of TABLES)next.exec('SELECT id,payload FROM '+table+' LIMIT 0');
    next.run(messageIndex);
    for(const sql of Object.values(scheduleIndexes))next.run(sql);
    const indexed=next.export();const reader=new this.SQL.Database(indexed);
    try{await this.persist(this.file,indexed);}catch(error){reader.close();throw error;}
    this.db.close();this.committed.close();this.db=next;this.committed=reader;
    this.invalidate(TABLES);
   }catch(error){next.close();throw error;}
  });
 }
 close(){this.db.close();this.committed.close();}
}
