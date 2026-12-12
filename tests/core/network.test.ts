import {describe,it,expect,vi} from 'vitest';
import {forwardResponseEvents} from '../../src/main/chat/codex-app-server-gateway';

const frame=(event:object)=>'data: '+JSON.stringify(event)+'\r\n\r\n';
const completed=frame({type:'response.completed',response:{usage:{input_tokens:7,output_tokens:3,total_tokens:10},output:[]}});
function stream(raw:string,chunk=64){
 const bytes=new TextEncoder().encode(raw);
 const input=new Response(new ReadableStream({start(controller){for(let n=0;n<bytes.length;n+=chunk)controller.enqueue(bytes.slice(n,n+chunk));controller.close();}}),{headers:{'content-type':'text/event-stream'}});
 const output={writeHead:vi.fn(),write:vi.fn(()=>true),end:vi.fn()},usage=vi.fn();
 return {output,usage,run:(enabled=false,secret?:string)=>forwardResponseEvents(input,output as any,enabled,new AbortController().signal,usage,secret)};
}
describe('Responses gateway stream',()=>{
 it('decodes CRLF and UTF-8 across every byte boundary and reports completion usage once',async()=>{
  const f=stream(frame({type:'response.output_text.delta',delta:'中文🙂'})+completed,1);
  await f.run();expect(f.output.write).toHaveBeenCalledWith(expect.stringContaining('中文🙂'));expect(f.usage).toHaveBeenCalledExactlyOnceWith({input_tokens:7,output_tokens:3,total_tokens:10});expect(f.output.end).toHaveBeenCalledOnce();
 });
 it.each([
  ['truncated',frame({type:'response.output_text.delta',delta:'partial'}),'提前结束'],
  ['incomplete',frame({type:'response.incomplete',response:{status:'incomplete'}}),'未能完成'],
  ['oversized', 'data: '+'a'.repeat(2*1024*1024+1), '过大'],
  ['unselected tool',frame({type:'response.output_item.added',item:{type:'function_call',name:'workday_tool'}})+completed,'没有授权'],
  ['native shell',frame({type:'response.completed',response:{output:[{type:'local_shell_call'}]}}),'没有授权'],
 ])('rejects %s before committing a completed answer',async(_label,raw,reason)=>{
  const f=stream(raw,65536);await expect(f.run()).rejects.toThrow(reason);expect(f.output.end).not.toHaveBeenCalled();expect(f.usage).not.toHaveBeenCalled();
 });
 it('does not expose secrets from upstream terminal errors',async()=>{
  const secret='synthetic-upstream-key';const f=stream(frame({type:'response.failed',response:{error:{message:'Model unavailable: '+secret+' Bearer another-private-key',code:'model_unavailable'}}}));
  const error=await f.run(false,secret).catch(e=>e);
  expect(error.message).toContain('Model unavailable');expect(error.message).not.toMatch(/synthetic-upstream-key|another-private-key/);
 });
 it('reports a structured provider error code when it is separate from sensitive text',async()=>{
  const f=stream(frame({type:'response.failed',response:{error:{code:'model_unavailable',message:'Model unavailable'}}}));await expect(f.run()).rejects.toThrow('model_unavailable');
 });
 it('rejects non-stream answers before writing headers',async()=>{
  const out={writeHead:vi.fn()};await expect(forwardResponseEvents(Response.json({status:'completed'}),out as any,false,new AbortController().signal,()=>{})).rejects.toThrow('流式接口');expect(out.writeHead).not.toHaveBeenCalled();
 });
});
