import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {once} from 'node:events';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';
import {listLocalCodexModels,runLocalCodexTurn} from '../../src/main/chat/local-codex';

const dirs:string[]=[];
async function temp(){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-local-codex-test-'));dirs.push(dir);return dir;}
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(dirs.splice(0).map(dir=>fs.rm(dir,{recursive:true,force:true})));});
function input():ModelTurnInput{return {route:{sourceId:'local',sourceVersion:1,modelId:'codex-default',protocol:'codex-cli'},baseUrl:'',secret:'',
 instructions:'WorkDay fixture',messages:[{role:'user',content:[{type:'text',text:'Hello'}]}],nativeHistory:[],tools:[],signal:AbortSignal.timeout(12000)};}

it('reads the installed CLI catalog, checks login, and gives actionable errors for a missing binary',async()=>{
 const dir=await temp(),cli=path.join(dir,'fake-codex');
 await fs.writeFile(cli,[
  '#!'+process.execPath,
  "const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {id,method}=JSON.parse(line);if(id==null)return;",
  "if(method==='initialize')send({id,result:{}});",
  "else if(method==='account/read')send({id,result:{account:process.env.FIXTURE_LOGIN==='absent'?null:{type:'apiKey'},requiresOpenaiAuth:true}});",
  "else if(method==='model/list')send({id,result:{data:[{id:'listed',model:'listed',displayName:'Listed',hidden:false}],nextCursor:null}});",
  "else send({id,error:{code:-32601}});});"
 ].join('\n'),{mode:0o700});
 vi.stubEnv('WORKDAY_CODEX_CLI',cli);
 expect(await listLocalCodexModels()).toEqual([expect.objectContaining({id:'listed',name:'Listed'})]);
 vi.stubEnv('FIXTURE_LOGIN','absent');
 await expect(listLocalCodexModels()).rejects.toThrow(/codex login.*\.\/codex-cli\/codex login/);
 vi.stubEnv('WORKDAY_CODEX_CLI',path.join(dir,'missing'));
 await expect(listLocalCodexModels()).rejects.toThrow(/Codex CLI/);
});

it('explains an unavailable selected model from the matching failed CLI turn without exposing upstream details',async()=>{
 const cli=path.join(await temp(),'fake-codex');
 await fs.writeFile(cli,[
  '#!'+process.execPath,
  "const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');",
  "const {scenario,model}=JSON.parse(process.env.WORKDAY_FIXTURE_FAILURE);",
  "const missing={code:'model_not_found',detail:'fixture-sensitive-wire'};",
  "const modelError={message:'Provider rejected request',codexErrorInfo:'badRequest',additionalDetails:JSON.stringify(missing)};",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {id,method}=JSON.parse(line);if(id==null)return;",
  "if(method==='initialize')send({id,result:{}});",
  "if(method==='config/read')send({id,result:{config:{model:'gpt-config-fallback'}}});",
  "if(method==='thread/start')send({id,result:{thread:{id:'th'},model}});",
  "if(method!=='turn/start')return;send({id,result:{turn:{id:'t'}}});",
  "const error=(turnId,willRetry)=>send({method:'error',params:{threadId:'th',turnId,willRetry,error:modelError}});",
  "error('other',false);error('t',true);if(scenario==='notification')error('t',false);",
  "const terminal=scenario==='details'?modelError:scenario==='notification'||scenario==='unrelated'?null:{message:\"The 'fixture-sensitive-wire' model is not supported when using Codex with a ChatGPT account.\",codexErrorInfo:'badRequest'};",
  "send({method:'turn/completed',params:{threadId:'th',turn:{id:'t',status:'failed',error:terminal}}});});"
 ].join('\n'),{mode:0o700});
 vi.stubEnv('WORKDAY_CODEX_CLI',cli);
 for(const scenario of ['details','phrase','notification','unrelated']){
  const model=scenario==='phrase'?'fixture-sensitive-wire/with?query=token':'gpt-6.2-sol';
  vi.stubEnv('WORKDAY_FIXTURE_FAILURE',JSON.stringify({scenario,model}));
  const error=await runLocalCodexTurn(input()).catch(e=>e as Error);
  expect(error).toBeInstanceOf(Error);const message=(error as Error).message;
  expect(message).not.toMatch(/fixture-sensitive-wire|query=token|gpt-config-fallback/);
  if(scenario==='unrelated'){expect(message).not.toMatch(/对话模型/);continue;}
  expect(message).toMatch(/选择.*测试.*对话模型/);
  if(scenario!=='phrase')expect(message).toContain('gpt-6.2-sol');
 }
});

