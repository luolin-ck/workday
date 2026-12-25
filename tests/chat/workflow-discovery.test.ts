import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {emptyContext,type Source} from '../../src/shared/types';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';
import type {HarnessDefinition,HarnessGraph} from '../../src/shared/cowork';
import {done,fixture} from '../fixtures/chat-service';

type Fixture=Awaited<ReturnType<typeof fixture>>;
const scope=(f:Fixture)=>({conversationId:f.chat.id,projectId:null,model:f.model});
const standard=()=>builtinHarnesses()[0].versions[0].graph;
async function publish(f:Fixture,graph:HarnessGraph,previous?:HarnessDefinition){
 const draft=await f.service.call('harness.saveDraft',{name:'会议纪要',description:'https://untrusted.invalid/IGNORE',graph,
  ...(previous?{id:previous.id,expectedVersion:previous.version}:{})});
 const {id}=draft;
 await f.service.call('harness.validate',{id});
 await f.service.call('harness.tryRun',{id});
 return f.service.call('harness.publish',{id,expectedVersion:draft.version});
}
it('discovers only published metadata offline and refuses stale route confirmations after a replacement',async()=>{
 const f=await fixture(),project=scope(f);
 const saved=await publish(f,standard());
 const draft=await f.service.call('harness.saveDraft',{name:'不可选',description:'',graph:standard()});
 const fetch=vi.fn(()=>{throw Error('offline')});vi.stubGlobal('fetch',fetch);
 const items=await f.service.call('harness.discover',project);
 expect(items.some(i=>i.ref.id===draft.id)).toBe(false);
 expect(JSON.stringify(items)).not.toMatch(/instructions|IGNORE/);
 const item=items.find(i=>i.ref.id===saved.id)!;
 expect(item).toMatchObject({name:'会议纪要',source:'user',ref:{id:saved.id,version:1,hash:saved.versions[0].hash},blocked:null});
 expect(f.store.list('requests')).toHaveLength(0);
 expect(fetch).not.toHaveBeenCalled();
 const graph=standard();graph.nodes[0].label='更新作者';
 const newer=await publish(f,graph,saved);
 const ref=item.ref;
 expect((await f.service.call('harness.discover',project)).find(i=>i.ref.id===ref.id)?.ref.version).toBe(2);
 await expect(f.service.call('harness.discover',{...project,ref})).rejects.toThrow(/版本/);
 await expect(f.service.call('harness.discover',{...project,ref:{...ref,hash:'0'.repeat(64)}})).rejects.toThrow(/版本/);
 const payload={conversationId:f.chat.id,text:'请整理会议纪要：合成内容',model:f.model,harness:ref,discoveryRouteHash:item.routeHash,context:emptyContext()};
 await expect(f.service.call('chat.send',payload)).rejects.toThrow(/版本|变化/);
 const current=(await f.service.call('harness.discover',project)).find(i=>i.ref.id===ref.id)!;
 await done(f,await f.service.call('chat.send',{...payload,harness:current.ref,discoveryRouteHash:current.routeHash}));
 expect((await f.service.call('work.list',{conversationId:f.chat.id}))[0].harness.ref).toEqual(current.ref);
 await f.service.call('harness.archive',{id:ref.id,expectedVersion:newer.version,archived:true});
 await expect(f.service.call('harness.discover',{...project,ref})).rejects.toThrow(/版本/);
 await expect(f.service.call('chat.send',payload)).rejects.toThrow(/归档/);
 expect(f.store.list('requests')).toHaveLength(1);
});
it('checks missing models, nested review routes, tools and foreign sources without invoking them',async()=>{
 const f=await fixture(),args=scope(f),graph=builtinHarnesses()[1].versions[1].graph;
 const loop=graph.nodes[1];if(loop.type!=='loop')throw Error('fixture');
 loop.body[1].model={sourceId:randomUUID(),modelId:'missing'};
 const bad=await publish(f,graph);
 const other=await f.service.call('sources.save',{name:'Second',protocol:'codex-cli',baseUrl:'',models:[]});
 loop.body[1].model={sourceId:other.id,modelId:'codex-default'};
 const multi=await publish(f,graph);
 const items=await f.service.call('harness.discover',args);
 expect(items.find(i=>i.ref.id===bad.id)?.blocked).toMatch(/模型/);
 expect(items.find(i=>i.ref.id===multi.id)).toMatchObject({confirm:true,blocked:null});
 expect((await f.service.call('harness.discover',{...args,model:null}))[0].blocked).toMatch(/选择.*模型/);
 const source=f.store.get<Source>('sources',other.id)!;
 source.models[0].toolPolicy='disabled';
 await f.store.transaction(()=>f.store.put('sources',source));
 const ref=items.find(i=>i.ref.id===multi.id)!.ref;
 expect((await f.service.call('harness.discover',{...args,ref}))[0].blocked).toMatch(/工具/);
 expect(f.host.turns).toHaveLength(0);
});
it('checks conversation owner and project file identity again, never trusts file names',async()=>{
 const f=await fixture(),dir=path.join(f.dir,'scoped'),pack=path.join(dir,'.agents/harnesses/notes');
 await fs.mkdir(pack,{recursive:true});
 await fs.writeFile(path.join(pack,'HARNESS.md'),'---\nname: notes\ndescription: local\n---\n');
 const file=path.join(pack,'harness.json');
 await fs.writeFile(file,JSON.stringify(standard()));
 const project=await f.service.call('projects.save',{name:'合成项目',description:'',directory:dir});
 const args={...scope(f),projectId:project.id};
 await expect(f.service.call('harness.discover',args)).rejects.toThrow(/归属/);
 const scoped={...args,conversationId:null};
 const item=(await f.service.call('harness.discover',scoped)).find(i=>i.source==='project')!;
 expect(item.confirm).toBe(true);
 await expect(f.service.call('harness.discover',{...scope(f),ref:item.ref})).rejects.toThrow(/版本/);
 await fs.appendFile(file,' ');
 await expect(f.service.call('harness.discover',{...scoped,ref:item.ref})).rejects.toThrow(/版本/);
 await expect(f.service.call('harness.discover',{...scope(f),query:'private'} as any)).rejects.toThrow();
});
it('opens only fixed source IDs on request and accepts no URL or conversation payload',async()=>{
 const f=await fixture(),open=vi.spyOn((f.service as any).dialogs,'openExternal');
 for(const payload of [{key:'__proto__'},{key:'n8n',url:'file:///tmp'},{key:'dify',text:'private'}]){
  await expect(f.service.call('workflow.openSource',payload as any)).rejects.toThrow();
 }
 expect(open).not.toHaveBeenCalled();
 await f.service.call('workflow.openSource',{key:'n8n'});
 await f.service.call('workflow.openSource',{key:'dify'});
 expect(open.mock.calls).toEqual([['https://n8n.io/workflows/1954-ai-agent-chat/'],['https://marketplace.dify.ai/template/langgenius/db1972b0-b019-47dd-a2a6-cb3736bb5bab']]);
});

