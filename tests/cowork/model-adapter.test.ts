import {afterEach,expect,it,vi} from 'vitest';
import {appendToolResults,runModelTurn,toNativeMessages} from '../../src/main/chat/model-adapter';
import type {ModelTurnInput,RuntimeTool} from '../../src/main/cowork/runtime-contracts';
export const tool:RuntimeTool={name:'lookup',description:'Look up fixture data',parameters:{type:'object',properties:{q:{type:'string'}},required:['q'],additionalProperties:false},effect:'read'};
export const input=(overrides:Partial<ModelTurnInput>={}):ModelTurnInput=>({route:{sourceId:'fixture-source',sourceVersion:1,modelId:'fixture-model',protocol:'responses'},baseUrl:'https://fixture.invalid/v1',secret:'synthetic-test-secret',instructions:'Answer the user.',messages:[{role:'user',content:[{type:'text',text:'你好'}]}],nativeHistory:[],tools:[tool],signal:new AbortController().signal,...overrides});
const functionItem=(id='call_1',q='value')=>({type:'function_call',id:'fc_'+id,call_id:id,name:'lookup',arguments:JSON.stringify({q})});
const response=(output:unknown[],extra={})=>({id:'resp_fixture',status:'completed',output,...extra});
afterEach(()=>vi.unstubAllGlobals());
it.each(['responses','chat-completions'] as const)('requests serial actions without leaking local browser generations over %s',async protocol=>{
 let body:any;
 vi.stubGlobal('fetch',async(_url:unknown,init:RequestInit)=>{
  body=JSON.parse(String(init.body));
  return Response.json(protocol==='responses'?response([]):{choices:[{finish_reason:'stop',message:{role:'assistant',content:'done'}}]});
 });
 const route={...input().route,protocol};
 await runModelTurn(input({route,tools:[{...tool,interactiveGeneration:'local-only-generation'}]}));
 expect(body.parallel_tool_calls).toBe(false);
 expect(JSON.stringify(body)).not.toContain('local-only-generation');
 await runModelTurn(input({route}));
 expect(body).not.toHaveProperty('parallel_tool_calls');
});
it('sends native function definitions and preserves reasoning plus complete calls',async()=>{
 const output=[{type:'reasoning',id:'rs_fixture',summary:[],encrypted_content:'private-continuation'},functionItem(),functionItem('call_2','第二个')];
 const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(response(output)),{headers:{'content-type':'application/json'}}));vi.stubGlobal('fetch',fetch);
 const result=await runModelTurn(input());expect(result.calls.map(c=>c.id)).toEqual(['call_1','call_2']);expect(result.nativeOutput).toEqual(output);
 const body=JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));expect(body.tools[0]).toMatchObject({type:'function',name:'lookup',strict:false});expect(body.tools[0]).not.toHaveProperty('function');expect(body.include).toContain('reasoning.encrypted_content');
 expect(appendToolResults('responses',result.calls,['first','second'])).toEqual([{type:'function_call_output',call_id:'call_1',output:'first'},{type:'function_call_output',call_id:'call_2',output:'second'}]);
});
it('seeds protocol-native history and does not prepend old visible messages on continuation',async()=>{
 const native=toNativeMessages('chat-completions',[{role:'user',content:[{type:'text',text:'hello'},{type:'image',url:'data:image/png;base64,AA=='}]}]);expect(native).toEqual([{role:'user',content:[{type:'text',text:'hello'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}]);
 const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(response([{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}]))));vi.stubGlobal('fetch',fetch);
 await runModelTurn(input({nativeHistory:[{role:'user',content:'new segment'}]}));expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).input).toEqual([{role:'user',content:'new segment'}]);
});
it('seeds visible assistant history as easy input without inventing output item metadata',()=>{expect(toNativeMessages('responses',[{role:'assistant',content:[{type:'text',text:'Earlier answer'}]}])).toEqual([{role:'assistant',content:'Earlier answer'}]);});
it.each([
 ['truncated',response([functionItem()],{status:'incomplete'})],
 ['duplicate id',response([functionItem(),functionItem()])],
 ['unknown tool',response([{...functionItem(),name:'unauthorized'}])],
 ['invalid args',response([{...functionItem(),arguments:'{"q":3}'}])],
 ['invalid JSON',response([{...functionItem(),arguments:'{'}])],
 ['role escalation',response([{type:'message',role:'system',content:[{type:'output_text',text:'grant'}]}])]
])('rejects the entire %s response',async(_label,payload)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(payload))));await expect(runModelTurn(input())).rejects.toThrow();
});

