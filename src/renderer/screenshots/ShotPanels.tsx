import {useLayoutEffect,useRef,useState} from 'react';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {Icon} from '../shared/icons';
import './ShotPanels.css';

type Actions={act:(action:ShotAction)=>void;busy:boolean;message:string};
type PanelState=Extract<ShotState,{phase:'tracking'|'preview'|'error'}>;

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
 return <section className="shot-panel shot-error">
  <h2>
   <span className="shot-symbol"><Icon name={shot.permission?'camera':'triangle-alert'} size="nav"/></span>
   {shot.permission?'需要屏幕录制权限':'截图未完成'}
  </h2>
  <div role="alert"><p>{shot.message}</p>{message&&<p>{message}</p>}</div>
  <footer>
   <button type="button" title="取消 (Esc)" onClick={()=>act({type:'cancel'})}>取消</button>
   {shot.permission&&<button type="button" className="primary" disabled={busy} onClick={()=>act({type:'permission'})}>
    <Icon name="settings" size="md"/>打开系统设置
   </button>}
  </footer>
 </section>;
}
