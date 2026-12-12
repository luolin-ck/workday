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
