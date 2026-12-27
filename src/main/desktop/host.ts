import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {WindowPrompt} from '../../shared/desktop';
import {AppError, requireThat} from '../validation';
import type {DesktopAction, DesktopContext, DesktopDriver, DesktopElement, DesktopHost, DesktopTarget} from './contracts';

export interface SelectedWindow {
  target: DesktopTarget;
  validate(signal: AbortSignal): Promise<boolean>;
  capture(signal: AbortSignal): Promise<string>;
  close(): void;
}
export interface DesktopPlatform {
  enabled(): boolean;
  pick(signal: AbortSignal): Promise<SelectedWindow>;
  open(target: DesktopTarget, signal: AbortSignal): Promise<DesktopDriver>;
  ask(prompt: WindowPrompt, signal: AbortSignal): Promise<{allow: boolean; image?: string}>;
  status(text: string | null): void;
}
type Control = {role: string; label: string; value?: string; ref?: string};
type Snapshot = {controls: Control[]; tokens: Map<string,string>; fingerprint: string; time: number};
type Session = {
  context: DesktopContext;
  cancel: AbortController;
  timer: NodeJS.Timeout;
  dispose: () => void;
  selected?: SelectedWindow;
  driver?: DesktopDriver;
  last?: Snapshot;
  busy: boolean;
  approved: boolean;
};
const deny = (message: string) => new AppError('PERMISSION', message);
const unknown = () => new AppError('DESKTOP_UNKNOWN', '操作结果未能核实，请查看原窗口，不要重复操作。');
const navigation = /^(?:下一页|上一页|下页|上页|展开|收起|折叠|next page|previous page|expand|collapse)$/i;
const unsafeApps = /(?:^|\.)(?:terminal|iterm2|ghostty|wezterm|alacritty|systempreferences|systemsettings|passwords|keychainaccess|securityagent|authorizationhost|loginwindow|1password\w*|bitwarden|keepass\w*|workday|electron)(?:\.|$)/i;

function snapshot(elements: DesktopElement[]): Snapshot {
  const visible = elements.filter(el=>!el.secure && !/secure|password|密码|验证码|passcode|one.time.code/i.test(el.role+' '+el.label));
  const tokens = new Map<string,string>();
  const controls:Control[] = [];
  let remaining = 12000;
  for (const el of visible.slice(0,180)) {
    if (remaining < 1) break;
    const label = el.label.trim().slice(0,Math.min(256,remaining));
    remaining -= label.length;
    const value = el.value?.trim().slice(0,Math.min(1200,remaining));
    if (!label && !value) continue;
    if (value) remaining -= value.length;
    const row:Control = {role:el.role.slice(0,64),label,...(value?{value}:{})};
    if (el.token && el.enabled!==false && /^(?:AX)?(?:Button|DisclosureTriangle)$/i.test(el.role)
      && el.label.trim()===label && navigation.test(label) && visible.filter(other=>other.label.trim()===label && other.role===el.role).length===1) {
      row.ref=randomUUID();
      tokens.set(row.ref,el.token);
    }
    controls.push(row);
  }
  // Driver tokens rotate on every read. Include actionability but never compare those transient IDs.
  const fingerprint = JSON.stringify(controls.map(({ref,...row})=>({...row,clickable:!!ref})));
  return {controls,tokens,fingerprint,time:Date.now()};
}

export class ApplicationControl implements DesktopHost {
  private session?:Session;
  private manual?:AbortController;
  private ended=new Set<string>();
  constructor(private readonly platform: DesktopPlatform) {}

