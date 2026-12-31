import {describe,expect,it,vi} from 'vitest';
import {fakeImage,scope,page,setup} from './attended-fixture';
import {DesktopTurn,DESKTOP_TOOL} from '../../src/main/cowork/desktop-tool';
import {fixture,done} from '../fixtures/chat-service';
import {emptyContext} from '../../src/shared/types';

describe('attended application step',()=>{
 it('cancels both pending grants and active control on a conversation, project or page switch',async()=>{
  for(const next of [null,{conversationId:'chat',projectId:'other'},{conversationId:'next',projectId:null}]){
   const f=setup();
   f.host.setOwner(scope);
   await f.observe();
   f.host.setOwner(next);
   expect(f.selected.close).toHaveBeenCalledOnce();
   expect(f.host.active(scope.requestId)).toBe(false);
   await expect(f.host.execute({...f.context,requestId:'old-route'},{action:'observe'})).rejects.toThrow();
   expect(f.platform.pick).toHaveBeenCalledOnce();
  }
  const f=setup();
  f.platform.ask.mockImplementationOnce(async()=>{
   expect(f.host.active(scope.requestId)).toBe(true);
   f.host.setOwner(null);
   return {allow:true};
  });
  await expect(f.observe()).rejects.toThrow();
  expect(f.platform.pick).not.toHaveBeenCalled();
 });
 it('binds guide pixels to a frame and rejects coordinates on a click',()=>{
  const f=setup(),turn=new DesktopTurn(f.host,scope,f.controller.signal,()=>true);
  const run=(args:unknown)=>turn.accept({text:'',calls:[{name:DESKTOP_TOOL,id:'guide',arguments:JSON.stringify(args)}],nativeOutput:[]},[turn.tool]);
  expect(()=>run({action:'click',ref:'fake',point:{x:3,y:4}})).toThrow();
  expect(()=>run({action:'guide',frame:'frame',region:{x:1,y:2,width:10,height:8}})).not.toThrow();
 });
 it('allows a one-turn navigation grant for known actions only, re-reading and consuming controls',async()=>{
  const f=setup('navigate');
  const next=(await f.observe()).controls[1];
  f.driver.observe.mockResolvedValueOnce(page()).mockResolvedValue(page(2));
  await f.host.execute(f.context,{action:'click',ref:next.ref!});
  expect(f.platform.ask.mock.calls.map(([p])=>p.kind)).toEqual(['select','read']);
  expect(f.driver.click).toHaveBeenCalledExactlyOnceWith('page1',expect.any(AbortSignal));
  await expect(f.host.execute(f.context,{action:'click',ref:next.ref!})).rejects.toThrow();
  expect(f.driver.click).toHaveBeenCalledOnce();
 });
 it('returns only markings in guide mode, even if a model suggests a click',async()=>{
  const f=setup('guide');
  const info=await f.observe();
  expect(JSON.stringify(info)).not.toContain('native-secret-token');
  expect(info.searchRef).toBeUndefined();
  expect(info.controls[1].ref).toBeUndefined();
  const ref=info.controls[1].markRef!;
  expect(ref).toBeTruthy();
  await f.host.execute(f.context,{action:'guide',ref});
  expect(f.selected.mark).toHaveBeenCalledWith(page()[1].bounds,expect.any(AbortSignal));
  await expect(f.host.execute(f.context,{action:'scroll',direction:'down'})).rejects.toThrow();
  expect(f.driver.scroll).not.toHaveBeenCalled();
 });
 it('preserves the user guide-only limit despite a broader reply or a forged ref',async()=>{
  const f=setup('navigate',true);
  expect((await f.observe()).controls[1].ref).toBeUndefined();
  await expect(f.host.execute(f.context,{action:'scroll',direction:'down'})).rejects.toThrow();
  expect(f.driver.scroll).not.toHaveBeenCalled();
 });
 it('stops after a takeover during model latency; stale calls cannot select again',async()=>{
  const f=setup('navigate');
  for(let i=0;i<100;i++){
   const t={...f.context,requestId:'try'+i};
   await f.host.execute(t,{action:'observe'});
   f.takeover();
   expect(f.host.active(t.requestId)).toBe(false);
   await expect(f.host.execute(t,{action:'scroll',direction:'up'})).rejects.toThrow();
   f.host.release(t.requestId);
  }
  expect(f.platform.pick).toHaveBeenCalledTimes(100);
  expect(f.driver.scroll).not.toHaveBeenCalled();
 });
 it('rejects late completions after the user takes over, including an answer with no tool call',async()=>{
  const f=setup(),turn=new DesktopTurn(f.host,scope,f.controller.signal,()=>true);
  turn.accept({text:'',calls:[{name:DESKTOP_TOOL,id:'view',arguments:'{"action":"observe"}'}],nativeOutput:[]},[turn.tool]);
  await turn.execute('view',f.context.signal,'model');
  f.takeover();
  expect(()=>turn.accept({text:'完成',calls:[],nativeOutput:[]},[])).toThrow();
 });
 it('does not upload the same approved image twice or expose it in a receipt',async()=>{
  const f=setup();
  const first=await f.host.execute(f.context,{action:'screenshot'});
  expect(first.image).toBe(fakeImage);
  const duplicate=await f.host.execute(f.context,{action:'screenshot'});
  expect(duplicate.image).toBeUndefined();
  expect(duplicate.result).toEqual({status:'unchanged'});
  expect(f.platform.ask.mock.calls.map(([p])=>p.kind)).toEqual(['select','screenshot']);
 });
 it('keeps dispatched work unknown and stops pre-dispatch work on takeover',async()=>{
  for(let i=0;i<100;i++){
   const f=setup('navigate');
   const ref=(await f.observe()).controls[1].ref!;
   if(i%2)f.driver.click.mockImplementationOnce(async()=>{f.takeover();});
   else f.driver.observe.mockImplementationOnce(async()=>{f.takeover();return page();});
   await expect(f.host.execute(f.context,{action:'click',ref})).rejects.toMatchObject({code:i%2?'DESKTOP_UNKNOWN':'PERMISSION'});
   await expect(f.host.execute(f.context,{action:'click',ref})).rejects.toThrow();
   expect(f.driver.click).toHaveBeenCalledTimes(i%2);
   expect(f.driver.close).toHaveBeenCalledOnce();
  }
 });
 it('projects a reviewed crop to the original window for a non-interactive mark',async()=>{
  const f=setup();
  const {result}=await f.host.execute(f.context,{action:'screenshot'});
  expect(result).toMatchObject({frame:expect.any(String),width:400,height:200});
  await f.host.execute(f.context,{action:'guide',frame:String(result.frame),x:40,y:20,width:80,height:40});
  expect(f.selected.mark).toHaveBeenCalledWith({x:.3,y:.15,width:.1,height:.1},expect.any(AbortSignal));
  expect(f.driver.click).not.toHaveBeenCalled();
  expect(f.platform.open).not.toHaveBeenCalled();
 });
 it('reads a reviewed crop locally without sending pixels and can mark a recognized line',async()=>{
  const f=setup('guide',true);
  const reply=await f.host.execute(f.context,{action:'readText'});
  expect(reply.image).toBeUndefined();
  expect(reply.result).toMatchObject({frame:expect.any(String),lines:[expect.objectContaining({text:'报告日期为 12 月 31 日'})]});
  expect(f.selected.readText).toHaveBeenCalledExactlyOnceWith(fakeImage,expect.any(AbortSignal));
  expect(f.platform.open).not.toHaveBeenCalled();
  await f.host.execute(f.context,{action:'guide',frame:String(reply.result.frame),x:12,y:24,width:150,height:30});
  expect(f.selected.mark).toHaveBeenCalledOnce();
 });
 it('blocks sensitive titles before capture, and refuses sensitive OCR and AX contents',async()=>{
  const f=setup();
  f.selected.target.title='确认支付 - 测试';
  await expect(f.host.execute(f.context,{action:'screenshot'})).rejects.toThrow();
  expect(f.selected.capture).not.toHaveBeenCalled();
  const g=setup();
  g.driver.observe.mockResolvedValue([{token:'',role:'AXStaticText',label:'请输入验证码'}]);
  await expect(g.observe()).rejects.toThrow();
  for(const action of ['screenshot','readText'] as const){
   const h=setup();
   h.selected.readText.mockResolvedValue([{text:'Your verification code',x:1,y:1,width:100,height:20}]);
   await expect(h.host.execute(h.context,{action})).rejects.toThrow();
   expect(h.host.active(scope.requestId)).toBe(false);
  }
 });
 it('never interprets OCR labels as authorization for a click',async()=>{
  const f=setup();
  const {result}=await f.host.execute(f.context,{action:'readText'});
  await expect(f.host.execute(f.context,{action:'locate',frame:String(result.frame),label:'下一页',x:12,y:24})).rejects.toThrow();
  expect(f.driver.click).not.toHaveBeenCalled();
 });
 it('binds a location to a single fresh navigation control and clicks only its token',async()=>{
  const f=setup();
  await f.observe();
  const {result}=await f.host.execute(f.context,{action:'screenshot'});
  f.driver.observe.mockResolvedValueOnce(page()).mockResolvedValue(page(2));
  await f.host.execute(f.context,{action:'locate',frame:String(result.frame),x:80,y:132,label:'下一页'});
  expect(f.driver.click).toHaveBeenCalledExactlyOnceWith('page1',expect.any(AbortSignal));
  expect(f.platform.matches).toHaveBeenCalled();
  expect(f.platform.ask.mock.calls.at(-1)?.[0].kind).toBe('click');
 });
 it.each(['changed','outside','different target','ambiguous','forbidden'])('rejects %s visual targets',async reason=>{
  const f=setup();
  await f.observe();
  const {result}=await f.host.execute(f.context,{action:'screenshot'});
  if(reason==='changed')f.platform.matches.mockReturnValue(false);
  if(reason==='ambiguous')f.driver.observe.mockResolvedValue([...page(),page()[1]]);
  await expect(f.host.execute(f.context,{action:'locate',frame:String(result.frame),x:reason==='outside'?410:reason==='different target'||reason==='forbidden'?360:80,y:132,label:reason==='forbidden'?'发送':'下一页'})).rejects.toThrow();
  expect(f.driver.click).not.toHaveBeenCalled();
 });
 it('searches by exact user-approved text without a key press or stored field contents',async()=>{
  const f=setup('navigate');
  const info=await f.observe();
  expect(info.searchRef).toBeTruthy();
  expect(JSON.stringify(info)).not.toContain('native-secret-token');
  const result=await f.host.execute(f.context,{action:'search',ref:info.searchRef!,text:'第六章'});
  expect(result.result.status).toBe('verified');
  expect(f.platform.ask.mock.calls.at(-1)?.[0]).toMatchObject({kind:'search',action:'第六章'});
  expect(f.selected.insertSearch).toHaveBeenCalledExactlyOnceWith('native-secret-token','第六章',expect.any(AbortSignal));
  expect(JSON.stringify(result)).not.toContain('第六章');
 });
 it.each(['两行\n发送','回车\r','\t','  ','\u202e123','密钥\u0000','abc\u2028x'])('denies search control input %j',async text=>{
  const f=setup(),ref=(await f.observe()).searchRef!;
  await expect(f.host.execute(f.context,{action:'search',ref,text})).rejects.toThrow();
  expect(f.selected.insertSearch).not.toHaveBeenCalled();
 });
 it('marks a mismatched search readback unknown, never retries',async()=>{
  const f=setup(),ref=(await f.observe()).searchRef!;
  f.selected.insertSearch.mockResolvedValue('unknown');
  await expect(f.host.execute(f.context,{action:'search',ref,text:'项目'})).rejects.toMatchObject({code:'DESKTOP_UNKNOWN'});
  expect(f.selected.insertSearch).toHaveBeenCalledOnce();
 });
 it('invalidates a search if the selected window changes after approval',async()=>{
  const f=setup(),ref=(await f.observe()).searchRef!;
  f.platform.ask.mockImplementationOnce(async()=>{f.selected.validate.mockResolvedValue(false);return {allow:true};});
  await expect(f.host.execute(f.context,{action:'search',ref,text:'项目'})).rejects.toThrow();
  expect(f.selected.insertSearch).not.toHaveBeenCalled();
 });
 it('stops a late approval even if the permission is re-enabled',async()=>{
  const f=setup(),ref=(await f.observe()).controls[1].ref!;
  f.platform.ask.mockImplementationOnce(async()=>{f.takeover();return {allow:true};});
  await expect(f.host.execute(f.context,{action:'click',ref})).rejects.toThrow();
  expect(f.driver.click).not.toHaveBeenCalled();
 });
 it('stops when the same label moves during approval',async()=>{
  const f=setup(),ref=(await f.observe()).controls[1].ref!;
  const moved=page();moved[1].bounds!.x=.2;
  f.driver.observe.mockResolvedValue(moved);
  await expect(f.host.execute(f.context,{action:'click',ref})).rejects.toThrow();
  expect(f.driver.click).not.toHaveBeenCalled();
 });
 it('does not expose a search grant for other apps',async()=>{
  const f=setup();f.selected.target.bundleId='org.other.Sample';
  expect((await f.observe()).searchRef).toBeUndefined();
 });
 it.each(['在哪里查看群资料？','我该怎么查看群资料？','请指一下那个群的入口'])('allows a guide tool but refuses a click from a where-is question: %s',goal=>{
  const f=setup(),t=new DesktopTurn(f.host,scope,f.controller.signal,()=>true,goal);
  expect(JSON.stringify(t.tool)).toContain('guide');
  expect(()=>t.accept({text:'',calls:[{name:DESKTOP_TOOL,id:'do',arguments:JSON.stringify({action:'click',ref:'x'})}],nativeOutput:[]},[t.tool])).toThrow();
 });
 it('redacts search terms, refs and frame identifiers before the checkpoint',async()=>{
  const f=await fixture();
  const host={active:()=>true,revoke:vi.fn(),release:vi.fn(),execute:vi.fn(async()=>({result:{status:'verified'}}))};
  f.service.desktopHost=host;
  f.response(async turn=>{
   await turn.onTool('desktop-search',DESKTOP_TOOL,{action:'search',ref:'PRIVATE_HANDLE',text:'仅合成内容'});
   await turn.onDelta('测试完毕');
  });
  await done(f,await f.service.call('chat.send',{conversationId:f.chat.id,text:'在选中的预览窗口搜索',model:f.model,context:emptyContext()}));
  expect(host.execute).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.store.exportRows())).not.toMatch(/PRIVATE_HANDLE|仅合成内容/);
 });
});
