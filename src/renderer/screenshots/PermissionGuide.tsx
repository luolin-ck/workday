import {useRef,useState} from 'react';
import {Button} from '@mantine/core';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {Icon} from '../shared/icons';
import {WorkDayMark} from '../shared/workday-mark';
import './PermissionGuide.css';

type Guide=Extract<ShotState,{phase:'permission-guide'}>;
type Props={shot:Guide;act:(action:ShotAction)=>void;busy:boolean;message:string};

function Demo({canDrag,step,act}:Pick<Guide,'canDrag'|'step'>&Pick<Props,'act'>){
 const dragged=useRef(false);
 const motion=step==='enable'?'toggle':step==='add'&&canDrag?'drag':'buttons';
 return <div className="shot-permission-demo" data-motion={motion}>
  {canDrag?<button type="button" className="shot-permission-app" draggable
   aria-label="在访达中显示 WorkDay" title="拖到录屏列表，或点按在访达中显示 WorkDay"
   onMouseDown={()=>{dragged.current=false;}}
   onDragStart={event=>{
    event.preventDefault();
    dragged.current=true;
    act({type:'drag-app'});
   }}
   onClick={event=>{if(!dragged.current||event.detail===0)act({type:'reveal-app'});}}>
   <WorkDayMark className="shot-app-mark"/>
  </button>:<WorkDayMark className="shot-app-mark"/>}
  <span aria-hidden="true" className="shot-permission-symbol">
   {motion==='toggle'?<span className="shot-demo-toggle"/>
    :motion==='drag'?<span className="shot-demo-drop"><Icon name="arrow-up-right" size="sm"/></span>
    :<><Icon name="plus" size="md"/><Icon name="minus" size="md"/></>}
  </span>
  <span aria-hidden="true" className="shot-demo-motion">
   {motion==='drag'&&<WorkDayMark className="shot-app-mark"/>}
   <svg viewBox="0 0 18 20" fill="currentColor" stroke="var(--surface)" strokeWidth="1.5" strokeLinejoin="round">
    <path d="M2 1 16 12l-6 .6 3.2 5-3.6 1.5-2.8-5-4.8 4Z"/>
   </svg>
  </span>
 </div>;
}

export function PermissionGuide({shot,act,busy,message}:Props){
 const [manual,setManual]=useState(false);
 const {canDrag,canReset,canRestart}=shot;
 const step=manual&&shot.step==='enable'?'manual':shot.step;
 const ready=step==='ready';
 const showActions=!ready&&(canRestart||step==='enable');
 const restartHint='如系统提示，请重启 WorkDay。';
 const title=ready?'已允许 WorkDay 截图'
  :step==='manual'?'选中 WorkDay，点「−」移除'
  :step==='add'?(canDrag?'把左侧图标拖进列表':'点「＋」添加 WorkDay')
  :'在设置里打开 WorkDay 右侧的开关';
 const help=step==='enable'?(canDrag?'找不到？把左侧图标拖进列表。':'找不到？点「＋」添加 WorkDay。')
  :step==='manual'?'再点「＋」添加当前版本，打开开关。'
  :canDrag?'添加后打开开关。也可以点「＋」添加。':'从「应用程序」选择 WorkDay，打开开关。';
 return <aside className="shot-permission-guide" aria-label="录屏权限引导">
  <div className="shot-permission-row">
   {ready?<Icon name="circle-check" size="md"/>:<Demo step={step} canDrag={canDrag} act={act}/>}
   <div className="shot-permission-copy" role="status">
    <strong>{title}</strong>
    {!ready&&<p>{help}</p>}
    {!ready&&!showActions&&<p>{restartHint}</p>}
   </div>
   {ready&&<Button type="button" className="primary" disabled={busy} onClick={()=>act({type:'retry-capture'})}>继续截图</Button>}
   <button type="button" className="shot-permission-close" aria-label="关闭录屏权限引导" title="关闭 (Esc)"
    onClick={()=>act({type:'cancel'})}><Icon name="x" size="md"/></button>
  </div>
  {message&&<p role="alert">{message}</p>}
  {showActions&&<div className="shot-permission-actions">
   {step==='enable'&&<button type="button" className="shot-permission-help" disabled={busy}
    onClick={()=>canReset?act({type:'reset-permission'}):setManual(true)}>已开启，仍无法截图？<Icon name="chevron-right" size="sm"/></button>}
   {canRestart?<Button type="button" className="primary" disabled={busy} onClick={()=>act({type:'restart-app'})}>开启后重启 WorkDay</Button>
    :<p>{restartHint}</p>}
  </div>}
 </aside>;
}
