import { BrowserWindow, WebContentsView, dialog, type Rectangle } from 'electron';
import { randomUUID } from 'node:crypto';
import type {Conversation} from '../../shared/types';
import type { BrowserCommand, BrowserScope, BrowserState, BrowserTab } from '../../shared/browser';
import type { BrowserHost } from '../cowork/browser-tool';
import {loginRequired} from '../cowork/work-question';
import type { AppService } from '../service';
import { AppError, contextOwner, parse, requireThat } from '../validation';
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
  openedUrl?:string;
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
    if(!t.file)t.openedUrl=url;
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
    const valid = (dest: string) => (file ? dest.split('#')[0] === file.url.split('#')[0] : webURL(dest));
    const newWindow = (dest: string) => {
      if (!webURL(dest) || this.visible !== t || g.active !== t) return;
      if (file?.internal ? t.previewInUse : t.access.current()) return;
      try {
        this.create(g, dest);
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
  private async confirm(message: string, detail: string) {
    const r = await dialog.showMessageBox(this.window, {
      type: 'question',
      message,
      detail,
      buttons: ['取消', '允许'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return r.response === 1;
  }
  async command(rawScope: unknown, raw: unknown): Promise<BrowserState> {
    const scope = parse(contextOwner, rawScope),
      cmd: BrowserCommand = parse(commandSchema, raw),
      id = key(scope);
    requireThat(!this.disposed, '窗口已关闭');
    let g = this.groups.get(id);
    if(cmd.type==='state')this.chatScope=id;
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
        if (cmd.type === 'quote') {
          requireThat(this.visible === t && t.url, '请先在页面中选中要引用的文字');
          const revision = t.revision;
          const selected: string = await wc.executeJavaScriptInIsolatedWorld(1001, [
            { code: "String(window.getSelection()||'').trim().slice(0,4001)" },
          ]);
          requireThat(
            this.visible === t && revision === t.revision && selected,
            '请先在页面中选中文字。部分内置文档查看器需手动复制。',
          );
          requireThat(selected.length <= 4000, '选文超过 4000 字，请缩小范围');
          const title = (wc.getTitle() || t.file?.title || '网页').replace(/[\r\n]/g, ' ').slice(0, 180);
          const source = t.file?.title ?? wc.getURL();
          return {
            ...this.state(g),
            quote: '引用「' + title + '」 ' + source + '\n> ' + selected.replace(/\n/g, '\n> '),
          };
        }
        if (cmd.type === 'grant') {
          if (t.file?.internal) return this.state(g);
          const revision = t.revision;
          requireThat(
            this.visible === t &&
              !t.error &&
              !wc.isLoadingMainFrame() &&
              (!t.url || (wc.getURL() && (t.file || webURL(wc.getURL())))),
            '请等待页面加载完成后重试',
          );
          if (
            await this.confirm(
              '允许本轮 AI 操作这个标签？',
              (t.file?.label || wc.getURL() || '新标签页，AI 可在确认后打开网址') +
                '\n\n页面文字、表单内容和截图可能发送给当前模型。请先移开敏感信息。输入和点击会单独确认，可随时接管。切换标签、离开对话或本轮结束后授权失效。',
            )
          ) {
            requireThat(this.visible === t && g.active === t && revision === t.revision, '页面已变化，请重新授权');
            this.suspend();
            t.origin = origin(wc.getURL());
            t.access.allow();
          }
        } else {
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
  async confirmSearch(ctx:Parameters<NonNullable<BrowserHost['confirmSearch']>>[0],query:string){
    const scope={conversationId:ctx.conversationId,projectId:ctx.projectId,draftKey:ctx.conversationId};
    const id=key(scope);
    const revision=this.layoutRevision;
    const current=()=>{
      if(ctx.signal.aborted||this.disposed||!this.window.isVisible()||this.window.isMinimized()||
        this.chatScope!==id||revision!==this.layoutRevision)return false;
      try{checkScope(this.service,scope);}catch{return false;}
      return this.service.store.get<Conversation>('conversations',ctx.conversationId)?.activeRequestId===ctx.requestId;
    };
    if(!current())return false;
    const decision=await dialog.showMessageBox(this.window,{type:'question',
      message:'允许发送这些搜索词吗？',
      detail:query+'\n\nWorkDay 会向必应查询，未获得可用结果时再试 DuckDuckGo。AI 可以读取搜索到的公开网页。不会共享浏览器登录信息。',
      buttons:['取消','允许本次搜索'],defaultId:0,cancelId:0,noLink:true,signal:ctx.signal});
    return decision.response===1 && current();
  }
  async readLink(ctx:Parameters<NonNullable<BrowserHost['readLink']>>[0],url:string){
    const scope={projectId:ctx.projectId,conversationId:ctx.conversationId,draftKey:ctx.conversationId};
    const id=key(scope), revision=this.layoutRevision;
    const check=()=>{
      ctx.signal.throwIfAborted();
      requireThat(!this.disposed&&this.window.isVisible()&&!this.window.isMinimized()&&this.chatScope===id&&this.layoutRevision===revision,
        '请回到发起请求的对话，再申请读取网页','PERMISSION');
      checkScope(this.service,scope);
      requireThat(this.service.store.get<Conversation>('conversations',ctx.conversationId)?.activeRequestId===ctx.requestId,
        '网页请求已结束','PERMISSION');
    };
    check();
    requireThat(webURL(url),'网址无效','INVALID');
    const requested=address(url);
    const ask=async(current?:LinkDocument,afterLogin=false)=>{
      const changed=current&&current.url!==requested;
      const detail=changed?'原链接：'+requested+'\n右侧当前页：'+current.url:requested;
      const decision=await dialog.showMessageBox(this.window,{type:'question',
        message:changed?'允许 AI 读取右侧这个跳转后的网页一次？':afterLogin?'允许 AI 读取登录后右侧的网页一次？':'允许 AI 读取这个网页一次？',
        detail:detail+'\n\n'+(current?'允许后向':'允许后将在右侧打开网页，并向')+'「'+ctx.recipient+'」分享页面正文（最多 12,000 字，含需滚动查看的内容）。文字会保存在聊天中，可用于后续同模型对话。',
        buttons:['拒绝','允许读取一次'],defaultId:0,cancelId:0,noLink:true,signal:ctx.signal});
      check();
      requireThat(decision.response===1,'你已拒绝本次网页读取','PERMISSION');
    };
    let group=this.groups.get(id),tab=group?.active,selection=group?.selection;
    const shown=tab&&!tab.file&&this.visible===tab&&!tab.error&&!tab.view.webContents.isDestroyed()?tab.view.webContents.getURL():'';
    // A matching initial address can locate a redirected tab. Only the separately confirmed visible document is readable.
    const reuse=!!tab&&webURL(shown)&&(shown.split('#')[0]===requested.split('#')[0]||tab.openedUrl===requested);
    if(ctx.tabId)requireThat(reuse&&tab?.id===ctx.tabId&&this.visible===tab,'原网页标签已切换或关闭，本次未共享正文。','SCOPE');
    const first=reuse&&!tab!.view.webContents.isLoadingMainFrame()?await inspectLinkDocument(tab!.view.webContents,ctx.signal):undefined;
    check();
    const visibleApproval=first&&!first.login&&first.url===shown?first:undefined;
    const before=tab?.revision;
    if(visibleApproval)requireThat(this.visible===tab&&group?.active===tab&&tab?.view.webContents.getURL()===visibleApproval.url,'当前网页已变化，请重新发送链接。','SCOPE');
    await ask(visibleApproval,!!ctx.tabId);
    requireThat(this.groups.get(id)===group&&group?.selection===selection,'标签已切换，本次未共享正文。','SCOPE');
    if(!reuse){
      const state=await this.command(scope,{type:'open',target:{kind:'link',url:requested}});
      check();
      group=this.groups.get(id);tab=group?.active;selection=group?.selection;
      requireThat(tab&&tab.id===state.activeId,'网页标签已变化','SCOPE');
      this.window.webContents.send('workday:browser-state',{...state,reveal:true});
    }
    requireThat(group&&tab,'网页标签已关闭','SCOPE');
    const wc=tab.view.webContents;
    const checkTab=()=>{
      check();
      requireThat(this.groups.get(id)===group&&group.active===tab&&group.selection===selection&&!wc.isDestroyed(),'标签已切换或关闭，本次未共享正文。','SCOPE');
      requireThat(!tab.error,'网页加载失败，本次未共享正文。','SCOPE');
    };
    const checkDocument=async(doc:LinkDocument,at:number)=>{
      checkTab();
      const same=()=>this.visible===tab&&!wc.isLoadingMainFrame()&&tab.revision===at&&wc.getURL()===doc.url;
      const message='确认后页面已变化，本次未共享正文。请重新发送链接。';
      requireThat(same(),message,'SCOPE');
      const live=await inspectLinkDocument(wc,ctx.signal);checkTab();
      requireThat(same()&&live&&!live.login&&live.id===doc.id&&live.url===doc.url,message,'SCOPE');
    };
    let approved=visibleApproval,at=before??tab.revision;
    if(!approved){
      const deadline=Date.now()+15000;
      let sawLogin=first?.login??false,lastDocument='',since=0;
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
            sawLogin||=doc.login;
            const current=this.visible===tab&&!wc.isLoadingMainFrame()&&at===tab.revision&&doc.url===wc.getURL();
            if(current&&doc.login&&(expired||Date.now()-since>=1000))throw loginRequired(tab.id);
            if(current&&!doc.login&&Date.now()-since>=250){
              if(doc.url!==requested||sawLogin)await ask(doc,sawLogin);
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
    if (wc.isLoadingMainFrame() || wc.getURL().split('#')[0] !== t.file.url.split('#')[0]) return null;
    t.origin = origin(wc.getURL());
    return t.access.allow();
  }
  grant(conversationId: string, projectId: string | null, previewToken?: string) {
    const t = this.activeTab(conversationId, projectId);
    if (!t || (t.file?.internal && (!previewToken || !t.access.valid(previewToken)))) return null;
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
          (!t.file?.internal || this.chatScope === key(g.scope)) &&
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
        confirm: async (detail) => {
          check();
          if (t.file?.internal) return;
          const allowed = await this.confirm(
            '确认 AI 在此页的操作',
            (t.file?.label ?? wc.getURL()) + '\n\n' + detail,
          );
          check();
          if (!allowed) {
            this.revoke(t);
            throw new AppError('PERMISSION', '用户已取消并接管浏览器');
          }
        },
      });
      return result;
    } finally {
      t.busy = false;
      this.publish(g);
    }
  }
}
