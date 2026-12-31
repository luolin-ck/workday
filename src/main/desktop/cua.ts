import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ActionResult,CuaDriverLike,CuaDriverSessionLike,WindowStateOutput} from '@trycua/cua-driver' with {'resolution-mode':'import'};
import {AppError,requireThat} from '../validation';
import type {DesktopDriver,DesktopElement,DesktopTarget,WindowRect} from './contracts';

const stale='目标窗口已变化，请重新选择。';
const unknown=()=>new AppError('DESKTOP_UNKNOWN','操作结果未知，请核实原窗口，不要重复操作。');
const excluded=/secure|password|密码|验证码|passcode|one.time.code/i;

// AX frames and the window origin share the same display-independent units.
// A clipped or out-of-window element may be read but is never a visual target.
function relative(frame:{x:number;y:number;w:number;h:number}|undefined,bounds?:WindowRect):WindowRect|undefined {
  if (!frame || !bounds || !(bounds.width>0 && bounds.height>0))return;
  const {x,y,w,h}=frame;
  if(!(w>0 && h>0 && x>=bounds.x && y>=bounds.y &&
    x+w<=bounds.x+bounds.width && y+h<=bounds.y+bounds.height))return;
  return {x:(x-bounds.x)/bounds.width,y:(y-bounds.y)/bounds.height,width:w/bounds.width,height:h/bounds.height};
}

// The macOS AX walk may append an app-wide menu bar as a second root.
// Only keep descendants of the selected window. Never expose editable values.
function visibleRows(state:WindowStateOutput):DesktopElement[] {
  const elements=state.elements??[];
  const windows=elements.filter(e=>e.role==='AXWindow' && e.depth===0);
  requireThat(windows.length===1 && !state.degraded && !state.truncated && !state.observationsTruncated,
    '未能完整读取该窗口，请改用单张窗口截图。','PERMISSION');
  const parents=new Set([windows[0].elementIndex]);
  const rows:DesktopElement[]=[];
  for(const e of elements) {
    requireThat(!/^AX(?:Sheet|Dialog|Alert)$/.test(e.role),'窗口出现对话框，请先处理。','PERMISSION');
    if(e.parentIndex===undefined || !parents.has(e.parentIndex) || e.isPassword ||
      /^AX(?:Menu|Window|TextField|TextArea|ComboBox|SearchField)/.test(e.role) ||
      excluded.test([e.role,e.automationId,e.label].join(' '))) continue;
    parents.add(e.elementIndex);
    const label=e.label??'';
    if(!label && !e.value)continue;
    const canPress=!!label.trim() && e.enabled!==false && e.actions?.includes('AXPress') &&
      (e.role==='AXButton'||e.role==='AXDisclosureTriangle');
    rows.push({token:canPress?e.elementToken??'':'',enabled:!!canPress,role:e.role,label,value:e.value,bounds:relative(e.frame,state.windowBounds)});
  }
  for(const e of state.observations??[]) {
    if(e.parentIndex===undefined || !parents.has(e.parentIndex) || e.role!=='AXStaticText' ||
      excluded.test([e.role,e.automationId,e.label].join(' '))) continue;
    rows.push({token:'',enabled:false,role:e.role,label:e.label??'',value:e.value,bounds:relative(e.frame,state.windowBounds)});
  }
  return rows;
}

async function shutdown(driver:CuaDriverLike,session?:CuaDriverSessionLike) {
  try{session?.close();}
  finally{
    try{await driver.shutdown();}
    finally{if('uniffiDestroy' in driver && typeof driver.uniffiDestroy==='function')driver.uniffiDestroy();}
  }
}

