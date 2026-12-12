import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';
import {rehashBackup} from '../fixtures/backup';
import {settledRequest} from '../fixtures/request-completion';
import type {ModelTurnRunner} from '../../src/main/cowork/runtime-contracts';

const local = {name:'本地 Codex CLI',protocol:'codex-cli' as const,baseUrl:'',models:[]};

it('delivers a verified host entry before each CLI request and observes only genuine tool calls',async()=>{
 const f=await fixture();
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 const source=await f.service.call('sources.save',local),model={sourceId:source.id,modelId:'codex-default'};
 const asked:string[]=[],instructions:string[]=[],histories:string[]=[];
 let callTool=false;
 vi.spyOn(f.service as unknown as {runChat:ModelTurnRunner},'runChat').mockImplementation(async input=>{
  instructions.push(input.instructions);histories.push(JSON.stringify(input.nativeHistory));
  if(callTool){
   callTool=false;
   const call={id:'actual-model-call',name:'workday_time',arguments:'{}'};
   return {text:'',calls:[call],nativeOutput:[{role:'assistant',content:null,tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
  }
  await input.onDelta?.('完成示例');
  return {text:'完成示例',calls:[],nativeOutput:[{role:'assistant',content:'完成示例'}]};
 });
 for(const text of ['继续','再继续','读取示例时间']){
  asked.push(text);callTool=asked.length===3;
  const sent=await f.service.call('chat.send',{conversationId:f.chat.id,text,model,context:emptyContext()});
  const request=await settledRequest(f.service,sent.requestId);expect(request.status,request.error).toBe('complete');
  const work=f.store.list<any>('workSessions').find(w=>w.requestId===sent.requestId);
  const checkpoint=Object.values<any>(work.runtime.agents)[0];
  expect(checkpoint.hostSystemEntry).toMatchObject({entry:'SKILL.md',hash:expect.stringMatching(/^[a-f0-9]{64}$/),pages:[[0,expect.any(Number)]]});
  expect(work.usage).toMatchObject({modelCalls:asked.length===3?2:1,toolCalls:asked.length===3?1:0});
  expect(checkpoint.receipts.map((r:any)=>r.name)).toEqual(asked.length===3?['workday_time']:[]);
  const observed=f.store.get<any>('sources',source.id).models[0].toolObservation;
  if(asked.length<3)expect(observed).toBeUndefined();else expect(observed?.status).toBe('supported');
 }
 expect(instructions).toHaveLength(4);
 for(const instruction of instructions)expect(instruction).toContain('This is WorkDay\'s built-in, read-only operating guide.');
 for(const history of histories)expect(history).not.toMatch(/"name":"workday_skill_read"|required tool call is still missing/);
 expect(histories.at(-1)).toContain('actual-model-call');
});

it('registers the CLI default for chat and routes WorkDay rounds without an HTTP credential',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',local);
 expect(source).toMatchObject({baseUrl:'',credentialConfigured:false,models:[{id:'codex-default'}],chatModelIds:['codex-default']});
 const model={sourceId:source.id,modelId:'codex-default'};
 await f.service.call('settings.defaultModel',{model});
 const result=await f.service.call('chat.send',{conversationId:f.chat.id,text:'Synthetic local CLI turn',model,context:emptyContext()});
 await done(f,result);
 expect(f.host.nativeTurns).toHaveLength(1);
 for(const turn of f.host.nativeTurns)expect(turn).toMatchObject({route:{...model,protocol:'codex-cli'},baseUrl:'',secret:''});
 const renamed=await f.service.call('sources.save',{...local,id:source.id,expectedVersion:source.version,name:'My CLI'});
 expect(renamed.chatModelIds).toEqual(['codex-default']);
 const backup=await f.service.backup();
 expect(backup.rows.sources.find(row=>row.id===source.id)).toMatchObject({protocol:'codex-cli',enabled:false,baseUrl:''});
 await (f.service as any).validateBackup(backup);
});

it('keeps the local and HTTP configurations separate across create, edit and restore',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',local);
 const edit={id:source.id,expectedVersion:source.version};
 for(const patch of [{secret:'fixture-only'},{baseUrl:'https://example.invalid'},{protocol:'responses' as const,baseUrl:'https://example.invalid'}]){
  await expect(f.service.call('sources.save',{...local,...edit,...patch})).rejects.toThrow();
 }
 const http=(await f.service.call('state.get',{})).sources.find(s=>s.id===f.model.sourceId)!;
 await expect(f.service.call('sources.save',{...local,id:http.id,expectedVersion:http.version})).rejects.toThrow();
 await expect(f.service.call('sources.imageModels',{...edit,imageModelIds:['codex-default']})).rejects.toThrow();
 const backup=await f.service.backup();
 const row=backup.rows.sources.find(s=>s.id===source.id)!;
 row.imageModelIds=['codex-default'];
 rehashBackup(backup);
 await expect((f.service as any).validateBackup(backup)).rejects.toThrow(/Codex CLI/);
 row.imageModelIds=[];row.baseUrl='https://example.invalid';
 rehashBackup(backup);
 await expect((f.service as any).validateBackup(backup)).rejects.toThrow(/Codex CLI/);
});

it('reports a missing executable for discovery and connection testing without attempting HTTP',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',local);
 const http=vi.fn();
 vi.stubGlobal('fetch',http);
 vi.stubEnv('WORKDAY_CODEX_CLI','/workday-fixture-missing/codex');
 try{
  await expect(f.service.call('sources.models',{id:source.id})).rejects.toThrow(/Codex CLI/);
  await expect(f.service.call('sources.test',{id:source.id,modelId:'codex-default'})).rejects.toThrow(/Codex CLI/);
  const saved=(await f.service.call('state.get',{})).sources.find(s=>s.id===source.id)!;
  expect(saved.chatModelIds).toEqual(['codex-default']);
  expect(saved.testStatus).toMatch(/测试失败/);
  expect(http).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();}
});
