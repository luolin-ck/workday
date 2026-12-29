import {it,expect,vi} from 'vitest';
import {runAgentLoop,SupersededTool} from '../../src/main/cowork/agent-loop';
import {protectedClarification} from '../../src/main/cowork/clarification';
import {askTool,askUser,WorkInputRequired} from '../../src/main/cowork/work-question';
import type {AgentCheckpoint,AgentLoopOptions,ModelTurnResult,RuntimeTool,RuntimeToolCall} from '../../src/main/cowork/runtime-contracts';

const write:RuntimeTool={name:'write',description:'fixture',effect:'external',parameters:{type:'object',properties:{title:{type:'string'}},required:['title']}};
const create=(id:string,title=id)=>({name:write.name,id,arguments:JSON.stringify({title})});
const question=(id:string,prompt='按哪个区域统计？')=>({name:askTool.name,id,arguments:JSON.stringify({question:prompt})});
const steer={id:'supplement',message:{role:'user' as const,content:[{type:'text' as const,text:'取消未执行的动作'}]}};
function turn(...calls:RuntimeToolCall[]):ModelTurnResult{
 return {text:calls.length?'':'done',calls,nativeOutput:calls.length?
  calls.map(c=>({type:'function_call',name:c.name,call_id:c.id,arguments:c.arguments})):[{role:'assistant',content:'done'}]};
}
function setup(extra:Partial<AgentLoopOptions>):AgentLoopOptions{
 return {route:{sourceId:'s',sourceVersion:1,modelId:'m',protocol:'responses'},baseUrl:'https://fixture.invalid',secret:'',
  instructions:'fixture',messages:[],tools:[write,askTool],signal:new AbortController().signal,
  operationScope:'fixture',usage:{modelCalls:0,toolCalls:0},authorize:async()=>{},persist:async()=>{},
  executeTool:vi.fn(async()=>'saved'),runModel:async()=>turn(),...extra};
}

it.each(['pending','intent','between'] as const)('stops unissued operations when steering lands at %s',async phase=>{
 let newer=false,round=0;
 const actions:string[]=[];
 const result=await runAgentLoop(setup({
  takeInput:async()=>newer?[steer]:[],
  persist:async cp=>{
   if(phase==='pending'&&cp.pendingCalls?.length)newer=true;
   if(phase==='intent'&&cp.receipts[0]?.status==='executing')newer=true;
  },
  executeTool:async c=>{actions.push(c.id);if(phase==='between')newer=true;return 'saved';},
  runModel:async()=>++round===1?turn(create('first'),create('second')):turn()
 }));
 expect(actions).toEqual(phase==='between'?['first']:[]);
 expect(result.usage.toolCalls).toBe(actions.length);
 expect(result.state.receipts.map(r=>r.callId)).toEqual(actions);
 const history=result.state.nativeHistory;
 expect(history.filter(m=>m.type==='function_call_output').map(m=>m.call_id)).toEqual(['first','second']);
 expect(JSON.parse(String(history.find(m=>m.call_id==='second'&&m.type==='function_call_output')?.output))).toMatchObject({applied:false,error:{code:'SUPERSEDED'}});
 expect(history.at(-2)?.role).toBe('user');
 expect(result.state.acceptedInputIds).toEqual([steer.id]);
});

it('resumes a partial batch without losing successful writes or caching the skipped one',async()=>{
 let saved!:AgentCheckpoint;
 const controller=new AbortController();
 const original=setup({
  signal:controller.signal,runModel:async()=>turn(create('A'),create('B')),
  persist:async cp=>{saved=cp;if(cp.receipts[0]?.status==='complete')controller.abort();}
 });
 await expect(runAgentLoop(original)).rejects.toHaveProperty('name','AbortError');
 const issued:string[]=[];
 let round=0;
 const resumed=await runAgentLoop(setup({
  usage:original.usage,checkpoint:saved,takeInput:async()=>[steer],
  executeTool:async c=>{issued.push(c.id);return 'saved';},
  runModel:async()=>++round===1?turn(create('newA','A'),create('newB','B')):turn()
 }));
 expect(issued).toEqual(['newB']);
 expect(resumed.state.receipts.map(r=>r.callId)).toEqual(['A','newB']);
 expect(resumed.usage.toolCalls).toBe(2);
 expect(resumed.state.nativeHistory).toContainEqual({type:'function_call_output',call_id:'A',output:'saved'});
});