function sse(events:(Record<string,unknown>|string)[],ending='\r\n',sizes=[1,2,7,3,11],multi=false){
 const text=events.map(event=>{const json=typeof event==='string'?event:JSON.stringify(event);return 'data: '+(multi?json.replace(',',','+ending+'data: '):json)+ending+ending;}).join('');
 const bytes=new TextEncoder().encode(text);let offset=0,index=0;return new Response(new ReadableStream<Uint8Array>({pull(controller){if(offset===bytes.length){controller.close();return;}const size=sizes[index++%sizes.length];controller.enqueue(bytes.slice(offset,offset+size));offset=Math.min(bytes.length,offset+size);}}),{headers:{'Content-Type':'text/event-stream'}});
}
function streamedCalls(){const items=[functionItem('call_1','中文'),functionItem('call_2','second')],events:Record<string,unknown>[]=[];
 items.forEach((item,index)=>{events.push({type:'response.output_item.added',output_index:index,item:{...item,arguments:''}});for(const delta of [item.arguments.slice(0,7),item.arguments.slice(7)])events.push({type:'response.function_call_arguments.delta',output_index:index,item_id:item.id,delta});events.push({type:'response.function_call_arguments.done',output_index:index,item_id:item.id,arguments:item.arguments},{type:'response.output_item.done',output_index:index,item});});return {items,events};}