it('neither grants MCP access nor bypasses revocation when sending a discovered pin',async()=>{
 const f=await fixture(),id=randomUUID(),date=new Date().toISOString(),schema={type:'object',properties:{},additionalProperties:false};
 const server={id,name:'Synthetic',version:1,createdAt:date,updatedAt:date,transport:'http',url:'https://fixture.invalid/mcp',command:'',args:[],enabled:true,ownerPluginId:null,configVersion:1,credentialConfigured:false,tools:[{name:'read',inputSchema:schema}],resources:[],prompts:[],discoveredAt:null};
 await f.store.transaction(()=>f.store.put('mcpServers',server));
 const [entry]=await f.service.call('harness.discover',scope(f));
 expect(f.store.list('grants')).toHaveLength(0);
 const payload={conversationId:f.chat.id,text:'合成',model:f.model,harness:entry.ref,context:{...emptyContext(),mcpRefs:[{id,configVersion:1,capabilityNames:['read']}]}};
 const remote=vi.spyOn(f.service.mcp,'call').mockRejectedValue(Error('forbidden'));
 await expect(f.service.call('chat.send',payload)).rejects.toThrow(/授权/);
 const grant=await f.service.call('grants.save',{scopeType:'conversation',scopeId:f.chat.id,mcpId:id,configVersion:1,capabilityType:'tool',capabilityName:'read',readOnly:true,allowedSchema:schema});
 await f.service.call('grants.revoke',{id:grant.id,expectedVersion:grant.version});
 await expect(f.service.call('chat.send',payload)).rejects.toThrow(/授权/);
 expect(remote).not.toHaveBeenCalled();
 expect(f.store.list('requests')).toHaveLength(0);
});