it('blocks stale questions before pausing for a now irrelevant choice',async()=>{
 let round=0;
 const o=setup({takeInput:async()=>round?[steer]:[],runModel:async()=>++round===1?turn(question('q')):turn(),
  executeTool:async(_call,args)=>askUser(args)});
 const {state}=await runAgentLoop(o);
 expect(state.awaiting).toBeUndefined();
 expect(state.acceptedInputIds).toEqual([steer.id]);
});

it('clears an obsolete streamed draft before sending the next reply',async()=>{
 let round=0;
 const stream:string[]=[];
 const o=setup({takeInput:async()=>round?[steer]:[],onDelta:async value=>{stream.push(value);},onRejectedDraft:async()=>{stream.push('reset');},
  runModel:async input=>{
   if(++round!==1){await input.onDelta?.('done');return turn();}
   await input.onDelta?.('我将创建');
   return {...turn(create('A')),text:'我将创建'};
  }});
 await runAgentLoop(o);
 expect(stream).toEqual(['我将创建','reset','done']);
 expect(o.executeTool).not.toHaveBeenCalled();
});

it('does not infer cancellation from arbitrary tool output',async()=>{
 let round=0;
 const o=setup({runModel:async()=>++round<3?turn(create('id'+round,'A')):turn(),
  executeTool:vi.fn(async()=>JSON.stringify({applied:false,error:{code:'SUPERSEDED'}}))});
 await runAgentLoop(o);
 expect(o.executeTool).toHaveBeenCalledOnce();
});

it('respects an atomic host veto and cancels the rest of the old batch',async()=>{
 let round=0;
 const actions:string[]=[];
 const {state,usage}=await runAgentLoop(setup({
  runModel:async()=>++round===1?turn(create('A'),create('B')):round===2?turn(create('newA','A')):turn(),
  executeTool:async c=>{actions.push(c.id);if(c.id==='A')throw new SupersededTool();return 'ok';}
 }));
 expect(actions).toEqual(['A','newA']);
 expect(state.receipts.map(r=>r.callId)).toEqual(['newA']);
 expect(usage.toolCalls).toBe(1);
 expect(state.nativeHistory.filter(item=>String(item.output).includes('SUPERSEDED'))).toHaveLength(2);
});

it('cancels stale project drafts before the proposal can read or modify the project',async()=>{
 let round=0;
 const o=setup({tools:[{...write,name:'workday_project',effect:'draft'}],
  takeInput:async()=>round?[steer]:[],
  runModel:async()=>++round===1?turn({...create('draft'),name:'workday_project'}):turn()});
 await runAgentLoop(o);
 expect(o.executeTool).not.toHaveBeenCalled();
});

it.each([true,false])('rejects the entire mixed question proposal and permits a bounded correction (repeats=%s)',async repeats=>{
 let round=0;
 const o=setup({runModel:async input=>{
  if(++round===1||round===2&&repeats)return turn(create('A'),question('q'));
  if(repeats)expect(input.tools).toHaveLength(0);
  else expect(input.instructions).toContain('workday_ask_user alone');
  return turn();
 }});
 const result=await runAgentLoop(o);
 expect(result.text).toBe('done');
 expect(round).toBe(repeats?3:2);
 expect(o.executeTool).not.toHaveBeenCalled();
});

it('does not let a mixed question hide a malformed action',async()=>{
 let round=0;
 const o=setup({runModel:async()=>++round===1?turn(question('q'),{...create('A'),arguments:'{'}):turn()});
 await expect(runAgentLoop(o)).rejects.toThrow('不是完整 JSON');
 expect(round).toBe(1);
 expect(o.executeTool).not.toHaveBeenCalled();
});

