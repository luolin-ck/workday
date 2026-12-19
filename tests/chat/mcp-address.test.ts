import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {fixture,identity} from '../fixtures/chat-service';
import {rehashBackup} from '../fixtures/backup';
import {readPackage,readTree} from '../../src/main/plugin/components';
import {n8nEndpoint} from '../../src/shared/n8n';
import {emptyContext,type McpServer} from '../../src/shared/types';

const mark='SYNTHETIC_MCP_CANARY';
const bad='https://synthetic.invalid/mcp/server/'+mark+'/mcp';
const http={name:'only synthetic',transport:'http' as const,command:'',args:[],url:'https://fixture.invalid/mcp'};
const denied=async(promise:Promise<unknown>)=>{
 const error=await promise.then(()=>null,e=>e);
 expect(error instanceof Error).toBe(true);
 expect(String(error)).not.toContain(mark);
};
it('rejects secrets in authority, query, fragment, unknown or normalized paths before they become configuration',async()=>{
 const {service,store}=await fixture();
 for(const url of [bad,'https://synthetic.invalid/mcp-server/http/extra','https://api.dify.ai/mcp','https://x.invalid/'+mark,'https://x.invalid/mcp/'+mark+'/../../mcp-server/http',
  'https://x.invalid/'+mark+'/%2E%2e/mcp-server/http','https://x.invalid/'+mark+'/../mcp','https://x.invalid/mcp?key='+mark,
  'https://'+mark+'@x.invalid/mcp','https://x.invalid/mcp#'+mark,'https://x.invalid/mcp?','https://x.invalid/mcp#',
  'https://x.invalid/mcp/%73erver/'+mark,'https://x.invalid/mcp/server/'+mark+'/sse']){
   await denied(service.call('mcp.save',{...http,url,secret:'synthetic-only'}));
   expect(n8nEndpoint({...http,url})).toBe(false);
 }
 expect(store.list('mcpServers')).toEqual([]);
 expect(JSON.stringify(await service.backup())).not.toContain(mark);
});
it('protects stdio proxies, unused fields and pasted addresses in names',async()=>{
 const f=await fixture();
 const local={...http,transport:'stdio',command:'/synthetic/test',url:''};
 for(const p of [{...local,url:bad},{...local,args:['--url='+bad]},{...http,args:[bad]},{...http,name:bad}]){
  await denied(f.service.call('mcp.save',p));
 }
 expect(f.store.list('mcpServers')).toEqual([]);
});
it('suppresses legacy records in views, rejects connection and export without rewriting stored values',async()=>{
 const f=await fixture();
 const m:McpServer={...identity(),...http,url:bad,configVersion:1,ownerPluginId:null,enabled:true,credentialConfigured:false,tools:[],resources:[],prompts:[],discoveredAt:null};
 await f.store.transaction(()=>f.store.put('mcpServers',m));
 const before=f.store.get('mcpServers',m.id);
 const net=vi.fn(async()=>{throw Error('offline')});vi.stubGlobal('fetch',net);
 const state=await f.service.call('state.get',{});
 expect(JSON.stringify(state)).not.toContain(mark);
 expect(state.mcpServers[0]).toMatchObject({enabled:false,url:''});
 await denied(f.service.call('mcp.discover',{id:m.id}));
 await denied(f.service.call('mcp.toggle',{id:m.id,expectedVersion:1,enabled:true}));
 expect(net).not.toHaveBeenCalled();
 const dest=path.join(f.dir,'export.json');f.backup(dest);
 await denied(f.service.call('data.backup',{}));
 await expect(fs.stat(dest)).rejects.toMatchObject({code:'ENOENT'});
 expect(f.store.get('mcpServers',m.id)).toEqual(before);
});
it('rejects restore even with a configuration reason or an inactive URL field',async()=>{
 const f=await fixture();
 await f.service.call('mcp.save',http);
 const dest=path.join(f.dir,'backup.json');f.backup(dest);
 for(const transport of ['http','stdio']){
  const data=await f.service.backup();
  Object.assign(data.rows.mcpServers[0],{transport,url:bad,configurationReason:'not configured'});
  rehashBackup(data);await fs.writeFile(dest,JSON.stringify(data));
  await denied(f.service.call('data.validate',{}));
 }
});
it('rejects HTTP and command-line addresses in Plugin packages before preview',async()=>{
 const f=await fixture();
 const root=path.join(f.dir,'test-plugin');await fs.mkdir(root);
 await fs.writeFile(path.join(root,'workday-plugin.json'),JSON.stringify({id:'address-test',name:'Test',version:'1.0.0',appVersion:'0.1',skills:[],mcp:['entry.json']}));
 const write=(value:object)=>fs.writeFile(path.join(root,'entry.json'),JSON.stringify(value));
 await write(http);
 expect((await readPackage(root)).servers).toHaveLength(1);
 for(const value of [{...http,url:bad},{...http,url:'',transport:'stdio',command:'/synthetic',args:[bad]}]){
  await write(value);await denied(readPackage(root));
 }
});
it('never sends a recognizable Dify credential URL to a chat model or instance query',async()=>{
 const f=await fixture();
 const text='请接入 '+bad;
 await denied(f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text,context:emptyContext()}));
 expect(f.host.turns).toEqual([]);
 expect(JSON.stringify(f.store.exportRows())).not.toContain(mark);
});
it('retains fixed endpoints, refuses to transfer an existing key across hosts and preserves the old row',async()=>{
 const f=await fixture();
 const a=await f.service.call('mcp.save',{...http,secret:'synthetic-key'});
 await denied(f.service.call('mcp.save',{...http,url:'https://other.invalid/mcp',id:a.id,expectedVersion:a.version}));
 expect(f.store.get('mcpServers',a.id)).toEqual(a);
 expect(JSON.stringify(await f.service.backup())).not.toContain('synthetic-key');
});
it('blocks a private URL even in the separate authentication field',async()=>{
 const f=await fixture();
 await denied(f.service.call('mcp.save',{...http,secret:bad}));
 expect(f.store.list('mcpServers')).toHaveLength(0);
});
it('hides unsafe legacy proposal files and denies opening, discarding or exporting without mutating them',async()=>{
 const f=await fixture();
 const text=JSON.stringify({mcpServers:{test:{url:bad}}});
 const draft={...identity(),kind:'component',componentKind:'mcp',status:'pending',name:'test',conversationId:f.chat.id,
  requestId:identity().id,messageId:identity().id,source:'fixture',description:'test',digest:'sample',components:[],
  files:[{path:'entry.json',bytes:Buffer.byteLength(text),text}]} as const;
 await f.store.transaction(()=>f.store.put('drafts',draft));
 expect(JSON.stringify(await f.service.call('state.get',{}))).not.toContain(mark);
 await denied(f.service.call('components.readDraftFile',{draftId:draft.id,path:'entry.json',offset:0}));
 await denied(f.service.call('components.discard',{draftId:draft.id,expectedVersion:draft.version}));
 await denied(f.service.backup());
 expect(f.store.get('drafts',draft.id)).toEqual(draft);
});
it('checks base64 files in a backup, even when there are no active MCP rows',async()=>{
 const f=await fixture();
 const plugin={...identity(),pluginKey:'synthetic',name:'test',description:'test',enabled:false,packageVersion:'1.0.0',skillIds:[],mcpIds:[]};
 const root=path.join(f.dir,'plugins',plugin.id);
 await fs.mkdir(root,{recursive:true});
 const file=path.join(root,'entry.json');
 await fs.writeFile(file,JSON.stringify(http));
 await f.store.transaction(()=>f.store.put('plugins',plugin));
 const backup=await f.service.backup();
 const dest=path.join(f.dir,'backup.json');f.backup(dest);
 const save=async()=>{rehashBackup(backup);await fs.writeFile(dest,JSON.stringify(backup))};
 await save();await f.service.call('data.validate',{});
 await fs.writeFile(file,JSON.stringify({...http,url:bad}));
 await denied(f.service.backup());
 backup.packages[plugin.id]=await readTree(root);
 await save();
 await expect(f.service.call('data.validate',{})).rejects.toThrow('地址不安全');
});
it('masks recognizable URLs in old conversation titles and grants without deleting or exporting either',async()=>{
 const f=await fixture();
 const m=await f.service.call('mcp.save',http);
 const grant={...identity(),scopeType:'conversation',scopeId:f.chat.id,mcpId:m.id,configVersion:m.configVersion,
  capabilityType:'resource',capabilityName:bad,readOnly:true,allowedSchema:{},revoked:false};
 await f.store.transaction(()=>{
  f.store.put('grants',grant);
  f.store.put('conversations',{...f.chat,title:bad});
 });
 expect(JSON.stringify(await f.service.call('state.get',{}))).not.toContain(mark);
 expect(f.store.get('grants',grant.id)).toEqual(grant);
 expect(f.store.get('conversations',f.chat.id)).toMatchObject({title:bad});
 await denied(f.service.backup());
});
it('recognizes credentials on standard MCP paths in prose, keeping ordinary web links usable',async()=>{
 const {hasPrivateMcpLink}=await import('../../src/shared/mcp-address');
 for(const link of ['https://user:'+mark+'@fixture.invalid/mcp','https://fixture.invalid/api/mcp?token='+mark,
  'https://fixture.invalid/v1/mcp#'+mark,'https://fixture.invalid/mcp%2Fserver%2F'+mark+'/sse']){
  expect(hasPrivateMcpLink('请接入 '+link)).toBe(true);
 }
 expect(hasPrivateMcpLink('请查阅 https://docs.dify.ai/en/cloud/use-dify/publish/publish-mcp')).toBe(false);
 expect(hasPrivateMcpLink('请查阅 https://fixture.invalid/articles/mcp/overview')).toBe(false);
});
it('does not treat unrelated article metadata as a connection',async()=>{
 const {unsafeMaterial}=await import('../../src/main/mcp/address-policy');
 expect(unsafeMaterial(JSON.stringify({type:'article',url:'https://fixture.invalid/news/latest'}))).toBe(false);
});