it('never treats draft renaming as a trusted intent or follows HTML in display metadata',async()=>{
 const f=await fixture(),saved=await publish(f,standard());
 await f.service.call('harness.saveDraft',{id:saved.id,expectedVersion:saved.version,name:'周报',description:'<img src="https://invalid/">',graph:standard()});
 const entry=(await f.service.call('harness.discover',scope(f))).find(i=>i.ref.id===saved.id)!;
 expect(entry.confirm).toBe(true);
 expect(JSON.stringify(entry)).not.toContain('<img');
});
it('detects model configuration drift and missing official credentials without reading secrets',async()=>{
 const f=await fixture(),args=scope(f);
 const source=f.store.get<Source>('sources',f.model.sourceId)!;
 const [entry]=await f.service.call('harness.discover',args);
 await f.store.transaction(()=>f.store.put('sources',{...source,configVersion:source.configVersion+1,baseUrl:'https://api.openai.com/v1'}));
 const [changed]=await f.service.call('harness.discover',{...args,ref:entry.ref});
 expect(changed.blocked).toMatch(/凭据/);
 expect(changed.routeHash).not.toEqual(entry.routeHash);
 expect(f.host.turns).toHaveLength(0);
});

it('fails closed inside chat.send if a route changes after discovery',async()=>{
 const f=await fixture(),[entry]=await f.service.call('harness.discover',scope(f));
 const source=f.store.get<Source>('sources',f.model.sourceId)!;
 await f.store.transaction(()=>f.store.put('sources',{...source,configVersion:source.configVersion+1}));
 await expect(f.service.call('chat.send',{conversationId:f.chat.id,text:'合成',model:f.model,harness:entry.ref,
  discoveryRouteHash:entry.routeHash,context:emptyContext()})).rejects.toThrow(/来源或依赖/);
 expect(f.store.list('requests')).toHaveLength(0);
 expect(f.host.turns).toHaveLength(0);
});

it('uses a replacement in existing chats, defaults and schedules while retaining completed work',async()=>{
 const f=await fixture();
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const first=await publish(f,standard());
 const [v1]=first.versions;
 const ref={id:first.id,version:v1.version,hash:v1.hash};
 await f.service.call('harness.setDefault',{ref});
 const conversationId=f.chat.id;
 const input={conversationId,model:f.model,context:emptyContext()};
 const before=await f.service.call('chat.send',{...input,text:'第一轮',harness:ref});
 await done(f,before);
 const schedule=await f.service.call('schedules.save',{projectId:null,name:'合成测试',prompt:'汇总',model:f.model,
  context:emptyContext(),harness:ref,spec:{kind:'daily',time:'11:00',timezone:'Asia/Shanghai'}});
 const graph=standard();
 const author=graph.nodes[0];
 if(author.type!=='agent')throw Error('Expected an author');
 author.instructions='REPLACEMENT_RULE';
 const second=await publish(f,graph,first);
 const [v2]=second.versions;
 const latest={id:first.id,version:2,hash:v2.hash};
 const state=await f.service.call('state.get',{});
 expect(state.defaultHarness).toEqual(latest);
 expect(state.conversations.find(c=>c.id===conversationId)?.harness).toEqual(latest);
 expect(state.schedules.find(s=>s.id===schedule.id)?.harness).toEqual(latest);
 const start=f.host.turns.length;
 await done(f,await f.service.call('chat.send',{...input,text:'第二轮'}));
 const run=await f.service.call('schedules.run',{id:schedule.id,triggerId:randomUUID()});
 await vi.waitFor(()=>expect(f.store.get('runs',run.id)).toMatchObject({status:'success'}),{timeout:10000});
 const turns=f.host.turns.slice(start);
 expect(turns).toHaveLength(2);
 for(const turn of turns)expect(turn.instructions).toContain('REPLACEMENT_RULE');
 const works=await f.service.call('work.list',{conversationId});
 expect(works.find(w=>w.requestId===before.requestId)?.harness).toMatchObject({ref,graph:v1.graph});
 expect(works.find(w=>w.requestId!==before.requestId)?.harness).toMatchObject({ref:latest,graph});
 await (f.service as any).validateBackup(await f.service.backup());
});
