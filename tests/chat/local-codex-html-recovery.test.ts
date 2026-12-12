import {afterEach,expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runLocalCodexTurn} from '../../src/main/chat/local-codex';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const html='<!doctype html><html><body>Fixture</body></html>';
const draft={status:'ready',filename:'设计稿.html',html,reply:'这是首页草稿。'};
let dir:string;
afterEach(async()=>{vi.unstubAllEnvs();if(dir)await fs.rm(dir,{recursive:true,force:true});});

async function fixture(signal=AbortSignal.timeout(30000)){
 dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cli-structured-'));
 const cli=path.join(dir,'fixture'),wire=path.join(dir,'params');
 await fs.writeFile(cli,[
  '#!'+process.execPath,
  "const fs=require('node:fs'),send=m=>process.stdout.write(JSON.stringify(m)+'\\n'),p={threadId:'th',turnId:'turn'};",
  "const event=(method,extra)=>send({method,params:{...p,...extra}});let thread;",
  "require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{const {id,method,params}=JSON.parse(line);if(id==null)return;",
  "if(method==='initialize')send({id,result:{}});if(method==='config/read')send({id,result:{config:{}}});",
  "if(method==='thread/start'){thread=params;send({id,result:{thread:{id:'th'}}});}if(method!=='turn/start')return;",
  "send({id,result:{turn:{id:'turn'}}});fs.writeFileSync(process.env.FIXTURE_PARAMS,JSON.stringify({thread,turn:params,pid:process.pid,cwd:process.cwd()}));",
  "while(process.env.FIXTURE_WAIT==='1'&&!fs.existsSync(process.env.FIXTURE_PARAMS+'.release'))await new Promise(resolve=>setTimeout(resolve,10));",
  "event('item/started',{item:{type:'agentMessage',phase:'commentary',id:'note',text:'PRIVATE_PROGRESS'}});",
  "event('item/completed',{item:{type:'reasoning',id:'r',summary:['PRIVATE_SUMMARY']}});",
  "if(process.env.FIXTURE_TOOL==='yes')event('rawResponseItem/completed',{item:{type:'function_call',namespace:'workday',name:'workday_artifact_write',arguments:'{}',call_id:'x'}});",
  "event('item/agentMessage/delta',{itemId:'final',delta:process.env.FIXTURE_REPLY});event('turn/completed',{turn:{id:'turn',status:'completed'}});});",
 ].join('\n'),{mode:0o700});
 vi.stubEnv('WORKDAY_CODEX_CLI',cli);vi.stubEnv('FIXTURE_PARAMS',wire);
 const onActivity=vi.fn(),onDelta=vi.fn();
 const base:ModelTurnInput={route:{sourceId:'fixture',sourceVersion:1,modelId:'codex-default',protocol:'codex-cli'},secret:'',baseUrl:'',instructions:'fixture',
  messages:[{role:'user',content:[{type:'text',text:'Make an HTML draft.'}]}],nativeHistory:[],tools:[{name:'workday_artifact_write',description:'fixture',effect:'draft',parameters:{type:'object',properties:{}}}],signal,onActivity,onDelta};
 return {onActivity,onDelta,params:async()=>JSON.parse(await fs.readFile(wire,'utf8')),release:()=>fs.writeFile(wire+'.release',''),
  run:(value:unknown,recovery=true,emitTool=false)=>{vi.stubEnv('FIXTURE_REPLY',typeof value==='string'?value:JSON.stringify(value));vi.stubEnv('FIXTURE_TOOL',emitTool?'yes':'no');return runLocalCodexTurn({...base,...(recovery?{htmlRecovery:true}:{})});}};
}

it('lets a silent HTML recovery reach its first byte within the host work deadline',async()=>{
 const f=await fixture(),oldCutoff=new AbortController(),timeout=AbortSignal.timeout.bind(AbortSignal);
 vi.stubEnv('FIXTURE_WAIT','1');
 const clock=vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>ms===120000?oldCutoff.signal:timeout(ms));
 try{
  const finished=f.run(draft).catch(error=>({error}));
  await vi.waitFor(f.params,{timeout:4000}); // The CLI accepted turn/start and has sent no generation events.
  oldCutoff.abort(new DOMException('Fixture 120s elapsed','TimeoutError'));
  await f.release();
  expect(await finished).toMatchObject({text:draft.reply,htmlDraft:{name:draft.filename,content:html}});
  expect(f.onActivity).not.toHaveBeenCalled();expect(f.onDelta).not.toHaveBeenCalled();
 }finally{clock.mockRestore();}
});

it.each(['AbortError','TimeoutError'])('honors a host %s during a silent turn and reaps the CLI',async name=>{
 const controller=new AbortController(),f=await fixture(controller.signal);
 vi.stubEnv('FIXTURE_WAIT','1');
 const finished=f.run(draft).catch(error=>error);
 const {pid,cwd}=await vi.waitFor(f.params,{timeout:4000});
 controller.abort(new DOMException('Fixture stopped',name));
 expect(await finished).toMatchObject(name==='TimeoutError'?{code:'TIMEOUT'}:{name:'AbortError'});
 expect(()=>process.kill(pid,0)).toThrow(expect.objectContaining({code:'ESRCH'}));
 await expect(fs.stat(cwd)).rejects.toMatchObject({code:'ENOENT'});
 expect(f.onActivity).not.toHaveBeenCalled();expect(f.onDelta).not.toHaveBeenCalled();
});

it('requests a schema without exposing tools or streaming private JSON and returns only the validated HTML draft',async()=>{
 const f=await fixture(),result=await f.run(draft);
 expect(result).toMatchObject({text:draft.reply,calls:[],htmlDraft:{name:draft.filename,content:html},nativeOutput:[{role:'assistant',content:draft.reply}]});
 const {thread,turn}=await f.params();expect(thread.dynamicTools).toEqual([]);expect(turn.outputSchema).toMatchObject({type:'object',required:['status','filename','html','reply'],additionalProperties:false});
 expect(f.onActivity).not.toHaveBeenCalled();expect(f.onDelta).not.toHaveBeenCalled();
 const normal=await f.run(draft,false);expect(normal.text).toBe(JSON.stringify(draft));expect(normal.htmlDraft).toBeUndefined();
});

it('accepts a request for missing input and rejects malformed, unsafe, or tool-producing recovery responses',async()=>{
 const f=await fixture(),question='缺少图片，能补充原图吗？';
 const answer=await f.run({status:'needs_input',filename:'',html:'',reply:question});
 expect(answer).toMatchObject({text:question,calls:[]});expect(answer.htmlDraft).toBeUndefined();
 for(const bad of ['bad syntax',{...draft,extra:true},{...draft,status:'needs_input'},{...draft,reply:''},{...draft,filename:'../page.html'},
  {...draft,filename:'file.md'},{...draft,html:'broken html'},{...draft,html:'<!doctype html><html><body><script></script></body></html>'},
  {...draft,reply:JSON.stringify(draft)},{...draft,reply:html},
  {...draft,html:'<!doctype html><html><body>'+'界'.repeat(22000)+'</body></html>'}]){
  await expect(f.run(bad)).rejects.toThrow();
 }
 await expect(f.run(draft,true,true)).rejects.toMatchObject({code:'CLI_TOOL_NOT_OFFERED'});
 expect(f.onActivity).not.toHaveBeenCalled();expect(f.onDelta).not.toHaveBeenCalled();
});
