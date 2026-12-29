import { BrowserWindow, WebContentsView, dialog, type Rectangle } from 'electron';
import { randomUUID } from 'node:crypto';
import type {Conversation} from '../../shared/types';
import type { BrowserCommand, BrowserScope, BrowserState, BrowserTab } from '../../shared/browser';
import type { BrowserHost } from '../cowork/browser-tool';
import {loginRequired} from '../cowork/work-question';
import type { AppService } from '../service';
import { contextOwner, parse, requireThat } from '../validation';
import { capturePageImage } from '../screenshots/page';
import { address, addressBarDestination, commandSchema, PageAccess, webURL } from './policy';
import {
  checkScope,
  isolatedSession,
  localFile,
  registerFile,
  resource,
  scheme,
  type LocalSource,
} from './resources';
import {setTimeout as delay} from 'node:timers/promises';
import { perform, inspectLinkDocument, renderedPageText, type LinkDocument, type Shot } from './actions';

const key = (s: BrowserScope) => JSON.stringify([s.projectId, s.conversationId ?? s.draftKey]);
type Group = { scope: BrowserScope; tabs: Tab[]; active?: Tab; partition: string; selection?:number };
type Tab = {
  id: string;
  view: WebContentsView;
  file?: Awaited<ReturnType<typeof registerFile>>;
  url: string;
  loginUrl?:string;
  readDocument?:{requested:string;url:string;revision:number;id:string};
  error?: string;
  access: PageAccess;
  previewInUse?: boolean;
  busy: boolean;
  revision: number;
  shot?: Shot;
  origin?: string;
};
const origin = (url: string) => {
  if (!url || url === 'about:blank') return '';
  const u = new URL(url);
  return u.protocol + '//' + u.host;
};

