import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {DesktopOwner,WindowCrop,WindowMode,WindowPrompt} from '../../shared/desktop';
import {AppError, requireThat} from '../validation';
import type {DesktopAction, DesktopContext, DesktopDriver, DesktopElement, DesktopHost, DesktopTarget, WindowRect} from './contracts';

export interface SelectedWindow {
  target: DesktopTarget;
  validate(signal: AbortSignal): Promise<boolean>;
  capture(signal: AbortSignal): Promise<string>;
  /** Monitor only local physical takeover. No event text or key codes leave the picker. */
  watch?(stop:(()=>void)|undefined,signal:AbortSignal):Promise<void>;
  mark?(rect:WindowRect,signal:AbortSignal):Promise<boolean>;
  readText?(image:string,signal:AbortSignal):Promise<(WindowCrop&{text:string})[]>;
  searchField?(signal:AbortSignal):Promise<string|undefined>;
  insertSearch?(id:string,text:string,signal:AbortSignal):Promise<'verified'|'refused'|'unknown'>;
  close(): void;
}
export type WindowFrame = {width:number;height:number;crop:WindowCrop};
type Approval = {allow:boolean;image?:string;mode?:WindowMode;frame?:WindowFrame};
type VisualTarget = {id:string;time:number;image:string;frame:WindowFrame;kind:'screenshot'|'readText'};
export interface DesktopPlatform {
  enabled(): boolean;
  pick(signal: AbortSignal): Promise<SelectedWindow>;
  open(target: DesktopTarget, signal: AbortSignal): Promise<DesktopDriver>;
  ask(prompt: WindowPrompt, signal: AbortSignal): Promise<Approval>;
  matches?(current:string,approved:string,frame:WindowFrame):boolean;
  interrupt?():void;
  status(text: string | null): void;
}
type Control = {role: string; label: string; value?: string; ref?: string; markRef?:string};
type Snapshot = {controls: Control[]; tokens: Map<string,string>; marks:Map<string,WindowRect>; search?:{ref:string;id:string}; fingerprint: string; time: number};
type Session = {
  context: DesktopContext;
  cancel: AbortController;
  timer: NodeJS.Timeout;
  dispose: () => void;
  selected?: SelectedWindow;
  driver?: DesktopDriver;
  last?: Snapshot;
  visual?: VisualTarget;
  mode:WindowMode;
  busy: boolean;
  approved: boolean;
};
const deny = (message: string) => new AppError('PERMISSION', message);
const unknown = () => new AppError('DESKTOP_UNKNOWN', '操作结果未能核实，请查看原窗口，不要重复操作。');
const navigation = /^(?:下一页|上一页|下页|上页|展开|收起|折叠|next page|previous page|expand|collapse)$/i;
const sensitive = /验证码|口令|密码|密钥|安全码|登录验证|扫码登录|确认支付|收银台|支付授权|授权登录|系统权限|\b(?:password|passcode|sign in|authenticate|verification code|one.time code|private key|api key|confirm payment)\b/i;
function checkText(text:string){
  const normalized=text.normalize('NFKC').replace(/[\p{Cf}]/gu,'').replace(/\s+/g,' ');
  if(sensitive.test(normalized)||sensitive.test(normalized.replace(/ /g,'')))throw deny('遇到敏感内容，请手动处理。');
}
const unsafeApps = /(?:^|\.)(?:terminal|iterm2|ghostty|wezterm|alacritty|systempreferences|systemsettings|passwords|keychainaccess|securityagent|authorizationhost|loginwindow|1password\w*|bitwarden|keepass\w*|workday|electron)(?:\.|$)/i;

function snapshot(elements: DesktopElement[], mode:WindowMode): Snapshot {
  for(const el of elements)if(!el.secure)checkText(el.label+' '+(el.value??''));
  const visible = elements.filter(el=>!el.secure && !/secure|password|密码|验证码|passcode|one.time.code/i.test(el.role+' '+el.label));
  const tokens = new Map<string,string>();
  const marks = new Map<string,WindowRect>();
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
    if(el.bounds && validRect(el.bounds)){
      row.markRef=randomUUID();
      marks.set(row.markRef,el.bounds);
    }
    if (mode!=='guide' && el.token && el.enabled!==false && /^(?:AX)?(?:Button|DisclosureTriangle)$/i.test(el.role)
      && el.label.trim()===label && navigation.test(label) && visible.filter(other=>other.label.trim()===label && other.role===el.role).length===1) {
      row.ref=randomUUID();
      tokens.set(row.ref,el.token);
    }
    controls.push(row);
  }
  // Driver tokens rotate on every read. Include actionability but never compare those transient IDs.
  const fingerprint = JSON.stringify(controls.map(({ref,markRef,...row})=>({...row,clickable:!!ref,bounds:marks.get(markRef??'')})));
  return {controls,tokens,marks,fingerprint,time:Date.now()};
}

