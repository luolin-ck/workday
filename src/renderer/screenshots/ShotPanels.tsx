import {useLayoutEffect,useRef,useState} from 'react';
import {Button,FocusTrap,Modal} from '@mantine/core';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {Icon} from '../shared/icons';
import {ModalFooter} from '../shared/ui';
import {PermissionGuide,PermissionHelp} from './PermissionGuide';
import './ShotPanels.css';

type Actions={act:(action:ShotAction)=>void;busy:boolean;message:string};
type PanelState=Extract<ShotState,{phase:'tracking'|'preview'|'error'|'permission-guide'}>;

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
  {message&&<p className="shot-message" role="status">{message}</p>}
  <footer>
   <div className="shot-zoom" role="group" aria-label="预览缩放">
    <button type="button" aria-pressed={mode==='all'} onClick={()=>setMode('all')}>全图</button>
    <button type="button" aria-pressed={mode==='width'} onClick={()=>setMode('width')}>适宽</button>
    <span className="shot-rule" aria-hidden="true"/>
    <button type="button" className="shot-icon" title="缩小" aria-label="缩小" disabled={scale<=.01} onClick={()=>zoom(.8)}>
     <Icon name="minus"/>
    </button>
    <button type="button" title="原始尺寸" className="shot-percent" onClick={()=>setMode(1)}>{Math.round(scale*100)}%</button>
    <button type="button" className="shot-icon" title="放大" aria-label="放大" disabled={scale>=4} onClick={()=>zoom(1.25)}><Icon name="plus"/></button>
   </div>
   <span className="shot-rule" aria-hidden="true"/>
   <button type="button" title="保存 PNG (⌘S)" disabled={busy} onClick={()=>act({type:'save'})}>
    <Icon name="download" size="md"/>保存 PNG
   </button>
   <button type="button" title="复制 (⌘C)" className="primary" disabled={busy} onClick={()=>act({type:'copy'})}>
    <Icon name="copy" size="md"/>复制
   </button>
  </footer>
 </section>;
}

export function ShotPanels({shot,act,busy,message}:Actions & {shot:PanelState}){
 if(shot.phase==='permission-guide')return <PermissionGuide shot={shot} act={act} busy={busy} message={message}/>;
 if(shot.phase==='preview')return <Preview shot={shot} act={act} busy={busy} message={message}/>;
 if(shot.phase==='tracking'){
  const hint=message||shot.hint||'在选区内缓慢向下滚动';
  return <section className="shot-panel shot-tracking" aria-label="滚动截图">
   <span className="shot-symbol"><Icon name="capture-scroll"/></span>
   <div role="status">
    <strong>滚动截图 · {shot.height} px</strong>
    <small title={hint}>{hint}</small>
   </div>
   <span className="shot-rule" aria-hidden="true"/>
   <button type="button" title="取消 (Esc)" onClick={()=>act({type:'cancel'})}>取消</button>
   <button type="button" className="primary" onClick={()=>act({type:'finish'})} disabled={busy||shot.count<2}>
    <Icon name="check" size="md"/>完成
   </button>
  </section>;
 }
 const close=()=>act({type:'cancel'});
 // The transparent capture window provides room for the shadow. ShotWindow handles Esc.
 return <Modal opened centered withOverlay={false} closeOnEscape={false} onClose={close}
  title={shot.permission?'允许 WorkDay 截图':'截图未完成'} size="var(--size-modal)"
  transitionProps={{duration:0}} closeButtonProps={{'aria-label':'关闭'}}
  classNames={{content:'modal shot-error',header:'modal-header',body:'modal-container'}}>
  <FocusTrap.InitialFocus/>
  <div className="modal-body">
   <p>{shot.message}</p>
   {message&&<p role="alert" className="error">{message}</p>}
  </div>
  <ModalFooter onClose={close} closeLabel={shot.permission||shot.readFailed?'取消':'知道了'}
   note={shot.permission&&shot.canReset&&<PermissionHelp busy={busy} onClick={()=>act({type:'reset-permission'})}/>}>
   {(shot.permission||shot.readFailed)&&<Button type="button" className="primary" disabled={busy}
    onClick={()=>act({type:shot.readFailed?'retry-capture':'permission'})}>
    {shot.readFailed?'重试截图':'去开启'}
   </Button>}
  </ModalFooter>
 </Modal>;
}
