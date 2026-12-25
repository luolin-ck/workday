import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {rehashBackup} from '../fixtures/backup';
import {Settings} from 'luxon';
import {AppService} from '../../src/main/service';
import {Credentials} from '../../src/main/storage/credentials';
import {Store,atomicWrite} from '../../src/main/storage/store';
import {createTurnFixture} from '../fixtures/codex-turn';
import {dayTasks} from '../../src/shared/dates';
import {deadlineInput} from '../../src/renderer/calendar/agenda';
import type {Task,TaskAction,TaskDraft} from '../../src/shared/types';

const cleanups:(()=>Promise<unknown>)[]=[];
const previousZone=Settings.defaultZone;
beforeEach(()=>{Settings.defaultZone='Asia/Shanghai';vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2028-05-20T10:00:00+08:00'));});
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();vi.useRealTimers();Settings.defaultZone=previousZone;});
const date='2028-05-20',nextDate='2028-05-21';
const fields={title:'合成待办',notes:'保留备注',date,dueDate:nextDate,projectId:null,completed:false};
const edit=(task:Task)=>({id:task.id,expectedVersion:task.version,title:task.title,notes:task.notes,date:task.date,dueDate:task.dueDate,projectId:task.projectId,completed:task.completed});
const versions=(tasks:Task[])=>tasks.map(t=>({id:t.id,expectedVersion:t.version}));
const ids=(tasks:Task[])=>tasks.map(t=>t.id);
async function fixture(persist=atomicWrite){
 const root=path.resolve('test-data');await fs.mkdir(root,{recursive:true});
 const dir=await fs.mkdtemp(path.join(root,'task-order-')),store=await Store.open(path.join(dir,'workday.sqlite'),persist);
 const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('test:'+s),decryptString:b=>b.toString().slice(5)});await credentials.init();
 let backupFile:string|null=null;
 const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>backupFile,openBackup:async()=>backupFile,openExternal:async()=>{},openDirectory:async()=>{}},dir,createTurnFixture().run,{globalSkillRoot:null,globalHarnessRoot:null});
 cleanups.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const create=(title:string,changes:Partial<typeof fields>={})=>service.call('tasks.save',{...fields,title,...changes});
 return {dir,store,service,create,setBackup:(file:string)=>backupFile=file};
}

