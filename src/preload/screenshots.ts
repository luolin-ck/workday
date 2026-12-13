import {contextBridge,ipcRenderer} from 'electron';
import type {ShotBridge,ShotState} from '../shared/screenshots';
const bridge:ShotBridge={
 view:()=>ipcRenderer.invoke('workday:shot:view'),
 subscribe(listener){
  const notify=(_event:unknown,state:ShotState)=>listener(state);
  ipcRenderer.on('workday:shot:state',notify);
  return ()=>ipcRenderer.removeListener('workday:shot:state',notify);
 },
 act:action=>ipcRenderer.invoke('workday:shot:act',action)
};
contextBridge.exposeInMainWorld('workdayShot',bridge);
