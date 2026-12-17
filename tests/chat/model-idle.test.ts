import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {runModelTurn} from '../../src/main/chat/model-adapter';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const input=():ModelTurnInput=>({
 route:{protocol:'responses',sourceId:'fixture',sourceVersion:1,modelId:'model'},
 baseUrl:'https://model.invalid/v1',secret:'',instructions:'Answer.',messages:[],nativeHistory:[],
 tools:[],onDelta:vi.fn(),signal:new AbortController().signal
});
beforeEach(()=>{
 vi.useFakeTimers();
 // Native AbortSignal.timeout uses its own clock in Node.
 vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{
  const controller=new AbortController();
  setTimeout(()=>controller.abort(new DOMException('Timeout','TimeoutError')),ms);
  return controller.signal;
 });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

function controlledBody(sse=true){
 let sink!:ReadableStreamDefaultController<Uint8Array>;
 const cancel=vi.fn();
 const body=new ReadableStream<Uint8Array>({start(c){sink=c;},cancel});
 vi.stubGlobal('fetch',async()=>new Response(body,{headers:{'content-type':sse?'text/event-stream':'application/json'}}));
 return {send:(s:string)=>sink.enqueue(new TextEncoder().encode(s)),end:()=>sink.close(),cancel};
}
const final={status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'完成'}]}]};
it.each([true,false])('uses time between actual reads, even inside a split event or JSON (SSE %s)',async sse=>{
 const body=controlledBody(sse);
 const text=sse?'data: '+JSON.stringify({type:'response.completed',response:final})+'\n\n':JSON.stringify(final);
 const result=runModelTurn(input()).catch(error=>error);
 await vi.advanceTimersByTimeAsync(100_000);
 body.send(text.slice(0,6));
 await vi.advanceTimersByTimeAsync(100_000);
 expect(body.cancel).not.toHaveBeenCalled();
 body.send(text.slice(6));body.end();
 expect(await result).toMatchObject({text:'完成'});
 expect(vi.getTimerCount()).toBe(0);
});
it('aborts a connection with no response headers after two minutes',async()=>{
 const cancelled=vi.fn();
 vi.stubGlobal('fetch',(_url:string,init:RequestInit)=>new Promise((_resolve,reject)=>{
  init.signal?.addEventListener('abort',()=>{cancelled();reject(init.signal?.reason);});
 }));
 const failure=runModelTurn(input()).catch(error=>error);
 await vi.advanceTimersByTimeAsync(119_999);
 expect(cancelled).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(1);
 expect(cancelled).toHaveBeenCalledOnce();
 expect(await failure).toMatchObject({code:'REMOTE',message:'模型请求超时'});
 expect(vi.getTimerCount()).toBe(0);
});
it('does not keep an idle stream alive with empty chunks',async()=>{
 const body=controlledBody();
 const failure=runModelTurn(input()).catch(error=>error);
 await vi.advanceTimersByTimeAsync(100_000);
 body.send('');
 await vi.advanceTimersByTimeAsync(20_000);
 expect(body.cancel).toHaveBeenCalledOnce();
 expect(await failure).toMatchObject({code:'REMOTE',message:'模型请求超时'});
 expect(vi.getTimerCount()).toBe(0);
});
it('cleans up the idle timer and reader on external stop',async()=>{
 const stop=new AbortController();
 const body=controlledBody();
 const failure=runModelTurn({...input(),signal:stop.signal}).catch(error=>error);
 await vi.advanceTimersByTimeAsync(1);
 stop.abort();
 expect(await failure).toBe(stop.signal.reason);
 expect(body.cancel).toHaveBeenCalledOnce();
 expect(vi.getTimerCount()).toBe(0);
});
