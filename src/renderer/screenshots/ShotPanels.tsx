import {useLayoutEffect,useRef,useState} from 'react';
import {Button,FocusTrap,Modal} from '@mantine/core';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {Icon} from '../shared/icons';
import {ModalFooter} from '../shared/ui';
import {WorkDayMark} from '../shared/workday-mark';
import './ShotPanels.css';

type Actions={act:(action:ShotAction)=>void;busy:boolean;message:string};
type PanelState=Extract<ShotState,{phase:'tracking'|'preview'|'error'|'permission-guide'}>;

function PermissionGuide({canDrag,act,message}:{canDrag:boolean}&Pick<Actions,'act'|'message'>){
 const dragged=useRef(false);
 return <aside className="shot-permission-guide" aria-label="录屏权限引导">
  {canDrag&&<button type="button" className="shot-permission-app" draggable
   aria-label="在访达中显示 WorkDay" title="拖到录屏列表，或点按在访达中显示 WorkDay"
   onMouseDown={()=>{dragged.current=false;}}
   onDragStart={event=>{
    event.preventDefault();
    dragged.current=true;
    act({type:'drag-app'});
   }}
   onClick={event=>{if(!dragged.current||event.detail===0)act({type:'reveal-app'});}}>
   <Icon name="grip-vertical" size="md"/><WorkDayMark className="shot-app-mark"/>
  </button>}
  <div>
   <strong>开启录屏权限后，重启 WorkDay</strong>
   <p role="status">{message||(canDrag?'列表里没有？拖入图标或点「＋」添加。':'列表里没有？点列表下方的「＋」添加。')}</p>
  </div>
  <button type="button" className="shot-permission-close" aria-label="关闭录屏权限引导" title="关闭 (Esc)"
   onClick={()=>act({type:'cancel'})}><Icon name="x" size="md"/></button>
 </aside>;
}

function Preview({shot,act,busy,message}:Actions & {shot:Extract<PanelState,{phase:'preview'}>}){
 const viewport=useRef<HTMLDivElement>(null);
 const [bounds,setBounds]=useState({width:shot.width,height:shot.height});
 const [mode,setMode]=useState<'width'|'all'|number>('width');
 const scale=mode==='width'?Math.min(1,bounds.width/shot.width)
  :mode==='all'?Math.min(1,bounds.width/shot.width,bounds.height/shot.height):mode;
 useLayoutEffect(()=>{
  const observer=new ResizeObserver(([entry])=>{
   if(entry.contentRect.width>0&&entry.contentRect.height>0)setBounds(entry.contentRect);
  });
  observer.observe(viewport.current!);
  return ()=>observer.disconnect();
 },[]);
 const zoom=(factor:number)=>setMode(Math.min(4,Math.max(.01,scale*factor)));
 return <section className="shot-panel shot-preview">
  <header>
   <h2><Icon name="image"/>截图预览</h2>
   <span className="shot-dimensions">{shot.width} × {shot.height} px</span>
   <button type="button" className="shot-icon" title="取消 (Esc)" aria-label="取消" onClick={()=>act({type:'cancel'})}>
    <Icon name="x"/>
   </button>
  </header>
  <div className="shot-viewport" ref={viewport} tabIndex={0} role="region" aria-label="查看截图">
   <img alt="截图预览" draggable={false} src={shot.png} style={{width:Math.max(1,Math.floor(shot.width*scale))}}/>
  </div>
  {(message||shot.note)&&<p className="shot-message" role="status">{message||shot.note}</p>}
  <footer>
   <div className="shot-zoom" role="group" aria-label="预览缩放">
    <button type="button" aria-pressed={mode==='all'} onClick={()=>setMode('all')}>全图</button>
    <button type="button" aria-pressed={mode==='width'} onClick={()=>setMode('width')}>适宽</button>
    <span className="shot-rule" aria-hidden="true"/>
    <button type="button" className="shot-icon" title="缩小" aria-label="缩小" disabled={scale<=.01} onClick={()=>zoom(.8)}>
     <svg className="shot-minus" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
    </button>
    <button type="button" title="原始尺寸" className="shot-percent" onClick={()=>setMode(1)}>{Math.round(scale*100)}%</button>
    <button type="button" className="shot-icon" title="放大" aria-label="放大" disabled={scale>=4} onClick={()=>zoom(1.25)}><Icon name="plus"/></button>
   </div>
   <span className="shot-rule" aria-hidden="true"/>
   <button type="button" title="保存 PNG (⌘S)" disabled={busy} onClick={()=>act({type:'save'})}>
    <Icon name="arrow-down"/>保存 PNG
   </button>
   <button type="button" title="复制 (⌘C)" className="primary" disabled={busy} onClick={()=>act({type:'copy'})}>
    <Icon name="copy" size="md"/>复制
   </button>
  </footer>
 </section>;
}

export function ShotPanels({shot,act,busy,message}:Actions & {shot:PanelState}){
 if(shot.phase==='permission-guide')return <PermissionGuide canDrag={shot.canDrag} act={act} message={message}/>;
 if(shot.phase==='preview')return <Preview shot={shot} act={act} busy={busy} message={message}/>;
 if(shot.phase==='tracking'){
  const hint=message||shot.hint||'在选区内缓慢向下滚动';
  return <section className="shot-panel shot-tracking">
   <span className="shot-symbol"><Icon name="arrow-down"/></span>
   <div role="status">
    <strong>{shot.height} px · {shot.count} 帧</strong>
    <small title={hint}>{hint}</small>
   </div>
   <span className="shot-rule" aria-hidden="true"/>
   <button type="button" title="取消 (Esc)" onClick={()=>act({type:'cancel'})}>取消</button>
   <button type="button" className="primary" onClick={()=>act({type:'finish'})} disabled={busy}>
    <Icon name="check" size="md"/>完成
   </button>
  </section>;
 }
 const close=()=>act({type:'cancel'});
 // The transparent capture window provides room for the shadow. ShotWindow handles Esc.
 return <Modal opened centered withOverlay={false} closeOnEscape={false} onClose={close}
  title={shot.permission?'截图需要屏幕录制权限':'截图未完成'} size="var(--size-modal)"
  transitionProps={{duration:0}} closeButtonProps={{'aria-label':'关闭'}}
  classNames={{content:'modal shot-error',header:'modal-header',body:'modal-container'}}>
  <FocusTrap.InitialFocus/>
  <div className="modal-body">
   <p>{shot.message}</p>
   {shot.permission&&<p className="shot-settings-path muted">
    系统设置<Icon name="chevron-right" size="sm"/>隐私与安全<Icon name="chevron-right" size="sm"/>录屏与系统录音
   </p>}
   {message&&<p role="alert" className="error">{message}</p>}
  </div>
  <ModalFooter onClose={close} closeLabel={shot.permission?'取消':'知道了'}>
   {shot.permission&&<Button type="button" className="primary" disabled={busy} onClick={()=>act({type:'permission'})}>
    打开系统设置
   </Button>}
  </ModalFooter>
 </Modal>;
}
