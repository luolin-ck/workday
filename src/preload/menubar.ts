import {contextBridge,ipcRenderer} from 'electron';
import type {MenubarBridge} from '../shared/menubar';
const bridge:MenubarBridge={
 meetings:{
  command:command=>ipcRenderer.invoke('workday:meeting-command',command),
  subscribe(listener){
   const callback=(_event:unknown,state:import('../shared/meeting-records').MeetingState)=>listener(state);
   ipcRenderer.on('workday:meeting-state',callback);
   return ()=>ipcRenderer.removeListener('workday:meeting-state',callback);
  },
 },
 getToday:()=>ipcRenderer.invoke('workday:menubar:today'),
 getDay:date=>ipcRenderer.invoke('workday:menubar:day',date),
 getTasks:date=>ipcRenderer.invoke('workday:menubar:tasks',date),
 getHolidays:year=>ipcRenderer.invoke('workday:menubar:holidays',year),
 getWeather:(date,location)=>ipcRenderer.invoke('workday:menubar:weather',date,location),
 openToday:()=>ipcRenderer.invoke('workday:menubar:open'),
 openMeetingEditor:date=>ipcRenderer.invoke('workday:menubar:new-meeting',date),
 hide:()=>ipcRenderer.invoke('workday:menubar:hide'),
 setHeight:height=>ipcRenderer.invoke('workday:menubar:height',height),
 addTask:(title,date)=>date===undefined?ipcRenderer.invoke('workday:menubar:add-task',title):ipcRenderer.invoke('workday:menubar:add-task',title,date),
 updateTask:request=>ipcRenderer.invoke('workday:menubar:update-task',request),
 subscribe(listener){const callback=(_event:unknown,scope:unknown)=>scope==='tasks'?listener(true):listener();ipcRenderer.on('workday:menubar:invalidate',callback);return ()=>ipcRenderer.removeListener('workday:menubar:invalidate',callback);}
};
contextBridge.exposeInMainWorld('workdayMenubar',bridge);
