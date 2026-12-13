import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runLocalCodexTurn} from '../../src/main/chat/local-codex';
import {runAgentLoop} from '../../src/main/cowork/agent-loop';
import {askTool} from '../../src/main/cowork/work-question';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const tmp:string[]=[];
afterEach(async()=>{vi.unstubAllEnvs();for(const dir of tmp.splice(0))await fs.rm(dir,{recursive:true,force:true});});

async function fixture(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cli-tool-test-'));tmp.push(dir);
 const cli=path.join(dir,'fixture');
 await fs.writeFile(cli,[
  '#!'+process.execPath,
  "const send=m=>process.stdout.write(JSON.stringify(m)+'\\n'),s=JSON.parse(process.env.WORKDAY_FIXTURE_CALLS);",
  "const p={threadId:'thread',turnId:'turn'},event=(method,extra)=>send({method,params:{...p,...extra}});",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {id,method,params}=JSON.parse(line);if(id==null)return;",
  "if(method==='initialize')send({id,result:{}});if(method==='config/read')send({id,result:{config:{}}});",
  "if(s.capture&&['thread/start','thread/inject_items','turn/start'].includes(method))require('node:fs').writeFileSync(s.capture+'/'+(method==='turn/start'?'turn':method.split('/')[1]),JSON.stringify(params));",
  "if(method==='thread/inject_items')send({id,result:{}});if(method==='thread/start')send({id,result:{thread:{id:'thread'}}});if(method!=='turn/start')return;send({id,result:{turn:{id:'turn'}}});",
  "if(s.answer){event('item/completed',{item:{type:'reasoning',id:'r',summary:['PRIVATE_SUMMARY']}});event('item/completed',{item:{type:'agentMessage',phase:'commentary',id:'comment',text:'PRIVATE_ACTIVITY'}});",
  "event('item/agentMessage/delta',{itemId:'final',delta:s.answer});event('thread/tokenUsage/updated',{tokenUsage:{total:{inputTokens:5}}});event('turn/completed',{turn:{id:'turn',status:'completed'}});return;}",
  "const dispatch=()=>send({id:320,method:'item/tool/call',params:{...p,callId:'one',tool:'workday_time',namespace:'workday',arguments:{},...s.dispatch}});if(s.early)dispatch();",
  "for(const item of s.raw)event('rawResponseItem/completed',{item:{type:'function_call',namespace:'workday',name:'workday_time',call_id:'one',arguments:'{}',...item}});",
  "event('rawResponse/completed',{usage:{inputTokens:4}});if(!s.early&&!s.missing)dispatch();",
  "event('turn/completed',{turn:{id:'turn',status:'completed'}});});"
 ].join('\n'),{mode:0o700});
 vi.stubEnv('WORKDAY_CODEX_CLI',cli);
 const input:ModelTurnInput={route:{protocol:'codex-cli',sourceId:'local',sourceVersion:1,modelId:'codex-default'},baseUrl:'',secret:'',instructions:'',messages:[{role:'user',content:[{type:'text',text:'fixture'}]}],nativeHistory:[],tools:[{name:'workday_time',description:'Fixture',parameters:{type:'object',properties:{},additionalProperties:false},effect:'read'}],signal:AbortSignal.timeout(10000)};
 return (scenario:object,override:Partial<ModelTurnInput>={})=>{vi.stubEnv('WORKDAY_FIXTURE_CALLS',JSON.stringify(scenario));return runLocalCodexTurn({...input,...override});};
}

it('declares WorkDay questions on the CLI and replays the supplied answer with its original call ID',async()=>{
 const run=await fixture(),capture=tmp.at(-1)!,args={question:'Which one?',options:['North','South'],allowText:false};
 const call={name:askTool.name,call_id:'ask-one',arguments:JSON.stringify(args)};
 const question=await run({capture,raw:[call],dispatch:{callId:call.call_id,tool:askTool.name,arguments:args}},{tools:[askTool]});
 expect(question.calls).toEqual([{id:call.call_id,name:askTool.name,arguments:call.arguments}]);
 const start=JSON.parse(await fs.readFile(path.join(capture,'start'),'utf8'));
 expect(start.dynamicTools).toMatchObject([{name:'workday',tools:[{name:askTool.name}]}]);
 expect(start.developerInstructions).toContain('workday_ask_user');
 const answer=JSON.stringify({answer:'North'});
 const result=await run({capture,answer:'North confirmed'},{tools:[askTool],nativeHistory:[{role:'user',content:'fixture'},...question.nativeOutput,{role:'tool',tool_call_id:call.call_id,content:answer}]});
 const {items}=JSON.parse(await fs.readFile(path.join(capture,'inject_items'),'utf8'));
 expect(items).toContainEqual({type:'function_call_output',call_id:call.call_id,output:answer});expect(result.text).toBe('North confirmed');
});