describe('daily task ordering',()=>{
 it('keeps completed tasks at the bottom, preserving each group rank and restoring unchecked tasks',async()=>{
  const f=await fixture(),b=await f.create('B done',{completed:true}),a=await f.create('A'),c=await f.create('C'),d=await f.create('D done',{completed:true});
  const legacy=f.store.list<Task>('tasks');
  expect(ids(dayTasks(legacy,date))).toEqual([a.id,c.id,b.id,d.id]);
  expect(f.store.list('tasks')).toEqual(legacy);
  await f.store.transaction(()=>[b,c,d,a].forEach((task,position)=>f.store.put('tasks',{...task,dayOrder:{date,position}})));
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([c.id,a.id,b.id,d.id]);
  let saved=f.store.get<Task>('tasks',c.id)!;
  saved=await f.service.call('tasks.save',{...edit(saved),completed:true});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([a.id,b.id,c.id,d.id]);
  await f.service.call('tasks.save',{...edit(saved),completed:false});
  const added=await f.create('New open');
  const expected=[c.id,a.id,added.id,b.id,d.id];
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual(expected);
  const reopened=await Store.open(f.store.file);
  try{expect(ids(dayTasks(reopened.list('tasks'),date))).toEqual(expected);}finally{reopened.close();}
 });
 it('reorders within either completion group and rejects moving completed tasks ahead of open tasks',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B done',{completed:true}),c=await f.create('C'),d=await f.create('D done',{completed:true});
  const ordered=await f.service.call('tasks.reorder',{date,items:versions([c,a,d,b])});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual(ids(ordered));
  const before=f.store.list<Task>('tasks');
  await expect(f.service.call('tasks.reorder',{date,items:versions([ordered[2],ordered[0],ordered[1],ordered[3]])})).rejects.toMatchObject({code:'INVALID'});
  expect(f.store.list('tasks')).toEqual(before);
  await f.service.call('tasks.reorder',{date,items:versions(ordered)});
  expect(f.store.list('tasks')).toEqual(before);
 });
 it('reorders both directions, preserves business fields and persists after reopening',async()=>{
  const f=await fixture(),tasks=await Promise.all(['A','B','C'].map(title=>f.create(title)));
  const before=structuredClone(tasks);
  let ordered=await f.service.call('tasks.reorder',{date,items:versions([tasks[2],tasks[0],tasks[1]])});
  expect(ids(ordered)).toEqual([tasks[2].id,tasks[0].id,tasks[1].id]);
  for(const old of before){const saved=f.store.get<Task>('tasks',old.id)!;expect(saved).toMatchObject({...old,version:old.version+1,dayOrder:{date,position:ordered.findIndex(t=>t.id===old.id)}});}
  ordered=await f.service.call('tasks.reorder',{date,items:versions([ordered[1],ordered[2],ordered[0]])});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual(ids(tasks));
  const unchanged=structuredClone(f.store.list('tasks'));
  await f.service.call('tasks.reorder',{date,items:versions(ordered)});
  expect(f.store.list('tasks')).toEqual(unchanged);
  const reopened=await Store.open(f.store.file);
  try{expect(dayTasks(reopened.list('tasks'),date)).toEqual(ordered);}finally{reopened.close();}
 });
 it('keeps legacy order without rewriting; ranked tasks precede new tasks and wrong-day ranks are ignored',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  await f.service.call('tasks.reorder',{date,items:versions([a,b])});
  expect(f.store.list('tasks')).toEqual([a,b]);
  await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  const c=await f.create('C');expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([b.id,a.id,c.id]);
  await f.store.transaction(()=>f.store.put('tasks',{...c,dayOrder:{date:nextDate,position:0}}));
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([b.id,a.id,c.id]);
 });
 it('persists deadline-only edits and undo without moving a ranked task',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  const [ranked]=await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  const changed=await f.service.call('tasks.save',deadlineInput(ranked,'2028-05-19'));
  expect(changed).toMatchObject({date,dueDate:'2028-05-19',dayOrder:ranked.dayOrder});
  const restored=await f.service.call('tasks.save',deadlineInput(changed,ranked.dueDate));
  expect(restored).toMatchObject({date,dueDate:nextDate,dayOrder:ranked.dayOrder});
  await expect(f.service.call('tasks.save',deadlineInput(changed,null))).rejects.toMatchObject({code:'CONFLICT'});
  const reopened=await Store.open(f.store.file);
  try{
   expect(reopened.get<Task>('tasks',b.id)).toEqual(restored);
   expect(ids(dayTasks(reopened.list('tasks'),date))).toEqual([b.id,a.id]);
  }finally{reopened.close();}
 });
 it('orders by completion day, keeps same-day edits and completion positions, and appends moved-in tasks',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  let saved=f.store.get<Task>('tasks',a.id)!;
  saved=await f.service.call('tasks.save',{...edit(saved),title:'A edited',priority:'P0',completed:true});
  expect(saved.dayOrder).toEqual({date,position:1});
  saved=await f.service.call('tasks.save',{...edit(saved),completed:false});
  expect(saved.dayOrder).toEqual({date,position:1});
  saved=await f.service.call('tasks.save',{...edit(saved),completed:true,completedDate:nextDate});
  expect(saved.dayOrder).toBeUndefined();expect(ids(dayTasks(f.store.list('tasks'),nextDate))).toEqual([a.id]);
  saved=await f.service.call('tasks.save',{...edit(saved),completed:false,date});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([b.id,a.id]);
  saved=await f.service.call('tasks.save',{...edit(saved),date:nextDate});
  expect(saved.dayOrder).toBeUndefined();
 });
 it('preserves delete/restore in the same day, clears stale rank on restoration and automatic rollover',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  const ordered=await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  let deleted=await f.service.call('tasks.delete',{id:b.id,expectedVersion:ordered[0].version});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([a.id]);
  let restored=await f.service.call('tasks.restore',{id:b.id,expectedVersion:deleted.version});
  expect(ids(dayTasks(f.store.list('tasks'),date))).toEqual([b.id,a.id]);
  deleted=await f.service.call('tasks.delete',{id:b.id,expectedVersion:restored.version});
  vi.setSystemTime(new Date('2028-05-21T10:00:00+08:00'));
  restored=await f.service.call('tasks.restore',{id:b.id,expectedVersion:deleted.version});
  expect(restored).toMatchObject({date:nextDate});expect(restored.dayOrder).toBeUndefined();
  await f.service.tick(false,'2028-05-21T10:00:00+08:00');
  expect(f.store.get<Task>('tasks',a.id)).toMatchObject({date:nextDate});expect(f.store.get<Task>('tasks',a.id)!.dayOrder).toBeUndefined();
 });
 it('also preserves or clears rank when changes come through task drafts',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  const c=await f.service.call('conversations.create',{projectId:null,date,model:null});
  async function apply(action:TaskAction){
   const draft:TaskDraft={id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),conversationId:c.id,messageId:randomUUID(),projectId:null,taskIds:[a.id],actions:[action],status:'pending',appliedTaskIds:[]};
   await f.store.transaction(()=>f.store.put('drafts',draft));await f.service.call('drafts.apply',{id:draft.id,expectedVersion:1});
   return f.store.get<Task>('tasks',a.id)!;
  }
  let saved=f.store.get<Task>('tasks',a.id)!;
  saved=await apply({type:'update',taskId:a.id,expectedVersion:saved.version,title:'A draft'});expect(saved.dayOrder).toEqual({date,position:1});
  saved=await apply({type:'complete',taskId:a.id,expectedVersion:saved.version,completed:true});expect(saved.dayOrder).toEqual({date,position:1});
  saved=await apply({type:'complete',taskId:a.id,expectedVersion:saved.version,completed:false});
  saved=await apply({type:'reschedule',taskId:a.id,expectedVersion:saved.version,date:nextDate});expect(saved.dayOrder).toBeUndefined();
 });
 it('rejects malformed, incomplete, cross-day and stale snapshots before any write',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B'),other=await f.create('Other',{date:nextDate});
  const snapshot=structuredClone(f.store.list('tasks'));
  for(const input of [
   {date,items:versions([a,a])},{date,items:versions([a])},{date,items:versions([b,other])},
   {date,items:[{id:a.id,expectedVersion:1.5},...versions([b])]},
   {date,items:[...versions([a]),{id:b.id,expectedVersion:99}]},
   {date:'2028-02-30',items:versions([b,a])},{date,items:versions([b,a]),extra:true},
   {date,items:versions(Array.from({length:10001},()=>a))}
  ]){await expect(f.service.call('tasks.reorder',input as any)).rejects.toBeTruthy();expect(f.store.list('tasks')).toEqual(snapshot);}
  const added=await f.create('C');
  await expect(f.service.call('tasks.reorder',{date,items:versions([b,a])})).rejects.toMatchObject({code:'CONFLICT'});
  const result=await f.service.call('tasks.reorder',{date,items:versions([added,b,a])});
  const committed=structuredClone(f.store.list('tasks'));
  await expect(f.service.call('tasks.reorder',{date,items:versions([b,added,a])})).rejects.toMatchObject({code:'CONFLICT'});
  expect(f.store.list('tasks')).toEqual(committed);expect(result).toHaveLength(3);
 });
 it('rejects a deleted or rescheduled item without partial updates and serializes concurrent reorders',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B'),c=await f.create('C');
  const results=await Promise.allSettled([
   f.service.call('tasks.reorder',{date,items:versions([b,a,c])}),
   f.service.call('tasks.reorder',{date,items:versions([c,a,b])})
  ]);expect(results.map(r=>r.status)).toEqual(['fulfilled','rejected']);
  let ordered=dayTasks(f.store.list('tasks'),date);
  await f.service.call('tasks.delete',{id:b.id,expectedVersion:ordered[0].version});
  let snapshot=structuredClone(f.store.list('tasks'));
  await expect(f.service.call('tasks.reorder',{date,items:versions(ordered.reverse())})).rejects.toMatchObject({code:'CONFLICT'});expect(f.store.list('tasks')).toEqual(snapshot);
  ordered=dayTasks(f.store.list('tasks'),date);
  await f.service.call('tasks.save',{...edit(ordered[0]),date:nextDate});snapshot=structuredClone(f.store.list('tasks'));
  await expect(f.service.call('tasks.reorder',{date,items:versions(ordered.reverse())})).rejects.toMatchObject({code:'CONFLICT'});expect(f.store.list('tasks')).toEqual(snapshot);
 });
 it('rolls back the whole reorder and emits no change event when persistence fails',async()=>{
  let fail=false;
  const f=await fixture(async(file,bytes)=>{if(fail)throw Error('Synthetic disk failure');await atomicWrite(file,bytes);});
  const a=await f.create('A'),b=await f.create('B'),before=f.store.list('tasks'),events:unknown[]=[];
  const unsubscribe=f.service.subscribe(e=>events.push(e));fail=true;
  await expect(f.service.call('tasks.reorder',{date,items:versions([b,a])})).rejects.toThrow('Synthetic disk failure');
  expect(f.store.list('tasks')).toEqual(before);expect(events).toEqual([]);fail=false;unsubscribe();
  const reopened=await Store.open(f.store.file);try{expect(reopened.list('tasks')).toEqual(before);}finally{reopened.close();}
 });
 it('round trips ranked and legacy backups and rejects invalid rank metadata',async()=>{
  const f=await fixture(),a=await f.create('A'),b=await f.create('B');
  await f.service.call('tasks.reorder',{date,items:versions([b,a])});
  const original=await f.service.backup(),file=path.join(f.dir,'backup.json');f.setBackup(file);
  const write=async(backup:any)=>{rehashBackup(backup);await fs.writeFile(file,JSON.stringify(backup));};
  for(const legacy of [false,true]){
   const backup=structuredClone(original);if(legacy)for(const task of backup.rows.tasks)delete task.dayOrder;
   await write(backup);const preview=await f.service.call('data.validate',{}),copy=await f.service.call('data.restoreCopy',{token:preview!.token}),reopened=await Store.open(path.join(copy.path,'workday.sqlite'));
   try{expect(ids(dayTasks(reopened.list('tasks'),date))).toEqual(legacy?[a.id,b.id]:[b.id,a.id]);}finally{reopened.close();}
  }
  for(const dayOrder of [null,{date:'2028-02-30',position:0},{date,position:-1},{date,position:0.5},{date,position:10000},{date,position:0,extra:true}]){
   const backup=structuredClone(original);backup.rows.tasks[0].dayOrder=dayOrder;await write(backup);await expect(f.service.call('data.validate',{})).rejects.toMatchObject({code:'INVALID'});
  }
 });
});
