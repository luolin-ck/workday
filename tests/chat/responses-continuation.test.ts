import {afterEach,expect,it,vi} from 'vitest';
import {runModelTurn} from '../../src/main/chat/model-adapter';
import {ResponseChains} from '../../src/main/chat/response-chain';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const call={type:'function_call',name:'lookup',call_id:'call_1',arguments:'{}'};
const history=[{role:'user',content:'Question'},call,{type:'function_call_output',call_id:'call_1',output:'Evidence'}];
const output=[{type:'message',role:'assistant',content:[{type:'output_text',text:'Answer'}]}];
const reply={id:'resp_next',status:'completed',store:true,output};
const turn=(extra:Partial<ModelTurnInput>={}):ModelTurnInput=>({
 route:{sourceId:'fixture',sourceVersion:1,modelId:'test',protocol:'responses'},
 baseUrl:'https://fixture.invalid/v1',secret:'fixture-token',signal:new AbortController().signal,
 instructions:'Current instructions',messages:[],nativeHistory:structuredClone(history),
 tools:[{name:'lookup',parameters:{type:'object'},description:'Lookup',effect:'read'}],
 responseChain:{previousResponseId:'resp_prior',appendFrom:2,onUnsupported:vi.fn()},...extra,
});
const rejected=(error:object,status=400)=>Response.json({error},{status});
const expired={type:'invalid_request_error',code:'previous_response_not_found',param:'previous_response_id'};
function sse(...events:object[]){
 return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream','x-request-id':'req_trace'}});
}
function mock(...responses:(Response|Error)[]){
 const sent:Record<string,unknown>[]=[];
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
  sent.push(JSON.parse(String(init.body)));
  const response=responses.shift();
  if(!response||response instanceof Error)throw response??new Error('Unexpected replay');
  return response;
 });
 return sent;
}
afterEach(()=>vi.unstubAllGlobals());

