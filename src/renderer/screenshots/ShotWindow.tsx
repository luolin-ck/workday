import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ShotAction,ShotState} from '../../shared/screenshots';
import {applyAppearance,defaultAppearance,parseAppearance} from '../shared/appearance';
import {createAppearanceStorage} from '../shared/appearance-storage';
import {WorkDayProvider} from '../shared/component-theme';
import {ShotEditor} from './ShotEditor';
import {ShotPanels} from './ShotPanels';
import './ShotWindow.css';

export function ShotWindow(){
 const [appearance,setAppearance]=useState(defaultAppearance);
 const [shot,setShot]=useState<ShotState|null>(null);
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const pending=useRef(false);
 useLayoutEffect(()=>{
  const root=document.documentElement;
  root.dataset.shot='true';applyAppearance(root,appearance);
  return ()=>{delete root.dataset.shot;};
 },[appearance]);
 useEffect(()=>{
  let live=true,updated=false;
  const bridge=window.workdayShot!;
  const off=bridge.subscribe(value=>{
   updated=true;setMessage('');setShot(value);
  });
  // An ongoing capture can emit another state before the first read returns.
  void bridge.view().then(value=>{if(live&&!updated)setShot(value);}).catch(()=>{
   if(live&&!updated)setShot({phase:'error',message:'无法读取截图，请关闭后重试。'});
  });
  void createAppearanceStorage().read().then(record=>{
   if(!live||!record||typeof record!=='object'||Array.isArray(record))return;
   const {schemaVersion,...saved}=record as Record<string,unknown>;
   const theme=schemaVersion===1?parseAppearance(saved):null;
   if(theme)setAppearance({...theme,background:null});
  }).catch(()=>{/* Keep the default appearance if storage is unavailable. */});
  return ()=>{live=false;off();};
 },[]);
 const act=useCallback(async(action:ShotAction)=>{
  if(pending.current&&action.type!=='cancel')return;
  pending.current=true;setBusy(true);setMessage('');
  try{
   const response=await window.workdayShot!.act(action);
   if(response)setMessage(response);
  }catch{setMessage('截图操作失败，请重试。');}
  finally{pending.current=false;setBusy(false);}
 },[]);
 const phase=shot?.phase;
 useEffect(()=>{
  const key=(event:KeyboardEvent)=>{
   if(event.repeat||event.isComposing)return;
   if(event.key==='Escape'){event.preventDefault();void act({type:'cancel'});return;}
   if(phase!=='preview'||!(event.metaKey||event.ctrlKey)||event.altKey||event.shiftKey)return;
   const key=event.key.toLowerCase();
   if(key==='s'||key==='c'){event.preventDefault();void act({type:key==='s'?'save':'copy'});}
  };
  document.addEventListener('keydown',key);
  return ()=>document.removeEventListener('keydown',key);
 },[act,phase]);
 return <WorkDayProvider appearance={appearance.theme} custom={appearance.custom}>
  {shot?.phase==='select'&&<ShotEditor frame={shot.frame} scroll={shot.scroll} message={message} busy={busy} act={act}/>}
  {shot&&shot.phase!=='select'&&shot.phase!=='preparing'&&<ShotPanels shot={shot} act={act} busy={busy} message={message}/>}
 </WorkDayProvider>;
}
