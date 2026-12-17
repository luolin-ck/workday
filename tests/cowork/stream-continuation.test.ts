import {afterEach,expect,it,vi} from 'vitest';
import {runAgentLoop} from '../../src/main/cowork/agent-loop';
import type {AgentLoopOptions} from '../../src/main/cowork/runtime-contracts';

afterEach(()=>vi.unstubAllGlobals());

type Protocol='responses'|'chat-completions';
function stream(events:unknown[]){
 const body=events.map(event=>'data: '+(typeof event==='string'?event:JSON.stringify(event))+'\n\n').join('');
 return new Response(body,{headers:{'content-type':'text/event-stream'}});
}
function answer(protocol:Protocol,parts:string[],complete=false){
 const events:unknown[]=parts.map(delta=>protocol==='responses'
  ?{type:'response.output_text.delta',delta}
  :{choices:[{delta:{content:delta}}]});
 if(complete){
  if(protocol==='responses')events.push({type:'response.completed',response:{status:'completed',output:[
   {type:'message',role:'assistant',content:[{type:'output_text',text:parts.join('')}]}
  ]}});
  else events.push({choices:[{finish_reason:'stop',delta:{}}]},'[DONE]');
 }
 return stream(events);
}
function setup(protocol:Protocol,replies:(()=>Response)[],overrides:Partial<AgentLoopOptions>={}){
 const sent:Record<string,any>[]=[],output:string[]=[];
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
  sent.push(JSON.parse(String(init.body)));
  return replies.shift()?.()??new Response(null,{status:503});
 });
 const options:AgentLoopOptions={
  route:{protocol,modelId:'model',sourceId:'source',sourceVersion:1},baseUrl:'https://fixture.invalid/v1',
  instructions:'Use confirmed results.',messages:[{role:'user',content:[{type:'text',text:'Write a report'}]}],secret:'',
  tools:[{name:'save',effect:'external',description:'Save',parameters:{type:'object',properties:{}}}],
  signal:new AbortController().signal,usage:{modelCalls:0,toolCalls:0},operationScope:'test',persist:vi.fn(async()=>{}),
  authorize:()=>{},executeTool:vi.fn(async()=>'saved'),onDelta:text=>{output.push(text);},...overrides
 };
 return {run:()=>runAgentLoop(options),sent,output,options};
}

