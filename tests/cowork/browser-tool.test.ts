import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';
import {settledRequest} from '../fixtures/request-completion';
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

it('prefers a link in the message and drops stale preview images without interrupting ordinary chat', async () => {
  const scope = { conversationId:randomUUID(), projectId:null, requestId:randomUUID() };
  let current: string | null = null;
  const host = {
    readLink:vi.fn(), grant:() => current, bindPreview:vi.fn(() => current = randomUUID()),
    execute:vi.fn(async () => ({result:{},image})), release:vi.fn(),
  };
  expect(bindBrowser(host,scope,'读 https://example.org/')?.tool.name).toBe('workday_read_link');
  expect(host.bindPreview).not.toHaveBeenCalled();
  const turn = bindBrowser(host,scope)!;
  expect(turn?.tool.name).toBe(name);
  expect(turn.tool.parameters).toMatchObject({properties:{action:{enum:expect.not.arrayContaining(['navigate'])}}});
  const input:ModelTurnInput = {
    route:{protocol:'responses',sourceId:'fixture',sourceVersion:1,modelId:'test'},baseUrl:'',secret:'',instructions:'',messages:[],
    nativeHistory:[{type:'function_call_output',call_id:'shot',output:'{}'}],tools:[turn.tool],signal:new AbortController().signal
  };
  await turn.execute('shot',{action:'screenshot'},input.signal);
  current = null;
  expect(turn.modelInput(input)).toBe(input);
  await expect(turn.execute('later',{action:'observe'},input.signal)).rejects.toMatchObject({code:'PERMISSION'});
  expect(host.bindPreview).toHaveBeenCalledTimes(1);
  expect(host.execute).toHaveBeenCalledTimes(1);
});

it('continues the reply after a preview disappears before a pending tool call',async()=>{
  const {f,host,send}=await setup();
  let current:string|null=null;
  f.service.browserHost={...host,grant:()=>current,bindPreview:()=>current=randomUUID()};
  f.response(async turn=>{
    current=null;
    await turn.onTool(randomUUID(),name,{action:'observe'});
    await turn.onDelta('继续使用已有信息');
  });
  const request=await settledRequest(f.service,(await send()).requestId);
  expect(request.status,request.error).toBe('complete');
  expect(f.host.nativeTurns.some(turn=>turn.tools.some(t=>t.name===name))).toBe(true);
  expect(f.host.nativeTurns.at(-1)!.tools.some(t=>t.name===name)).toBe(false);
  expect(host.execute).not.toHaveBeenCalled();
});

it('treats an interrupted read as a closed preview without retrying an uncertain click', async () => {
  const scope={conversationId:randomUUID(),projectId:null,requestId:randomUUID()};
  for (const action of [{action:'observe'},{action:'screenshot'},{action:'click',ref:'button'}]) {
    let current:string|null=null;
    const host={
      grant:()=>current,bindPreview:()=>current=randomUUID(),release:vi.fn(),
      execute:async()=>{ current=null; throw Error('view has been destroyed'); }
    };
    const turn=bindBrowser(host,scope)!;
    const operation=turn.execute('closing',action,new AbortController().signal);
    if(action.action==='click') await expect(operation).rejects.toThrow('view has been destroyed');
    else await expect(operation).rejects.toMatchObject({code:'PERMISSION'});
  }
});

it('does not automatically attach a new preview to a resumed request',async()=>{
  const {f,host,send,chat}=await setup();
  let current:string|null=null;
  const bindPreview=vi.fn(()=>current=randomUUID());
  f.service.browserHost={...host,grant:()=>current,bindPreview,release:()=>{current=null;}};
  f.response(turn=>new Promise<void>((_,reject)=>turn.signal.addEventListener('abort',()=>reject(turn.signal.reason),{once:true})));
  const sent=await send();
  await vi.waitFor(()=>expect(f.host.turns.length).toBe(1),{timeout:10000});
  const work=(await f.service.call('work.list',{conversationId:chat.id}))[0];
  await f.service.call('work.pause',{id:work.id});
  expect(current).toBeNull();
  f.response(turn=>turn.onDelta('RESUMED'));
  await f.service.call('work.resume',{id:work.id});
  await done(f,sent);
  expect(bindPreview).toHaveBeenCalledTimes(1);
  expect(f.host.nativeTurns.at(-1)!.tools.some(t=>t.name===name)).toBe(false);
});

it('keeps automatic browser actions and exact link reads available together without opening a tab for ordinary text',async()=>{
 const f=await fixture(),url='https://example.org/guide';
 let token:string|null=null;
 const acquire=vi.fn(async()=>token='created-on-demand');
 const execute=vi.fn(async()=>({result:{title:'Read'}}));
 const readLink=vi.fn(async()=>({text:'Test guide'}));
 f.service.browserHost={
  bindTab:()=>({available:()=>true,acquire}),
  grant:(_c,_p,key)=>key===token?token:null,release:()=>{token=null;},execute,readLink,
 };
 const send=async(text:string)=>done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text,context:emptyContext()}));
 await send('Just text');
 expect(acquire).not.toHaveBeenCalled();
 f.response(async turn=>{
  await turn.onTool(randomUUID(),'workday_read_link',{url});
  if(f.host.nativeTurns.at(-1)?.tools.some(tool=>tool.name===name))await turn.onTool(randomUUID(),name,{action:'observe'});
  await turn.onDelta('Read');
 });
 await send('Read and interact with '+url);
 expect(readLink).toHaveBeenCalledOnce();
 expect(execute).toHaveBeenCalledOnce();
 expect(acquire).toHaveBeenCalledOnce();
 expect(token).toBeNull();
});

it('continues a reply without reading a pending link after takeover',async()=>{
 const f=await fixture(),url='https://example.org/guide';
 let active=true;
 const readLink=vi.fn(async()=>({text:'Must not be read'}));
 f.service.browserHost={
  bindTab:()=>({available:()=>active,acquire:vi.fn()}),
  grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink,
 };
 f.response(async turn=>{
  active=false;
  await turn.onTool(randomUUID(),'workday_read_link',{url});
  await turn.onDelta('使用已有信息继续');
 });
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'Read '+url,context:emptyContext()});
 const result=await settledRequest(f.service,sent.requestId);
 expect(result.status,result.error).toBe('complete');
 expect(readLink).not.toHaveBeenCalled();
 expect(f.host.nativeTurns.at(-1)!.tools.map(t=>t.name)).not.toContain('workday_read_link');
});