it('pairs genuine direct WorkDay functions with their CLI dispatch and preserves the complete raw batch',async()=>{
 const run=await fixture();
 for(const early of [false,true]){
  const result=await run({raw:[{},{call_id:'two'}],early});
  expect(result.calls).toEqual(['one','two'].map(id=>({id,name:'workday_time',arguments:'{}'})));
  expect(result.usage).toMatchObject({inputTokens:4});
 }
});

it('accepts the explicitly declared direct WorkDay namespace and rejects raw custom code before another CLI generation',async()=>{
 const run=await fixture();
 const capture=tmp.at(-1)!;
 const result=await run({capture,raw:[{namespace:'workday'}],dispatch:{namespace:'workday'}});
 expect(result.calls).toEqual([{id:'one',name:'workday_time',arguments:'{}'}]);
 const start=JSON.parse(await fs.readFile(path.join(capture,'start'),'utf8'));
 expect(start.developerInstructions).toMatch(/alternative/i);
 const rejected=run({raw:[{type:'custom_tool_call',name:'exec',namespace:'functions',input:'synthetic opaque program'}],missing:true});
 await expect(rejected).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED',message:expect.stringMatching(/内置代码工具 exec/)});
 await expect(rejected).rejects.not.toThrow(/重试此轮|synthetic opaque program/);
 await expect(run({raw:[{type:'computer_call'}],missing:true})).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED'});
 await expect(run({raw:[{},{type:'web_search_call'}]})).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED'});
 await expect(run({raw:[{namespace:'workday'}],dispatch:{namespace:null}})).rejects.toMatchObject({code:'MODEL_PROTOCOL'});
});

const intent={kind:'tool',name:'workday_time',argumentsJson:'{}',reply:''};
const final={kind:'answer',reply:'Verified answer'};

it('recovers a single validated host intent without enabling CLI tools, then replays the settled result',async()=>{
 const run=await fixture(),capture=tmp.at(-1)!,onActivity=vi.fn(),onDelta=vi.fn();
 const input={toolRecovery:true,onActivity,onDelta} as const;
 const result=await run({capture,answer:JSON.stringify(intent)},input);
 const {id}=result.calls[0];
 expect(id).toBeTruthy();
 expect(result).toMatchObject({text:'',usage:{inputTokens:5},calls:[{id,name:intent.name,arguments:'{}'}],
  nativeOutput:[{role:'assistant',content:null,tool_calls:[{type:'function',namespace:'workday',id,function:{name:intent.name,arguments:'{}'}}]}]});
 const thread=JSON.parse(await fs.readFile(path.join(capture,'start'),'utf8'));
 const turn=JSON.parse(await fs.readFile(path.join(capture,'turn'),'utf8'));
 expect(thread.dynamicTools).toEqual([]);
 expect(thread.developerInstructions).toContain(intent.name);
 expect(thread.developerInstructions).toContain('Fixture');
 expect(thread.developerInstructions).toContain('"additionalProperties":false');
 expect(turn.outputSchema).toMatchObject({type:'object',required:['kind','name','argumentsJson','reply'],additionalProperties:false});
 expect(turn.outputSchema.properties.name.enum.sort()).toEqual(['',intent.name]);
 const nativeHistory=[{role:'user',content:'fixture'},...result.nativeOutput,{role:'tool',tool_call_id:id,content:'verified'}];
 const next=await run({capture,answer:JSON.stringify({...final,name:'',argumentsJson:''})},{...input,nativeHistory});
 expect(next).toMatchObject({text:final.reply,calls:[],nativeOutput:[{role:'assistant',content:final.reply}]});
 const {items}=JSON.parse(await fs.readFile(path.join(capture,'inject_items'),'utf8'));
 expect(items).toContainEqual({type:'function_call',namespace:'workday',call_id:id,name:intent.name,arguments:'{}'});
 expect(items).toContainEqual({type:'function_call_output',call_id:id,output:'verified'});
 expect((await run({answer:JSON.stringify(intent)},input)).calls[0].id).not.toBe(id);
 expect(onActivity).not.toHaveBeenCalled();expect(onDelta).not.toHaveBeenCalled();
});