it.each(['responses','chat-completions'] as const)('continues a broken %s answer once and commits one clean history entry',async protocol=>{
 const prefix='第一段。\n\n接下来的内容';
 const f=setup(protocol,[()=>answer(protocol,[prefix]),()=>answer(protocol,['接下','来的内容','是结论。'],true)]);
 const {text,state,usage}=await f.run();
 expect(f.sent).toHaveLength(2);
 expect(f.sent[1].model).toBe(f.sent[0].model);
 expect(f.sent[1].tools??[]).toHaveLength(0);
 const history=f.sent[1].input??f.sent[1].messages;
 expect(history.at(-2)).toMatchObject({role:'assistant',content:prefix});
 expect(history.at(-1).role).toBe('user');
 expect(text).toBe(prefix+'是结论。');
 expect(f.output.join('')).toBe(text);
 expect(state.nativeHistory).toHaveLength(2);
 expect(state.nativeHistory.at(-1)).toEqual({role:'assistant',content:text});
 expect(state.rounds).toBe(2);
 expect(usage.modelCalls).toBe(2);
});
it('keeps Markdown when a connection drops mid-line and the continuation starts with punctuation',async()=>{
 const f=setup('responses',[()=>answer('responses',['**关键内容**\n']),()=>answer('responses',['\n','下一段'],true)]);
 expect((await f.run()).text).toBe('**关键内容**\n\n下一段');
 expect(f.output.join('')).toBe('**关键内容**\n\n下一段');
});
it('does not duplicate a whole answer echoed in several chunks',async()=>{
 const f=setup('responses',[()=>answer('responses',['部分正文']),()=>answer('responses',['部分','正','文和后续'],true)]);
 expect((await f.run()).text).toBe('部分正文和后续');
 expect(f.output.join('')).toBe('部分正文和后续');
});
it('retains new output after a second interruption and does not start another call',async()=>{
 const f=setup('responses',[()=>answer('responses',['第一段']),()=>answer('responses',['第二段'])]);
 await expect(f.run()).rejects.toThrow(/自动续写.*已保留/);
 expect(f.sent).toHaveLength(2);
 expect(f.output.join('')).toBe('第一段第二段');
});
it('does not accept an empty or entirely repeated continuation as a successful answer',async()=>{
 const f=setup('responses',[()=>answer('responses',['完整的开头']),()=>answer('responses',['完整的开头'],true)]);
 await expect(f.run()).rejects.toThrow();
 expect(f.sent).toHaveLength(2);
 expect(f.output.join('')).toBe('完整的开头');
});
it('does not re-enable tools or start a correction when the continuation asks for a tool',async()=>{
 const f=setup('responses',[()=>answer('responses',['初稿']),()=>Response.json({status:'completed',output:[
  {type:'function_call',call_id:'again',name:'save',arguments:'{}'}
 ]})]);
 await expect(f.run()).rejects.toThrow();
 expect(f.sent).toHaveLength(2);
 expect(f.options.executeTool).not.toHaveBeenCalled();
 expect(f.output).toEqual(['初稿']);
});
it('respects stop while the next request is being checkpointed',async()=>{
 const controller=new AbortController();
 const f=setup('responses',[()=>answer('responses',['未写完'])],{
  signal:controller.signal,persist:async state=>{if(state.rounds===2)controller.abort();}
 });
 await expect(f.run()).rejects.toMatchObject({name:'AbortError'});
 expect(f.sent).toHaveLength(1);
 expect(f.output.join('')).toBe('未写完');
});
it.each([
 ['no text',[]],
 ['explicit provider failure',[{type:'response.output_text.delta',delta:'部分'},{type:'response.failed',response:{error:{message:'failed'}}}]],
 ['bad JSON',[{type:'response.output_text.delta',delta:'部分'},'invalid']],
 ['unfinished tool',[{type:'response.output_text.delta',delta:'部分'},{type:'response.output_item.added',output_index:1,item:{type:'function_call',call_id:'one',name:'save',arguments:''}}]]
] as const)('does not replay %s',async(_case,events)=>{
 const f=setup('responses',[()=>stream([...events])]);
 await expect(f.run()).rejects.toThrow();
 expect(f.sent).toHaveLength(1);
 expect(f.options.executeTool).not.toHaveBeenCalled();
});
it('waits for two full idle minutes after the latest bytes, then continues the same text',async()=>{
 vi.useFakeTimers();
 try{
  let send!:(delta:string)=>void;
  const stalled=()=>new Response(new ReadableStream<Uint8Array>({start(controller){
   send=delta=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:'response.output_text.delta',delta})+'\n\n'));
  }}),{headers:{'content-type':'text/event-stream'}});
  const f=setup('responses',[stalled,()=>answer('responses',['结尾'],true)]);
  const result=f.run();
  await vi.advanceTimersByTimeAsync(85_000);
  send('开头，');
  await vi.advanceTimersByTimeAsync(85_000);
  send('中段，');
  await vi.advanceTimersByTimeAsync(119_999);
  expect(f.output.join('')).toBe('开头，中段，');
  expect(f.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.sent).toHaveLength(2);
  expect((await result).text).toBe('开头，中段，结尾');
  expect(vi.getTimerCount()).toBe(0);
 }finally{vi.useRealTimers();}
});

