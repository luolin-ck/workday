import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AppService } from '../../src/main/service';
import { ProjectBrowser } from '../../src/main/browser/project-browser';
const dialogs = vi.hoisted(() => ({ showMessageBox: vi.fn(async () => ({ response: 1 })) }));
vi.mock('electron', () => ({
  dialog: dialogs,
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      on() {},
    }),
  },
  WebContentsView: class {
    setBounds() {}
    setVisible() {}
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getTitle: () => '',
      getURL: () => '',
      setWindowOpenHandler() {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      close() {},
      executeJavaScriptInIsolatedWorld: async () => 'example text',
    });
  },
}));
function setup() {
  const win = {
    webContents: { send() {}, getZoomFactor: () => 1 },
    contentView: { addChildView() {}, removeChildView() {} },
    isDestroyed: () => false,
    getContentBounds: () => ({ width: 900, height: 800 }),
    isVisible: () => true,
    isMinimized: () => false,
  };
  const host = new ProjectBrowser(win as never, { store: { get: () => undefined } } as unknown as AppService);
  const scope = { projectId: null, conversationId: null, draftKey: randomUUID() };
  return { host, scope };
}
it('新对话可先授权空页，切换标签撤销，旧授权不能复用', async () => {
  const { host, scope } = setup(),
    id = (await host.command(scope, { type: 'new' })).activeId!;
  await host.command(scope, { type: 'bounds', id, x: 10, y: 20, width: 430, height: 500 });
  await host.command(scope, { type: 'grant', id });
  const token = host.grant(scope.draftKey, null);
  expect(token).toBeTruthy();
  expect(host.grant(randomUUID(), null)).toBeNull();
  await host.command(scope, { type: 'new' });
  expect(host.grant(scope.draftKey, null)).toBeNull();
  await expect(
    host.execute(
      {
        conversationId: scope.draftKey,
        projectId: null,
        grant: token!,
        requestId: randomUUID(),
        signal: new AbortController().signal,
      },
      { action: 'observe' },
    ),
  ).rejects.toThrow();
  host.dispose();
});
it('空白页不提供虚假的选文', async () => {
  const { host, scope } = setup(),
    id = (await host.command(scope, { type: 'new' })).activeId!;
  await expect(host.command(scope, { type: 'quote', id })).rejects.toThrow(/选中/);
  host.dispose();
});
it('用户接管后，仍在等待确认的导航不能继续执行', async () => {
  const { host, scope } = setup(),
    id = (await host.command(scope, { type: 'new' })).activeId!;
  await host.command(scope, { type: 'bounds', id, x: 10, y: 20, width: 430, height: 500 });
  await host.command(scope, { type: 'grant', id });
  const grant = host.grant(scope.draftKey, null)!;
  let approve!: () => void;
  dialogs.showMessageBox.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        approve = () => resolve({ response: 1 });
      }),
  );
  const action = host.execute(
    {
      conversationId: scope.draftKey,
      projectId: null,
      grant,
      requestId: randomUUID(),
      signal: new AbortController().signal,
    },
    { action: 'navigate', url: 'https://example.org' },
  );
  await host.command(scope, { type: 'release', id });
  approve();
  await expect(action).rejects.toThrow(/接管/);
  expect(host.grant(scope.draftKey, null)).toBeNull();
  host.dispose();
});

it('opens a scoped file draft as an escaped read-only before/after preview',async()=>{
 const {resource}=await import('../../src/main/browser/resources');
 const projectId=randomUUID(),conversationId=randomUUID(),draftId=randomUUID();
 const draft={id:draftId,version:3,kind:'file',projectId,conversationId,file:{path:'a.md',before:'old',after:'<script>alert(1)</script>'}};
 const service={store:{get:(table:string,id:string)=>table==='projects'?{id:projectId}:table==='conversations'?{id:conversationId,projectId}:table==='drafts'&&id===draftId?draft:null}} as unknown as AppService;
 const scope={projectId,conversationId,draftKey:conversationId};
 const target={kind:'fileDraft' as const,draftId,version:3};
 const file=await resource(service,scope,target);
 expect(file.bytes.toString()).toContain('&lt;script&gt;');expect(file.bytes.toString()).toContain('old');
 await expect(resource(service,scope,{...target,version:2})).rejects.toThrow();
 await expect(resource(service,{...scope,conversationId:randomUUID()},target)).rejects.toThrow();
});

it('锁屏或停止后到达的网页许可不能再打开链接',async()=>{
 const requestId=randomUUID(),conversationId=randomUUID();
 const conversation={id:conversationId,projectId:null,activeRequestId:requestId};
 const win={isVisible:()=>true,isMinimized:()=>false,webContents:{send(){}},isDestroyed:()=>false};
 const host=new ProjectBrowser(win as never,{store:{get:(table:string)=>table==='conversations'?conversation:undefined}} as unknown as AppService);
 const scope={projectId:null,conversationId,draftKey:conversationId};
 await host.command(scope,{type:'state'});
 for(const cause of ['lock','cancel']){
  let allow!:()=>void;
  dialogs.showMessageBox.mockImplementationOnce(()=>new Promise(resolve=>{allow=()=>resolve({response:1});}));
  const operation=new AbortController();
  const pending=host.readLink({...scope,requestId,recipient:'Fixture CLI',signal:operation.signal},'https://example.org/fixture');
  if(cause==='lock')host.suspend();else operation.abort();
  allow();
  await expect(pending).rejects.toThrow();
  expect((await host.command(scope,{type:'state'})).tabs).toEqual([]);
 }
});