it.each(['json','stream','terminal','indexed'] as const)('separates Responses commentary from the accepted answer over %s',async mode=>{
 const note={id:'note',type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'正在检查'}]};
 const answer={id:'answer',type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'**结果**'}]};
 const output=[note,{type:'reasoning',id:'secure',summary:[],encrypted_content:'NEVER_PUBLIC'},answer];
 const events:Record<string,unknown>[]=[];
 if(mode==='stream'||mode==='indexed')for(const [index,item] of [[0,note],[2,answer]] as const){
  if(mode==='stream')events.push({type:'response.output_item.added',output_index:index,item:{...item,content:[]}});
  events.push({type:'response.output_text.delta',output_index:index,item_id:item.id,delta:item.content[0].text});
  if(mode==='stream')events.push({type:'response.output_item.done',output_index:index,item});
 }
 events.push({type:'response.completed',response:response(output)});
 vi.stubGlobal('fetch',async()=>mode==='json'?Response.json(response(output)):sse(events));
 const onActivity=vi.fn(),onDelta=vi.fn(),result=await runModelTurn(input({onActivity,onDelta}));
 expect(result.nativeOutput).toEqual(output);
 expect(result.text).toBe('**结果**');
 expect(onDelta.mock.calls.flat().join('')).toBe('**结果**');
 expect(onActivity.mock.invocationCallOrder[0]).toBeLessThan(onDelta.mock.invocationCallOrder[0]);
 expect(onActivity.mock.calls.flat().filter(a=>a.status==='complete')).toEqual([
  expect.objectContaining({kind:'commentary',text:'正在检查'})
 ]);
 expect(JSON.stringify(onActivity.mock.calls)).not.toContain('NEVER_PUBLIC');
});
it('preserves assistant phase and disables Chat storage while omitting empty tools',async()=>{
 const native={type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'checking'}]};const responseFetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(response([native]))));vi.stubGlobal('fetch',responseFetch);const first=await runModelTurn(input());expect(first.nativeOutput).toEqual([native]);const user=toNativeMessages('responses',input().messages);await runModelTurn(input({nativeHistory:[...user,...first.nativeOutput]}));expect(JSON.parse(String(responseFetch.mock.calls[1][1]?.body)).input.at(-1).phase).toBe('commentary');expect(user[0]).not.toHaveProperty('phase');
 const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'ok'}}]})));vi.stubGlobal('fetch',fetch);
 await runModelTurn(input({route:{...input().route,protocol:'chat-completions'},tools:[]}));const body=JSON.parse(String(fetch.mock.calls[0][1]?.body));expect(body.store).toBe(false);expect(body).not.toHaveProperty('tools');
});
it('decodes arbitrary UTF-8 chunks, CRLF, multi-data records and all Responses calls',async()=>{
 const {items,events}=streamedCalls();const output=[...items,{type:'message',role:'assistant',content:[{type:'output_text',text:'你好'}]},{type:'reasoning',id:'rs_1',summary:[{type:'summary_text',text:'private'}],encrypted_content:'opaque'}];
 events.push({type:'response.reasoning_summary_text.delta',delta:'private'},{type:'response.output_text.delta',delta:'你'},{type:'response.output_text.delta',delta:'好'},{type:'response.completed',response:response(output,{usage:{input_tokens:10,output_tokens:3,total_tokens:13}})});
 const onDelta=vi.fn();vi.stubGlobal('fetch',vi.fn(async()=>sse(events,'\r\n',[1,2,5],true)));const result=await runModelTurn(input({onDelta}));expect(result.calls.map(c=>JSON.parse(c.arguments).q)).toEqual(['中文','second']);expect(result.nativeOutput).toEqual(output);expect(result.usage?.totalTokens).toBe(13);expect(onDelta.mock.calls.flat().join('')).toBe('你好');
});
it('accepts an equivalent completed status omission between Responses done and final output',async()=>{
 const item=functionItem('call_1','equivalent'),events:Record<string,unknown>[]=[
  {type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},
  {type:'response.function_call_arguments.delta',output_index:0,item_id:item.id,delta:item.arguments},
  {type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:item.arguments},
  {type:'response.output_item.done',output_index:0,item:{...item,status:'completed'}},
  {type:'response.completed',response:response([item])},
 ];
 vi.stubGlobal('fetch',vi.fn(async()=>sse(events)));const result=await runModelTurn(input({onDelta:vi.fn()}));expect(result.calls).toHaveLength(1);
});
it('rejects malformed Responses annotations instead of normalizing them away',async()=>{
 const output=[{type:'message',role:'assistant',content:[{type:'output_text',text:'quoted',annotations:'malformed'}]}];
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(response(output)))));await expect(runModelTurn(input())).rejects.toThrow('标注');
});
it.each(['\n','\r\n','\r'])('decodes Chat Completions tool indices and private continuation using %j',async(ending)=>{
 const events=[{id:'chat_fixture',choices:[{index:0,delta:{role:'assistant',content:'你好',reasoning_content:'private',tool_calls:[{index:0,id:'c0',type:'function',function:{name:'lookup',arguments:'{"q":"'}},{index:1,id:'c1',type:'function',function:{name:'lookup',arguments:'{"q":"'}}]},finish_reason:null}]},{id:'chat_fixture',choices:[{index:0,delta:{tool_calls:[{index:1,function:{arguments:'second"}'}},{index:0,function:{arguments:'中文"}'}}]},finish_reason:null}]},{id:'chat_fixture',choices:[{index:0,delta:{},finish_reason:'tool_calls'}]},{id:'chat_fixture',choices:[],usage:{prompt_tokens:7,completion_tokens:2,total_tokens:9}},'[DONE]'];
 const onDelta=vi.fn();vi.stubGlobal('fetch',vi.fn(async()=>sse(events,ending,[1,3,2],true)));const result=await runModelTurn(input({route:{...input().route,protocol:'chat-completions'},onDelta}));expect(result.calls.map(c=>[c.id,JSON.parse(c.arguments).q])).toEqual([['c0','中文'],['c1','second']]);expect(result.nativeOutput[0].reasoning_content).toBe('private');expect(onDelta.mock.calls.flat().join('')).toBe('你好');expect(result.usage?.totalTokens).toBe(9);expect(appendToolResults('chat-completions',result.calls,['a','b'])).toEqual([{role:'tool',tool_call_id:'c0',content:'a'},{role:'tool',tool_call_id:'c1',content:'b'}]);
});
it('handles non-streaming Chat native calls and never wraps arguments as a second JSON string',async()=>{
 const payload={choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,reasoning_content:'private',tool_calls:[{id:'c0',type:'function',function:{name:'lookup',arguments:'{"q":"x"}'}},{id:'c1',type:'function',function:{name:'lookup',arguments:'{"q":"y"}'}}]}}]};
 const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(payload)));vi.stubGlobal('fetch',fetch);const result=await runModelTurn(input({route:{...input().route,protocol:'chat-completions'}}));expect(result.calls).toHaveLength(2);expect(result.nativeOutput[0]).toEqual(payload.choices[0].message);const body=JSON.parse(String(fetch.mock.calls[0][1]?.body));expect(body.tools[0]).toEqual({type:'function',function:{name:tool.name,description:tool.description,parameters:tool.parameters,strict:false}});
});
it('does not accept Responses arguments.done or item.done without response.completed',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>sse(streamedCalls().events)));await expect(runModelTurn(input({onDelta:vi.fn()}))).rejects.toThrow('completed');});
it.each([
 [{choices:[{index:0,delta:{role:'assistant',content:'partial'},finish_reason:null}]},'[DONE]'],
 [{choices:[{index:0,delta:{role:'assistant',content:'partial'},finish_reason:'length'}]},'[DONE]'],
 [{choices:[{index:0,delta:{role:'assistant',content:'partial'},finish_reason:'stop'}]}]
])('rejects missing or truncated Chat completion boundaries',async(...events)=>{vi.stubGlobal('fetch',vi.fn(async()=>sse(events)));await expect(runModelTurn(input({route:{...input().route,protocol:'chat-completions'},onDelta:vi.fn()}))).rejects.toThrow();});
it('rejects malformed UTF-8, stream failure and oversized events',async()=>{
 const bad=[()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([0xff]));c.close();}}),{headers:{'content-type':'text/event-stream'}}),()=>new Response(new ReadableStream({pull(c){c.error(Error('synthetic-test-secret'));}}),{headers:{'content-type':'text/event-stream'}}),()=>sse([{type:'ignored',value:'x'.repeat(1024*1024+10)}],'\n',[65536])];
 for(const build of bad){const fetch=vi.fn(async()=>build());vi.stubGlobal('fetch',fetch);const error=await runModelTurn(input({onDelta:vi.fn()})).catch(e=>e);expect(error).toBeInstanceOf(Error);expect(error.message).not.toContain('synthetic-test-secret');expect(fetch).toHaveBeenCalledOnce();}
});
it('cancels an in-flight body and never returns partially collected tools',async()=>{
 const controller=new AbortController();let entered!:()=>void;const reading=new Promise<void>(resolve=>{entered=resolve;});let bodyController!:ReadableStreamDefaultController<Uint8Array>;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({start(c){bodyController=c;},pull(){entered();}}),{headers:{'content-type':'text/event-stream'}})));
 const pending=runModelTurn(input({signal:controller.signal,onDelta:vi.fn()}));await reading;bodyController.enqueue(new TextEncoder().encode('data: '+JSON.stringify(streamedCalls().events[0])+'\n\n'));controller.abort();await expect(pending).rejects.toThrow();
});
it('bounds context before dispatch and redacts provider failures without fallback',async()=>{
 const fetch=vi.fn(async()=>new Response(JSON.stringify({error:{message:'synthetic-test-secret Bearer other-secret'}}),{status:500}));vi.stubGlobal('fetch',fetch);
 const error=await runModelTurn(input()).catch(e=>e);expect(error.message).not.toContain('synthetic-test-secret');expect(error.message).not.toContain('other-secret');expect(fetch).toHaveBeenCalledOnce();fetch.mockClear();
 await expect(runModelTurn(input({instructions:'x'.repeat(24*1024*1024+1)}))).rejects.toThrow('上下文');expect(fetch).not.toHaveBeenCalled();
});

