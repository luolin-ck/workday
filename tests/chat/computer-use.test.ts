import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,done} from '../fixtures/chat-service';
import {createTurnFixture} from '../fixtures/codex-turn';
import {AppError} from '../../src/main/validation';
import {validateToolBatch} from '../../src/main/chat/model-validation';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {emptyContext} from '../../src/shared/types';

const name='workday_desktop';
const send=(f:Awaited<ReturnType<typeof fixture>>,text='请读取当前应用窗口')=>
 f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text,context:emptyContext()});
const privateRef='PRIVATE_SYNTHETIC_HANDLE',privateText='SYNTHETIC_WINDOW_CONTENT';
const image='data:image/png;base64,QUJDREVGR0hJSktMTQ==';

it('offers Computer Use in direct chat without persisting window contents, controls or pixels',async()=>{
 const f=await fixture();
 const host={active:()=>true,revoke:vi.fn(),release:vi.fn(),execute:vi.fn(async(_scope,action)=>
  action.action==='observe'?{result:{controls:[{ref:privateRef,text:privateText}]}}
   :action.action==='screenshot'?{result:{captured:true},image}:{result:{verified:true}})};
 f.service.desktopHost=host;
 const events:unknown[]=[];
 f.service.subscribe(event=>events.push(event));
 const wire:string[]=[];
 const writes:string[]=[];
 const save=f.store.put.bind(f.store);
 vi.spyOn(f.store,'put').mockImplementation((table,row)=>{writes.push(JSON.stringify(row));return save(table,row);});
 f.response(async turn=>{
  if(f.host.nativeTurns.at(-1)!.tools.some(t=>t.name===name)){
   wire.push(await turn.onTool('observe1',name,{action:'observe'}));
   wire.push(await turn.onTool('click1',name,{action:'click',ref:privateRef}));
   wire.push(await turn.onTool('screen1',name,{action:'screenshot'}));
  }
  await turn.onDelta('测试回复');
 });
 const sent=await send(f);
 await done(f,sent);
 expect(wire).toHaveLength(3);
 expect(wire[0]).toContain(privateText);
 expect(wire[0]).toContain(privateRef);
 expect(wire[1]).toContain('verified');
 expect(host.execute).toHaveBeenCalledWith(expect.objectContaining({requestId:sent.requestId,conversationId:f.chat.id,projectId:null,recipient:'Synthetic · plain'}),{action:'click',ref:privateRef});
 expect(host.release).toHaveBeenCalledWith(sent.requestId);
 expect(JSON.stringify(f.host.nativeTurns.at(-1))).toContain(image);
 const offset=f.host.nativeTurns.length;
 f.response(async turn=>turn.onDelta('下一轮回复'));
 await done(f,await send(f,'下一轮'));
 for(const value of [JSON.stringify(f.host.nativeTurns.slice(offset)),writes.join('\n'),JSON.stringify(events),JSON.stringify(await f.service.backup())]){
  for(const token of [privateText,privateRef,image])expect(value).not.toContain(token);
 }
});

it('revokes desktop grants when access is disabled',async()=>{
 const f=await fixture();
 const host={execute:vi.fn(),release:vi.fn(),active:()=>false,revoke:vi.fn()};
 f.service.desktopHost=host;
 f.service.revokeDesktop();
 expect(host.revoke).toHaveBeenCalledTimes(1);
});

const unusedHost=()=>({execute:vi.fn(),release:vi.fn(),active:()=>false,revoke:vi.fn()});

