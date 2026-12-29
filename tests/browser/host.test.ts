import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AppService } from '../../src/main/service';
import { bindBrowser } from '../../src/main/cowork/browser-tool';
import { ProjectBrowser } from '../../src/main/browser/project-browser';
const events=vi.hoisted(()=>({send:vi.fn(),insert:vi.fn(),blocked:false}));
const dialogs = vi.hoisted(() => ({ showMessageBox: vi.fn(async () => ({ response: 1 })) }));
vi.mock('electron', () => ({
  dialog: dialogs,
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      webRequest: {onBeforeRequest() {}}, protocol: {handle() {}},
      on() {},
    }),
  },
  WebContentsView: class {
    setBounds() {}
    visible = false;
    url = '';
    setVisible(value:boolean) { this.visible = value; }
    getVisible() { return this.visible; }
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getTitle: () => '',
      getURL: () => this.url,
      loadURL: async (url:string) => {
        this.webContents.emit('did-start-navigation',{isMainFrame:true,url});
        this.url=url;
        this.webContents.emit('did-navigate',{},url);
      },
      setWindowOpenHandler() {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      close() {},
      focus(){},reload:vi.fn(),sendInputEvent:events.send,insertText:events.insert,
      executeJavaScriptInIsolatedWorld: async (_world:number, scripts:{code:string}[]) =>
        /"mode":"(hit|focus)"/.test(scripts[0].code)
          ?{editable:true,blocked:events.blocked,x:15,y:20,name:'Query',role:'input',href:''}
          :{text:'example text',controls:[]},
    });
  },
}));
function setup(service = { store: { get: () => undefined } } as unknown as AppService) {
  const win = {
    webContents: { send() {}, getZoomFactor: () => 1 },
    contentView: { addChildView() {}, removeChildView() {} },
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 900, height: 800 }),
    isVisible: () => true,
    isMinimized: () => false,
  };
  const host = new ProjectBrowser(win as never, service);
  const scope = { projectId: null, conversationId: null, draftKey: randomUUID() };
  return { host, scope, win };
}
async function activeChat(mounted=true){
  const requestId=randomUUID(),conversationId=randomUUID();
  const conversation={id:conversationId,projectId:null,activeRequestId:requestId};
  const {host,win}=setup({store:{get:(_table:string,id:string)=>id===conversationId?conversation:undefined}} as unknown as AppService);
  const scope={conversationId,projectId:null,draftKey:conversationId};
  const ctx={...scope,requestId};
  if(mounted)await host.command(scope,{type:'state'});
  const show=(id:string)=>host.command(scope,{type:'bounds',id,x:10,y:20,width:430,height:500});
  const reveal=vi.spyOn(win.webContents,'send').mockImplementation((...args:unknown[])=>{
    const state=args[1] as {activeId:string;reveal?:boolean};
    if(state.reveal)void show(state.activeId);
  });
  dialogs.showMessageBox.mockClear();
  return {host,scope,ctx,show,conversation,reveal,signal:new AbortController().signal};
}

it('offers a browser immediately but only creates and reveals a tab when the model uses it',async()=>{
  const {host,scope,ctx,signal,reveal}=await activeChat();
  const turn=bindBrowser(host,ctx)!;
  expect(turn?.tool.name).toBe('workday_browser');
  expect((await host.command(scope,{type:'state'})).tabs).toEqual([]);
  expect(reveal).not.toHaveBeenCalled();
  expect(bindBrowser(host,{...ctx,conversationId:randomUUID()})).toBeUndefined();
  await turn.execute('visit',{action:'navigate',url:'https://example.org'},signal);
  const state=await host.command(scope,{type:'state'});
  expect(state.tabs).toHaveLength(1);
  expect(state.tabs[0].granted).toBe(true);
  expect(JSON.parse(await turn.execute('read',{action:'observe'},signal)).url).toBe('https://example.org/');
  expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  turn.release();
  expect((await host.command(scope,{type:'state'})).tabs[0].granted).toBe(false);
  host.dispose();
});

