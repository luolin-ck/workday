import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Credentials} from '../../src/main/storage/credentials';
import {Store,atomicWrite} from '../../src/main/storage/store';
import {AppService} from '../../src/main/service';
import {OPERATIONS} from '../../src/shared/api';
const cleanup:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllGlobals();for(const fn of cleanup.splice(0).reverse())await fn();});
async function fixture(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'wd-credential-service-')),sid=randomUUID(),mid=randomUUID(),connectionId=randomUUID();let fail=false;
 const legacy={['source:'+sid]:'OLD_SOURCE',['mcp:'+mid]:'OLD_MCP','git:github':JSON.stringify({connectionId,secret:'OLD_GIT'})};
 await fs.writeFile(path.join(dir,'credentials.json'),JSON.stringify(Object.fromEntries(Object.entries(legacy).map(([k,v])=>[k,Buffer.from(v).toString('base64')]))),{mode:0o600});
 const crypto={isEncryptionAvailable:vi.fn(()=>true),encryptString:vi.fn((s:string)=>Buffer.from(s)),decryptString:vi.fn((b:Buffer)=>b.toString())},credentials=new Credentials(path.join(dir,'credentials.json'),crypto);await credentials.init();
 const store=await Store.open(path.join(dir,'workday.sqlite'),async(file,data)=>{if(fail)throw Error('synthetic business failure');await atomicWrite(file,data);});
 const base={version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 const source={...base,id:sid,name:'Synthetic',baseUrl:'https://fixture.invalid/v1',models:[{id:'fixture',name:'Fixture',supportsTools:false}],configVersion:1,enabled:true,credentialConfigured:true,testedAt:null,testStatus:null};
 const mcp={...base,id:mid,name:'Synthetic MCP',transport:'http',url:'https://fixture.invalid/mcp',command:'',args:[],configVersion:1,enabled:false,ownerPluginId:null,credentialConfigured:true,tools:[],resources:[],prompts:[],discoveredAt:null};
 await store.transaction(()=>{store.put('sources',source);store.put('mcpServers',mcp);store.put('settings',{id:'git-account',provider:'github',connectionId,accountId:7,login:'synthetic',credentialConfigured:true});});
 const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,saveBackup:async()=>null,openBackup:async()=>null,openExternal:async()=>{},openDirectory:async()=>{}},dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});return {dir,sid,mid,source,mcp,connectionId,credentials,crypto,store,service,fail:(v:boolean)=>fail=v};
}
it('source and MCP edits roll back opaque legacy values without system reads',async()=>{
 const f=await fixture();
 for(const [op,payload,key] of [['sources.save',{id:f.sid,expectedVersion:1,name:f.source.name,baseUrl:f.source.baseUrl,models:f.source.models,secret:'NEW_SOURCE'},'source:'+f.sid],['mcp.save',{id:f.mid,expectedVersion:1,name:f.mcp.name,transport:'http',url:f.mcp.url,command:'',args:[],secret:'NEW_MCP'},'mcp:'+f.mid]] as const){
  f.fail(true);await expect(f.service.call(op as any,payload)).rejects.toThrow();f.fail(false);expect(f.credentials.configured(key)).toBe(true);expect(f.crypto.decryptString).not.toHaveBeenCalled();
  await f.service.call(op as any,payload);expect(f.credentials.get(key)).toMatch(/^NEW_/);
 }
 const result=await f.service.call('credentials.importLegacy' as any,{});expect(result).toMatchObject({imported:1,pending:0});expect(f.credentials.get('source:'+f.sid)).toBe('NEW_SOURCE');expect(f.credentials.get('mcp:'+f.mid)).toBe('NEW_MCP');
});
it('Git replacement and disconnect use opaque rollback; a deleted old key is never imported',async()=>{
 const f=await fixture();vi.stubGlobal('fetch',vi.fn(async()=>Response.json({id:8,login:'replacement'})));
 f.fail(true);await expect(f.service.call('git.connect',{secret:'NEW_GIT'})).rejects.toThrow();await expect(f.service.call('git.disconnect',{connectionId:f.connectionId})).rejects.toThrow();f.fail(false);expect(f.crypto.decryptString).not.toHaveBeenCalled();
 const account=await f.service.call('git.connect',{secret:'NEW_GIT'});expect(JSON.parse(f.credentials.get('git:github')).secret).toBe('NEW_GIT');await f.service.call('git.disconnect',{connectionId:account.connectionId});
 await f.service.call('credentials.importLegacy' as any,{});expect(f.credentials.get('git:github')).toBe('');
});
it('only explicit migration reads OS storage; state and ordinary backup contain no secret or credential files',async()=>{
 const f=await fixture();expect((await f.service.call('credentials.status' as any,{}))).toEqual({pending:3});await f.service.call('state.get',{});const backup=await f.service.backup();expect(f.crypto.decryptString).not.toHaveBeenCalled();
 expect(JSON.stringify(backup)).not.toMatch(/OLD_SOURCE|OLD_MCP|OLD_GIT|master-key|credentials-private|credentials\.json|rollback\.json/);
 expect(OPERATIONS.some(op=>op.startsWith('security.keychain.'))).toBe(false);expect((await f.service.call('credentials.importLegacy' as any,{}))).toEqual({imported:3,pending:0});
 expect(JSON.stringify([await f.service.call('state.get',{}),await f.service.backup()])).not.toMatch(/OLD_SOURCE|OLD_MCP|OLD_GIT|master-key|credentials-private|credentials\.json|rollback\.json/);
});