it('offers only a new direct Responses turn and rejects concurrent, coordinate and keyboard batches',async()=>{
 const f=await fixture();
 const host=unusedHost();
 f.service.desktopHost=host;
 await f.service.call('knowledge.setAutoMemory',{enabled:false});
 await f.service.call('settings.computerUse',{enabled:false});
 await done(f,await send(f));
 expect(f.host.nativeTurns.some(r=>r.tools.some(t=>t.name===name))).toBe(false);
 await f.service.call('settings.computerUse',{enabled:true});
 for(const protocol of ['codex-cli','chat-completions'] as const){
  const cli=protocol==='codex-cli';
  const source=await f.service.call('sources.save',{protocol,name:protocol,baseUrl:cli?'':'https://synthetic.invalid/v1',models:cli?[]:[{id:'other',name:'other',supportsTools:true}]});
  const model={sourceId:source.id,modelId:cli?'codex-default':'other'};
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model,text:'查看窗口',context:emptyContext()}));
 }
 const def=await f.service.call('harness.get',{projectId:null,id:BUILTIN_HARNESS_IDS.standard});
 const harness={id:def.id,version:def.versions[0].version,hash:def.versions[0].hash};
 f.response(turn=>turn.onDelta(turn.instructions.includes('你是流程规划节点')?'{"steps":["查看窗口"]}':'结束'));
 await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,harness,text:'查看窗口',context:emptyContext()}));
 expect(f.host.nativeTurns.some(r=>r.tools.some(t=>t.name===name))).toBe(false);
 const project=await f.service.call('projects.save',{name:'Test',description:'',directory:f.dir});
 const owner={conversationId:null,projectId:project.id,draftKey:randomUUID()};
 await done(f,await f.service.call('chat.send',{conversationId:null,model:f.model,owner,harness:null,text:'查看窗口',context:emptyContext()}));
 const tools=f.host.nativeTurns.at(-1)!.tools;
 expect(tools.find(t=>t.name===name)?.interactiveGeneration).toBeTruthy();
 const call={id:'first',name,arguments:'{"action":"observe"}'};
 expect(()=>validateToolBatch([call,{...call,id:'second'}],tools)).toThrow('每次只能调用一个工具');
 for(const args of [{action:'click',x:5,y:5},{action:'type',text:'test'},{action:'open',pid:123}]){
  expect(()=>validateToolBatch([{...call,arguments:JSON.stringify(args)}],tools)).toThrow();
 }
 expect(host.execute).not.toHaveBeenCalled();
});

it('never chains or pages desktop evidence, exposes no forwarding tools, and turns off automatic memory',async()=>{
 const turns=createTurnFixture();
 const rounds:{chained:boolean;history:string;tools:string[]}[]=[];
 const f=await fixture(async input=>{
  rounds.push({chained:!!input.responseChain,history:JSON.stringify(input.nativeHistory),tools:input.tools.map(t=>t.name)});
  return {...await turns.run(input),responseId:'response_'+rounds.length};
 });
 f.service.desktopHost={...unusedHost(),active:()=>true,execute:async()=>({result:{text:privateText.repeat(500)}})};
 turns.reply(async turn=>{
  await turn.onTool('brief',name,{action:'observe'});
  await turn.onDelta('提取完成');
 });
 const sent=await send(f);
 await done(f,sent);
 const last=rounds.at(-1)!;
 expect(rounds.some(round=>round.chained)).toBe(true);
 expect(last).toMatchObject({tools:[name],chained:false,history:expect.stringContaining(privateText)});
 const stored=f.store.get<{responseLink?:unknown;handbookCaptureAllowed?:boolean}>('requests',sent.requestId);
 expect(stored?.responseLink).toBeUndefined();
 expect(stored?.handbookCaptureAllowed).toBe(false);
 expect(JSON.stringify(f.store.exportRows())).not.toContain(privateText);
});

it.each(['PERMISSION','DESKTOP_UNKNOWN'])('stops on %s without handing the action to another tool',async code=>{
 const f=await fixture();
 const host={...unusedHost(),active:()=>true,execute:vi.fn(async(_scope,action)=>{
  if(action.action==='observe')return {result:{controls:[{ref:privateRef}]}};
  throw new AppError(code,privateText);
 })};
 f.service.desktopHost=host;
 let message='';
 f.response(async turn=>{
  await turn.onTool('before',name,{action:'observe'});
  message=await turn.onTool('after',name,{action:'scroll',direction:'down'});
  await turn.onDelta('已停止');
 });
 const sent=await send(f);
 await done(f,sent);
 expect(host.execute).toHaveBeenCalledTimes(2);
 expect(f.host.nativeTurns.at(-1)!.tools).toEqual([]);
 expect(message).toContain(code==='DESKTOP_UNKNOWN'?'unknown':'PERMISSION');
 expect(JSON.stringify(f.store.exportRows())).not.toContain(privateText);
 expect(host.release).toHaveBeenCalledWith(sent.requestId);
});