it('replans from the new user steering instead of continuing a superseded draft',async()=>{
 const rejected=vi.fn(async()=>{});
 let peek=0;
 const f=setup('responses',[()=>answer('responses',['旧的正文']),()=>answer('responses',['新的正文'],true)],{
  takeInput:async()=>++peek<2?[]:[{id:'new',message:{role:'user',content:[{type:'text',text:'Change direction'}]}}],
  onRejectedDraft:rejected,
 });
 expect((await f.run()).text).toBe('新的正文');
 expect(rejected).toHaveBeenCalledOnce();
 expect(f.sent[1].tools).toHaveLength(1);
 expect(JSON.stringify(f.sent[1].input)).not.toContain('旧的正文');
});

it('does not let a stream callback failure look like a network interruption',async()=>{
 const seen:string[]=[];
 const f=setup('responses',[()=>answer('responses',['第一段','第二段'])],{onDelta:part=>{
  if(seen.length)throw new Error('fixture storage unavailable');
  seen.push(part);
 }});
 await expect(f.run()).rejects.toThrow();
 expect(seen).toEqual(['第一段']);
 expect(f.sent).toHaveLength(1);
});

it('does not promote private progress to a public answer on disconnect',async()=>{
 const f=setup('responses',[()=>stream([
  {type:'response.output_item.added',output_index:0,item:{type:'message',role:'assistant',phase:'commentary'}},
  {type:'response.output_text.delta',output_index:0,delta:'progress'}
 ])]);
 await expect(f.run()).rejects.toThrow();
 expect(f.output).toEqual([]);
 expect(f.sent).toHaveLength(1);
});

it('does not retry malformed or interrupted tool calls mixed into chat text',async()=>{
 const f=setup('chat-completions',[()=>stream([
  {choices:[{delta:{content:'正在处理'}}]},
  {choices:[{delta:{tool_calls:[{index:0,id:'write',function:{name:'save',arguments:'{'}}]}}]}
 ])]);
 await expect(f.run()).rejects.toThrow();
 expect(f.sent).toHaveLength(1);
 expect(f.options.executeTool).not.toHaveBeenCalled();
});

it('does not send a new request after the user stops a stalled stream',async()=>{
 const stop=new AbortController();
 const cancel=vi.fn();
 const stalled=()=>new Response(new ReadableStream<Uint8Array>({start(controller){
  controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"未完成"}\n\n'));
 },cancel}),{headers:{'content-type':'text/event-stream'}});
 const f=setup('responses',[stalled],{signal:stop.signal});
 const result=f.run();
 await vi.waitFor(()=>expect(f.output).toEqual(['未完成']));
 stop.abort();
 await expect(result).rejects.toMatchObject({name:'AbortError'});
 expect(f.sent).toHaveLength(1);
 expect(cancel).toHaveBeenCalledOnce();
});

it('can continue after EOF splits a multi-byte character in the next event',async()=>{
 const encoder=new TextEncoder();
 const wire=encoder.encode('data: {"type":"response.output_text.delta","delta":"已收到"}\n\ndata: {"type":"response.output_text.delta","delta":"词');
 const f=setup('responses',[
  ()=>new Response(wire.slice(0,-1),{headers:{'content-type':'text/event-stream'}}),
  ()=>answer('responses',['词语'],true)
 ]);
 expect((await f.run()).text).toBe('已收到词语');
 expect(f.output.join('')).toBe('已收到词语');
});
it('keeps a repeated Markdown marker when the first part only contained punctuation',async()=>{
 const f=setup('responses',[()=>answer('responses',['*']),()=>answer('responses',['*标题**'],true)]);
 expect((await f.run()).text).toBe('**标题**');
});
it('keeps a compatible text stream resumable when the tool array is empty',async()=>{
 const f=setup('chat-completions',[
  ()=>stream([{choices:[{delta:{content:'正文',tool_calls:[],refusal:''}}]}]),
  ()=>answer('chat-completions',['继续'],true)
 ]);
 expect((await f.run()).text).toBe('正文继续');
});
