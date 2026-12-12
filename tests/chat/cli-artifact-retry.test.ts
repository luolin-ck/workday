import {expect,it} from 'vitest';
import {AppError} from '../../src/main/validation';
import {emptyContext} from '../../src/shared/types';
import {done,fixture} from '../fixtures/chat-service';

const requestText='按照示意图，给我一个新的html看下调整后的样式';
const html='<!doctype html><html lang="zh"><head><title>示意图</title></head><body><main><h1>示意图</h1><p>合成图片的布局预览。</p></main></body></html>';

it('recognizes a request for a new HTML preview and verifies a saved file before completion',async()=>{
 const f=await fixture();
 const send=(text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text,context:emptyContext()});
 f.response(t=>t.onDelta('已完成'));
 const request=await send(requestText);
 const work=()=>f.store.list<any>('workSessions').find(w=>w.requestId===request.requestId);
 await done(f,request,'failed');
 expect(work().deliverable).toEqual({format:'html',required:true});
 expect(work().status).toBe('waiting_user');
});

it('recovers the selected legacy CLI failure after a follow-up and preserves its HTML requirement and budgets',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Fixture CLI',baseUrl:'',models:[]});
 const send=(text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model:{sourceId:source.id,modelId:'codex-default'},text,context:emptyContext()});
 f.response(()=>{throw new AppError('CLI_TOOL_NOT_OFFERED','Fixture tool mismatch');});
 const first=await send(requestText);await done(f,first,'failed');
 const w=f.store.list<any>('workSessions').find(w=>w.requestId===first.requestId);
 w.deliverable={format:'answer',required:false};
 const afterFailure=new Date(w.updatedAt).getTime();
 w.updatedAt=new Date(afterFailure-3600000).toISOString();
 w.runtime.deadline=afterFailure-3600000+150000;
 w.events.at(-1).at=w.updatedAt;
 await f.store.transaction(()=>{f.store.put('workSessions',w);});
 f.response(t=>t.onDelta('工具没有执行。'));
 const later=await send('刚才发生了什么？');await done(f,later);
 const followup=()=>f.store.list<any>('messages').find(m=>m.requestId===later.requestId&&m.role==='assistant');
 const savedFollowup=followup();
 f.response(async t=>{await t.onTool('save-preview','workday_artifact_write',{name:'preview.html',content:html});await t.onDelta('预览已保存。');});
 const resumed=await f.service.call('chat.retry',{conversationId:f.chat.id,userMessageId:first.userMessageId});
 expect(resumed.requestId).toBe(first.requestId);await done(f,resumed);
 const result=f.store.get<any>('workSessions',w.id);
 expect(result.deliverable).toEqual({format:'html',required:true});
 expect(result.artifacts[0]).toMatchObject({name:'preview.html',validation:{status:'valid'}});
 expect(result.usage).toEqual({modelCalls:w.usage.modelCalls+2,toolCalls:w.usage.toolCalls+1});
 expect(followup()).toEqual(savedFollowup);
});