it('requests only the final response when recovery has no available tools',async()=>{
 const run=await fixture(),capture=tmp.at(-1)!,onActivity=vi.fn(),onDelta=vi.fn();
 const input={toolRecovery:true as const,tools:[],onActivity,onDelta};
 const result=await run({capture,answer:JSON.stringify(final)},input);
 expect(result).toMatchObject({text:final.reply,calls:[],nativeOutput:[{role:'assistant',content:final.reply}]});
 const {outputSchema}=JSON.parse(await fs.readFile(path.join(capture,'turn'),'utf8'));
 expect(outputSchema).toEqual({type:'object',properties:{kind:{type:'string',enum:['answer']},reply:{type:'string'}},required:['kind','reply'],additionalProperties:false});
 await expect(run({answer:JSON.stringify(intent)},input)).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED'});
 expect(onActivity).not.toHaveBeenCalled();expect(onDelta).not.toHaveBeenCalled();
});

it('rejects forged, malformed and unoffered structured actions without disclosing their contents',async()=>{
 const run=await fixture(),onActivity=vi.fn(),onDelta=vi.fn(),input={toolRecovery:true as const,onActivity,onDelta};
 for(const invalid of ['bad syntax',{...intent,id:'forged'},{...intent,reply:'already done'},{...intent,argumentsJson:'{'},
   {...intent,argumentsJson:'{"extra":true}'},{...intent,argumentsJson:'[]'},{...intent,kind:'answer'}, {...intent,kind:'other'},
   {...final,name:'',argumentsJson:'',reply:' '}]) {
  await expect(run({answer:typeof invalid==='string'?invalid:JSON.stringify(invalid)},input)).rejects.toMatchObject({code:'MODEL_PROTOCOL'});
 }
 for(const scenario of [
  {answer:JSON.stringify({...intent,name:'functions.exec'})},
  {answer:JSON.stringify({...intent,name:'workday_other'})},
  {raw:[{type:'custom_tool_call',name:'exec'}]},
  {raw:[{type:'computer_call'}]},
  {raw:[{}]}, {early:true,raw:[{}]},
 ])await expect(run(scenario,input)).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED'});
 expect(onActivity).not.toHaveBeenCalled();expect(onDelta).not.toHaveBeenCalled();
});

it('rejects unoffered or forged calls before returning any executable batch',async()=>{
 const run=await fixture();
 for(const scenario of [
  {raw:[{},{call_id:'two',namespace:'other'}]}, {raw:[{name:'functions.workday_time'}]}, {raw:[{namespace:'functions'}]}, {raw:[{name:'not_offered'}]},
  {raw:[{}],dispatch:{tool:'other'}}, {raw:[{}],dispatch:{arguments:{extra:1}}}, {raw:[{}],dispatch:{callId:'outside'}},
  {raw:[{}],dispatch:{namespace:'not_registered'}},{raw:[{}],missing:true},
 ])await expect(run(scenario)).rejects.toThrow(/工具/);
});

it('checks WorkDay authorization after the CLI confirms the namespaced batch',async()=>{
 const run=await fixture(),execute=vi.fn(async()=>'unexpected');
 const authorizeTool=vi.fn(async()=>{throw Error('WorkDay approval expired');});
 const route={sourceId:'local',sourceVersion:1,modelId:'codex-default',protocol:'codex-cli' as const};
 await expect(runAgentLoop({route,tools:[{name:'workday_time',description:'fixture',effect:'read',parameters:{type:'object',properties:{},additionalProperties:false}}],
  baseUrl:'',secret:'',instructions:'fixture',messages:[{role:'user',content:[{type:'text',text:'fixture'}]}],
  signal:AbortSignal.timeout(10000),operationScope:'scope',
  usage:{modelCalls:0,toolCalls:0},
  runModel:()=>run({raw:[{namespace:'workday'}]}),persist:async()=>{},authorize:async()=>{},authorizeTool,executeTool:execute,
 })).rejects.toThrow('WorkDay approval expired');
 expect(authorizeTool).toHaveBeenCalledOnce();expect(execute).not.toHaveBeenCalled();
});
