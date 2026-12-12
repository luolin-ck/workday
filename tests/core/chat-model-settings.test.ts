import {expect,it,vi} from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import {fixture} from '../fixtures/chat-service';
import {Store} from '../../src/main/storage/store';

const models=[
 {id:'plain',name:'Plain',supportsTools:false},
 {id:'other',name:'Other',supportsTools:true},
 {id:'image',name:'Image',supportsTools:false,supportsChat:false}
];
async function setup(){
 const f=await fixture();const old=(await f.service.call('state.get',{})).sources[0];
 const source=await f.service.call('sources.save',{id:old.id,expectedVersion:old.version,name:old.name,baseUrl:old.baseUrl,models});
 const call=(op:string,input:unknown)=>f.service.call(op as any,input as any) as Promise<any>;
 return {...f,source,call};
}

it('adds only selected chat models, rejects invalid/stale changes and persists independently of image models',async()=>{
 const f=await setup();let s=f.source as any;
 expect(s.chatModelIds).toEqual([]);
 s=await f.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:['other','other','plain']});
 expect(s.chatModelIds).toEqual(['other','plain']);
 expect(s.configVersion).toBe(f.source.configVersion);
 await expect(f.call('sources.chatModels',{id:s.id,expectedVersion:s.version-1,chatModelIds:[]})).rejects.toThrow();
 for(const chatModelIds of [['missing'],['image']])await expect(f.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds})).rejects.toThrow();
 s=await f.service.call('sources.imageModels',{id:s.id,expectedVersion:s.version,imageModelIds:['image','other']});
 expect(s.chatModelIds).toEqual(['other','plain']);
 const reopened=await Store.open(path.join(f.dir,'workday.sqlite'));
 try{expect(reopened.get<any>('sources',s.id).chatModelIds).toEqual(['other','plain']);}finally{reopened.close();}
 const backup=await f.service.backup();expect(backup.rows.sources[0].chatModelIds).toEqual(['other','plain']);
 await (f.service as any).validateBackup(backup);
 const file=path.join(f.dir,'backup.json');await fs.writeFile(file,JSON.stringify(await f.service.backup()));f.backup(file);
 const preview=await f.service.call('data.validate',{});const restored=await f.service.call('data.restoreCopy',{token:preview!.token});
 const copy=await Store.open(path.join(restored.path,'workday.sqlite'));
 try{expect(copy.get<any>('sources',s.id)).toMatchObject({chatModelIds:['other','plain'],imageModelIds:['image','other'],enabled:false});}finally{copy.close();}
});

it('removing the default clears only the new-chat default and keeps the original conversation binding',async()=>{
 const f=await setup();
 await f.service.call('settings.defaultModel',{model:f.model});
 let s=(await f.service.call('state.get',{})).sources[0] as any;
 expect(s.chatModelIds).toEqual(['plain']);
 s=await f.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:['other']});
 const state=await f.service.call('state.get',{});
 expect(state.defaultModel).toBeNull();expect(state.conversations.find(c=>c.id===f.chat.id)?.model).toEqual(f.model);
 await f.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:[]});
 expect((await f.service.call('state.get',{})).sources[0]).toMatchObject({chatModelIds:[]});
});

it('keeps selections on refresh without adding newly discovered models and prunes removed or image-only models',async()=>{
 const f=await setup();let s=await f.call('sources.chatModels',{id:f.source.id,expectedVersion:f.source.version,chatModelIds:['plain','other']});
 await f.service.call('settings.defaultModel',{model:f.model});
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{id:'plain'},{id:'other'},{id:'new-model'}]})));
 s=await f.service.call('sources.models',{id:s.id});
 expect(s.chatModelIds).toEqual(['plain','other']);
 s=await f.service.call('sources.save',{id:s.id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:[{...models[1],supportsChat:false},models[2]]});
 expect(s.chatModelIds).toEqual([]);expect((await f.service.call('state.get',{})).defaultModel).toBeNull();
});

it('legacy sources expose only their existing default and an explicit empty list stays empty',async()=>{
 const f=await setup();
 await f.store.transaction(()=>{const {chatModelIds:_,...legacy}=f.store.get<any>('sources',f.source.id);f.store.put('sources',legacy);f.store.put('settings',{id:'default',model:f.model});});
 let state=await f.service.call('state.get',{});
 expect((state.sources[0] as any).chatModelIds).toEqual(['plain']);
 const s=state.sources[0];await f.call('sources.chatModels',{id:s.id,expectedVersion:s.version,chatModelIds:[]});
 state=await f.service.call('state.get',{});expect((state.sources[0] as any).chatModelIds).toEqual([]);expect(state.defaultModel).toBeNull();
});