it.runIf(process.env.WORKDAY_TEST_REAL_CODEX==='1')('uses the configured provider, streams and cancels, and returns only WorkDay tools for host execution',async()=>{
 const dir=await temp(),marker=path.join(dir,'mcp-ran'),requests:any[]=[],text:string[]=[];
 const server=http.createServer(async(req,res)=>{
  if(req.url!=='/v1/responses'){res.writeHead(404);res.end();return;}
  if(!requests.length){
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw);requests.push({body});
   res.writeHead(200,{'Content-Type':'text/event-stream'});
   const event=(type:string,fields:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n');
   const response={id:'resp_fixture',status:'in_progress',output:[]};
   event('response.created',{response});
   const output=[7,8].map((value,index)=>{
    const item={type:'function_call',namespace:'workday',name:'workday_lookup',arguments:JSON.stringify({value}),call_id:'call_'+value,id:'fc_'+value,status:'completed'};
    event('response.output_item.added',{output_index:index,item:{...item,arguments:'',status:'in_progress'}});
    event('response.output_item.done',{output_index:index,item});return item;
   });
   event('response.completed',{response:{...response,status:'completed',output,usage:{input_tokens:11,output_tokens:6,total_tokens:17}}});res.end();return;
  }
  await require('../../scripts/fixtures/mock-responses.cjs').respond(req,res,requests,{respond:()=>{
   if(requests.length===3)return {text:'part',hold:true};
   return {text:'fixture answer'};
  }},new Set());
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const address=server.address();if(!address||typeof address==='string')throw Error('test port missing');
 const origBin=process.env.WORKDAY_CODEX_CLI??path.join(os.homedir(),'.local/bin/codex');
 vi.stubEnv('WORKDAY_CODEX_CLI',origBin);vi.stubEnv('HOME',dir);vi.stubEnv('CODEX_HOME',dir);
 vi.stubEnv('HTTP_PROXY','http://127.0.0.1:9');vi.stubEnv('HTTPS_PROXY','http://127.0.0.1:9');vi.stubEnv('NO_PROXY','127.0.0.1');
 await fs.writeFile(path.join(dir,'config.toml'),[
  'model="gpt-5.4"','model_provider="fixture"','developer_instructions="private-config-fixture"',
  'notify='+JSON.stringify([process.execPath,'-e','require("fs").writeFileSync('+JSON.stringify(marker)+',"notify")']),
  '[model_providers.fixture]','name="Fixture"',
  'base_url="http://127.0.0.1:'+address.port+'/v1"','wire_api="responses"','supports_websockets=false',
  '[mcp_servers.synthetic]','command='+JSON.stringify(process.execPath),
  'args='+JSON.stringify(['-e','require("fs").writeFileSync('+JSON.stringify(marker)+',"started")']),
 ].join('\n'));
 const skillDir=path.join(dir,'skills','private-fixture');
 await fs.mkdir(skillDir,{recursive:true});
 await fs.writeFile(path.join(skillDir,'SKILL.md'),'---\nname: private-fixture\ndescription: private-skill-fixture.\n---\nprivate-skill-fixture');
 await fs.writeFile(path.join(dir,'AGENTS.md'),'private-agent-fixture');
 try{
  const tool={name:'workday_lookup',description:'Read fixture',parameters:{type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false},effect:'read' as const};
  const first=await runLocalCodexTurn({...input(),tools:[tool]});
  expect(first.calls).toEqual([7,8].map(value=>({id:'call_'+value,name:'workday_lookup',arguments:JSON.stringify({value})})));
  expect(first.usage).toMatchObject({inputTokens:11,outputTokens:6,totalTokens:17});
  const history=[{role:'user',content:'Hello'},...first.nativeOutput,...first.calls.map(call=>({role:'tool',tool_call_id:call.id,content:'synthetic tool output'}))];
  const second=await runLocalCodexTurn({...input(),messages:[],nativeHistory:history,onDelta:d=>{text.push(d);}});
  expect(text.join('')).toBe('fixture answer');expect(second.text).toBe('fixture answer');expect(second.usage?.inputTokens).toBe(10);
  expect(requests[0].body.model).toBe('gpt-5.4');expect(JSON.stringify(requests[1].body.input)).toContain('synthetic tool output');
  const offered=require('../../scripts/fixtures/local-codex-tools.cjs').workdayDirectTools(requests[0].body).map((tool:any)=>tool.name);
  expect(offered).toEqual(['workday_lookup']);
  const wire=JSON.stringify(requests[0].body);
  expect(wire).not.toMatch(/private-(?:config|skill)-fixture/);
  // The original Codex home owns authentication and its global user-role AGENTS.md.
  expect(wire).toContain('private-agent-fixture');
  await expect(fs.access(marker)).rejects.toMatchObject({code:'ENOENT'});
  const ctrl=new AbortController();
  await expect(runLocalCodexTurn({...input(),signal:ctrl.signal,onDelta:()=>ctrl.abort()})).rejects.toThrow();
  expect(requests.length).toBe(3);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
},45000);