it.each(['journal','installed','committed'] as const)('recovers the matching credential and business record after interruption at %s',async phase=>{
 const f=await fixture(),key='source:'+f.sid;
 await f.credentials.set(key,'ORIGINAL');
 const copy=await fs.mkdtemp(path.join(os.tmpdir(),'wd-interrupted-'));
 cleanup.push(()=>fs.rm(copy,{recursive:true,force:true}));
 const vault=path.join(f.dir,'credentials-private');
 let captured=false;
 const capture=async()=>{
  if(captured)return;captured=true;
  await fs.copyFile(f.store.file,path.join(copy,'workday.sqlite'));
  await fs.cp(vault,path.join(copy,'credentials-private'),{recursive:true});
 };
 const rename=fs.rename,remove=fs.rm;
 vi.spyOn(fs,'rename').mockImplementation(async(from,to)=>{
  await rename(from,to);
  if(phase==='journal'&&to===path.join(vault,'rollback.json')||phase==='installed'&&to===path.join(vault,'credentials-v1.json'))await capture();
 });
 vi.spyOn(fs,'rm').mockImplementation(async(target,options)=>{
  if(phase==='committed'&&target===path.join(vault,'rollback.json'))await capture();
  await remove(target,options);
 });
 await f.service.call('sources.save',{id:f.sid,expectedVersion:1,name:'Changed',baseUrl:f.source.baseUrl,models:f.source.models,secret:'REPLACEMENT'});
 expect(captured).toBe(true);
 const db=await Store.open(path.join(copy,'workday.sqlite'));
 try{
  const c=new Credentials(path.join(copy,'credentials.json'),f.crypto);
  await c.init({store:db,allowOffline:true});
  expect(c.get(key)).toBe(phase==='committed'?'REPLACEMENT':'ORIGINAL');
  expect(db.get<any>('sources',f.sid).name).toBe(phase==='committed'?'Changed':'Synthetic');
  await expect(fs.stat(path.join(copy,'credentials-private','rollback.json'))).rejects.toHaveProperty('code','ENOENT');
 }finally{db.close();}
});

it('opens local data and exports a usable backup while an ambiguous older credential transaction is preserved',async()=>{
 const f=await fixture(),key='source:'+f.sid,vault=path.join(f.dir,'credentials-private');
 await f.credentials.set(key,'BEFORE');
 const previous=await fs.readFile(path.join(vault,'credentials-v1.json'));
 await f.credentials.set(key,'AFTER');
 const current=await fs.readFile(path.join(vault,'credentials-v1.json'));
 await fs.writeFile(path.join(vault,'rollback.json'),previous,{mode:0o600});
 const locked=new Credentials(path.join(f.dir,'credentials.json'),f.crypto);
 await locked.init({store:f.store,allowOffline:true});
 const file=path.join(f.dir,'offline-backup.json');
 const offline=new AppService(f.store,locked,{saveBackup:async()=>file,openBackup:async()=>file} as any,f.dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
 try{
  expect((await offline.call('credentials.status',{})).recovery).toContain('本地');
  expect((await offline.call('state.get',{})).sources[0].credentialConfigured).toBe(false);
  expect(()=>locked.get(key)).toThrow();
  await offline.call('data.backup',{});expect(await offline.call('data.validate',{})).toBeTruthy();
  expect(await fs.readFile(path.join(vault,'credentials-v1.json'))).toEqual(current);
  expect(await fs.readFile(path.join(vault,'rollback.json'))).toEqual(previous);
 }finally{await offline.dispose();}
});
