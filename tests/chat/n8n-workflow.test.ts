import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fixture} from '../fixtures/chat-service';
const fake=createRequire(import.meta.url)('../../scripts/fixtures/n8n-server.cjs');
const close:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of close.splice(0))await fn()});

async function setup(){
 const f=await fixture();
 const server=await fake();close.push(server.close);
 const service=f.service;
 const m=await service.call('mcp.save',{transport:'http',name:'Test',url:server.url,command:'',args:[],secret:'synthetic-only'});
 const enabled=await service.call('mcp.toggle',{id:m.id,expectedVersion:m.version,enabled:true});
 const scope={conversationId:f.chat.id,projectId:null};
 const target={...scope,serverId:m.id,serverVersion:enabled.version};
 const search=()=>service.call('workflow.n8nSearch',{...target,query:''});
 const bind=(previous:string|null=null)=>service.call('workflow.n8nBind',{...target,workflowId:'flow1',previous});
 const preview=(bindingId:string)=>service.call('workflow.n8nPreview',{...scope,bindingId,input:'ONLY THIS'});
 const run=(ticket:string,bindingId:string)=>service.call('workflow.n8nRun',{...scope,bindingId,ticket,confirmed:true});
 return {f,service,server,scope,target,search,bind,preview,run};
}

it('searches the configured instance, binds the published graph, explicitly starts once, then checks status',async()=>{
 const {f,service,server,scope,search,bind,preview,run}=await setup();
 expect(server.calls).toEqual([]);
 const entries=await search();
 expect(entries).toEqual([{id:'flow1',name:'Synthetic',available:true,active:true},{id:'flow2',name:'Preview',active:false,available:false}]);
 const pin=await bind();
 expect(pin).toMatchObject({version:'v1',trigger:'Published chat',dependencies:expect.arrayContaining(['n8n-nodes-base.httpRequest'])});
 expect(JSON.stringify(pin)).not.toMatch(/IGNORE|Synthetic secret|draft-only/);
 const p=await preview(pin.id);
 expect(p.input).toBe('ONLY THIS');
 expect(server.runs()).toHaveLength(0);
 await expect(service.call('workflow.n8nRun',{...scope,bindingId:pin.id,ticket:p.ticket,confirmed:false})).rejects.toThrow();
 await expect(service.call('workflow.n8nRun',{...scope,bindingId:pin.id,ticket:p.ticket,confirmed:true,input:'changed'})).rejects.toThrow();
 const executed=await Promise.allSettled([run(p.ticket,pin.id),run(p.ticket,pin.id)]);
 expect(executed.filter(x=>x.status==='fulfilled').map(x=>x.value)).toEqual([{executionId:'123',status:'started'}]);
 expect(server.runs()).toEqual([{name:'execute_workflow',arguments:{workflowId:'flow1',triggerNodeName:'Published chat',executionMode:'production',inputs:{type:'chat',chatInput:'ONLY THIS'}}}]);
 expect(await service.call('workflow.n8nStatus',{...scope,bindingId:pin.id})).toEqual({executionId:'123',status:'success'});
 expect(server.calls.at(-1).arguments).toEqual({workflowId:'flow1',executionId:'123',includeData:false});
 expect(server.errors).toEqual([]);
 expect(f.store.list('requests')).toEqual([]);expect(f.host.turns).toHaveLength(0);
 expect(JSON.stringify(await service.call('state.get',{}))).not.toContain('synthetic-only');
});

