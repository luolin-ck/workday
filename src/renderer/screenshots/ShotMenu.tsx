import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Menu,Modal,UnstyledButton} from '@mantine/core';
import {Icon} from '../shared/icons';
import {ModalFooter} from '../shared/ui';
import type {ShotKind} from '../../shared/screenshots';
import {canCaptureChat,captureChat} from './chat';
import {shotShortcut} from './shortcut';
import {ariaShortcuts, shortcutLabel} from '../../shared/shortcuts';
import {useShortcuts} from '../shared/ShortcutProvider';
import './menu.css';

export function ShotMenu({children,onQuickOpen}:{children:ReactNode;onQuickOpen:(returnTo:HTMLElement|null)=>void}){
 const trigger=useRef<HTMLButtonElement>(null);
 const [opened,setOpened]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const {bindings,regionStatus,refresh}=useShortcuts();
 const regionKey=shortcutLabel(bindings.region);
 const lock=useRef(false);
 async function begin(kind:ShotKind){
  if(lock.current)return;
  lock.current=true;setBusy(true);setOpened(false);
  try{
   // Let the menu unmount and the native website view become visible again.
   await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   if(!window.workday.screenshot)throw Error('此版本暂不支持截图。');
   const result=await window.workday.screenshot(kind==='chat'?{kind,png:await captureChat()}:{kind});
   if(result)setError(result);
  }catch(e){setError(e instanceof Error?e.message:'截图失败，请重试。');}
  finally{lock.current=false;setBusy(false);}
 }
 useEffect(()=>{
  const onKey=(e:KeyboardEvent)=>{
   const kind=shotShortcut(e,bindings);
   if(!kind||document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]'))return;
   e.preventDefault();void begin(kind);
  };
  window.addEventListener('keydown',onKey);
  return ()=>window.removeEventListener('keydown',onKey);
 },[bindings]);
 const chat=opened&&canCaptureChat();
 return <>
  <Menu opened={opened} onChange={open=>{
   setOpened(open);
   if(open&&regionStatus==='unavailable')void refresh();
  }} position="bottom-start" transitionProps={{duration:0}} width="var(--size-modelMenu)" withinPortal>
   <Menu.Target>
    <UnstyledButton ref={trigger} className="title-menu" aria-label="WorkDay 菜单" title="WorkDay 菜单" disabled={busy}>
     {children}
    </UnstyledButton>
   </Menu.Target>
   <Menu.Dropdown className="shot-menu">
    <Menu.Item aria-label="快速打开" aria-keyshortcuts={ariaShortcuts('quickOpen',bindings.quickOpen)} leftSection={<Icon name="search" size="sm"/>} rightSection={<kbd>{shortcutLabel(bindings.quickOpen)}</kbd>} onClick={()=>onQuickOpen(trigger.current)}>快速打开</Menu.Item>
    <Menu.Divider/>
    {regionStatus==='unavailable'&&<Menu.Label>{regionKey} 已被占用或无法注册，可点击截图</Menu.Label>}
    <Menu.Item aria-label="区域截图" aria-keyshortcuts={ariaShortcuts('region',bindings.region)} leftSection={<Icon name="camera" size="sm"/>} rightSection={<kbd>{regionKey}</kbd>} onClick={()=>void begin('region')}>区域截图</Menu.Item>
    <Menu.Item aria-label="滚动截图" aria-keyshortcuts={ariaShortcuts('scroll',bindings.scroll)} leftSection={<Icon name="arrow-down" size="sm"/>} rightSection={<kbd>{shortcutLabel(bindings.scroll)}</kbd>} onClick={()=>void begin('scroll')}>滚动截图</Menu.Item>
    <Menu.Divider/>
    <Menu.Label>应用内截图</Menu.Label>
    <Menu.Item onClick={()=>void begin('window')} leftSection={<Icon name="panel-right" size="sm"/>}>WorkDay 窗口</Menu.Item>
    <Menu.Item onClick={()=>void begin('page')} leftSection={<Icon name="globe" size="sm"/>}>网页长截图</Menu.Item>
    <Menu.Item disabled={!chat} title={chat?'截取本对话的消息记录':'请先打开有消息的聊天'} onClick={()=>void begin('chat')} leftSection={<Icon name="messages-square" size="sm"/>}>对话长截图</Menu.Item>
   </Menu.Dropdown>
  </Menu>
  <Modal opened={!!error} title="截图未完成" onClose={()=>setError('')} centered closeButtonProps={{'aria-label':'关闭'}}
   classNames={{content:'modal',header:'modal-header',body:'modal-container'}}>
   <div className="modal-body"><p>{error}</p></div>
   <ModalFooter closeLabel="知道了" onClose={()=>setError('')}/>
  </Modal>
 </>;
}