export class ProjectBrowser implements BrowserHost {
  private groups = new Map<string, Group>();
  private visible?: Tab;
  private pageCapture?: AbortController;
  private chatScope?:string;
  private layoutRevision=0;
  private disposed = false;
  constructor(
    private window: BrowserWindow,
    private service: AppService,
  ) {}
  private state(g: Group): BrowserState {
    return {
      scope: g.scope,
      activeId: g.active?.id ?? null,
      tabs: g.tabs.map((t): BrowserTab => {
        const wc = t.view.webContents,
          live = !wc.isDestroyed(),
          history = live ? wc.navigationHistory : null;
        return {
          id: t.id,
          kind: t.file ? 'file' : 'web',
          url: t.file?.label ?? t.url,
          output: t.file?.output,
          internal: t.file?.internal,
          title: (live && wc.getTitle() && !wc.getTitle().startsWith(scheme + ':')
            ? wc.getTitle()
            : t.file?.title || t.url || '新标签页'
          ).slice(0, 180),
          loading: live && wc.isLoadingMainFrame(),
          back: history?.canGoBack() ?? false,
          forward: history?.canGoForward() ?? false,
          granted: t.file?.internal ? !!t.previewInUse : !!t.access.current(),
          busy: t.busy,
          error: t.error,
        };
      }),
    };
  }
  private publish(g: Group) {
    if (!this.disposed && !this.window.isDestroyed() && this.groups.get(key(g.scope)) === g)
      this.window.webContents.send('workday:browser-state', this.state(g));
  }
  private revoke(t: Tab) {
    t.access.revoke();
    t.previewInUse = false;
    t.shot = undefined;
    t.origin = undefined;
  }
  private conceal(t: Tab) {
    if (this.visible === t) {
      this.pageCapture?.abort();
      t.view.setVisible(false);
      this.visible = undefined;
    }
  }
  private select(g: Group, t?: Tab) {
    if(g.active!==t)g.selection=(g.selection??0)+1;
    if (g.active && g.active !== t) {
      this.conceal(g.active);
      this.revoke(g.active);
    }
    g.active = t;
  }
  private close(g: Group, t: Tab) {
    const i = g.tabs.indexOf(t);
    if (i < 0) return;
    g.tabs.splice(i, 1);
    if (g.active === t) this.select(g, g.tabs[Math.min(i, g.tabs.length - 1)]);
    this.revoke(t);
    this.conceal(t);
    t.file?.dispose();
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(t.view);
    if (!t.view.webContents.isDestroyed()) t.view.webContents.close({ waitForBeforeUnload: false });
  }
  clear() {
    for (const g of this.groups.values()) for (const t of [...g.tabs]) this.close(g, t);
    this.groups.clear();
    this.chatScope=undefined;
    this.layoutRevision++;
  }
  dispose() {
    this.disposed = true;
    this.clear();
  }
  suspend() {
    this.pageCapture?.abort();
    this.layoutRevision++;
    for (const g of this.groups.values())
      if (g.active?.access.current()) {
        this.revoke(g.active);
        this.publish(g);
      }
  }
  validate() {
    for (const [id, g] of this.groups) {
      if (!g.tabs.length) continue;
      try {
        checkScope(this.service, g.scope);
      } catch {
        for (const t of [...g.tabs]) this.close(g, t);
        this.publish(g);
        this.groups.delete(id);
      }
    }
  }
  private present(g: Group, t: Tab, box: Rectangle) {
    if (t !== g.active || t.error) return;
    const z = this.window.webContents.getZoomFactor(),
      size = this.window.getContentBounds();
    const x = Math.max(0, Math.round(box.x * z)),
      y = Math.max(0, Math.round(box.y * z));
    const width = Math.min(size.width, Math.round((box.x + box.width) * z)) - x,
      height = Math.min(size.height, Math.round((box.y + box.height) * z)) - y;
    if (width < 2 || height < 2) {
      this.conceal(t);
      return;
    }
    if (this.visible && this.visible !== t) {
      this.revoke(this.visible);
      this.conceal(this.visible);
    }
    t.view.setBounds({ x, y, width, height });
    t.view.setVisible(!!t.url);
    this.visible = t;
  }
  private load(g: Group, t: Tab, url: string) {
    if (this.visible === t) this.pageCapture?.abort();
    t.error = undefined;
    t.url = url;
    t.loginUrl=undefined;
    this.revoke(t);
    if (this.visible === t) t.view.setVisible(true);
    void t.view.webContents.loadURL(url).catch((e) => {
      if (e?.code === 'ERR_ABORTED' || !g.tabs.includes(t) || t.url !== url) return;
      t.error = '页面加载失败，请检查地址或网络连接。';
      this.conceal(t);
      this.publish(g);
    });
  }
  private create(g: Group, url = '', file?: Tab['file']) {
    requireThat(!this.disposed && this.groups.get(key(g.scope)) === g, '对话已关闭');
    requireThat(
      [...this.groups.values()].reduce((n, v) => n + v.tabs.length, 0) < 32,
      '已打开 32 个标签，请先关闭一些页面',
    );
    const view = new WebContentsView({
      webPreferences: {
        session: isolatedSession(file ? 'workday-local-previews' : g.partition, !!file),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        plugins: true,
        navigateOnDragDrop: false,
      },
    });
    const t: Tab = { id: randomUUID(), view, file, url, access: new PageAccess(), busy: false, revision: 0 };
    const wc = view.webContents,
      update = () => this.publish(g);
    view.setVisible(false);
    this.window.contentView.addChildView(view);
    g.tabs.push(t);
    this.select(g, t);
    const valid = (dest: string) => (file ? file.allows(dest) : webURL(dest));
    const newWindow = (dest: string) => {
      if (!webURL(dest) || this.visible !== t || g.active !== t) return;
      if (file?.internal ? t.previewInUse : t.access.current()) return;
      try {
        this.create(g, dest);
        this.layoutRevision++;
        update();
      } catch {
        /* Keep the current tab if the limit is reached. */
      }
    };
    wc.setWindowOpenHandler(({ url }) => {
      newWindow(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event) => {
      if (!valid(event.url)) {
        event.preventDefault();
        if (file) newWindow(event.url);
      }
    });
    wc.on('will-redirect', (event) => {
      if (!valid(event.url)) event.preventDefault();
    });
    wc.on('did-start-navigation', (event) => {
      if (!event.isMainFrame) return;
      if (this.visible === t) this.pageCapture?.abort();
      t.revision++;
      t.shot = undefined;
      if (t.access.current() && (!valid(event.url) || origin(event.url) !== t.origin)) this.revoke(t);
      update();
    });
    wc.on('did-navigate', (_event, dest) => {
      if (valid(dest)) {
        t.url = dest;
        t.error = undefined;
        if (this.visible === t) view.setVisible(true);
      }
      update();
    });
    wc.on('did-navigate-in-page', (_event, dest, main) => {
      if (main && valid(dest)) t.url = dest;
      update();
    });
    wc.on('page-title-updated', update);
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', update);
    wc.on('did-fail-load', (_event, code, _description, _url, main) => {
      if (!main || code === -3) return;
      t.error = '无法加载页面（' + code + '），请检查文件或网址。';
      this.revoke(t);
      this.conceal(t);
      update();
    });
    wc.on('render-process-gone', () => {
      t.error = '页面进程已退出，请重新加载。';
      this.revoke(t);
      this.conceal(t);
      update();
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || (!input.meta && !input.control) || this.visible !== t) return;
      const k = input.key.toLowerCase();
      if (k === 'w') {
        event.preventDefault();
        this.layoutRevision++;
        this.close(g, t);
        update();
      } else if (k === 't' || k === 'l' || (k === 'b' && input.shift)) {
        event.preventDefault();
        this.window.webContents.focus();
        this.window.webContents.sendInputEvent({
          type: 'keyDown',
          keyCode: k.toUpperCase(),
          modifiers: [
            process.platform === 'darwin' ? 'meta' : 'control',
            ...(input.shift ? ['shift' as const] : []),
          ],
        });
      }
    });
    if (url) this.load(g, t, url);
    return t;
  }
  private async openFile(g: Group, source: LocalSource) {
    const file = await registerFile(source);
    try {
      checkScope(this.service, g.scope);
      this.create(g, file.url, file);
    } catch (e) {
      file.dispose();
      throw e;
    }
  }
  async command(rawScope: unknown, raw: unknown): Promise<BrowserState> {
    const scope = parse(contextOwner, rawScope),
      cmd: BrowserCommand = parse(commandSchema, raw),
      id = key(scope);
    requireThat(!this.disposed, '窗口已关闭');
    let g = this.groups.get(id);
    if(cmd.type==='state')this.chatScope=id;
    // Manual navigation, tab changes and takeover invalidate even a pending first action.
    if(this.chatScope===id&&!['state','bounds','obscure','hide','leave'].includes(cmd.type))this.layoutRevision++;
    if((cmd.type==='hide'||cmd.type==='leave')&&this.chatScope===id){
      if(cmd.type==='leave')this.chatScope=undefined;
      this.layoutRevision++;
    }
    if (cmd.type === 'hide' || cmd.type === 'leave' || cmd.type === 'obscure') {
      if (g?.active) {
        this.conceal(g.active);
        if (cmd.type !== 'obscure') {
          this.revoke(g.active);
          this.publish(g);
        }
      }
      if (cmd.type !== 'obscure' && g && !g.tabs.length) this.groups.delete(id);
      return g ? this.state(g) : { scope, tabs: [], activeId: null };
    }
    checkScope(this.service, scope);
    if (!g && cmd.type === 'state') return { scope, tabs: [], activeId: null };
    if (!g) {
      g = { scope, tabs: [], partition: 'workday-web-' + randomUUID() };
      this.groups.set(id, g);
    }
    g.scope = scope;
    if (cmd.type === 'state') return this.state(g);
    if (cmd.type === 'new') this.create(g);
    else if (cmd.type === 'pick') {
      const result = await dialog.showOpenDialog(this.window, {
        title: '打开文件预览',
        properties: ['openFile', 'multiSelections'],
      });
      if (!result.canceled)
        for (const path of result.filePaths) {
          await this.openFile(g, await localFile(path));
          this.publish(g);
        }
    } else if (cmd.type === 'open') {
      if (cmd.target.kind === 'link' && webURL(cmd.target.url)) {
        const url = address(cmd.target.url),
          existing = g.tabs.find((t) => !t.file && t.url === url);
        if (existing) this.select(g, existing);
        else this.create(g, url);
      } else await this.openFile(g, await resource(this.service, scope, cmd.target));
    } else if ('id' in cmd) {
      const t = g.tabs.find((t) => t.id === cmd.id);
      requireThat(t, '该标签已关闭');
      const wc = t.view.webContents;
      if (cmd.type === 'select') this.select(g, t);
      else if (cmd.type === 'close') this.close(g, t);
      else if (cmd.type === 'bounds') {
        this.present(g, t, cmd);
        return this.state(g);
      } else if (cmd.type === 'release') this.revoke(t);
      else {
        requireThat(g.active === t, '请先切换到此标签');
        this.revoke(t);
        if (cmd.type === 'navigate') {
          requireThat(!t.file, '请在新标签中打开网页');
          this.load(g, t, addressBarDestination(cmd.url));
        }
        if (cmd.type === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        if (cmd.type === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        if (cmd.type === 'reload') {
          if (t.error) this.load(g, t, t.url);
          else wc.reload();
        }
        if (cmd.type === 'stop') wc.stop();
      }
    }
    this.publish(g);
    return this.state(g);
  }
  async captureFullPage(): Promise<Electron.NativeImage> {
    requireThat(!this.pageCapture, '正在截取网页，请稍候');
    const tab = this.visible;
    const group = tab && [...this.groups.values()].find(g => g.active === tab);
    requireThat(tab && group && !tab.file && webURL(tab.url), '请先在项目浏览器中打开需要截图的网页');
    const wc = tab.view.webContents, url = tab.url, revision = tab.revision;
    const capture = new AbortController();
    const check = () => {
      requireThat(
        !capture.signal.aborted && !this.disposed && this.visible === tab && group.active === tab &&
          (!this.chatScope || this.chatScope === key(group.scope)) &&
          !this.window.isDestroyed() && this.window.isVisible() && !this.window.isMinimized() &&
          !wc.isDestroyed() && tab.view.getVisible() && !tab.error && tab.revision === revision,
        '网页已隐藏或变化，请打开要截图的网页后重试',
      );
      requireThat(!wc.isLoadingMainFrame() && wc.getURL() === url, '请等待网页加载完成后重试');
      checkScope(this.service, group.scope);
    };
    check();
    this.pageCapture = capture;
    try {
      const image = await capturePageImage(wc, this.window, capture.signal, check);
      check();
      return image;
    } finally {
      this.pageCapture = undefined;
    }
  }
  private currentRequest(ctx:{conversationId:string;projectId:string|null;requestId:string},mounting=false){
    const scope={conversationId:ctx.conversationId,projectId:ctx.projectId,draftKey:ctx.conversationId};
    if(this.disposed||this.window.isDestroyed()||!this.window.isVisible()||this.window.isMinimized()||
      (this.chatScope!==key(scope)&&!(mounting&&!this.chatScope)))return false;
    try{checkScope(this.service,scope);}catch{return false;}
    return this.service.store.get<Conversation>('conversations',scope.conversationId)?.activeRequestId===ctx.requestId;
  }
  // Home can start a turn just before the corresponding chat is mounted.
  private async waitForChat(ctx:{conversationId:string;projectId:string|null;requestId:string},revision:number,signal:AbortSignal){
    const deadline=Date.now()+3000;
    while(!this.chatScope&&this.layoutRevision===revision&&this.currentRequest(ctx,true)&&Date.now()<deadline){
      await delay(30,undefined,{signal});
    }
    signal.throwIfAborted();
    requireThat(revision===this.layoutRevision&&this.currentRequest(ctx),'当前对话已变化或请求已停止','PERMISSION');
  }
  async canSearch(ctx:Parameters<NonNullable<BrowserHost['canSearch']>>[0],_query:string){
    return !ctx.signal.aborted&&this.currentRequest(ctx);
  }
  // Identity only. A takeover, navigation or change of visible chat invalidates it.
  pageIdentity(ctx:Parameters<NonNullable<BrowserHost['bindTab']>>[0]){
    if(!this.currentRequest(ctx))return;
    const t=this.activeTab(ctx.conversationId,ctx.projectId);
    if(!t||this.visible!==t||t.error||t.busy||!t.url||t.view.webContents.isDestroyed()||t.view.webContents.isLoadingMainFrame())return;
    return JSON.stringify([t.id,t.revision,this.layoutRevision]);
  }
  // Capture the initiating chat, but wait for the first action before showing a
  // browser or claiming its current page. Checking a token never creates one.
  bindTab(ctx:Parameters<NonNullable<BrowserHost['bindTab']>>[0]){
    const scope={conversationId:ctx.conversationId,projectId:ctx.projectId,draftKey:ctx.conversationId};
    const id=key(scope),revision=this.layoutRevision;
    const initial=this.groups.get(id)?.active;
    const previewOnly=!!initial?.file?.internal;
    const available=()=>this.layoutRevision===revision&&this.currentRequest(ctx,true);
    if(!available())return null;
    return {available,previewOnly,acquire:async(signal:AbortSignal)=>{
      signal.throwIfAborted();
      if(!this.chatScope)await this.waitForChat(ctx,revision,signal);
      requireThat(available(),'浏览器已切换或用户已接管','PERMISSION');
      let g=this.groups.get(id);
      if(!g){
        g={scope,tabs:[],partition:'workday-web-'+randomUUID()};
        this.groups.set(id,g);
      }
      g.scope=scope;
      const t=g.active??this.create(g),wc=t.view.webContents;
      requireThat(previewOnly?t===initial:!t.file?.internal,'当前预览已切换','PERMISSION');
      const selection=g.selection;
      const check=()=>{
        signal.throwIfAborted();
        requireThat(available()&&this.groups.get(id)===g&&g.active===t&&g.selection===selection&&
          !t.error&&!wc.isDestroyed()&&!t.busy&&!t.access.current(),'浏览器已关闭、切换或用户已接管','PERMISSION');
      };
      check();
      if(this.visible!==t)this.window.webContents.send('workday:browser-state',{...this.state(g),reveal:true});
      const deadline=Date.now()+15000;
      while(this.visible!==t||wc.isLoadingMainFrame()){
        requireThat(Date.now()<deadline,'浏览器尚未显示或页面未加载完成','SCOPE');
        await delay(50,undefined,{signal});
        check();
      }
      requireThat(!t.url||!!wc.getURL()&&(!!t.file||webURL(wc.getURL())),'页面地址无效','SCOPE');
      t.origin=origin(wc.getURL());
      const token=t.access.allow();
      this.publish(g);
      return token;
    }};
  }
  async readLink(ctx:Parameters<NonNullable<BrowserHost['readLink']>>[0],url:string){
    const scope={projectId:ctx.projectId,conversationId:ctx.conversationId,draftKey:ctx.conversationId};
    const id=key(scope), revision=this.layoutRevision;
    if(!this.chatScope)await this.waitForChat(ctx,revision,ctx.signal);
    const check=()=>{
      ctx.signal.throwIfAborted();
      requireThat(this.currentRequest(ctx)&&this.layoutRevision===revision,'网页请求已结束或标签已切换','SCOPE');
    };
    check();
    requireThat(webURL(url),'网址无效','INVALID');
    const requested=address(url);
    let group=this.groups.get(id),tab=group?.active,selection=group?.selection;
    const shown=tab&&!tab.file&&this.visible===tab&&!tab.error&&!tab.view.webContents.isDestroyed()?tab.view.webContents.getURL():'';
    const last=tab?.readDocument;
    const redirected=last?.requested===requested&&last.url===shown&&last.revision===tab?.revision;
    const resume=ctx.tabId!==undefined;
    if(resume)requireThat(tab&&tab.id===ctx.tabId&&tab.loginUrl===requested&&webURL(shown),'原网页标签已切换或关闭，本次未共享正文。','SCOPE');
    const reuse=tab&&webURL(shown)&&(shown===requested||redirected||resume);
    const first=reuse&&!tab!.view.webContents.isLoadingMainFrame()?await inspectLinkDocument(tab!.view.webContents,ctx.signal):undefined;
    check();
    requireThat(this.groups.get(id)===group&&group?.selection===selection,'标签已切换，本次未共享正文。','SCOPE');
    if(redirected&&!resume&&first)requireThat(first.id===last.id,'网页已更新，请重新发送链接。','SCOPE');
    const visibleDocument=first&&!first.login&&first.url===shown?first:undefined;
    if(!reuse){
      if(!group){
        group={scope,tabs:[],partition:'workday-web-'+randomUUID()};
        this.groups.set(id,group);
      }
      group.scope=scope;
      tab=group.tabs.find(t=>!t.file&&!t.error&&t.url===requested&&t.view.webContents.getURL()===requested);
      if(tab)this.select(group,tab);
      else tab=this.create(group,requested);
      selection=group.selection;
      this.window.webContents.send('workday:browser-state',{...this.state(group),reveal:true});
    }
    requireThat(group&&tab,'网页标签已关闭','SCOPE');
    tab.loginUrl=undefined;
    const wc=tab.view.webContents;
    const checkTab=()=>{
      check();
      requireThat(this.groups.get(id)===group&&group.active===tab&&group.selection===selection&&!wc.isDestroyed(),'标签已切换或关闭，本次未共享正文。','SCOPE');
      requireThat(!tab.error,'网页加载失败，本次未共享正文。','SCOPE');
    };
    const checkDocument=async(doc:LinkDocument,at:number)=>{
      checkTab();
      const same=()=>this.visible===tab&&!wc.isLoadingMainFrame()&&tab.revision===at&&wc.getURL()===doc.url;
      const message='读取时页面已变化，本次未共享正文。请重新发送链接。';
      requireThat(same(),message,'SCOPE');
      const live=await inspectLinkDocument(wc,ctx.signal);checkTab();
      requireThat(same()&&live&&!live.login&&live.id===doc.id&&live.url===doc.url,message,'SCOPE');
    };
    let approved=visibleDocument,at=tab.revision;
    if(!approved){
      const deadline=Date.now()+15000;
      let lastDocument='',since=0;
      while(!approved){
        checkTab();
        const expired=Date.now()>=deadline;
        if(this.visible===tab&&!wc.isLoadingMainFrame()&&webURL(wc.getURL())){
          at=tab.revision;
          const doc=await inspectLinkDocument(wc,ctx.signal);
          checkTab();
          if(doc){
            const identity=JSON.stringify([doc.id,doc.url,at]);
            if(identity!==lastDocument){lastDocument=identity;since=Date.now();}
            const current=this.visible===tab&&!wc.isLoadingMainFrame()&&at===tab.revision&&doc.url===wc.getURL();
            if(current&&doc.login&&(expired||Date.now()-since>=1000)){
              tab.loginUrl=requested;
              throw loginRequired(tab.id);
            }
            if(current&&!doc.login&&Date.now()-since>=250){
              approved=doc;break;
            }
          }
        }
        requireThat(!expired,'右侧原网页尚未显示或未加载完成，本次未共享正文。','SCOPE');
        await delay(80,undefined,{signal:ctx.signal});
      }
    }
    await checkDocument(approved,at);
    const text=await renderedPageText(wc,approved,ctx.signal);
    await checkDocument(approved,at);
    tab.readDocument={requested,url:approved.url,revision:at,id:approved.id};
    return {text,...(approved.url!==requested?{redirected:true}:{})};
  }
  private activeTab(conversationId: string, projectId: string | null) {
    const id = JSON.stringify([projectId, conversationId]);
    const g = this.groups.get(id), t = g?.active;
    if (!g || !t || this.disposed) return null;
    if (t.file?.internal && (this.chatScope !== id || g.scope.conversationId !== conversationId ||
        this.visible !== t || t.error || this.window.isDestroyed() || !this.window.isVisible() ||
        this.window.isMinimized() || t.view.webContents.isDestroyed() || !t.view.getVisible())) return null;
    try {
      checkScope(this.service, g.scope);
    } catch {
      return null;
    }
    return t;
  }
  // Pin the visible preview at send time. Looking up a token later must never mint a new one.
  bindPreview(conversationId: string, projectId: string | null) {
    const t = this.activeTab(conversationId, projectId);
    if (!t?.file?.internal || t.busy || t.access.current()) return null;
    const wc = t.view.webContents;
    if (wc.isLoadingMainFrame() || !t.file.allows(wc.getURL())) return null;
    t.origin = origin(wc.getURL());
    return t.access.allow();
  }
  grant(conversationId: string, projectId: string | null, previewToken?: string) {
    const t = this.activeTab(conversationId, projectId);
    if (!t || !previewToken || !t.access.valid(previewToken) || this.visible!==t) return null;
    return t.access.current();
  }
  release(conversationId: string, grant: string) {
    for (const g of this.groups.values())
      if ((g.scope.conversationId ?? g.scope.draftKey) === conversationId && g.active?.access.valid(grant)) {
        this.revoke(g.active);
        this.publish(g);
      }
  }
  async execute(ctx: Parameters<BrowserHost['execute']>[0], action: Parameters<BrowserHost['execute']>[1]) {
    const g = this.groups.get(JSON.stringify([ctx.projectId, ctx.conversationId])),
      t = g?.active;
    requireThat(g && t && !t.busy, '网页不可用或上一步还未完成');
    const wc = t.view.webContents,
      revision = t.revision;
    const check = () => {
      ctx.signal.throwIfAborted();
      requireThat(
        !this.disposed &&
          this.visible === t &&
          g.active === t &&
          this.currentRequest(ctx) &&
          t.access.valid(ctx.grant) &&
          !wc.isDestroyed() &&
          this.window.isVisible() &&
          !this.window.isMinimized(),
        '网页已隐藏或用户已接管，请停止操作',
      );
      checkScope(this.service, g.scope);
      requireThat(
        !t.error && revision === t.revision && !wc.isLoadingMainFrame() && origin(wc.getURL()) === t.origin,
        '页面正在加载或已变化，请重新观察',
      );
    };
    check();
    if (!t.url) {
      if (action.action === 'observe')
        return {
          result: {
            title: '新标签页',
            url: '',
            text: 'Blank tab. Use navigate with a website URL.',
            controls: [],
          },
        };
      requireThat(action.action === 'navigate', '新标签页尚未打开网址，请先导航');
    }
    t.busy = true;
    if (t.file?.internal) t.previewInUse = true;
    this.publish(g);
    try {
      const result = await perform(wc, action, {
        check,
        local: !!t.file,
        shot: t.shot,
        setShot: (s) => {
          t.shot = s;
        },
        allowOrigin: (url) => {
          t.origin = origin(url);
        },
      });
      return result;
    } finally {
      t.busy = false;
      this.publish(g);
    }
  }
}
