import {expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fixture} from '../fixtures/chat-service';
import {Store,atomicWrite} from '../../src/main/storage/store';

it.runIf(process.getBuiltinModule?.('node:sqlite'))('commits a small change without replacing the whole SQLite file and isolates uncommitted data',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-incremental-'));
 const file=path.join(dir,'workday.sqlite'),store=await Store.open(file);
 try{
  await store.transaction(()=>store.put('settings',{id:'value',version:1}));
  const before=await fs.stat(file);
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const update=store.transaction(async()=>{store.put('settings',{id:'value',version:2});entered();await gate;});
  await started;
  try{
   expect(store.get('settings','value')).toEqual({id:'value',version:1});
   const reader=await Store.open(file);
   try{expect(reader.get('settings','value')).toEqual({id:'value',version:1});}finally{reader.close();}
  }finally{release();await update;}
  expect(store.get('settings','value')).toEqual({id:'value',version:2});
  expect((await fs.stat(file)).ino).toBe(before.ino);
  expect((await fs.stat(file)).mode & 0o077).toBe(0);
  await expect(store.transaction(()=>{store.remove('settings','value');throw Error('rollback');})).rejects.toThrow('rollback');
  const reopened=await Store.open(file);
  try{expect(reopened.get('settings','value')).toEqual({id:'value',version:2});}finally{reopened.close();}
 }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});

it('loads only the selected conversation in insertion order without reading the entire messages table',async()=>{
 const f=await fixture();
 const put=(id:string,conversationId:string)=>f.store.put('messages',{id,conversationId,role:'user',status:'complete',content:id});
 await f.store.transaction(()=>{put('first',f.chat.id);put('unrelated','different');put('last',f.chat.id);});
 const reads=vi.spyOn(f.store,'list');
 const messages=await f.service.call('conversations.history',{id:f.chat.id});
 expect(messages.map(row=>row.id)).toEqual(['first','last']);
 expect(reads.mock.calls.some(([table])=>table==='messages')).toBe(false);
});

it.each(['disk','snapshot'])('an async callback from a finished transaction cannot join the next writer (%s)',async mode=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-isolation-'));
 const store=await Store.open(path.join(dir,'db.sqlite'),mode==='disk'?undefined:(file,bytes)=>atomicWrite(file,bytes));
 try{
  let resume!:()=>void;
  const later=new Promise<void>(resolve=>{resume=resolve;});
  let observed!:Promise<void>;
  await store.transaction(()=>{
   store.put('settings',{id:'value',version:1});
   observed=later.then(()=>{
    expect(store.get('settings','value')).toEqual({id:'value',version:1});
    expect(()=>store.remove('settings','value')).toThrow();
   });
  });
  await store.transaction(async()=>{store.put('settings',{id:'value',version:2});resume();await observed;});
  expect(store.get('settings','value')).toEqual({id:'value',version:2});
 }finally{store.close();await fs.rm(dir,{recursive:true,force:true});}
});
