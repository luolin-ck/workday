import {it,expect,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import {Store} from '../../src/main/storage/store';
import path from 'node:path';

it('registers image models immediately, deduplicates, validates versions and persists a distinct primary/fallback',async()=>{
 const f=await fixture();let s=(await f.service.call('state.get',{})).sources[0];
 const call=(operation:string,input:unknown)=>f.service.call(operation as any,input as any) as Promise<any>;
 s=await call('sources.imageModels',{id:s.id,expectedVersion:s.version,imageModelIds:['plain','plain']});
 expect(s.imageModelIds).toEqual(['plain']);
 await expect(call('sources.imageModels',{id:s.id,expectedVersion:s.version-1,imageModelIds:[]})).rejects.toThrow();
 await expect(call('sources.imageModels',{id:s.id,expectedVersion:s.version,imageModelIds:['missing']})).rejects.toThrow();
 const p={primary:f.model,fallback:null};expect(await call('settings.imageGeneration',p)).toEqual(p);
 await expect(call('settings.imageGeneration',{primary:f.model,fallback:f.model})).rejects.toThrow();
 await expect(call('settings.imageGeneration',{primary:null,fallback:f.model})).rejects.toThrow();
 const reopened=await Store.open(path.join(f.dir,'workday.sqlite'));expect(reopened.get<any>('settings','image-generation')).toMatchObject(p);reopened.close();
 const backup=await f.service.backup();expect(backup.rows.settings).toContainEqual({id:'image-generation',...p});expect(backup.rows.sources[0].imageModelIds).toEqual(['plain']);
 await (f.service as any).validateBackup(backup);
 await call('sources.imageModels',{id:s.id,expectedVersion:s.version,imageModelIds:[]});
 expect((await f.service.call('state.get',{}) as any).imageGeneration).toEqual({primary:null,fallback:null});
});

it('keeps independently named sources valid and clears a removed model without promoting fallback',async()=>{
 const f=await fixture();const call=(o:string,p:unknown)=>f.service.call(o as any,p as any) as Promise<any>;
 let a=(await f.service.call('state.get',{})).sources[0];a=await call('sources.imageModels',{id:a.id,expectedVersion:a.version,imageModelIds:['plain']});
 let b=await f.service.call('sources.save',{name:'Images B',baseUrl:'https://images.invalid/v1',models:[{id:'plain',name:'plain',supportsTools:false}]});b=await call('sources.imageModels',{id:b.id,expectedVersion:b.version,imageModelIds:['plain']});
 const fallback={sourceId:b.id,modelId:'plain'};await call('settings.imageGeneration',{primary:f.model,fallback});
 await f.service.call('sources.save',{id:a.id,expectedVersion:a.version,name:a.name,baseUrl:a.baseUrl,models:[]});
 expect((await f.service.call('state.get',{}) as any).imageGeneration).toEqual({primary:null,fallback:null});
});

it('keeps fetched official image-only models out of chat eligibility and old configurations compatible',async()=>{
 const f=await fixture();const s=await f.service.call('sources.save',{name:'Official',baseUrl:'https://api.openai.com/v1',secret:'synthetic-image-key',models:[]});
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[{id:'gpt-4.1'},{id:'gpt-image-2'},{id:'tts-1'}]})));
 const catalog=await f.service.call('sources.models',{id:s.id});
 expect(catalog.models).toContainEqual(expect.objectContaining({id:'gpt-image-2',supportsChat:false}));
 expect(catalog.models.some(m=>m.id==='tts-1')).toBe(false);
 expect((await f.service.call('state.get',{}) as any).imageGeneration).toEqual({primary:null,fallback:null});
});

it('reserves a place for image models when a previous official chat catalog is full',async()=>{const f=await fixture();const models=Array.from({length:100},(_,i)=>({id:`gpt-5-fixture-${i}`,name:`Alias ${i}`,supportsTools:false}));const s=await f.service.call('sources.save',{name:'Full official',baseUrl:'https://api.openai.com/v1',secret:'synthetic-key',models});vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:[...models.map(m=>({id:m.id})),{id:'gpt-image-2'}]})));const catalog=await f.service.call('sources.models',{id:s.id});expect(catalog.models).toHaveLength(100);expect(catalog.models).toContainEqual(expect.objectContaining({id:'gpt-image-2',supportsChat:false}));expect(catalog.models.find(m=>m.id==='gpt-5-fixture-0')?.name).toBe('Alias 0');});
