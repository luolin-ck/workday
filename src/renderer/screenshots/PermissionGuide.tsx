import {useRef,useState} from 'react';
import {Button} from '@mantine/core';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {Icon} from '../shared/icons';
import {WorkDayMark} from '../shared/workday-mark';
import './PermissionGuide.css';

type Guide=Extract<ShotState,{phase:'permission-guide'}>;
type Props={shot:Guide;act:(action:ShotAction)=>void;busy:boolean;message:string};

export function PermissionHelp({busy,onClick,label='已开启，仍无法截图？'}:{busy:boolean;onClick:()=>void;label?:string}){
 return <button type="button" className="shot-permission-help" disabled={busy} onClick={onClick}>
  {label}<Icon name="chevron-right" size="sm"/>
 </button>;
}

function Demo({canDrag,step,act}:Pick<Guide,'canDrag'>&Pick<Props,'act'>&{step:Guide['step']|'missing'}){
 const dragged=useRef(false);
 const motion=step==='enable'||step==='add'?'toggle':step==='missing'&&canDrag?'drag':'buttons';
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
 const [help,setHelp]=useState<'manual'|'missing'>();
 const {canDrag,canReset,canRestart}=shot;
 const step=shot.step==='enable'&&help==='manual'?'manual'
  :shot.step==='add'&&help==='missing'?'missing':shot.step;
 const ready=step==='ready';
 const showActions=!ready&&(canRestart||step==='enable'||shot.step==='add');
 const restartHint='如系统提示，请重启 WorkDay。';
 const title=ready?'已允许 WorkDay 截图'
  :step==='manual'?'选中 WorkDay，点「−」移除'
  :step==='missing'?(canDrag?'把左侧图标拖进列表':'点「＋」添加 WorkDay')
  :'在设置里打开 WorkDay 右侧的开关';
 const hint=step==='enable'?(canDrag?'找不到？把左侧图标拖进列表。':'找不到？点「＋」添加 WorkDay。')
  :step==='add'?'按系统提示验证身份。'
  :step==='manual'?'再点「＋」添加当前版本，打开开关。'
  :canDrag?'添加后打开开关。也可以点「＋」添加。':'从「应用程序」选择 WorkDay，打开开关。';
 return <aside className="shot-permission-guide" aria-label="录屏权限引导">
  <div className="shot-permission-row">
   {ready?<Icon name="circle-check" size="md"/>:<Demo step={step} canDrag={canDrag} act={act}/>}
   <div className="shot-permission-copy" role="status">
    <strong>{title}</strong>
    {!ready&&<p>{hint}</p>}
    {!ready&&!showActions&&<p>{restartHint}</p>}
   </div>
   {ready&&<Button type="button" className="primary" disabled={busy} onClick={()=>act({type:'retry-capture'})}>继续截图</Button>}
   <button type="button" className="shot-permission-close" aria-label="关闭录屏权限引导" title="关闭 (Esc)"
    onClick={()=>act({type:'cancel'})}><Icon name="x" size="md"/></button>
  </div>
  {message&&<p role="alert">{message}</p>}
  {showActions&&<div className="shot-permission-actions">
   {step==='enable'&&<PermissionHelp busy={busy} onClick={()=>canReset?act({type:'reset-permission'}):setHelp('manual')}/>}
   {shot.step==='add'&&<PermissionHelp busy={busy} label={step==='missing'?'已在列表中':'找不到 WorkDay？'}
    onClick={()=>setHelp(step==='missing'?undefined:'missing')}/>}
   {canRestart?<Button type="button" className="primary" disabled={busy} onClick={()=>act({type:'restart-app'})}>开启后重启 WorkDay</Button>
    :<p>{restartHint}</p>}
  </div>}
 </aside>;
}