it('a question can pin the same page without persisting its grant and must observe again',async()=>{
  const {host,scope,ctx,signal}=await activeChat();
  const turn=bindBrowser(host,ctx)!;
  await turn.execute('visit',{action:'navigate',url:'https://example.org'},signal);
  const page=host.pageIdentity(ctx)!;
  turn.release();
  expect(page).toBeTruthy();
  expect(host.pageIdentity(ctx)).toBe(page);
  const resumed=bindBrowser(host,{...ctx,resumePage:page})!;
  await expect(resumed.execute('blind',{action:'scroll',deltaY:10},signal)).rejects.toThrow(/观察/);
  expect(JSON.parse(await resumed.execute('read',{action:'observe'},signal)).url).toBe('https://example.org/');
  resumed.release();
  const id=(await host.command(scope,{type:'state'})).activeId!;
  await host.command(scope,{type:'release',id});
  expect(host.pageIdentity(ctx)).not.toBe(page);
  expect(bindBrowser(host,{...ctx,resumePage:page})?.tool.name).not.toBe('workday_browser');
  host.dispose();
});

it('uses the current tab without a manual grant, and never retargets an action after switching',async()=>{
  const {host,scope,ctx,show,signal}=await activeChat();
  const id=(await host.command(scope,{type:'new'})).activeId!;
  await show(id);
  await expect(host.command(scope,{type:'grant',id})).rejects.toThrow();
  const turn=bindBrowser(host,ctx)!;
  expect(JSON.parse(await turn.execute('read',{action:'observe'},signal)).url).toBe('');
  await host.command(scope,{type:'new'});
  await expect(turn.execute('write',{action:'navigate',url:'https://example.org'},signal)).rejects.toThrow(/接管|切换/);
  expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  host.dispose();
});
it('拒绝已移除的网页选文引用命令', async () => {
  const { commandSchema } = await import('../../src/main/browser/policy');
  const { host, scope } = setup();
  const id = (await host.command(scope, { type: 'new' })).activeId!;
  const command = { type: 'quote', id };
  expect(commandSchema.safeParse(command).success).toBe(false);
  await expect(host.command(scope, command)).rejects.toMatchObject({code:'INVALID'});
  host.dispose();
  host.dispose();
});
it('地址栏只将用户提交的关键词交给 Google，保留特殊字符并收回页面授权', async () => {
  const {host,scope,ctx,show,signal}=await activeChat();
  const id=(await host.command(scope,{type:'new'})).activeId!;
  await show(id);
  await bindBrowser(host,ctx)!.execute('read',{action:'observe'},signal);
  expect((await host.command(scope,{type:'state'})).tabs[0].granted).toBe(true);
  for (const query of ['1688 保温杯 500ml', '保温杯', '1688', 'OpenAI', 'C++ & C# 入门', 'site:1688.com 纸杯', 'Node.js 教程']) {
    const result = await host.command(scope, { type: 'navigate', id, url: '  ' + query + '  ' });
    expect(result.tabs).toHaveLength(1);
    const target = new URL(result.tabs[0].url);
    expect(target.origin + target.pathname).toBe('https://www.google.com/search');
    expect([...target.searchParams]).toEqual([['q', query]]);
    expect(target.hash).toBe('');
    expect(result.tabs[0].granted).toBe(false);
  }
  await expect(host.command(scope, { type: 'open', target: { kind: 'link', url: '1688 保温杯' } })).rejects.toThrow();
  host.dispose();
});