export async function openCua(target:DesktopTarget,signal:AbortSignal):Promise<DesktopDriver>{
  const {pid,windowId,title}=target;
  requireThat(Number.isSafeInteger(pid)&&pid>0&&Number.isSafeInteger(windowId)&&windowId>0,stale,'PERMISSION');
  signal.throwIfAborted();
  // Do not initialize native modules or prompt for permissions on application launch.
  const sdk=await import('@trycua/cua-driver');
  requireThat(sdk.currentMacOsPermissionStatus().accessibility,'请在系统设置的「辅助功能」中允许 WorkDay。','PERMISSION');
  const mode=sdk.SessionPermissionMode.Bounded;
  const dir=await mkdtemp(path.join(tmpdir(),'workday-cua-'));
  const manifest=path.join(dir,'session.json');
  let worker:CuaDriverLike|undefined,session:CuaDriverSessionLike|undefined;
  try{
    try{
      await writeFile(manifest,JSON.stringify({
        version:1,mode:'bounded',expires_after:'300s',idle_timeout:'120s',
        resources:{desktop:{windows:[{pid,window_id:windowId}],display:false}},
        allow:{tools:['get_window_state','click','scroll']}
      }),{mode:0o600,flag:'wx'});
      signal.throwIfAborted();
      worker=sdk.CuaDriver.createPrivateWorker({
        binaryPath:path.resolve(__dirname,'../../../native/cua-driver'),
        hostBundleId:'local.workday.desktop',environment:[],inheritStderr:false,
        startupTimeoutMs:5000n,shutdownTimeoutMs:2000n,
        configuredDriver:{authorization:{
          allowedModes:[mode],compatibilityMode:mode,compatibilityCapabilityManifestPath:manifest,
          unrestrictedAcknowledged:false,maxSessionTtlSeconds:300n,maxIdleTtlSeconds:120n
        }}
      });
      requireThat(worker.executionMode()===sdk.DriverExecutionMode.PrivateWorker,'未能启动独立执行进程。');
      session=sdk.createTrustedSession(worker,{
        publicSession:randomUUID(),mode,capabilityManifestPath:manifest,ttlSeconds:300n,idleTtlSeconds:120n
      });
    }finally{
      // Both permission scopes have consumed the manifest synchronously.
      await rm(dir,{recursive:true,force:true});
    }
    signal.throwIfAborted();
  }catch{
    if(worker)await shutdown(worker,session).catch(()=>{});
    throw new AppError('PERMISSION','未能建立受限窗口会话，请检查应用版本和系统权限。');
  }
  const driver=worker,bound=session;
  const window={pid,windowId:BigInt(windowId)};
  const exact=new sdk.ActionTarget.Window(window);
  const deliveryMode=sdk.InputDeliveryMode.Background;
  let tokens=new Set<string>();
  let closing:Promise<void>|undefined;
  function check(cancel:AbortSignal){
    signal.throwIfAborted();
    cancel.throwIfAborted();
    requireThat(!closing,'本轮窗口操作已停止。','PERMISSION');
  }
  async function read(cancel:AbortSignal,frame:boolean) {
    check(cancel);
    const state=await bound.getWindowState({
      ...window,includeAccessibilityTree:!frame,includeScreenshot:frame,
      ...(frame?{maxImageDimension:768}:{treeFormat:'elements',maxElements:500,maxDepth:30,timeoutMs:1500})
    },{signal:cancel}).catch(()=>{throw new AppError('PERMISSION','窗口不可用或授权已过期。');});
    check(cancel);
    requireThat(state.pid===pid && state.windowId===window.windowId && !state.screenshotFilePath &&
      (!title || !state.windowTitle || title===state.windowTitle),stale,'PERMISSION');
    return state;
  }
  // A successful dispatch still requires a new observation in the host.
  function dispatched(result:ActionResult|undefined) {
    if(!result || result.error || result.effect===sdk.ActionEffect.Refused ||
      result.delivery?.mode!==sdk.ActionDeliveryMode.Background || result.route===sdk.ActionRoute.GlobalInput)throw unknown();
  }
  function close(){
    tokens.clear();
    signal.removeEventListener('abort',abort);
    return closing??=shutdown(driver,bound);
  }
  function abort(){void close().catch(()=>{});}
  signal.addEventListener('abort',abort,{once:true});
  return {
    async observe(cancel){
      tokens.clear();
      const rows=visibleRows(await read(cancel,false));
      tokens=new Set(rows.map(e=>e.token).filter(Boolean));
      return rows;
    },
    async click(token,cancel){
      check(cancel);
      requireThat(!!token&&tokens.has(token),'控件已失效，请重新观察。','PERMISSION');
      tokens.clear();
      const position=new sdk.ClickPosition.Element({elementToken:token});
      const result=await bound.click({target:exact,position,deliveryMode},{signal:cancel}).catch(()=>{throw unknown();});
      check(cancel);
      dispatched(result);
    },
    async scroll(direction,cancel){
      check(cancel);
      requireThat(direction==='up'||direction==='down','滚动方向无效。');
      requireThat(sdk.currentMacOsPermissionStatus().screenRecording,'滚动需要单窗取图权限。','PERMISSION');
      tokens.clear();
      // Scroll uses screenshot pixels. Capture only after host approval, without output paths.
      const frame=await read(cancel,true);
      requireThat(frame.images.length===1 && frame.screenshotFrameValid!==false &&
        frame.screenshotWidth && frame.screenshotHeight,'无法确定可滚动区域。','PERMISSION');
      const x=Math.floor(frame.screenshotWidth/2),y=Math.floor(frame.screenshotHeight/2);
      check(cancel);
      const result=await bound.scroll({
        target:exact,x,y,deliveryMode,by:sdk.ScrollBy.Line,amount:4n,
        direction:direction==='down'?sdk.ScrollDirection.Down:sdk.ScrollDirection.Up
      },{signal:cancel}).catch(()=>{throw unknown();});
      check(cancel);
      dispatched(result.isError?undefined:result.action);
    },
    close
  };
}