it('stores only chain requests and returns the JSON id separately from the request trace',async()=>{
 const sent=mock(Response.json(reply),Response.json(reply,{headers:{'x-request-id':'req_trace'}}));
 const local=await runModelTurn(turn({responseChain:undefined}));
 expect(sent[0]).toMatchObject({input:history,store:false});
 expect(local.responseId).toBeUndefined();
 const first=await runModelTurn(turn({responseChain:{onUnsupported:vi.fn()}}));
 expect(sent[1]).toMatchObject({input:history,store:true});
 expect(sent[1]).not.toHaveProperty('previous_response_id');
 expect(first).toMatchObject({responseId:'resp_next',providerRequestId:'req_trace',nativeOutput:output});
});
it('streams a suffix with current instructions and tools while retaining all local items',async()=>{
 const input=turn({onDelta:vi.fn()});
 const sent=mock(sse({type:'response.output_text.delta',delta:'Answer'},{type:'response.completed',response:reply}));
 const result=await runModelTurn(input);
 expect(sent).toEqual([expect.objectContaining({previous_response_id:'resp_prior',input:history.slice(2),instructions:input.instructions,
  tools:[expect.objectContaining({name:'lookup'})],store:true,stream:true})]);
 expect(input.nativeHistory).toEqual(history);
 expect(result).toMatchObject({responseId:'resp_next',providerRequestId:'req_trace',nativeOutput:output});
 expect(input.onDelta).toHaveBeenCalledExactlyOnceWith('Answer');
});
it('rejects a repeated tool id even when omitted from the transmitted suffix',async()=>{
 const sent=mock(Response.json({...reply,output:[call]}));
 await expect(runModelTurn(turn())).rejects.toThrow('复用了已结算的工具调用 ID');
 expect(sent).toHaveLength(1);
});
it('recovers from an expired id with a full request and a new id',async()=>{
 const input=turn({onDelta:vi.fn()});
 const sent=mock(rejected(expired,404),sse({type:'response.completed',response:reply}));
 const result=await runModelTurn(input);
 expect(sent).toHaveLength(2);
 expect(sent[0]).toMatchObject({previous_response_id:'resp_prior',input:history.slice(2)});
 expect(sent[1]).toMatchObject({store:true,input:history});
 expect(sent[1]).not.toHaveProperty('previous_response_id');
 expect(result.responseId).toBe('resp_next');
 expect(input.responseChain!.onUnsupported).not.toHaveBeenCalled();
 expect(input.onDelta).toHaveBeenCalledExactlyOnceWith('Answer');
});
it.each(['store','previous_response_id'])('falls back to stateless replay for explicit %s value rejection',async param=>{
 const onUnsupported=vi.fn();
 const input=turn(param==='store'?{responseChain:{onUnsupported}}:{});
 const sent=mock(rejected({param,code:'unsupported_value'},422),Response.json(reply));
 const result=await runModelTurn(input);
 expect(sent).toHaveLength(2);
 expect(sent[1]).toMatchObject({input:history,store:false});
 expect(sent[1]).not.toHaveProperty('previous_response_id');
 expect(input.responseChain!.onUnsupported).toHaveBeenCalledOnce();
 expect(result.responseId).toBeUndefined();
});
it.each([
 {param:'store',code:'unknown_parameter'},
 {param:'store',code:'unsupported_parameter'},
 {param:null,code:'unsupported_parameter',message:"Unsupported parameter: 'store'."},
])('omits the store field when a gateway rejects the parameter itself (%j)',async error=>{
 const input=turn();
 const sent=mock(rejected(error),Response.json(reply));
 const result=await runModelTurn(input);
 expect(sent).toHaveLength(2);
 expect(sent[1]).not.toHaveProperty('store');
 expect(sent[1]).not.toHaveProperty('previous_response_id');
 expect(sent[1].input).toEqual(history);
 expect(input.responseChain!.onUnsupported).toHaveBeenCalledWith('omit-store');
 expect(result.responseId).toBeUndefined();
});
it('keeps the full local context on follow-ups to a gateway that rejects the store field',async()=>{
 const chains=new ResponseChains(),request={};
 const sent=mock(rejected({param:'store',code:'unknown_parameter'}),Response.json(reply),Response.json(reply));
 const first=turn({responseChain:undefined});
 await chains.run(request,undefined,first,runModelTurn);
 const next=[...history,...output,{role:'user',content:'Follow up'}];
 await chains.run(request,undefined,{...first,nativeHistory:next},runModelTurn);
 expect(sent).toHaveLength(3);
 expect(sent[0].store).toBe(true);
 expect(sent[2]).not.toHaveProperty('store');
 expect(sent[2]).not.toHaveProperty('previous_response_id');
 expect(sent[2].input).toEqual(next);
 expect(request).not.toHaveProperty('responseLink');
});
it.each([
 [{detail:'Store must be set to false.'},false],
 [{error:{code:'unsupported_parameter',param:null,message:"Unsupported parameter: 'previous_response_id'."}},false],
 [{error:{type:'invalid_request_error',message:"Unsupported parameter: 'previous_response_id'."}},false],
 [{error:{message:"Previous response with id 'resp_prior' not found."}},true],
] as const)('handles a specific parameter error with incomplete metadata (%j)',async(payload,restart)=>{
 const input=turn();
 const sent=mock(Response.json(payload,{status:400}),Response.json(reply));
 const result=await runModelTurn(input);
 expect(sent).toHaveLength(2);
 expect(sent[1]).toMatchObject({store:restart,input:history});
 expect(sent[1]).not.toHaveProperty('previous_response_id');
 expect(input.responseChain!.onUnsupported).toHaveBeenCalledTimes(restart?0:1);
 expect(result.responseId).toBe(restart?reply.id:undefined);
});
it('does not retry a non-chain request or interpret unrelated error text as a rejected parameter',async()=>{
 for(const error of [
  {type:'authentication_error',param:'store',code:'unsupported_parameter'},
  {message:"Unsupported parameter: 'model'. Check the previous_response_id."},
  {message:"Previous response with id 'resp_other' not found."},
  {code:'insufficient_quota',message:'Store must be set to false.'},
  {message:'Permission denied for the previous_response_id.'},
 ]){
  const sent=mock(rejected(error));
  await expect(runModelTurn(turn())).rejects.toThrow('HTTP 400');
  expect(sent).toHaveLength(1);
 }
 const sent=mock(rejected({code:'unsupported_parameter',param:'store'}));
 await expect(runModelTurn(turn({responseChain:undefined}))).rejects.toThrow('HTTP 400');
 expect(sent).toHaveLength(1);
});
it('bounds the stale-id and unsupported-store recovery and honors cancellation before replay',async()=>{
 const unsupported={code:'unsupported_value',param:'store'};
 const sent=mock(rejected(expired),rejected(unsupported),rejected(unsupported));
 const input=turn();
 await expect(runModelTurn(input)).rejects.toThrow('HTTP 400');
 expect(sent.map(body=>body.store)).toEqual([true,true,false]);
 expect(input.responseChain!.onUnsupported).toHaveBeenCalledOnce();
 const stop=new AbortController(),reason=new Error('stopped'),cancelled=mock(rejected(unsupported));
 await expect(runModelTurn(turn({signal:stop.signal,responseChain:{onUnsupported:()=>stop.abort(reason)}}))).rejects.toBe(reason);
 expect(cancelled).toHaveLength(1);
});
it.each([{...reply,id:null},{...reply,store:false},{...reply,store:undefined},{...reply,id:'bad id'}])('requires both a valid response ID and confirmed storage before sending a suffix',async response=>{
 const input=turn();
 const sent=mock(Response.json(response,{headers:{'x-request-id':'req_trace'}}));
 const result=await runModelTurn(input);
 expect(sent).toHaveLength(1);
 expect(result.responseId).toBeUndefined();
 expect(input.responseChain!.onUnsupported).toHaveBeenCalledOnce();
});
it.each([[400,'invalid_request_error'],[400,'insufficient_quota'],[401,'previous_response_not_found'],[403,'unsupported_parameter'],
 [429,'previous_response_not_found'],[500,'unsupported_parameter']] as const)('does not replay ambiguous or ineligible HTTP %i / %s failures',async(status,code)=>{
 const input=turn();
 const sent=mock(rejected({param:'previous_response_id',code,message:'Invalid request fixture-token'},status));
 await expect(runModelTurn(input)).rejects.toThrow('Invalid request [已隐藏]');
 expect(input.responseChain!.onUnsupported).not.toHaveBeenCalled();
 expect(sent).toHaveLength(1);
});
it('does not repeat network failures, failed streams or successful HTTP responses with embedded errors',async()=>{
 for(const response of [new Error('Disconnected'),sse({type:'response.output_text.delta',delta:'Partial'},{type:'response.failed',response:{error:expired}}),rejected(expired,200)]){
  const sent=mock(response);
  await expect(runModelTurn(turn({onDelta:vi.fn()}))).rejects.toThrow();
  expect(sent).toHaveLength(1);
 }
});
it('does not suppress input validation when a local memory proposal is rejected after a stale id',async()=>{
 const sent=mock(rejected(expired),rejected({param:'input[0]',type:'invalid_request_error'}));
 await expect(runModelTurn(turn({workingMemoryCandidate:true}))).rejects.toMatchObject({code:'MODEL_INPUT_REJECTED'});
 expect(sent).toHaveLength(2);
});
it('keeps invalid suffixes out of chain requests and ignores chain settings on Chat Completions',async()=>{
 const responses=[{previousResponseId:'bad id',appendFrom:2},{previousResponseId:'resp_old',appendFrom:history.length}];
 for(const props of responses){
  const sent=mock(Response.json(reply));
  await runModelTurn(turn({responseChain:{...props,onUnsupported:vi.fn()}}));
  expect(sent[0].input).toEqual(history);
  expect(sent[0]).not.toHaveProperty('previous_response_id');
 }
 const sent=mock(Response.json({id:'chat_1',choices:[{finish_reason:'stop',message:{role:'assistant',content:'Answer'}}]}));
 const result=await runModelTurn(turn({route:{...turn().route,protocol:'chat-completions'},nativeHistory:[{role:'user',content:'Chat'}]}));
 expect(sent[0].store).toBe(false);
 expect(sent[0]).not.toHaveProperty('previous_response_id');
 expect(result.responseId).toBeUndefined();
});