it('rejects unapproved tools, archived workflows, missing permissions, draft and partial releases',async()=>{
 const {bind,server}=await setup();
 for(const change of [{canExecute:false},{active:false},{isArchived:true},{publicationStatus:{status:'partial',liveVersionId:'v1'}},{activeVersionId:null},{activeVersion:null},{id:'other'}]){
  server.patch=change;
  await expect(bind()).rejects.toThrow(/权限|发布|归档|匹配|版本/);
 }
 server.patch={};server.incompatible=true;
 await expect(bind()).rejects.toThrow(/工具|兼容/);
 expect(server.runs()).toHaveLength(0);
});
it('invalidates approval on cancel, scope change, expiry, replacement, release and disabled connection',async()=>{
 const {service,scope,bind,preview,run,server,target}=await setup();
 const a=await bind(),p=await preview(a.id);
 await service.call('workflow.n8nCancel',{...scope,bindingId:a.id,ticket:p.ticket});
 await expect(run(p.ticket,a.id)).rejects.toThrow();
 await expect(service.call('workflow.n8nPreview',{...scope,conversationId:randomUUID(),bindingId:a.id,input:'x'})).rejects.toThrow();
 const stale=await preview(a.id);
 vi.spyOn(Date,'now').mockReturnValueOnce(Date.now()+180000);
 await expect(run(stale.ticket,a.id)).rejects.toThrow();
 vi.restoreAllMocks();
 const q=await preview(a.id);
 const b=await bind(a.id);
 await expect(run(q.ticket,a.id)).rejects.toThrow();
 await service.call('workflow.n8nRelease',{...scope,bindingId:b.id});
 await expect(preview(b.id)).rejects.toThrow();
 const c=await bind(),r=await preview(c.id);
 await service.call('mcp.toggle',{id:target.serverId,expectedVersion:target.serverVersion,enabled:false});
 await expect(run(r.ticket,c.id)).rejects.toThrow();
 expect(server.runs()).toHaveLength(0);
});
it('checks publication and tool identity again after preview, never sends on drift',async()=>{
 const {server,bind,preview,run}=await setup();
 const a=await bind();
 for(const change of [{activeVersionId:'v2'},{canExecute:false},{name:'renamed'}]){
  const p=await preview(a.id);server.patch=change;
  await expect(run(p.ticket,a.id)).rejects.toThrow();server.patch={};
 }
 const p=await preview(a.id);server.incompatible=true;
 await expect(run(p.ticket,a.id)).rejects.toThrow();
 expect(server.runs()).toHaveLength(0);
});
it('redacts errors, refuses cross-execution results and never retries ambiguous execution',async()=>{
 const {server,scope,service,bind,preview,run}=await setup();
 const a=await bind(),p=await preview(a.id);
 server.fail=true;
 await expect(run(p.ticket,a.id)).rejects.toThrow(/结果未知/);
 await expect(run(p.ticket,a.id)).rejects.toThrow();
 expect(server.runs()).toHaveLength(1);
 expect((await service.call('workflow.n8nCurrent',scope))?.uncertain).toBe(true);
 await expect(preview(a.id)).rejects.toThrow(/结果未知/);
 await service.call('workflow.n8nRelease',{...scope,bindingId:a.id});
 const b=await bind();
 server.fail=false;await run((await preview(b.id)).ticket,b.id);
 server.wrongReceipt=true;
 await expect(service.call('workflow.n8nStatus',{...scope,bindingId:b.id})).rejects.toThrow(/匹配/);
});
it('prevents generic read grants, credential carryover and unauthenticated access',async()=>{
 const {service,server,target,scope}=await setup();
 const s=(await service.call('state.get',{})).mcpServers[0];
 await expect(service.call('grants.save',{mcpId:s.id,configVersion:s.configVersion,scopeType:'conversation',scopeId:scope.conversationId,capabilityType:'tool',capabilityName:'execute_workflow',readOnly:true,allowedSchema:{}})).rejects.toThrow(/单次|工作流/);
 const base={transport:'http',command:'',args:[],name:'other'} as const;
 await expect(service.call('mcp.save',{...base,id:s.id,expectedVersion:target.serverVersion,url:'https://other.invalid/mcp-server/http'})).rejects.toThrow(/密钥/);
 const missing=await service.call('mcp.save',{...base,url:server.url});
 const enabled=await service.call('mcp.toggle',{id:missing.id,expectedVersion:missing.version,enabled:true});
 await expect(service.call('workflow.n8nSearch',{...scope,serverId:missing.id,serverVersion:enabled.version,query:''})).rejects.toThrow(/凭据|密钥/);
 expect(server.calls).toHaveLength(0);
});

it('refuses incompatible tool schemas and inconsistent published records before sending input',async()=>{
 const {server,bind,run,preview}=await setup();
 server.patch={activeVersion:{sameAsDraft:true},versionId:'v1',nodes:[{type:'@n8n/n8n-nodes-langchain.chatTrigger',name:'Chat'}],connections:{}};
 const pin=await bind();
 expect(pin).toMatchObject({trigger:'Chat',hasDraft:false});
 server.badSchema=true;
 const p=await preview(pin.id);
 await expect(run(p.ticket,pin.id)).rejects.toThrow(/兼容|变化/);
 await expect(bind(pin.id)).rejects.toThrow(/兼容/);
 server.badSchema=false;
 server.patch={activeVersion:{sameAsDraft:true,versionId:'other'}};
 await expect(bind(pin.id)).rejects.toThrow(/版本/);
 expect(server.runs()).toHaveLength(0);
});

it('rejects credential reflection, bad auth and redirects without background GET or another host',async()=>{
 const {server,search,bind}=await setup();
 server.patch={name:'leaked synthetic-only'};
 await expect(bind()).rejects.toThrow(/凭据|敏感/);
 server.patch={};
 server.redirect=true;
 await expect(search()).rejects.toThrow();
 expect(server.errors).toEqual([]);
 expect(server.outside).toBe(0);
 server.redirect=false;server.authFail=true;
 await expect(search()).rejects.toThrow(/认证/);
 expect(server.runs()).toHaveLength(0);
});

