import {expect,it} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {createHash} from 'node:crypto';
import {fixture} from '../fixtures/chat-service';
import {Store,atomicWrite} from '../../src/main/storage/store';

const nativeSql=process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite')|undefined;
it.runIf(nativeSql).each(['pending','full','truncate','header'] as const)('requires the desktop SQLite reader when a compatibility database still has WAL frames (%s)',async phase=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-snapshot-wal-'));
 const file=path.join(dir,'workday.sqlite'),fixture=path.join(dir,'source.sqlite');
 const source=new nativeSql!.DatabaseSync(fixture);
 try{
  source.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES (2); CREATE TABLE tasks(id TEXT PRIMARY KEY,payload TEXT NOT NULL); PRAGMA wal_checkpoint(TRUNCATE)");
  source.prepare('INSERT INTO tasks VALUES (?,?)').run('task',JSON.stringify({id:'task',title:'Saved only in WAL until checkpoint'}));
  if(phase!=='pending')source.exec('PRAGMA wal_checkpoint('+(phase==='truncate'?'TRUNCATE':'FULL')+')');
  await fs.copyFile(fixture,file);
  const wal=await fs.readFile(fixture+'-wal');
  await fs.writeFile(file+'-wal',phase==='header'?wal.subarray(0,32):wal);
 }finally{source.close();}
 try{
  const open=()=>Store.open(file,(f,b)=>atomicWrite(f,b));
  if(phase==='pending'||phase==='full'){
   const original=await fs.readFile(file),log=await fs.readFile(file+'-wal');
   await expect(open().then(store=>store.close())).rejects.toThrow(/WAL.*桌面/);
   expect((await fs.readFile(file)).equals(original)).toBe(true);
   expect((await fs.readFile(file+'-wal')).equals(log)).toBe(true);
  }else{
   const store=await open();
   try{
    expect(store.get<any>('tasks','task').title).toContain('Saved');
    await store.transaction(()=>store.put('tasks',{id:'task',title:'Updated in compatibility mode'}));
   }finally{store.close();}
   const reopened=await Store.open(file);
   try{expect(reopened.get<any>('tasks','task').title).toBe('Updated in compatibility mode');}finally{reopened.close();}
  }
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

it.runIf(nativeSql).each([false,true])('archives a v1 WAL database before migration, including pending frames=%s',async pending=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-wal-upgrade-'));
 const file=path.join(dir,'workday.sqlite'),fixture=path.join(dir,'source.sqlite');
 const source=new nativeSql!.DatabaseSync(fixture);
 try{
  source.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES (1); CREATE TABLE knowledge(id TEXT PRIMARY KEY,payload TEXT NOT NULL); PRAGMA wal_checkpoint(TRUNCATE)");
  source.prepare('INSERT INTO knowledge VALUES (?,?)').run('note',JSON.stringify({id:'note',content:'Only handwritten copy'}));
  if(!pending)source.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  await fs.copyFile(fixture,file);
  if(pending)await fs.copyFile(fixture+'-wal',file+'-wal');
 }finally{source.close();}
 try{
  const original=await fs.readFile(file);
  const upgraded=await Store.open(file);
  try{expect(upgraded.list('knowledge')).toEqual([]);}finally{upgraded.close();}
  const folder=path.join(dir,'migration-backups'),[name]=await fs.readdir(folder);
  const archive=path.join(folder,name),bytes=await fs.readFile(archive);
  expect(name).toContain(createHash('sha256').update(bytes).digest('hex'));
  if(!pending)expect(bytes.equals(original)).toBe(true);
  const saved=new nativeSql!.DatabaseSync(archive,{readOnly:true});
  try {
   expect(saved.prepare('SELECT version FROM schema_version').get()?.version).toBe(1);
   expect(saved.prepare('SELECT payload FROM knowledge').get()?.payload).toContain('Only handwritten copy');
  } finally {saved.close();}
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

it('retires old materials and candidate lists on upgrade, preserves original chats and withdrawal tombstones',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-knowledge-upgrade-'));
 const file=path.join(dir,'workday.sqlite');
 const sql=await initSqlJs();
 const legacy=new sql.Database();
 legacy.run('create table schema_version(version integer);insert into schema_version values(1)');
 const message={id:'msg',content:'Original user message'};
 const conversation={id:'chat',version:1,context:{knowledgeRefs:[{id:'document',version:1}],taskIds:['task']}};
 const rows={
  settings:[{id:'handbook-extraction:v3.1:old'},{id:'handbook-optout:request'}],
  knowledge:[{id:'document',content:'Historical document'}],messages:[message],conversations:[conversation],
  schedules:[{id:'schedule',version:1,enabled:true,context:conversation.context}],tasks:[{id:'task',title:'Original task'}],
  handbookCases:[{id:'case',title:'Old title',deliverable:'old',conversationIds:['chat']},{id:'unused'}],
  handbookClaims:[{id:'claim'}],handbookPredictions:[{id:'prediction'}],
  handbookSources:[{id:'keep',caseId:'case',messageId:'withdrawn',quote:'',withdrawn:true},{id:'drop',caseId:'unused',quote:'fragment',withdrawn:false}]
 };
 for(const [table,items] of Object.entries(rows)){
  legacy.run('create table '+table+'(id text primary key,payload text not null)');
  for(const row of items)legacy.run('insert into '+table+' values(?,?)',[row.id,JSON.stringify(row)]);
 }
 const original=Buffer.from(legacy.export());
 await fs.writeFile(file,original);legacy.close();
 const archiveDir=path.join(dir,'migration-backups');
 const archive=path.join(archiveDir,'workday-v1-'+createHash('sha256').update(original).digest('hex')+'.sqlite');
 try{
  await fs.writeFile(archiveDir,'occupied');
  await expect(Store.open(file).then(store=>store.close())).rejects.toThrow();
  expect(await fs.readFile(file)).toEqual(original);
  await fs.unlink(archiveDir);
  await fs.mkdir(archiveDir,{mode:0o700});
  await fs.writeFile(archive,'damaged archive',{mode:0o600});
  await expect(Store.open(file).then(store=>store.close())).rejects.toThrow();
  expect(await fs.readFile(file)).toEqual(original);
  expect(await fs.readFile(archive,'utf8')).toBe('damaged archive');
  await fs.unlink(archive);
  const upgraded=await Store.open(file);
  try{
   expect(await fs.readFile(archive)).toEqual(original);
   expect((await fs.stat(archive)).mode&0o777).toBe(0o600);
   expect(upgraded.list('knowledge')).toEqual([]);
   expect(upgraded.list('handbookClaims')).toEqual([]);
   expect(upgraded.list('handbookPredictions')).toEqual([]);
   expect(upgraded.list('messages')).toEqual([message]);
   expect(upgraded.list('tasks')).toEqual(rows.tasks);
   expect(upgraded.list('settings')).toEqual([{id:'handbook-optout:request'}]);
   expect(upgraded.get('conversations','chat')).toMatchObject({context:{knowledgeRefs:[],taskIds:['task']}});
   expect(upgraded.get('schedules','schedule')).toMatchObject({enabled:false,status:'paused',context:{knowledgeRefs:[]}});
   expect(upgraded.list('handbookSources')).toEqual([rows.handbookSources[0]]);
   expect(upgraded.list('handbookCases')).toMatchObject([{id:'case',title:'',deliverable:''}]);
   await upgraded.transaction(()=>upgraded.put('knowledge',{id:'intentional-new-reference'}));
  }finally{upgraded.close();}
  const reopened=await Store.open(file);
  try{expect(reopened.list('knowledge')).toEqual([{id:'intentional-new-reference'}]);}finally{reopened.close();}
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

it('restores previous portable backups with original chats and without retired knowledge documents',async()=>{
 const f=await fixture();
 const old=await f.service.call('knowledge.save',{projectId:null,name:'Legacy reference',content:'Old material'});
 const exported=await f.service.backup();
 const {sha256, ...body}=exported;
 const rows={...body.rows};
 const {distillations,...olderRows}=rows;
 const legacy={...body,version:5,rows:olderRows};
 const full={...legacy,sha256:createHash('sha256').update(JSON.stringify(legacy)).digest('hex')};
 const file=path.join(f.dir,'v5.json');
 await fs.writeFile(file,JSON.stringify(full));f.backup(file);
 const preview=await f.service.call('data.validate',{});
 const copy=await f.service.call('data.restoreCopy',{token:preview!.token});
 const restored=await Store.open(path.join(copy.path,'workday.sqlite'));
 try{
  const archiveDir=path.join(copy.path,'migration-backups');
  const [name]=await fs.readdir(archiveDir);
  const archive=path.join(archiveDir,name);
  expect(copy.summary).toContain(name);
  expect(JSON.parse(await fs.readFile(archive,'utf8')).knowledge).toContainEqual(old);
  expect((await fs.stat(archive)).mode&0o777).toBe(0o600);
  expect(restored.list('knowledge')).toEqual([]);
  expect(restored.get('conversations',f.chat.id)).toBeDefined();
  expect(f.store.get('knowledge',old.id)).toBeDefined();
 }finally{restored.close();}
});
