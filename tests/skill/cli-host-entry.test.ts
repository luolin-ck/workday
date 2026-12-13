import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,it,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import {SkillRegistry} from '../../src/main/skill/skill-registry';
import {SkillSessions,skillReadTool} from '../../src/main/skill/skill-session';
import {runAgentLoop} from '../../src/main/cowork/agent-loop';
import type {AgentCheckpoint,ModelRoute,ModelTurnRunner,VisibleMessage} from '../../src/main/cowork/runtime-contracts';

async function longEntry(){
 const f=await fixture(),root=path.join(f.dir,'builtin'),dir=path.join(root,'workday-system');
 await fs.mkdir(dir,{recursive:true});
 const text='---\nname: workday-system\ndescription: Synthetic entry\n---\n'+'read this page '.repeat(550)+'END_OF_ENTRY';
 const file=path.join(dir,'SKILL.md');
 await fs.writeFile(file,text);
 const registry=new SkillRegistry({builtinRoot:root,globalRoot:null});
 const snapshot=await registry.scan(),entry=snapshot.skills[0],sessions=new SkillSessions(f.store,registry);
 const binding=await f.store.transaction(()=>sessions.begin('fixture-chat','personal',snapshot,{text:'continue',interactive:true}));
 const route:ModelRoute={sourceId:'fixture',modelId:'codex-default',sourceVersion:1,protocol:'codex-cli'};
 const messages:VisibleMessage[]=[{role:'user',content:[{type:'text',text:'continue'}]}];
 const input={requestId:'old-request',previousHistoryRequest:null,roleIdentity:'author',nodeId:'node',route,instructions:'Host',tools:[skillReadTool()],messages,append:messages,scan:()=>registry.scan(),signal:new AbortController().signal,observed:vi.fn(async()=>{})};
 return {sessions,binding,registry,input,entry,file,text,root,store:f.store};
}

it.each(['cliToolCorrectionRound','toolRecoveryRound'] as const)('preserves an explicit L1 selection on %s before the first tool receipt',async marker=>{
 const f=await longEntry(),dir=path.join(f.root,'hidden-guide');
 await fs.mkdir(dir);
 await fs.writeFile(path.join(dir,'SKILL.md'),'---\nname: hidden-guide\ndescription: Private guide\ndisable-model-invocation: true\n---\nPRIVATE_BODY');
 const snapshot=await f.registry.scan(),guide=snapshot.skills.find(s=>s.name==='hidden-guide')!;
 expect(guide.tier).toBe('L1');
 const binding=await f.store.transaction(()=>f.sessions.begin('fixture-chat','personal',snapshot,{
  text:'continue',interactive:true,invoked:{id:guide.id,version:guide.version},
 }));
 const hooks=await f.sessions.role(binding,f.input);
 const first:AgentCheckpoint={route:f.input.route,rounds:1,text:'',completed:false,receipts:[],acceptedInputIds:[],nativeHistory:[{role:'user',content:'continue'}]};
 expect(binding.invoked).toMatchObject([{id:guide.id,hash:guide.hash}]);
 const invocation='Explicit invocation from this user message: '+JSON.stringify(binding.invoked);
 expect((await hooks.prepare(first)).instructions).toContain(invocation);
 const correction={...first,rounds:2,[marker]:2};
 await hooks.persist(correction);
 const resumed=await f.sessions.role(binding,f.input);
 for(const role of [hooks,resumed]){
  const {instructions}=await role.prepare(correction);
  expect(instructions).toContain(invocation);
  expect(instructions).not.toMatch(/Private guide|PRIVATE_BODY/);
 }
 expect((await resumed.prepare({...correction,rounds:3})).instructions).not.toContain(invocation);
 expect((await resumed.prepare({...correction,receipts:[{key:'a'.repeat(64),callId:'read',name:'workday_time',arguments:'{}',effect:'read',status:'complete',result:'{}'}]})).instructions).not.toContain(invocation);
});

it('settles a pre-upgrade partial entry call then supplies the complete host read on resume',async()=>{
 const f=await longEntry(),hooks=await f.sessions.role(f.binding,f.input);
 const call={id:'previous-cli-read',name:'workday_skill_read',arguments:JSON.stringify({skillId:f.entry.id,path:'SKILL.md',limit:15})};
 const checkpoint:AgentCheckpoint={route:f.input.route,rounds:1,text:'',completed:false,receipts:[],acceptedInputIds:[],nativeHistory:[{role:'user',content:'continue'}],
  pendingCalls:[call],pendingTools:[skillReadTool(f.entry)],pendingOutput:[{role:'assistant',content:null,tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}]};
 const runModel:ModelTurnRunner=vi.fn(async input=>{
  expect(input.instructions).toContain(f.text);
  expect(input.nativeHistory.at(-1)).toMatchObject({role:'tool',tool_call_id:call.id});
  return {text:'done',calls:[],nativeOutput:[{role:'assistant',content:'done'}]};
 });
 const result=await runAgentLoop({...f.input,...hooks,baseUrl:'',secret:'',operationScope:'old',checkpoint,
  usage:{modelCalls:1,toolCalls:0},
  authorize:async()=>{},executeTool:(_call,args)=>hooks.read(args),runModel,persist:hooks.persist});
 expect(runModel).toHaveBeenCalledTimes(1);
 expect(result.state.hostSystemEntry).toMatchObject({id:f.entry.id,hash:f.entry.hash,total:f.text.length,pages:[[0,6000],[6000,f.text.length]]});
 expect(result.state.receipts.map(r=>r.callId)).toEqual([call.id]);
 expect(JSON.parse(result.state.receipts[0].result!).loadReceipt.end).toBe(15);
 expect(result.usage).toMatchObject({modelCalls:2,toolCalls:1});
 // A retry must revalidate the binding even when the saved checkpoint claims a complete entry.
 await fs.appendFile(f.file,' changed');
 await expect(f.sessions.role(f.binding,{...f.input,regenerateFrom:f.input.requestId})).rejects.toThrow(/变化/);
});

it('publishes no host receipt for a cancelled partial read and rereads both pages on retry',async()=>{
 const f=await longEntry(),abort=new AbortController();
 const original=f.registry.read.bind(f.registry),offsets:number[]=[];
 vi.spyOn(f.registry,'read').mockImplementation(async(...args)=>{
  offsets.push(args[1].offset??0);const result=await original(...args);if(offsets.length===1)abort.abort();return result;
 });
 await expect(f.sessions.role(f.binding,{...f.input,signal:abort.signal})).rejects.toThrow();
 expect(f.input.observed).not.toHaveBeenCalled();
 const retry=await f.sessions.role(f.binding,f.input);
 expect(retry.hostSystemEntry?.total).toBe(f.text.length);
 expect(offsets.slice(-2)).toEqual([0,6000]);
});