  active(requestId: string) {
    const s=this.session;
    return !!s && s.approved && s.context.requestId===requestId && !s.cancel.signal.aborted && this.platform.enabled();
  }
  private check(s:Session) {
    if (this.session!==s || s.cancel.signal.aborted || !this.platform.enabled()) throw deny('窗口授权已结束。');
  }
  private async validate(s:Session) {
    this.check(s);
    if (!await s.selected!.validate(s.cancel.signal)) throw deny('目标窗口已更改，请重新选择。');
    this.check(s);
  }
  private start(context:DesktopContext):Session {
    requireThat(!this.ended.has(context.requestId),'本轮操作已结束。','PERMISSION');
    const cancel=new AbortController();
    // Expiry ends this turn permanently. Only its final release may forget the denial.
    const stop=()=>this.end(s);
    context.signal.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(stop,300_000);
    timer.unref();
    const s:Session={context,cancel,timer,approved:false,busy:false,dispose:()=>context.signal.removeEventListener('abort',stop)};
    this.session=s;
    return s;
  }
  private async authorize(s:Session, prompt:WindowPrompt) {
    this.check(s);
    const target=s.selected?.target;
    const result=await this.platform.ask({
      ...prompt, recipient:s.context.recipient,
      window:target ? [target.app,target.title].filter(Boolean).join(' · ') : undefined
    }, s.cancel.signal);
    this.check(s);
    if (!result.allow) throw deny('用户已取消本轮窗口操作。');
    return result;
  }
  async execute(context:DesktopContext, action:DesktopAction) {
    requireThat(this.platform.enabled() && !this.manual && !context.signal.aborted,'应用操作不可用。','PERMISSION');
    const s=this.session ?? this.start(context);
    requireThat(s.context.requestId===context.requestId && s.context.conversationId===context.conversationId &&
      s.context.projectId===context.projectId && s.context.recipient===context.recipient && !s.busy,
      '此窗口已绑定到其他请求或正在使用。','PERMISSION');
    s.busy=true;
    const signal=s.cancel.signal;
    try {
      if (!s.selected) {
        requireThat(action.action==='observe'||action.action==='screenshot','请先观察目标窗口。');
        await this.authorize(s,{kind:'select'});
        this.platform.status('正在选择窗口');
        const selected=await this.platform.pick(signal);
        if(signal.aborted){selected.close();throw deny('窗口选择已结束。');}
        s.selected=selected;
        this.check(s);
        if (unsafeApps.test(selected.target.bundleId)) throw deny('该应用不支持 AI 操作。');
      }
      const target=s.selected.target;
      this.platform.status('正在核对 · '+target.app);
      await this.validate(s);
      if (action.action==='screenshot') {
        s.last=undefined;
        const image=await s.selected.capture(signal);
        await this.validate(s);
        const answer=await this.authorize(s,{kind:'screenshot',image});
        await this.validate(s);
        s.approved=true;
        return {result:{status:'shared'},image:answer.image??image};
      }
      if (!s.driver) {
        requireThat(action.action==='observe','请先获取控件。');
        await this.authorize(s,{kind:'read'});
        await this.validate(s);
        const driver=await this.platform.open(target,signal);
        if(signal.aborted){await driver.close();throw deny('本轮已停止。');}
        s.driver=driver;
        s.approved=true;
      }
      const read=async()=>{
        await this.validate(s);
        const rows=await s.driver!.observe(signal);
        await this.validate(s);
        return snapshot(rows);
      };
      if (action.action==='observe') {
        s.last=await read();
        return {result:{controls:s.last.controls}};
      }
      const previous=s.last;
      s.last=undefined;
      requireThat(previous && Date.now()-previous.time<60_000,'请重新观察窗口。','PERMISSION');
      const index=action.action==='click'?previous.controls.findIndex(c=>c.ref===action.ref):-1;
      if (action.action==='click') {
        requireThat(index>=0 && previous.tokens.has(action.ref),'控件已失效，请重新观察。','PERMISSION');
        await this.authorize(s,{kind:'click',action:previous.controls[index].label});
      } else if (action.action==='scroll') {
        await this.authorize(s,{kind:'scroll',action:action.direction==='up'?'向上滚动':'向下滚动'});
      } else throw deny('未知窗口操作。');
      const fresh=await read();
      requireThat(Date.now()-previous.time<60_000 && fresh.fingerprint===previous.fingerprint,'窗口内容已变化，未执行操作。','PERMISSION');
      const token=fresh.tokens.get(fresh.controls[index]?.ref??'');
      if(action.action==='click')requireThat(token,'控件已变化，未执行操作。','PERMISSION');
      this.check(s);
      try {
        if(action.action==='click') await s.driver.click(token!,signal);
        else await s.driver.scroll(action.direction,signal);
        for (const wait of [100,300,600]) {
          await delay(wait,undefined,{signal});
          const after=await read();
          if (after.controls.length && after.fingerprint!==fresh.fingerprint) return {result:{status:'changed'}};
        }
      } catch { throw unknown(); }
      throw unknown();
    } catch(error) {
      this.end(s);
      if(error instanceof AppError)throw error;
      throw deny('无法核对应用窗口，已停止。请检查 macOS 权限和当前窗口。');
    } finally {
      s.busy=false;
      if(this.session===s)this.platform.status('AI 正在使用 · '+s.selected!.target.app);
    }
  }
  private end(s:Session) {
    if (this.session!==s) return;
    this.session=undefined;
    this.ended.add(s.context.requestId);
    clearTimeout(s.timer);
    s.dispose();
    s.cancel.abort();
    s.selected?.close();
    void s.driver?.close().catch(()=>{});
    this.platform.status(null);
  }
  release(id:string) {
    if(this.session?.context.requestId===id)this.end(this.session);
    this.ended.delete(id);
  }
  revoke() {
    if(this.session)this.end(this.session);
    this.manual?.abort();
  }
  // A user-selected attachment has no control grant and never opens a driver.
  async reference():Promise<string|undefined>{
    requireThat(!this.session && !this.manual,'已有窗口正在使用。');
    const cancel=this.manual=new AbortController();
    const timeout=setTimeout(()=>cancel.abort(),150_000);
    let selected:SelectedWindow|undefined;
    try {
      this.platform.status('正在选择窗口');
      selected=await this.platform.pick(cancel.signal);
      cancel.signal.throwIfAborted();
      const image=await selected.capture(cancel.signal);
      cancel.signal.throwIfAborted();
      const answer=await this.platform.ask({kind:'reference',window:selected.target.app,image},cancel.signal);
      if(!cancel.signal.aborted && answer.allow)return answer.image??image;
    } finally {
      clearTimeout(timeout);
      selected?.close();
      this.manual=undefined;
      this.platform.status(null);
    }
  }
}