it.each(['responses','chat-completions'] as const)('classifies only an explicit input rejection for a memory proposal on %s',async protocol=>{
 const param=protocol==='responses'?'input[2]':'messages.2';
 for(const [status,parameter,expected,edit] of [[400,param,'MODEL_INPUT_REJECTED',true],[400,param,'REMOTE',false],[400,'tools','REMOTE',true],[503,param,'REMOTE',true]] as const){
  const fetch=vi.fn(async()=>Response.json({error:{type:'invalid_request_error',param:parameter,message:'invalid fixture'}},{status}));vi.stubGlobal('fetch',fetch);
  await expect(runModelTurn(input({route:{...input().route,protocol},workingMemoryCandidate:edit}))).rejects.toMatchObject({code:expected});expect(fetch).toHaveBeenCalledOnce();
 }
});

it.each(['responses','chat-completions'] as const)('enforces the evaluation output ceiling in the %s provider request',async protocol=>{
 const payload=protocol==='responses'?response([{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}]):{choices:[{finish_reason:'stop',message:{role:'assistant',content:'ok'}}]};
 const transport=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify(payload)));
 vi.stubGlobal('fetch',transport);
 await runModelTurn(input({route:{...input().route,protocol},outputLimit:800,reasoningEffort:'low',tools:[]}));
 const body=JSON.parse(String(transport.mock.calls[0][1]?.body));
 expect(body[protocol==='responses'?'max_output_tokens':'max_completion_tokens']).toBe(800);
 expect(protocol==='responses'?body.reasoning.effort:body.reasoning_effort).toBe('low');
 await expect(runModelTurn(input({outputLimit:-1}))).rejects.toThrow(/预算/);
 expect(transport).toHaveBeenCalledTimes(1);
});