it('keeps local preview offline and requires live authorization after every async boundary',async()=>{
 const {server,preview,scope,run,service,bind,target}=await setup();
 const a=await bind(),count=server.calls.length;
 const {ticket}=await preview(a.id);
 expect(server.calls.length).toBe(count);
 server.beforeDetail=()=>service.call('mcp.toggle',{id:target.serverId,expectedVersion:target.serverVersion,enabled:false});
 await expect(run(ticket,a.id)).rejects.toThrow();
 expect(server.runs()).toHaveLength(0);
 await service.call('workflow.n8nRelease',{...scope,bindingId:a.id});
});

it('refuses disabled instances, untrusted paths and cross-project or archived chats locally',async()=>{
 const {f,server,service,scope,target,search}=await setup();
 const ask=(extra:object)=>service.call('workflow.n8nSearch',{...target,query:'',...extra});
 await expect(ask({serverVersion:target.serverVersion+1})).rejects.toThrow();
 await expect(ask({projectId:randomUUID()})).rejects.toThrow();
 await expect(ask({query:'x',input:'not allowed'})).rejects.toThrow();
 const other=await service.call('mcp.save',{transport:'http',command:'',args:[],name:'generic',url:new URL('/mcp',server.url).href,secret:'synthetic-only'});
 const enabled=await service.call('mcp.toggle',{id:other.id,expectedVersion:other.version,enabled:true});
 await expect(ask({serverId:other.id,serverVersion:enabled.version})).rejects.toThrow(/独立/);
 await f.store.transaction(()=>f.store.put('conversations',{...f.chat,id:scope.conversationId,archived:true}));
 await expect(search()).rejects.toThrow(/普通对话/);
 expect(server.calls).toHaveLength(0);
});

it('blocks a historical read-only grant for the same n8n endpoint without rewriting it',async()=>{
 const {f,service,server,scope}=await setup();
 const m=(await service.call('state.get',{})).mcpServers[0];
 const name='execute_workflow';
 const grant={id:randomUUID(),version:1,mcpId:m.id,configVersion:m.configVersion,scopeType:'conversation',scopeId:scope.conversationId,capabilityType:'tool',capabilityName:name,allowedSchema:{},readOnly:true,revoked:false};
 await f.store.transaction(()=>{
  f.store.put('mcpServers',{...m,tools:[{name,inputSchema:{type:'object'}}]});
  f.store.put('grants',grant);
 });
 await expect(service.call('mcp.call',{id:m.id,scopeType:'conversation',scopeId:scope.conversationId,name,arguments:{}})).rejects.toThrow(/工作流/);
 expect(f.store.get('grants',grant.id)).toEqual(grant);
 expect(server.calls).toHaveLength(0);
});

it('handles POST event streams, checks typed search, and separates start from completion',async()=>{
 const {service,server,scope,search,target,bind,preview,run}=await setup();
 server.sse=true;
 await search();
 await service.call('workflow.n8nSearch',{...target,query:' explicit search '});
 expect(server.calls[1]).toEqual({name:'search_workflows',arguments:{limit:20,query:'explicit search'}});
 const pin=await bind(),p=await preview(pin.id);
 const ref={...scope,bindingId:pin.id};
 await run(p.ticket,pin.id);
 await expect(preview(pin.id)).rejects.toThrow(/尚未结束/);
 await expect(bind(pin.id)).rejects.toThrow(/尚未结束/);
 expect((await service.call('workflow.n8nCurrent',scope))?.receipt?.status).toBe('started');
 await service.call('workflow.n8nStatus',ref);
 await preview(pin.id);
 expect(server.runs().length).toBe(1);
 expect(server.outside).toBe(0);
});
it('exposes the binding target identity for paused/changed connection indicators',async()=>{
 const {target,bind}=await setup();
 expect(await bind()).toMatchObject({serverId:target.serverId,serverVersion:target.serverVersion});
});

it('refuses a private MCP address before discovery or preview, with no extra instance requests',async()=>{
 const {service,server,scope,target,bind}=await setup();
 const link='https://fixture.invalid/mcp/server/SYNTHETIC_PRIVATE_ADDRESS/mcp';
 await expect(service.call('workflow.n8nSearch',{...target,query:link})).rejects.toThrow('地址不安全');
 expect(server.calls).toEqual([]);
 const pin=await bind(),count=server.calls.length;
 await expect(service.call('workflow.n8nPreview',{...scope,bindingId:pin.id,input:link})).rejects.toThrow('地址不安全');
 expect(server.calls).toHaveLength(count);
 expect(server.runs()).toHaveLength(0);
 expect(JSON.stringify(server.calls)).not.toContain('SYNTHETIC_PRIVATE_ADDRESS');
});

it('refuses a private URL returned in the workflow name before binding or echoing it',async()=>{
 const {service,scope,server,bind}=await setup();
 server.patch={name:'https://fixture.invalid/mcp/server/SYNTHETIC_PRIVATE_ADDRESS/sse'};
 await expect(bind()).rejects.toThrow('疑似含凭据');
 expect(await service.call('workflow.n8nCurrent',scope)).toBeNull();
 expect(server.runs()).toHaveLength(0);
});