it('changing the default preserves the previous legacy selection',async()=>{
 const f=await setup();
 await f.store.transaction(()=>{const {chatModelIds:_,...legacy}=f.store.get<any>('sources',f.source.id);f.store.put('sources',legacy);f.store.put('settings',{id:'default',model:f.model});});
 const second=await f.service.call('sources.save',{name:'Second',baseUrl:'https://second.invalid/v1',models:[models[1]]});
 await f.service.call('settings.defaultModel',{model:{sourceId:second.id,modelId:'other'}});
 const state=await f.service.call('state.get',{});
 expect(state.sources.find(s=>s.id===f.source.id)?.chatModelIds).toEqual(['plain']);
 expect(state.sources.find(s=>s.id===second.id)?.chatModelIds).toEqual(['other']);
});

it('rejects malformed chat selection IPC input without changing the source',async()=>{
 const f=await setup();
 for(const chatModelIds of [[''],[42],Array.from({length:101},()=> 'plain')])await expect(f.call('sources.chatModels',{id:f.source.id,expectedVersion:f.source.version,chatModelIds})).rejects.toThrow();
 expect((await f.service.call('state.get',{})).sources[0].version).toBe(f.source.version);
});

it('keeps video and audio registrations independent from each other and existing chat/image bindings',async()=>{
 const f=await setup(),call=f.service.call.bind(f.service);
 const id=f.source.id;
 let s=await call('sources.chatModels',{id,expectedVersion:f.source.version,chatModelIds:['plain']});
 s=await call('sources.imageModels',{id,expectedVersion:s.version,imageModelIds:['image']});
 const configVersion=s.configVersion;
 s=await call('sources.videoModels',{id,expectedVersion:s.version,videoModelIds:['image','plain','image']});
 s=await call('sources.audioModels',{id,expectedVersion:s.version,audioModelIds:['plain','other','plain']});
 expect(s).toMatchObject({configVersion,chatModelIds:['plain'],imageModelIds:['image'],videoModelIds:['image','plain'],audioModelIds:['plain','other']});
 await expect(call('sources.videoModels',{id,expectedVersion:s.version-1,videoModelIds:[]})).rejects.toMatchObject({code:'CONFLICT'});
 await expect(call('sources.audioModels',{id,expectedVersion:s.version,audioModelIds:['missing']})).rejects.toThrow();
 await expect(call('sources.videoModels',{id,expectedVersion:s.version,videoModelIds:['']})).rejects.toThrow();
 s=await call('sources.videoModels',{id,expectedVersion:s.version,videoModelIds:[]});
 expect(s).toMatchObject({videoModelIds:[],audioModelIds:['plain','other']});
});

it('retains only registered video and audio IDs still present after edits and catalog refresh',async()=>{
 const f=await setup(),call=f.service.call.bind(f.service);
 const id=f.source.id;
 let s=await call('sources.videoModels',{id,expectedVersion:f.source.version,videoModelIds:['plain','other','image']});
 s=await call('sources.audioModels',{id,expectedVersion:s.version,audioModelIds:['image','other']});
 s=await call('sources.save',{id,expectedVersion:s.version,name:s.name,baseUrl:s.baseUrl,models:models.slice(0,2)});
 expect(s).toMatchObject({videoModelIds:['plain','other'],audioModelIds:['other']});
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{id:'plain'},{id:'new-model'}]})));
 s=await call('sources.models',{id});
 expect(s).toMatchObject({videoModelIds:['plain'],audioModelIds:[]});
});

it('round-trips video and audio selections, accepts legacy backups and rejects invalid registrations',async()=>{
 const f=await setup(),call=f.service.call.bind(f.service);
 const id=f.source.id;
 const file=path.join(f.dir,'media-backup.json');
 f.backup(file);
 const legacy=await f.service.backup();
 delete legacy.rows.sources[0].audioModelIds;
 delete legacy.rows.sources[0].videoModelIds;
 await fs.writeFile(file,JSON.stringify(legacy));
 expect(await call('data.validate',{})).not.toBeNull();
 const selected={videoModelIds:['other','plain'],audioModelIds:['image']};
 const s=await call('sources.videoModels',{id,expectedVersion:f.source.version,videoModelIds:selected.videoModelIds});
 await call('sources.audioModels',{id,expectedVersion:s.version,audioModelIds:selected.audioModelIds});
 expect((await call('state.get',{})).sources[0]).toMatchObject(selected);
 await call('data.backup',{});
 const preview=await call('data.validate',{});
 const restored=await call('data.restoreCopy',{token:preview!.token});
 const copy=await Store.open(path.join(restored.path,'workday.sqlite'));
 try{expect(copy.get('sources',id)).toMatchObject({...selected,enabled:false});}finally{copy.close();}
 for(const invalid of [{videoModelIds:['unknown']},{audioModelIds:['plain','plain']}]){
  const backup=await f.service.backup();
  Object.assign(backup.rows.sources[0],invalid);
  await fs.writeFile(file,JSON.stringify(backup));
  await expect(call('data.validate',{})).rejects.toThrow();
 }
});