function validRect(r:WindowRect) {
  return r.x>=0 && r.y>=0 && r.width>0 && r.height>0 && r.x+r.width<=1 && r.y+r.height<=1;
}

const freshEnough=(time:number)=>Date.now()-time<60_000;
const blockedSearch=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]|密码|口令|验证码|密钥|password|passcode/iu;

function locate(snap:Snapshot,label:string,x:number,y:number) {
  const hits=snap.controls.filter(c=>{
    const b=snap.marks.get(c.markRef??'');
    return b && c.ref && x>=b.x && y>=b.y && x<b.x+b.width && y<b.y+b.height;
  });
  requireThat(hits.length===1&&hits[0].label===label,'无法核对画面位置和控件。','PERMISSION');
  return snap.tokens.get(hits[0].ref!);
}

export class ApplicationControl implements DesktopHost {
  private session?:Session;
  private owner?:DesktopOwner|null;
  private manual?:AbortController;
  private ended=new Set<string>();
  constructor(private readonly platform: DesktopPlatform) {}

  /** A late model response from a background tab must not reopen the picker. */
  setOwner(owner:DesktopOwner|null){
    this.owner=owner;
    this.manual?.abort();
    if(this.session&&!this.visible(this.session.context)){
      this.end(this.session);
      this.platform.interrupt?.();
    }
  }
  private visible(context:DesktopContext){
    return this.owner===undefined||this.owner?.conversationId===context.conversationId&&this.owner.projectId===context.projectId;
  }
  active(requestId: string) {
    const s=this.session;
    return !!s && s.context.requestId===requestId && !s.cancel.signal.aborted && this.platform.enabled();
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
    const s:Session={context,cancel,timer,mode:context.guideOnly?'guide':'step',approved:false,busy:false,dispose:()=>context.signal.removeEventListener('abort',stop)};
    this.session=s;
    return s;
  }
  private async watch(s:Session,enabled:boolean){
    if(!s.selected?.watch)return;
    this.check(s);
    const stop=()=>{
      if(this.session!==s)return;
      this.end(s);
      this.platform.interrupt?.();
    };
    await s.selected.watch(enabled?stop:undefined,s.cancel.signal);
    this.check(s);
  }
  private async authorize(s:Session, prompt:WindowPrompt) {
    this.check(s);
    const target=s.selected?.target;
    if(s.approved)await this.watch(s,false);
    const result=await this.platform.ask({
      ...prompt, guideOnly:s.context.guideOnly, recipient:s.context.recipient,
      window:target ? [target.app,target.title].filter(Boolean).join(' · ') : undefined
    }, s.cancel.signal);
    this.check(s);
    if (!result.allow) throw deny('用户已取消本轮窗口操作。');
    if(target)await this.watch(s,true);
    return result;
  }
  private async checkFrame(s:Session,target:VisualTarget) {
    const signal=s.cancel.signal;
    await this.validate(s);
    const current=await s.selected!.capture(signal);
    await this.validate(s);
    requireThat(freshEnough(target.time)&&this.platform.matches?.(current,target.image,target.frame),
      '画面已变化，请重新定位。','PERMISSION');
  }
  private async show(s:Session,bounds:WindowRect){
    await this.validate(s);
    requireThat(validRect(bounds)&&await s.selected?.mark?.(bounds,s.cancel.signal),'无法在当前窗口标出位置。','PERMISSION');
    this.check(s);
    return {result:{status:'marked'}};
  }
  async execute(context:DesktopContext, action:DesktopAction):ReturnType<DesktopHost['execute']> {
    requireThat(this.platform.enabled() && !this.manual && !context.signal.aborted && this.visible(context),'应用操作不可用。','PERMISSION');
    const s=this.session ?? this.start(context);
    requireThat(s.context.requestId===context.requestId && s.context.conversationId===context.conversationId &&
      s.context.projectId===context.projectId && s.context.recipient===context.recipient && !s.busy,
      '此窗口已绑定到其他请求或正在使用。','PERMISSION');
    s.busy=true;
    const signal=s.cancel.signal;
    try {
      if (!s.selected) {
        requireThat(action.action==='observe'||action.action==='screenshot'||action.action==='readText','请先观察目标窗口。');
        await this.authorize(s,{kind:'select'});
        this.platform.status('正在选择窗口');
        const selected=await this.platform.pick(signal);
        if(signal.aborted){selected.close();throw deny('窗口选择已结束。');}
        s.selected=selected;
        this.check(s);
        if (unsafeApps.test(selected.target.bundleId)) throw deny('该应用不支持 AI 操作。');
      }
      const target=s.selected.target;
      checkText(target.title);
      this.platform.status('正在核对 · '+target.app);
      await this.validate(s);
      const visual=s.visual;
      // Every frame and lookup handle can be consumed by just the following action.
      s.visual=undefined;
      const previous=s.last;
      s.last=undefined;
      if (action.action==='screenshot'||action.action==='readText') {
        const image=await s.selected.capture(signal);
        await this.validate(s);
        if(action.action==='screenshot'&&visual?.kind==='screenshot'&&freshEnough(visual.time)&&
          this.platform.matches?.(image,visual.image,visual.frame)){
          // A second look at the same crop must not widen the approved region,
          // send duplicate pixels or revive the previous frame identifier.
          return {result:{status:'unchanged'}};
        }
        const answer=await this.authorize(s,{kind:action.action,image});
        await this.validate(s);
        s.approved=true;
        const shared=answer.image??image;
        // Scan the approved crop only. OCR never sees hidden portions of the
        // original and its text cannot authorize typing or a coordinate click.
        const lines=await s.selected.readText?.(shared,signal);
        if(lines){
          await this.validate(s);
          checkText(lines.map(row=>row.text).join(' '));
        }
        if(answer.frame&&this.platform.matches){
          const frame=answer.frame;
          const id=randomUUID();
          s.visual={image:shared,id,frame,time:Date.now(),kind:action.action};
          if(action.action==='readText'){
            requireThat(lines?.length && lines.every(line=>line.x+line.width<=frame.crop.width&&line.y+line.height<=frame.crop.height),
              '未能在选区中识别文字。','PERMISSION');
            let remaining=12000;
            const shown=lines.slice(0,100).filter(row=>(remaining-=row.text.length)>=0);
            return {result:{status:'recognized',frame:id,lines:shown,truncated:shown.length<lines.length}};
          }
          return {result:{status:'shared',frame:id,width:frame.crop.width,height:frame.crop.height},image:shared};
        }
        requireThat(action.action==='screenshot','无法核对识别区域。','PERMISSION');
        return {result:{status:'shared'},image:shared};
      }
      if(s.mode==='guide')requireThat(action.action==='observe'||action.action==='guide','本轮只允许指引。','PERMISSION');
      if(action.action==='guide'&&'frame' in action){
        requireThat(visual && visual.id===action.frame,'画面编号已失效。','PERMISSION');
        const {width,height,crop}=visual.frame;
        requireThat(action.x>=0 && action.y>=0 && action.width>0 && action.height>0 &&
          action.x+action.width<=crop.width && action.y+action.height<=crop.height,'位置超出分享范围。','PERMISSION');
        await this.checkFrame(s,visual);
        return await this.show(s,{x:(crop.x+action.x)/width,y:(crop.y+action.y)/height,
          width:action.width/width,height:action.height/height});
      }
      if (!s.driver) {
        requireThat(action.action==='observe','请先获取控件。','PERMISSION');
        const approved=await this.authorize(s,{kind:'read'});
        if(!s.context.guideOnly)s.mode=approved.mode??'step';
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
        return snapshot(rows,s.mode);
      };
      if (action.action==='observe') {
        const current=s.last=await read();
        if(s.mode!=='guide' && target.bundleId==='com.apple.Preview' && s.selected.searchField){
          const id=await s.selected.searchField(signal);
          await this.validate(s);
          if(id)current.search={id,ref:randomUUID()};
        }
        return {result:{controls:current.controls,mode:s.mode,searchRef:current.search?.ref}};
      }
      if(action.action==='locate'){
        requireThat(visual?.kind==='screenshot' && visual.id===action.frame && navigation.test(action.label),'目标控件无效。','PERMISSION');
        const {width,height,crop}=visual.frame;
        requireThat(action.x>=0&&action.x<crop.width&&action.y>=0&&action.y<crop.height,'位置超出分享范围。','PERMISSION');
        // Visual evidence never authorizes a coordinate click. Resolve the
        // reviewed pixel to exactly one freshly read, permitted AX control.
        if(s.mode!=='navigate')await this.authorize(s,{kind:'click',action:action.label});
        await this.checkFrame(s,visual);
        const fresh=await read();
        const token=locate(fresh,action.label,(action.x+crop.x)/width,(action.y+crop.y)/height);
        requireThat(token&&freshEnough(visual.time),'控件已变化，未执行操作。','PERMISSION');
        return await this.navigate(s,fresh,read,{action:'click',token});
      }
      requireThat(previous&&freshEnough(previous.time),'请重新观察窗口。','PERMISSION');
      if(action.action==='guide'){
        const index=previous.controls.findIndex(c=>c.markRef===action.ref);
        const fresh=await read();
        const bounds=fresh.marks.get(fresh.controls[index]?.markRef??'');
        requireThat(index>=0&&fresh.fingerprint===previous.fingerprint&&bounds&&freshEnough(previous.time),
          '目标位置已变化。','PERMISSION');
        return await this.show(s,bounds);
      }
      if(action.action==='search'){
        const field=previous.search;
        requireThat(target.bundleId==='com.apple.Preview'&&field&&field.ref===action.ref&&s.selected.insertSearch&&
          action.text.trim()&&action.text.length<=120&&!blockedSearch.test(action.text),'仅可填写当前空白搜索框。','PERMISSION');
        await this.authorize(s,{kind:'search',action:action.text});
        const fresh=await read();
        requireThat(fresh.fingerprint===previous.fingerprint&&freshEnough(previous.time),'搜索框已变化。','PERMISSION');
        this.check(s);
        // The native helper rechecks the original AX object and reads back
        // its exact value. A failure after handing it the write is ambiguous.
        const result=await s.selected.insertSearch(field.id,action.text,signal).catch(()=>{throw unknown();});
        if(result==='refused')throw deny('未能核对原搜索框，已停止。');
        if(result!=='verified'||signal.aborted)throw unknown();
        return {result:{status:'verified'}};
      }
      const index=action.action==='click'?previous.controls.findIndex(c=>c.ref===action.ref):-1;
      if (action.action==='click') {
        requireThat(index>=0 && previous.tokens.has(action.ref),'控件已失效，请重新观察。','PERMISSION');
        if(s.mode!=='navigate')await this.authorize(s,{kind:'click',action:previous.controls[index].label});
      } else if (action.action==='scroll') {
        if(s.mode!=='navigate')await this.authorize(s,{kind:'scroll',action:action.direction==='up'?'向上滚动':'向下滚动'});
      } else throw deny('未知窗口操作。');
      const fresh=await read();
      requireThat(freshEnough(previous.time) && fresh.fingerprint===previous.fingerprint,'窗口内容已变化，未执行操作。','PERMISSION');
      if(action.action==='scroll')return await this.navigate(s,fresh,read,action);
      const token=fresh.tokens.get(fresh.controls[index]?.ref??'');
      requireThat(token,'控件已变化，未执行操作。','PERMISSION');
      return await this.navigate(s,fresh,read,{action:'click',token});
    } catch(error) {
      this.end(s);
      if(error instanceof AppError)throw error;
      throw deny('无法核对应用窗口，已停止。请检查 macOS 权限和当前窗口。');
    } finally {
      s.busy=false;
      if(this.session===s)this.platform.status('AI 正在使用 · '+s.selected!.target.app);
    }
  }
  private async navigate(s:Session,fresh:Snapshot,read:()=>Promise<Snapshot>,
    command:{action:'click';token:string}|{action:'scroll';direction:'up'|'down'}){
    this.check(s);
    const signal=s.cancel.signal;
    try {
      if(command.action==='click')await s.driver!.click(command.token,signal);
      else await s.driver!.scroll(command.direction,signal);
      // Keep post-action polls on the Mac. No new screenshot or model call
      // while a slow window is settling. UI change is not a delivery receipt.
      for(const wait of [50,150,300,600]){
        await delay(wait,undefined,{signal});
        const after=await read();
        if(after.controls.length && after.fingerprint!==fresh.fingerprint)return {result:{status:'changed'}};
      }
    }catch{throw unknown();}
    throw unknown();
  }
  private end(s:Session) {
    if (this.session!==s) return;
    s.last=undefined;
    s.visual=undefined;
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
