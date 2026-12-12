import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';
import {validateToolBatch} from '../../src/main/chat/model-validation';
import {bindBrowser} from '../../src/main/cowork/browser-tool';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

const name='workday_browser';
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
async function setup(){
 const f=await fixture();
 const project=await f.service.call('projects.save',{name:'Browser test',description:'',directory:f.dir});
 const chat=await f.service.call('conversations.create',{projectId:project.id,date:null,model:f.model});
 let grant='initial';
 const host={
  grant:(conversationId:string,projectId:string|null)=>conversationId===chat.id&&projectId===project.id?grant:null,
  execute:vi.fn(async (_ctx:unknown,action:{action:string})=>({result:{title:'Report',ref:'next'},...(action.action==='screenshot'?{image}:{})})),
  release:vi.fn((_conversation:string,current:string)=>{if(current===grant)grant='';})
 };
 f.service.browserHost=host;
 const send=(conversationId=chat.id)=>f.service.call('chat.send',{conversationId,text:'查看报告',model:f.model,context:emptyContext()});
 return {f,host,chat,project,send,replace:()=>{grant='new-page';}};
}
it('offers one authorized tab, permits repeated intentional actions and attaches a screenshot only to the next model request',async()=>{
 const {f,host,chat,project,send}=await setup();
 f.response(async turn=>{
  for(const action of [{action:'observe'},{action:'click',ref:'next'},{action:'click',ref:'next'},{action:'screenshot'},{action:'observe'}]){
   await turn.onTool(randomUUID(),name,action);
  }
  await turn.onDelta('已查看');
 });
 const sent=await send();
 await vi.waitFor(()=>expect(f.store.get<any>('requests',sent.requestId).status).not.toBe('running'),{timeout:10000});
 const request=f.store.get<any>('requests',sent.requestId);
 expect(request.status,request.error).toBe('complete');
 expect(host.execute.mock.calls.map(([,a])=>a.action)).toEqual(['observe','click','click','screenshot','observe']);
 expect(host.execute.mock.calls[0][0]).toMatchObject({conversationId:chat.id,projectId:project.id,requestId:sent.requestId,grant:'initial'});
 expect(host.release).toHaveBeenCalledWith(chat.id,'initial');
 const seen=f.host.nativeTurns.filter(t=>JSON.stringify(t.nativeHistory).includes(image));
 expect(seen).toHaveLength(1);
 expect(seen[0].nativeHistory.at(-1)).toMatchObject({role:'user',content:[{type:'input_text'},{type:'input_image',image_url:image}]});
 expect(JSON.stringify(f.store.list('messages'))).not.toContain(image);
 expect(JSON.stringify(f.store.list('settings'))).not.toContain(image);
 expect(JSON.stringify(f.store.list('workSessions'))).not.toContain(image);
 const tools=f.host.nativeTurns.find(t=>t.tools.some(v=>v.name===name))!.tools;
 const call=(args:unknown)=>({name,id:randomUUID(),arguments:JSON.stringify(args)});
 expect(()=>validateToolBatch([call({action:'observe'}),call({action:'click',ref:'next'})],tools)).toThrow();
 expect(()=>validateToolBatch([call({action:'eval',code:'1'})],tools)).toThrow();
 expect(()=>validateToolBatch([call({action:'observe',conversationId:chat.id})],tools)).toThrow();
});
it('does not expose another conversation’s grant',async()=>{
 const {f,host,send}=await setup();
 await done(f,await send(f.chat.id));
 expect(f.host.nativeTurns.flatMap(t=>t.tools.map(v=>v.name))).not.toContain(name);
 expect(host.execute).not.toHaveBeenCalled();
 expect(host.release).not.toHaveBeenCalled();
});
it('rejects an outstanding model action after takeover and never releases a newer grant',async()=>{
 const {f,host,chat,send,replace,project}=await setup();
 f.response(async turn=>{replace();await turn.onTool(randomUUID(),name,{action:'click',ref:'next'});});
 const sent=await send();await done(f,sent,'failed');
 expect(f.host.nativeTurns.flatMap(t=>t.tools.map(v=>v.name))).toContain(name);
 expect(host.execute).not.toHaveBeenCalled();
 expect(host.grant(chat.id,project.id)).toBe('new-page');
});

it('cancels a pending host confirmation and releases this turn when the user stops',async()=>{
 const {f,host,chat,send}=await setup();
 let observed:AbortSignal|undefined;
 host.execute.mockImplementationOnce(async ctx=>{
  const {signal}=ctx as {signal:AbortSignal};observed=signal;
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 });
 f.response(async turn=>{await turn.onTool(randomUUID(),name,{action:'click',ref:'next'});});
 const sent=await send();
 await vi.waitFor(()=>expect(observed).toBeDefined(),{timeout:10000});
 await f.service.call('chat.cancel',{requestId:sent.requestId});
 expect(observed!.aborted).toBe(true);
 expect(host.release).toHaveBeenCalledWith(chat.id,'initial');
 expect(host.execute).toHaveBeenCalledTimes(1);
});

it('sends Chat Completions images as one ephemeral part and rejects unpaired or revoked observations',async()=>{
 const {host,chat,project,replace}=await setup();
 const grant=bindBrowser(host,{conversationId:chat.id,projectId:project.id,requestId:randomUUID()})!;
 const input:ModelTurnInput={
  route:{protocol:'chat-completions',sourceId:'fixture',sourceVersion:1,modelId:'test'},baseUrl:'',secret:'',instructions:'',messages:[],
  nativeHistory:[{role:'tool',tool_call_id:'shot',content:'{}'}],tools:[grant.tool],signal:new AbortController().signal
 };
 await grant.execute('shot',{action:'screenshot'},input.signal);
 expect(grant.modelInput(input).nativeHistory.at(-1)).toMatchObject({role:'user',content:[{type:'text'},{type:'image_url',image_url:{url:image}}]});
 expect(grant.modelInput(input)).toBe(input);
 await grant.execute('missing',{action:'screenshot'},input.signal);
 expect(()=>grant.modelInput(input)).toThrow(/回执/);
 await grant.execute('shot',{action:'screenshot'},input.signal);
 replace();
 expect(()=>grant.modelInput(input)).toThrow(/接管/);
});

it('validates each action before dispatch and never accepts a script or an ambiguous target',async()=>{
 const {host,chat,project}=await setup();
 const grant=bindBrowser(host,{conversationId:chat.id,projectId:project.id,requestId:randomUUID()})!;
 const signal=new AbortController().signal;
 for(const action of [{action:'eval'},{action:'click',x:2,y:3,ref:'a'},{action:'click',x:1},{action:'press',key:'Control+L'},{action:'scroll',deltaY:0}]){
  await expect(grant.execute('bad',action,signal)).rejects.toThrow();
 }
 expect(host.execute).not.toHaveBeenCalled();
});
