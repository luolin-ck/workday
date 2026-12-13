import type { WebContents } from 'electron';
import { randomUUID, createHash } from 'node:crypto';
import type { BrowserAction } from '../cowork/browser-tool';
import { AppError, requireThat } from '../validation';
import { address } from './policy';

type Point = { x: number; y: number };
type Control = { ref: string; role: string; name: string; value?: string };
type Observation = { text: string; controls: Control[]; width: number; height: number; scrollY: number };
type Hit = Point & { name: string; role: string; editable: boolean; blocked: boolean; href: string };
// This fixed function runs in a private Chromium world. The model supplies only
// data, never a script, selector or protocol method. Refs expire on observation.
function inspectPage(input: {
  mode: 'observe' | 'hit' | 'focus' | 'scroll';
  prefix?: string;
  ref?: string;
  point?: Point;
  delta?: number;
}) {
  const world = globalThis as typeof globalThis & { workdayRefs?: Map<string, Element> };
  // Chromium can lay out ranges inside closed details. Only the first summary is disclosed.
  const disclosed = (element: Element) => {
    for (let closed = element.closest('details:not([open])'); closed; closed = closed.parentElement?.closest('details:not([open])') ?? null) {
      if (!closed.querySelector(':scope > summary')?.contains(element)) return false;
    }
    return true;
  };
  const describe = (e: Element) => {
    const role = e.getAttribute('role') || e.tagName.toLowerCase();
    const label =
      e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement
        ? e.labels?.[0]?.innerText
        : '';
    const name = (
      e.getAttribute('aria-label') ||
      label ||
      e.getAttribute('placeholder') ||
      e.getAttribute('title') ||
      e.getAttribute('alt') ||
      (e as HTMLElement).innerText ||
      role
    )
      .trim()
      .slice(0, 140);
    const sensitive =
      e instanceof HTMLInputElement &&
      (['password', 'file', 'hidden'].includes(e.type) || /password|one-time-code|cc-/.test(e.autocomplete));
    const editable =
      e instanceof HTMLTextAreaElement ||
      (e instanceof HTMLInputElement &&
        !['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes(e.type)) ||
      (e instanceof HTMLElement && e.isContentEditable);
    const blocked =
      sensitive ||
      e.matches(':disabled,[aria-disabled="true"],[readonly]') ||
      !!e.closest('label')?.control?.matches('input[type=file],input[type=password]');
    const href = e.closest('a')?.getAttribute('href')?.slice(0, 300) ?? '';
    return { name, role, editable, blocked, href };
  };
  if (input.mode === 'scroll') {
    window.scrollBy({ top: input.delta, behavior: 'instant' });
    return { scrollY: window.scrollY };
  }
  if (input.mode === 'observe') {
    const refs = (world.workdayRefs = new Map<string, Element>()),
      controls: Control[] = [];
    for (const e of document.querySelectorAll(
      'a[href],button,input,textarea,select,summary,[role],[contenteditable=true],[tabindex]',
    )) {
      const r = e.getBoundingClientRect();
      if (
        r.width < 1 ||
        r.height < 1 ||
        r.bottom <= 0 ||
        r.right <= 0 ||
        r.top >= innerHeight ||
        r.left >= innerWidth ||
        getComputedStyle(e).visibility !== 'visible' || !disclosed(e)
      )
        continue;
      const d = describe(e);
      if (d.blocked) continue;
      const ref = input.prefix + '-' + (refs.size + 1);
      refs.set(ref, e);
      const value =
        e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement
          ? e.value.slice(0, 180)
          : undefined;
      controls.push({ ref, role: d.role, name: d.name, value });
      if (refs.size === 100) break;
    }
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    let length = 0,
      count = 0;
    while (walker.nextNode() && count++ < 30000 && length < 12000) {
      const node = walker.currentNode,
        s = node.textContent?.trim();
      if (
        !s ||
        !node.parentElement ||
        node.parentElement.closest('script,style,noscript,textarea') ||
        !disclosed(node.parentElement) ||
        getComputedStyle(node.parentElement).visibility !== 'visible'
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) {
        parts.push(s);
        length += s.length;
      }
    }
    return { text: parts.join('\n').slice(0, 12000), controls, width: innerWidth, height: innerHeight, scrollY };
  }
  const e = input.ref
    ? world.workdayRefs?.get(input.ref)
    : input.point
      ? document.elementFromPoint(input.point.x, input.point.y)
      : document.activeElement;
  if (!e?.isConnected || !disclosed(e)) return null;
  const r = e.getBoundingClientRect(),
    x = input.point?.x ?? Math.floor((Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2),
    y = input.point?.y ?? Math.floor((Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2);
  if (input.ref && !e.contains(document.elementFromPoint(x, y))) return null;
  const d = describe(e);
  if (input.mode === 'focus' && d.editable && !d.blocked && e instanceof HTMLElement) {
    e.focus({ preventScroll: true });
    if (document.activeElement !== e) return null;
  }
  return { x, y, ...d };
}
async function inspect<T>(wc: WebContents, input: Parameters<typeof inspectPage>[0]): Promise<T> {
  return wc.executeJavaScriptInIsolatedWorld(1001, [
    { code: '(' + inspectPage.toString() + ')(' + JSON.stringify(input) + ')' },
  ]);
}
export type Shot = { width: number; height: number; viewWidth: number; viewHeight: number; hash: string };
async function capture(wc: WebContents) {
  const original = await wc.capturePage();
  requireThat(!original.isEmpty(), '页面尚未绘制');
  const size = original.getSize(),
    scale = Math.min(1, 1440 / Math.max(size.width, size.height));
  const image = original.resize({
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  });
  const bytes = image.toJPEG(78);
  requireThat(bytes.length <= 2 * 1024 * 1024, '截图过大，请缩小窗口');
  const { width, height } = image.getSize();
  const [viewWidth, viewHeight] = await wc.executeJavaScriptInIsolatedWorld(1001, [
    { code: '[innerWidth,innerHeight]' },
  ]);
  return {
    shot: { width, height, viewWidth, viewHeight, hash: createHash('sha256').update(bytes).digest('hex') },
    image: 'data:image/jpeg;base64,' + bytes.toString('base64'),
  };
}
export interface LinkDocument {id:string;url:string;login:boolean}
// This token lives in an isolated world and is replaced with the Document on navigation.
// The inspection reads only location and element types, never form values or page text.
function identifyLinkDocument(seed:string):LinkDocument{
  const world=globalThis as typeof globalThis & {workdayReadDocument?:string};
  const url=new URL(location.href);
  const route=url.hash.match(/^#!?(\/[^?]*)/)?.[1]??'';
  const loginPath=/(?:^|\/)(?:login|signin|sign-in|authorize|sso|saml|oauth2?)(?:[/.]|$)/i;
  const hasLoginAddress=/^(?:login|signin|sso|passport|idp)[.-]/i.test(url.hostname)||
    loginPath.test(url.pathname)||loginPath.test(route)||
    /[?&#](?:access_token|id_token|samlresponse|samlrequest)=/i.test(url.href)||
    url.searchParams.has('code')&&url.searchParams.has('state');
  const credentialField=Array.from(document.querySelectorAll('input[type=password],input[autocomplete~="username"],input[autocomplete~="one-time-code"],input[autocomplete~="current-password"]'))
    .some(e=>e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  return {id:world.workdayReadDocument??=seed,url:url.href,login:hasLoginAddress||credentialField};
}
async function linkScript<T>(wc:WebContents,code:string,signal:AbortSignal):Promise<T>{
  const limit=AbortSignal.any([signal,AbortSignal.timeout(4000)]);
  limit.throwIfAborted();
  return new Promise<T>((resolve,reject)=>{
    const cancel=()=>reject(signal.aborted?signal.reason:new AppError('SCOPE','网页暂时没有响应，本次未共享正文。'));
    limit.addEventListener('abort',cancel,{once:true});
    wc.executeJavaScriptInIsolatedWorld(1001,[{code}]).then(resolve,reject).finally(()=>limit.removeEventListener('abort',cancel));
  });
}
export async function inspectLinkDocument(wc:WebContents,signal:AbortSignal):Promise<LinkDocument|undefined>{
  try{return await linkScript<LinkDocument>(wc,'('+identifyLinkDocument.toString()+')('+JSON.stringify(randomUUID())+')',signal);}
  catch{signal.throwIfAborted();return undefined;} // The main frame can be replaced while a redirect is settling.
}
// Evaluated in a private Chromium world. Exclude form controls and hidden elements.
function readPageText(){
  const walker=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT);
  const parts:string[]=[];
  let count=0,length=0;
  while(walker.nextNode()&&++count<=30000&&length<12000){
    const node=walker.currentNode,element=node.parentElement;
    if(!element||element.closest('head,script,style,noscript,input,textarea,select,option,[contenteditable]:not([contenteditable="false"]),[hidden],[aria-hidden="true"]'))continue;
    const text=node.textContent?.trim();
    if(!text||!element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
    parts.push(text.slice(0,12000-length));
    length+=parts.at(-1)!.length+1;
  }
  return parts.join('\n');
}
export async function renderedPageText(wc:WebContents,approved:LinkDocument,signal:AbortSignal):Promise<string>{
  const code='(() => {const doc=('+identifyLinkDocument.toString()+')('+JSON.stringify(randomUUID())+');return !doc.login && doc.id==='+JSON.stringify(approved.id)+' && doc.url==='+JSON.stringify(approved.url)+' ? ('+readPageText.toString()+')() : null;})()';
  let text;
  try{text=await linkScript<unknown>(wc,code,signal);}
  catch(error){signal.throwIfAborted();if(error instanceof AppError)throw error;throw new AppError('SCOPE','读取期间页面已变化，本次未共享正文。请重新发送链接。');}
  requireThat(typeof text==='string','确认后页面已变化，本次未共享正文。请重新发送链接。','SCOPE');
  requireThat(text.trim(),'当前网页没有可读取的正文。请等待页面内容显示后重新发送链接。','SCOPE');
  return text;
}
export async function perform(
  wc: WebContents,
  action: BrowserAction,
  ctx: {
    check: () => void;
    confirm: (detail: string) => Promise<void>;
    allowOrigin: (url: string) => void;
    shot?: Shot;
    setShot: (value?: Shot) => void;
    local: boolean;
  },
): Promise<{ result: Record<string, unknown>; image?: string }> {
  ctx.check();
  const summary = () => ({
    title: wc.getTitle().slice(0, 180),
    url: ctx.local ? '本地文件' : wc.getURL().slice(0, 2048),
  });
  const kind = action.action;
  if (kind === 'observe') {
    const page = await inspect<Observation>(wc, { mode: 'observe', prefix: randomUUID().slice(0, 8) });
    ctx.check();
    return { result: { ...summary(), ...page } };
  }
  if (kind === 'screenshot') {
    const { shot, image } = await capture(wc);
    ctx.check();
    ctx.setShot(shot);
    return {
      result: { ...summary(), width: shot.width, height: shot.height, coordinates: 'image pixels from top left' },
      image,
    };
  }
  const previous = ctx.shot;
  ctx.setShot();
  if (kind === 'scroll') {
    const result = await inspect<{ scrollY: number }>(wc, { mode: 'scroll', delta: action.deltaY });
    ctx.check();
    return { result };
  }
  if (kind === 'navigate' || kind === 'back' || kind === 'forward' || kind === 'reload') {
    const history = wc.navigationHistory;
    const url =
      kind === 'navigate'
        ? address(action.url)
        : kind === 'reload'
          ? wc.getURL()
          : history.getEntryAtIndex(history.getActiveIndex() + (kind === 'back' ? -1 : 1))?.url;
    requireThat(url && (!ctx.local || kind === 'reload'), '本页无法在此方向导航，请由用户打开网页');
    if (!ctx.local) address(url);
    await ctx.confirm(kind === 'reload' ? '刷新当前页' : '前往 ' + url);
    ctx.check();
    ctx.allowOrigin(url);
    if (kind === 'navigate') await wc.loadURL(url);
    else if (kind === 'reload') wc.reload();
    else if (kind === 'back') history.goBack();
    else history.goForward();
    return { result: { action: kind, requested: true } };
  }
  let point: Point | undefined;
  if (kind === 'click' && 'x' in action) {
    requireThat(
      previous && action.x < previous.width && action.y < previous.height,
      '请先获取当前页面截图，并使用图内坐标',
    );
    point = {
      x: Math.floor((action.x * previous.viewWidth) / previous.width),
      y: Math.floor((action.y * previous.viewHeight) / previous.height),
    };
  }
  const ref = 'ref' in action ? action.ref : undefined;
  const hit = async (mode: 'hit' | 'focus' = 'hit') => {
    const h = await inspect<Hit | null>(wc, { mode, point, ref });
    ctx.check();
    requireThat(h && !h.blocked, '目标已变化、被遮挡或需用户接管，请重新观察');
    return h;
  };
  const target = await hit();
  if (kind === 'type') requireThat(target.editable, '请先定位可编辑输入框');
  const detail =
    kind === 'click'
      ? '点击 ' + target.name + ' (' + target.x + ', ' + target.y + ') ' + target.href
      : kind === 'type'
        ? '向「' + target.name + '」输入\n' + action.text
        : '在「' + target.name + '」按 ' + ('key' in action ? action.key : '');
  await ctx.confirm(detail);
  ctx.check();
  if (point) requireThat((await capture(wc)).shot.hash === previous?.hash, '画面已变化，请重新截图');
  requireThat(JSON.stringify(await hit()) === JSON.stringify(target), '目标已变化，请重新观察');
  ctx.check();
  wc.focus();
  if (kind === 'click') {
    const { x, y } = target;
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x, y });
    wc.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x, y });
  } else if (kind === 'type') {
    requireThat(JSON.stringify(await hit('focus')) === JSON.stringify(target), '目标已变化，请重新观察');
    ctx.check();
    await wc.insertText(action.text);
  } else if (kind === 'press') {
    const keyCode = action.key.replace(/^Arrow/, '');
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (action.key === 'Enter' || action.key === 'Space')
      wc.sendInputEvent({ type: 'char', keyCode: action.key === 'Enter' ? '\r' : ' ' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
  return { result: { action: kind, dispatched: true, verify: 'Observe the page before assuming success.' } };
}
