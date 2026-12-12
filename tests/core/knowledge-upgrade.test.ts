import {expect,it} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {createHash} from 'node:crypto';
import {fixture} from '../fixtures/chat-service';
import {Store} from '../../src/main/storage/store';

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
 await fs.writeFile(file,legacy.export());legacy.close();
 try{
  const upgraded=await Store.open(file);
  try{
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
  expect(restored.list('knowledge')).toEqual([]);
  expect(restored.get('conversations',f.chat.id)).toBeDefined();
  expect(f.store.get('knowledge',old.id)).toBeDefined();
 }finally{restored.close();}
});