it.each(['api_token','认证信息','许可执行','登\u200B录','https：//fixture.invalid'])('excludes protected choices from reuse, %s',value=>{
 expect(protectedClarification(value)).toBe(true);
});

it.each(['same','choices','changed','new-input','approval','escaped','url','missing-answer'] as const)('handles an immediately repeated clarification, case %s',async mode=>{
 const first=question('Q1',mode==='approval'||mode==='escaped'?'是否授权访问？':undefined);
 if(mode==='choices')first.arguments=JSON.stringify({question:'按哪个区域统计？',allowText:false,options:['范围甲','范围乙']});
 let saved!:AgentCheckpoint;
 const base=setup({runModel:async()=>turn(first),executeTool:async(_c,args)=>askUser(args),persist:async cp=>{saved=cp;}});
 await expect(runAgentLoop(base)).rejects.toBeInstanceOf(WorkInputRequired);
 saved.awaiting!.answer=mode==='url'?'https://fixture.invalid/范围甲':'范围甲';
 let round=0;
 const next=runAgentLoop({...base,checkpoint:saved,takeInput:async()=>mode==='new-input'?[steer]:[],
  pageToolResult:async text=>mode==='missing-answer'?'missing':text,
  runModel:async input=>{
   if(mode!=='missing-answer')expect(JSON.stringify(input.nativeHistory)).toContain('范围甲');
   if(mode==='escaped')return turn({...first,id:'Q2',arguments:first.arguments.replace('授权','\\u6388\\u6743')});
   if(++round===1)return turn(mode==='changed'?question('Q2','哪个季度？'):{...first,id:'Q2'});
   return turn();
  }
 });
 if(mode!=='same'&&mode!=='choices'){await expect(next).rejects.toBeInstanceOf(WorkInputRequired);return;}
 const {state}=await next;
 expect(round).toBe(2);
 expect(state.receipts.map(r=>r.callId)).toEqual(['Q1']);
 expect(state.awaiting).toBeUndefined();
});

it.each(['responses','chat-completions'] as const)('corrects a mixed proposal and shows one question even with explicit defaults over %s',async protocol=>{
 const retry={...question('Q2'),arguments:JSON.stringify({question:' 按哪个区域统计？ ',allowText:true,options:[]})};
 const turns=[[create('A'),question('mixed')],[question('Q1')],[retry],[]];
 const requests:string[]=[];
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
  requests.push(String(init.body));
  const calls=turns.shift();
  if(!calls)throw Error('unexpected request');
  if(protocol==='responses')return Response.json({status:'completed',output:calls.length?turn(...calls).nativeOutput:
   [{type:'message',role:'assistant',content:[{type:'output_text',text:'done'}]}]});
  const tool_calls=calls.map(({id,...fn})=>({type:'function',id,function:fn}));
  return Response.json({choices:[{finish_reason:calls.length?'tool_calls':'stop',message:{role:'assistant',content:calls.length?null:'done',tool_calls}}]});
 });
 try{
  let saved!:AgentCheckpoint;
  const base=setup({route:{sourceId:'s',sourceVersion:1,modelId:'m',protocol},runModel:undefined,messages:[steer.message],
   executeTool:vi.fn(async(_call:RuntimeToolCall,args:Record<string,unknown>)=>askUser(args)),persist:async cp=>{saved=cp;}});
  await expect(runAgentLoop(base)).rejects.toBeInstanceOf(WorkInputRequired);
  saved.awaiting!.answer='范围甲';
  const result=await runAgentLoop({...base,checkpoint:saved});
  expect(result.text).toBe('done');
  expect(base.executeTool).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(4);
  expect(requests.at(-1)).toContain('范围甲');
  expect(result.state.receipts.map(r=>r.callId)).toEqual(['Q1']);
 }finally{vi.unstubAllGlobals();}
});
