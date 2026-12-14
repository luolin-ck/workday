import {useEffect,useMemo,useRef,useState} from 'react';
import {ActionIcon,Modal,TextInput,UnstyledButton} from '@mantine/core';
import {Hint,ModalFooter,useApp} from './ui';
import {Icon,type IconName} from './icons';
import {pageLinks} from './navigation';
import {ariaShortcuts, shortcutLabel, shortcutMatches} from '../../shared/shortcuts';
import {useShortcuts} from './ShortcutProvider';
import {quickIndex,quickResults,type QuickResult} from './quick-results';
import './quick-open.css';

const pageSize=60;
const icons:Record<Exclude<QuickResult['kind'],'页面'>,IconName>={
  项目:'folder',聊天:'messages-square',事项:'calendar-clock',定时任务:'alarm-clock',工作流:'image'
};
const keyFor=(item:QuickResult)=>item.kind+':'+item.id;
const composing=(event:KeyboardEvent)=>event.isComposing||event.keyCode===229;

export function QuickOpen({onOpen}:{onOpen:(item:QuickResult)=>void}){
  const {state}=useApp();
  const {bindings}=useShortcuts();
  const [opened,setOpened]=useState(false);
  const [query,setQuery]=useState('');
  const [selected,setSelected]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const choice=useRef<QuickResult|null>(null);
  const previous=useRef<HTMLElement|null>(null);

  function show(){
    previous.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    choice.current=null;
    setQuery('');setSelected('');setOpened(true);
  }
  useEffect(()=>{
    const shortcut=(event:KeyboardEvent)=>{
      if(!shortcutMatches(event,'quickOpen',bindings))return;
      if(document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="combobox"][aria-expanded="true"]'))return;
      event.preventDefault();show();
    };
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  },[bindings]);
  const index=useMemo(()=>opened?quickIndex(state):[],[opened,state.projects,state.conversations,state.tasks,state.schedules,state.comfyWorkflows]);
  const matches=useMemo(()=>quickResults(index,query),[index,query]);
  // Background updates can reorder chats. Preserve the keyboard selection by identity.
  const active=!matches.length?-1:selected?Math.max(0,matches.findIndex(m=>keyFor(m)===selected)):0;
  const start=Math.max(0,Math.floor(active/pageSize)*pageSize);
  useEffect(()=>{
    if(active>=0)document.getElementById('quick-choice-'+active)?.scrollIntoView({block:'nearest'});
  },[active,query,opened]);
  function move(next:number){
    setSelected(keyFor(matches[next]));
    input.current?.focus({preventScroll:true});
  }
  function choose(item:QuickResult){
    choice.current=item;
    setOpened(false);
  }
  function finish(){
    // Wait for the focus trap to release before focusing a row or opening another dialog.
    if(choice.current)onOpen(choice.current);
    else if(previous.current?.isConnected)previous.current.focus({preventScroll:true});
    choice.current=null;previous.current=null;
  }
  return <>
    <UnstyledButton className="quick-open" aria-label="快速打开" aria-keyshortcuts={ariaShortcuts('quickOpen',bindings.quickOpen)} onClick={show}>
      <Icon name="search" size="sm"/>快速打开 <kbd>{shortcutLabel(bindings.quickOpen)}</kbd>
    </UnstyledButton>
    <Modal opened={opened} onClose={()=>setOpened(false)} onExitTransitionEnd={finish} title="快速打开" centered returnFocus={false}
      closeOnEscape={false} onKeyDown={event=>{
        if(event.key==='Escape'&&!composing(event.nativeEvent)){event.preventDefault();setOpened(false);}
      }}
      size="var(--size-modal)" closeButtonProps={{'aria-label':'关闭快速打开'}} classNames={{content:'modal',header:'modal-header',body:'modal-container'}}>
      <div className="quick-picker modal-body">
        <TextInput ref={input} data-autofocus placeholder="搜索项目、聊天、事项、计划、工作流或页面" aria-label="快速搜索" value={query} maxLength={256}
          role="combobox" aria-expanded="true" aria-controls="quick-choices" aria-autocomplete="list"
          aria-activedescendant={active>=0?'quick-choice-'+active:undefined}
          onChange={e=>{setQuery(e.currentTarget.value);setSelected('');}}
          onKeyDown={e=>{
            if(composing(e.nativeEvent)||!matches.length)return;
            if(e.key==='Enter'&&!e.repeat){e.preventDefault();choose(matches[active]);}
            if(e.key==='ArrowDown'||e.key==='ArrowUp'){
              e.preventDefault();move((active+matches.length+(e.key==='ArrowDown'?1:-1))%matches.length);
            }
            if(e.key==='PageDown'||e.key==='PageUp'){
              e.preventDefault();move(Math.min(matches.length-1,Math.max(0,active+(e.key==='PageDown'?pageSize:-pageSize))));
            }
          }}/>
        <div className="quick-list" id="quick-choices" role="listbox" aria-label="匹配结果">
          {matches.slice(start,start+pageSize).map((item,i)=><UnstyledButton type="button" key={keyFor(item)} id={'quick-choice-'+(start+i)}
            role="option" aria-selected={active===start+i} aria-posinset={start+i+1} aria-setsize={matches.length}
            title={item.title+' · '+item.detail} className="quick-choice" tabIndex={-1} onClick={()=>choose(item)}>
            <Icon name={item.kind==='页面'?pageLinks[item.id].icon:icons[item.kind]} size="md"/>
            <span>{item.title}</span><small>{item.detail}</small>
          </UnstyledButton>)}
        </div>
        {!matches.length&&<p className="muted" role="status">没有匹配的结果。试试更短的关键词。</p>}
        {matches.length>pageSize&&<div className="quick-pages">
          <span role="status">{start+1}–{Math.min(start+pageSize,matches.length)} / {matches.length}</span>
          <Hint label="上一页"><ActionIcon aria-label="上一页" disabled={!start} onClick={()=>move(start-pageSize)}><Icon name="chevron-left" size="sm"/></ActionIcon></Hint>
          <Hint label="下一页"><ActionIcon aria-label="下一页" disabled={start+pageSize>=matches.length} onClick={()=>move(start+pageSize)}><Icon name="chevron-right" size="sm"/></ActionIcon></Hint>
        </div>}
      </div>
      <ModalFooter onClose={()=>setOpened(false)}/>
    </Modal>
  </>;
}
