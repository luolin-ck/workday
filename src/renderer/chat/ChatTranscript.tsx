import { Tooltip, UnstyledButton } from '@mantine/core';
import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Message } from '../../shared/types';
import { Icon } from '../shared/icons';
import { createChatTurnLookup } from './chat-scroll-turn';

const JumpMark=memo(function JumpMark({turn,index,active,preview,jumpToMessage}:{
  turn:Message;index:number;active:boolean;preview:string;jumpToMessage:(id:string)=>void;
}) {
  return <Tooltip classNames={{ tooltip: 'chat-jump-tooltip' }} position="right" offset={8} openDelay={150} events={{ hover: true, focus: true, touch: false }} label={<div className="chat-jump-preview">
    <strong>{turn.content.slice(0, 300)}</strong>
    <span>{preview}</span>
  </div>}>
    <UnstyledButton type="button" className="chat-jump-mark" aria-label={`跳转到第 ${index + 1} 轮：${turn.content.slice(0, 80)}`} aria-current={active ? 'location' : undefined} onClick={() => jumpToMessage(turn.id)}><span /></UnstyledButton>
  </Tooltip>;
});

export function ChatTranscript({conversationId,turns,latestReply,showEmpty,running,followLatest,focusComposer,sourceMessageId,onSourceReached,children}:{
  conversationId:string|null;turns:Message[];latestReply:Map<string,Message>;showEmpty:boolean;running:boolean;
  followLatest:RefObject<boolean>;focusComposer:()=>void;children:ReactNode;
  sourceMessageId?:string; onSourceReached?:()=>void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const scrollContent = useRef<HTMLDivElement>(null);
  const jumpRail = useRef<HTMLElement>(null);
  const lastScroll = useRef({ top: 0, height: 0, viewport: 0 });
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [activeMessage, setActiveMessage] = useState<string | null>(null);
  const turnAtTop=useRef<ReturnType<typeof createChatTurnLookup>|null>(null);
  const latestUser=useRef<string|null>(null);
  latestUser.current=turns.at(-1)?.id??null;

  function updateScrollState(manual=false) {
    const container=scroll.current;
    if(!container)return;
    const top=container.scrollTop,height=container.scrollHeight,viewport=container.clientHeight;
    const atBottom=height-top-viewport<=32;
    const previous=lastScroll.current;
    if(manual) {
      if(atBottom)followLatest.current=true;
      else if(height===previous.height && viewport===previous.viewport && top<previous.top-1)followLatest.current=false;
    }
    lastScroll.current={top,height,viewport};
    setAwayFromBottom(!atBottom);
    setActiveMessage(atBottom?latestUser.current:turnAtTop.current?.()??null);
  }

  function syncScroll() {
    const container=scroll.current;
    if(!container)return;
    // Follow layout growth only while the reader is pinned to the latest message.
    if(followLatest.current)container.scrollTop=container.scrollHeight;
    updateScrollState();
  }
  function jumpToLatest() {
    followLatest.current = true;
    syncScroll();
    focusComposer();
  }
  const jumpToMessage=useCallback((id:string)=>{
    const container = scroll.current, target = document.getElementById(`message-${id}`);
    if (!container || !target || !container.contains(target)) return;
    followLatest.current = false;
    container.scrollTo({ top: container.scrollTop + target.getBoundingClientRect().top - container.getBoundingClientRect().top - 12 });
    updateScrollState();
    target.focus({ preventScroll: true });
    setActiveMessage(id);
    return true;
  },[]);
  useLayoutEffect(() => {
    followLatest.current = true;
    lastScroll.current = { top: 0, height: 0, viewport: 0 };
    setAwayFromBottom(false);
    setActiveMessage(null);
  }, [conversationId]);
  useLayoutEffect(() => {
    syncScroll();
  }, [turns.length]);
  useLayoutEffect(() => {
    if(sourceMessageId && jumpToMessage(sourceMessageId)) onSourceReached?.();
  }, [sourceMessageId, turns, latestReply, jumpToMessage, onSourceReached]);
  useLayoutEffect(() => {
    const container = scroll.current, content = scrollContent.current;
    if (!container || !content) return;
    turnAtTop.current=createChatTurnLookup(container);
    const observer = new ResizeObserver(syncScroll);
    observer.observe(container);
    observer.observe(content);
    return () => {observer.disconnect();turnAtTop.current=null;};
  }, [conversationId]);
  useLayoutEffect(() => {
    const rail = jumpRail.current, active = rail?.querySelector<HTMLElement>('[aria-current]');
    if (rail && active) rail.scrollTop = active.offsetTop - (rail.clientHeight - active.offsetHeight) / 2;
  }, [activeMessage]);
  return (
    <div className="chat-transcript">
      {turns.length > 1 && <nav className="chat-jump" ref={jumpRail} aria-label="对话快速跳转">
        {turns.map((turn,index)=>{
          const reply=latestReply.get(turn.id);
          return <JumpMark key={turn.id} turn={turn} index={index} active={activeMessage===turn.id} jumpToMessage={jumpToMessage}
            preview={reply?.content.slice(0,500)||(reply?.status==='running'?'正在生成…':'暂无回复')}/>;
        })}
      </nav>}
      <div className="messages" ref={scroll} onScroll={()=>updateScrollState(true)}
        onClickCapture={event => {
          // Reading an expanded receipt takes priority over live auto-scroll.
          if (!(event.target instanceof Element) || !event.target.closest('.turn-activity > summary')) return;
          followLatest.current = false;
          requestAnimationFrame(() => updateScrollState(true));
        }}
        onWheel={event => { if (event.deltaY < 0) followLatest.current = false; }}
        onKeyDownCapture={event => { if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) followLatest.current = false; }}
        role="log" aria-label="对话记录" aria-live="polite">
      <div className={`messages-content${showEmpty?' messages-empty':''}`} ref={scrollContent}>
        {children}
      </div>
      </div>
      {awayFromBottom && <UnstyledButton type="button" className="chat-scroll-bottom" aria-label="滚动到底部" onClick={jumpToLatest}>
        {running ? <span className="chat-bottom-dots" aria-hidden="true"><span /><span /><span /></span> : <Icon name="arrow-down" />}
      </UnstyledButton>}
    </div>
  );
}