it('地址栏保留网址、域名和本机服务，拒绝将路径、敏感内容或无效链接当作关键词', async () => {
  const { host, scope } = setup();
  const id = (await host.command(scope, { type: 'new' })).activeId!;
  const navigate = (url: string) => host.command(scope, { type: 'navigate', id, url });
  for (const [input, expected] of [
    ['www.example.org/a?q=1#top', 'https://www.example.org/a?q=1#top'],
    ['例子.测试', new URL('https://例子.测试').href],
    ['localhost', 'http://localhost/'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['[::1]:3000', 'http://[::1]:3000/'],
    ['intranet:8080/info', 'https://intranet:8080/info'],
    ['http://intranet', 'http://intranet/'],
    ['https://alidocs.dingtalk.com/i/nodes/example', 'https://alidocs.dingtalk.com/i/nodes/example'],
  ]) expect((await navigate(input)).tabs[0].url).toBe(expected);
  for (const input of [
    '   ', 'javascript:alert(1)', 'file:///tmp/demo', 'data:text/html,test', 'workday-preview://test',
    '/tmp/demo', '~/notes', '../draft', 'C:\\my documents\\demo', 'user@example.org',
    'https://user:pass@example.org', 'https://bad address', '查看 https://example.org/test',
    'token=sample', '密码：示例', 'Bearer example-only', 'a'.repeat(48), 'example.org?note=private memo',
    'localhost private', '192.168.1.10 admin', '检查 https:example.org', 'intranet:80/test one',
  ]) await expect(navigate(input), input).rejects.toThrow();
  expect((await host.command(scope, { type: 'state' })).tabs[0].url).toBe('https://alidocs.dingtalk.com/i/nodes/example');
  host.dispose();
});

it.each(['release','hide','leave','cancel','suspend','switch'] as const)('stops automatic access after %s',async how=>{
  const {host,scope,ctx,show,conversation,signal}=await activeChat();
  const id=(await host.command(scope,{type:'new'})).activeId!;
  await show(id);
  const turn=bindBrowser(host,ctx)!;
  if(how==='release'){
    await turn.execute('observe',{action:'observe'},signal);
    await host.command(scope,{type:'release',id});
  }else if(how==='cancel')conversation.activeRequestId=randomUUID();
  else if(how==='suspend')host.suspend();
  else if(how==='switch')await host.command(scope,{type:'new'});
  else await host.command(scope,{type:how});
  await expect(turn.execute('stale',{action:'navigate',url:'https://example.org'},signal)).rejects.toThrow();
  expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  expect((await host.command(scope,{type:'state'})).tabs.every(t=>!t.url)).toBe(true);
  host.dispose();
});

it('preserves report anchors only on verified artifacts in the selected conversation',async()=>{
 const {resource}=await import('../../src/main/browser/resources');
 const {commandSchema}=await import('../../src/main/browser/policy');
 const workId=randomUUID(),artifactId=randomUUID(),conversationId=randomUUID();
 const work={id:workId,projectId:null,conversationId,artifacts:[{id:artifactId,name:'report.html'}]};
 const call=vi.fn(async(op:string)=>op==='work.get'?work:{text:'<h1 id="summary">Report</h1>'});
 const service={store:{get:()=>({projectId:null})},call} as unknown as AppService;
 const scope={conversationId,projectId:null,draftKey:conversationId};
 const target={kind:'artifact' as const,workId,artifactId,fragment:'#summary'};
 const file=await resource(service,scope,target);
 expect(file).toMatchObject({fragment:'#summary',output:{workId,artifactId},name:'report.html'});
 expect(commandSchema.safeParse({type:'open',target}).success).toBe(true);
 expect(commandSchema.safeParse({type:'open',target:{...target,fragment:'/other'}}).success).toBe(false);
 await expect(resource(service,{...scope,conversationId:randomUUID()},target)).rejects.toThrow(/不属于当前对话/);
 expect(call.mock.calls.filter(([op])=>op==='work.artifact.read')).toHaveLength(1);
});

it('opens a scoped file draft as an escaped read-only before/after preview',async()=>{
 const {resource}=await import('../../src/main/browser/resources');
 const projectId=randomUUID(),conversationId=randomUUID(),draftId=randomUUID();
 const draft={id:draftId,version:3,kind:'file',projectId,conversationId,file:{path:'a.md',before:'old',after:'<script>alert(1)</script>'}};
 const service={store:{get:(table:string,id:string)=>table==='projects'?{id:projectId}:table==='conversations'?{id:conversationId,projectId}:table==='drafts'&&id===draftId?draft:null}} as unknown as AppService;
 const scope={projectId,conversationId,draftKey:conversationId};
 const target={kind:'fileDraft' as const,draftId,version:3};
 const file=await resource(service,scope,target);
 expect(file.bytes?.toString()).toContain('&lt;script&gt;');expect(file.bytes?.toString()).toContain('old');
 await expect(resource(service,scope,{...target,version:2})).rejects.toThrow();
 await expect(resource(service,{...scope,conversationId:randomUUID()},target)).rejects.toThrow();
});

it('rejects cancelled and stale requests before opening links, without permission dialogs',async()=>{
 const {host,scope,ctx,conversation}=await activeChat();
 const controller=new AbortController();
 const read=()=>host.readLink({...ctx,recipient:'Fixture',signal:controller.signal},'https://example.org/fixture');
 conversation.activeRequestId=randomUUID();
 await expect(read()).rejects.toThrow();
 conversation.activeRequestId=ctx.requestId;
 controller.abort();
 await expect(read()).rejects.toThrow();
 expect((await host.command(scope,{type:'state'})).tabs).toEqual([]);
 expect(dialogs.showMessageBox).not.toHaveBeenCalled();
 host.dispose();
});

it('automatically accepts public search only for the originating visible request',async()=>{
 const {host,scope,ctx,conversation,signal}=await activeChat();
 const search=()=>host.canSearch({...ctx,signal},'公开资料');
 expect(await search()).toBe(true);
 expect(dialogs.showMessageBox).not.toHaveBeenCalled();
 conversation.activeRequestId=randomUUID();
 expect(await search()).toBe(false);
 conversation.activeRequestId=ctx.requestId;
 await host.command(scope,{type:'leave'});
 expect(await search()).toBe(false);
 host.dispose();
});

it('binds only a visible conversation preview for one turn, with no implicit access to an external page',async()=>{
  const conversationId=randomUUID(), projectId=null, draftId=randomUUID();
  const scope={projectId,conversationId,draftKey:conversationId};
  const draft={id:draftId,version:1,kind:'file',projectId,conversationId,file:{path:'report.html',before:'old',after:'new'}};
  const {host}=setup({store:{get:(table:string)=>table==='drafts'?draft:{id:conversationId,projectId}}} as unknown as AppService);
  const begin=()=>host.bindPreview(conversationId,projectId);
  const show=(id:string)=>host.command(scope,{type:'bounds',id,x:0,y:0,width:400,height:400});
  await host.command(scope,{type:'state'});
  const preview=await host.command(scope,{type:'open',target:{kind:'fileDraft',draftId,version:1}});
  expect(preview.tabs[0].internal).toBe(true);
  expect(begin()).toBeNull();
  const id=preview.activeId!;
  await show(id);
  expect(host.bindPreview(randomUUID(),projectId)).toBeNull();
  const first=begin();
  expect(first).toBeTruthy();
  // An automatic binding is private to its turn, never a manual grant for another request.
  expect(host.grant(conversationId,projectId)).toBeNull();
  expect(host.grant(conversationId,projectId,first!)).toBe(first);
  expect((await host.command(scope,{type:'state'})).tabs[0].granted).toBe(false);
  await host.command(scope,{type:'release',id});
  expect(host.grant(conversationId,projectId)).toBeNull();
  const next=begin();
  expect(next).toBeTruthy();
  expect(next).not.toBe(first);
  host.release(conversationId,first!);
  expect(host.grant(conversationId,projectId,next!)).toBe(next);
  await host.command(scope,{type:'leave'});
  expect(begin()).toBeNull();
  await host.command(scope,{type:'state'});
  const page=await host.command(scope,{type:'open',target:{kind:'link',url:'https://example.org/report.html'}});
  await show(page.activeId!);
  expect(begin()).toBeNull();
  host.dispose();
});

it('does not lose the first request while the Home composer mounts its new conversation',async()=>{
  const {host,scope,ctx,signal,reveal}=await activeChat(false);
  const turn=bindBrowser(host,ctx)!;
  expect(turn?.tool.name).toBe('workday_browser');
  const pending=turn.execute('start',{action:'observe'},signal);
  expect(reveal).not.toHaveBeenCalled();
  await host.command(scope,{type:'state'});
  expect(JSON.parse(await pending)).toMatchObject({url:''});
  expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  host.dispose();
});

it('dispatches browser actions without a dialog and still blocks sensitive targets',async()=>{
  const {host,scope,ctx,signal}=await activeChat();
  const turn=bindBrowser(host,ctx)!;
  await turn.execute('open',{action:'navigate',url:'https://example.org/'},signal);
  await turn.execute('input',{action:'type',ref:'field',text:'Test'},signal);
  await turn.execute('click',{action:'click',ref:'button'},signal);
  await turn.execute('submit',{action:'press',key:'Enter'},signal);
  expect(events.insert).toHaveBeenCalledExactlyOnceWith('Test');
  expect(events.send.mock.calls.map(([e])=>e.type)).toEqual(['mouseMove','mouseDown','mouseUp','keyDown','char','keyUp']);
  events.blocked=true;
  try{
    await expect(turn.execute('password',{action:'type',ref:'field',text:'Blocked'},signal)).rejects.toThrow(/接管/);
    expect(events.insert).toHaveBeenCalledOnce();
    expect(dialogs.showMessageBox).not.toHaveBeenCalled();
  }finally{events.blocked=false;}
  turn.release();
  await host.command(scope,{type:'hide'});
  const again=bindBrowser(host,ctx)!;
  expect(JSON.parse(await again.execute('resume',{action:'observe'},signal))).toMatchObject({url:'https://example.org/'});
  expect((await host.command(scope,{type:'state'})).tabs).toHaveLength(1);
  host.dispose();
});

it('respects a request to stay offline even when an automatic browser is available',async()=>{
  const {host,ctx}=await activeChat();
  expect(bindBrowser(host,ctx,'不要联网搜索 https://example.org/')).toBeUndefined();
  host.dispose();
});

it('stops pending link reads when the user takes over the browser',async()=>{
  const {host,scope,ctx,signal}=await activeChat();
  const url='https://example.org/';
  const turn=bindBrowser(host,ctx,url)!;
  await turn.execute('activate',{action:'observe'},signal);
  const {activeId}=await host.command(scope,{type:'state'});
  await host.command(scope,{type:'release',id:activeId!});
  const read=vi.spyOn(host,'readLink').mockResolvedValue({text:'stale'});
  await expect(turn.link!.execute('read',{url},signal)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(turn.link!.linkTool()).toBeUndefined();
  host.dispose();
});

it('reveals a collapsed draft only on demand and keeps its preview controls local',async()=>{
  const conversationId=randomUUID(),requestId=randomUUID(),draftId=randomUUID();
  const scope={conversationId,projectId:null,draftKey:conversationId};
  const draft={id:draftId,version:1,kind:'file',projectId:null,conversationId,file:{path:'report.html',before:'old',after:'new'}};
  const {host,win}=setup({store:{get:(table:string)=>table==='drafts'?draft:{...scope,id:conversationId,activeRequestId:requestId}}} as unknown as AppService);
  await host.command(scope,{type:'state'});
  const {activeId}=await host.command(scope,{type:'open',target:{kind:'fileDraft',draftId,version:1}});
  await host.command(scope,{type:'hide'});
  const reveal=vi.spyOn(win.webContents,'send').mockImplementation((...args:unknown[])=>{
    if((args[1] as {reveal?:boolean}).reveal)void host.command(scope,{type:'bounds',id:activeId!,x:1,y:1,width:400,height:500});
  });
  const turn=bindBrowser(host,{...scope,requestId})!;
  expect(turn?.tool.name).toBe('workday_browser');
  expect(JSON.stringify(turn.tool.parameters)).not.toContain('navigate');
  expect(reveal).not.toHaveBeenCalled();
  const result=await turn.execute('preview',{action:'observe'},new AbortController().signal);
  expect(JSON.parse(result)).toMatchObject({url:'本地文件'});
  expect((await host.command(scope,{type:'state'})).tabs[0].granted).toBe(true);
  turn.release();
  host.dispose();
});