it('drops an observation completed after disabling and re-enabling the setting',async()=>{
 const f=await fixture();
 let settle!:()=>void;
 const pending=new Promise<void>(resolve=>{settle=resolve;});
 const host={...unusedHost(),active:()=>true,execute:vi.fn(async context=>{
  await pending;
  return {result:{text:privateText}};
 })};
 f.service.desktopHost=host;
 f.response(async turn=>{
  await turn.onTool('late',name,{action:'observe'});
  await turn.onDelta('late');
 });
 const sent=await send(f);
 await vi.waitFor(()=>expect(host.execute).toHaveBeenCalledOnce());
 const signal=host.execute.mock.calls[0][0].signal;
 await f.service.call('settings.computerUse',{enabled:false});
 await f.service.call('settings.computerUse',{enabled:true});
 settle();
 await done(f,sent,'failed');
 expect(signal.aborted).toBe(true);
 expect(JSON.stringify(f.host.nativeTurns)).not.toContain(privateText);
 expect(JSON.stringify(f.store.exportRows())).not.toContain(privateText);
 expect(host.release).toHaveBeenCalledWith(sent.requestId);
});

it('cancels the live grant and keeps the resumed checkpoint free of controls or desktop access',async()=>{
 const f=await fixture();
 const host={...unusedHost(),active:()=>true,execute:vi.fn(async context=>({result:{controls:[{ref:privateRef,label:privateText}]}}))};
 f.service.desktopHost=host;
 let observed=false;
 f.response(async turn=>{
  const result=await turn.onTool('paused',name,{action:'observe'});
  observed=result.includes(privateText);
  await new Promise<void>(resolve=>turn.signal.addEventListener('abort',()=>resolve(),{once:true}));
 });
 const {requestId}=await send(f);
 await vi.waitFor(()=>expect(observed).toBe(true));
 const signal=host.execute.mock.calls[0][0].signal;
 await f.service.call('chat.cancel',{requestId});
 expect(signal.aborted).toBe(true);
 expect(host.release).toHaveBeenCalledWith(requestId);
 f.response(turn=>turn.onDelta('继续普通聊天'));
 const offset=f.host.nativeTurns.length;
 await done(f,await f.service.call('chat.continue',{requestId,conversationId:f.chat.id}));
 const resumed=f.host.nativeTurns.slice(offset);
 expect(resumed.length).toBeGreaterThan(0);
 expect(resumed.some(t=>t.tools.some(tool=>tool.name===name))).toBe(false);
 expect(host.execute).toHaveBeenCalledOnce();
 for(const token of [privateText,privateRef])expect(JSON.stringify(resumed)).not.toContain(token);
});

it('drops provider partial messages and errors that echo the observation',async()=>{
 const turns=createTurnFixture();
 let received=false;
 const f=await fixture(async input=>{
  if(!JSON.stringify(input.nativeHistory).includes(privateText))return turns.run(input);
  received=true;
  await input.onDelta?.(privateText);
  await input.onActivity?.({kind:'commentary',id:'comment',text:privateText,status:'running'});
  throw new AppError('REMOTE',privateText);
 });
 const events:unknown[]=[];
 f.service.subscribe(event=>events.push(event));
 const host={...unusedHost(),active:()=>true,execute:async()=>({result:{text:privateText}})};
 f.service.desktopHost=host;
 turns.reply(async turn=>{await turn.onTool('echo',name,{action:'observe'});});
 const sent=await send(f);
 await done(f,sent,'failed');
 expect(received).toBe(true);
 expect(JSON.stringify(events)).not.toContain(privateText);
 expect(JSON.stringify(f.store.exportRows())).not.toContain(privateText);
 expect(host.release).toHaveBeenCalledWith(sent.requestId);
});
