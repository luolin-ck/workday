import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BrowserCommand, BrowserScope, BrowserState, BrowserTab, BrowserTarget } from '../../shared/browser';
import { Icon, type IconName } from '../shared/icons';
import { RuntimeContext, useApp } from '../shared/ui';
import './project-browser.css';

type Send = (command: BrowserCommand) => void;
const widthKey = 'workday.browser.width';
const collapsed = new Set<string>();
export const browserKey = (scope: BrowserScope) => JSON.stringify([scope.projectId, scope.conversationId ?? scope.draftKey]);

export function splitWidth(room: number, chatMin: number, panelMin: number, preferred: number | null) {
  return room < chatMin + panelMin ? null : Math.round(Math.max(panelMin, Math.min(room - chatMin, preferred ?? room / 2)));
}

function readWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch { return null; }
}

function useSplit() {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ room: 0, chatMin: 0, panelMin: 0, step: 0 });
  const [preferred, setPreferred] = useState(readWidth);
  const drag = useRef<{ pointer: number; start: number; width: number; previous: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => {
    const node = root.current!;
    const measure = () => {
      const style = getComputedStyle(node);
      const px = (key: string) => parseFloat(style.getPropertyValue('--size-' + key));
      setSize({ room: node.clientWidth, chatMin: px('projectChatMin'), panelMin: px('browserMin'), step: px('projectSidebarStep') });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const theme = new MutationObserver(measure);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
    measure();
    return () => { observer.disconnect(); theme.disconnect(); };
  }, []);
  const width = splitWidth(size.room, size.chatMin, size.panelMin, preferred);
  const min = size.panelMin, max = size.room - size.chatMin;
  function save(value: number | null) {
    setPreferred(value);
    try { value === null ? localStorage.removeItem(widthKey) : localStorage.setItem(widthKey, String(value)); }
    catch { /* Keep the width for this conversation. */ }
  }
  function finish(cancel: boolean) {
    if (!drag.current) return;
    save(cancel ? drag.current.previous : width);
    drag.current = null;
    setDragging(false);
  }
  const divider = width === null ? null : <div className="browser-divider" role="separator" tabIndex={0}
    aria-label="调整浏览器宽度" aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    title="拖动调整宽度，双击恢复默认" onDoubleClick={() => save(null)}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, start: event.clientX, width, previous: preferred };
      setDragging(true);
    }}
    onPointerMove={event => {
      const d = drag.current;
      if (d && d.pointer === event.pointerId) setPreferred(Math.max(min, Math.min(max, d.width + d.start - event.clientX)));
    }}
    onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(false)}
    onKeyDown={event => {
      if (event.key === 'Escape') { finish(true); return; }
      const value = event.key === 'ArrowLeft' ? width + size.step : event.key === 'ArrowRight' ? width - size.step :
        event.key === 'Home' ? min : event.key === 'End' ? max : null;
      if (value === null) return;
      event.preventDefault();
      save(Math.max(min, Math.min(max, value)));
    }} />;
  return { root, width, divider, dragging };
}

function Control({ label, icon, onClick, disabled, active }: {
  label: string; icon: IconName; onClick: () => void; disabled?: boolean; active?: boolean;
}) {
  return <button type="button" className="browser-icon" title={label} aria-label={label} aria-pressed={active}
    disabled={disabled} onClick={onClick}><Icon name={icon} size="md" /></button>;
}

function Address({ tab, send }: { tab: BrowserTab; send: Send }) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (!tab.url) input.current?.focus(); }, []);
  return <form className="browser-address" onSubmit={event => {
    event.preventDefault();
    const url = (draft ?? tab.url).trim();
    if (!url || tab.kind === 'file') return;
    send({ type: 'navigate', id: tab.id, url });
    setDraft(null);
    input.current?.blur();
  }}>
    <input ref={input} aria-label="网址" title={tab.url || '输入网址'} autoComplete="off" spellCheck={false}
      placeholder="输入网址" value={draft ?? tab.url} readOnly={tab.kind === 'file'}
      onFocus={event => event.target.select()} onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); } }} />
    {tab.kind === 'web' && draft !== null && <button type="submit" className="browser-icon" aria-label="前往" title="前往"><Icon name="arrow-right" size="sm" /></button>}
  </form>;
}

export function BrowserToolbar({ tabs, tab, full, narrow, canGrant, toggleFull, collapse, send }: {
  tabs: BrowserTab[]; tab: BrowserTab; full: boolean; narrow: boolean; canGrant: boolean;
  toggleFull: () => void; collapse: () => void; send: Send;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { call, report } = useApp();
  async function openOutput(directory: boolean) {
    const output = tab.output;
    if (!output) return;
    try {
      if ('messageId' in output) await call('media.open', { ...output, directory });
      else await call('work.artifact.open', { ...output, directory });
    } catch (error) {
      report(error instanceof Error ? error.message : '无法打开产物');
    }
  }
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab.id]);
  const id = tab.id;
  return <>
    <div className="browser-header">
      <div className="browser-tabs" ref={list} role="tablist" aria-label="浏览器标签页">
        {tabs.map((item, index) => {
          const name = item.title || item.url || '新标签页';
          return <div key={item.id} className="browser-tab" data-selected={item.id === id}>
            <button type="button" role="tab" aria-selected={item.id === id} tabIndex={item.id === id ? 0 : -1}
              title={item.url || name} onClick={() => send({ type: 'select', id: item.id })}
              onKeyDown={event => {
                const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
                  event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
                if (next === null) return;
                event.preventDefault();
                list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
                send({ type: 'select', id: tabs[next].id });
              }}>
              <Icon name={item.loading ? 'loader-circle' : item.kind === 'file' ? 'file' : 'globe'} size="sm" />
              <span>{name}</span>
            </button>
            <Control icon="x" label={'关闭 ' + name} onClick={() => send({ type: 'close', id: item.id })} />
          </div>;
        })}
      </div>
      <Control icon="plus" label="新建标签页" onClick={() => send({ type: 'new' })} />
      <span className="browser-spacer" />
      <Control icon={full ? 'minimize-2' : 'maximize-2'} label={full ? (narrow ? '恢复上下分栏' : '恢复分栏') : '展开浏览器'} onClick={toggleFull} />
      <Control icon="panel-right" label="收起浏览器" onClick={collapse} />
    </div>
    <div className="browser-navigation">
      <Control icon="arrow-left" label="后退" disabled={!tab.back} onClick={() => send({ type: 'back', id })} />
      <Control icon="arrow-right" label="前进" disabled={!tab.forward} onClick={() => send({ type: 'forward', id })} />
      <Control icon={tab.loading ? 'x' : 'refresh-cw'} label={tab.loading ? '停止加载' : '重新加载'} disabled={!tab.url && !tab.error}
        onClick={() => send({ type: tab.loading ? 'stop' : 'reload', id })} />
      <Address key={id} tab={tab} send={send} />
      {tab.output && <>
        <Control icon="file" label="打开文件" onClick={() => void openOutput(false)} />
        <Control icon="folder-input" label="打开所在目录" onClick={() => void openOutput(true)} />
      </>}
      <Control icon="folder" label="打开文件预览" onClick={() => send({ type: 'pick' })} />
      <button type="button" className="browser-icon" aria-label="引用选中文本" title="选中页面文字后，点击引用到消息输入框"
        disabled={!tab.url || !!tab.error} onMouseDown={event => event.preventDefault()} onClick={() => send({ type: 'quote', id })}>
        <Icon name="quote" size="md" />
      </button>
      <Control icon={tab.granted ? 'hand' : 'sparkles'} label={tab.granted ? '接管浏览器' : '允许 AI 操作此页'}
        active={tab.granted} disabled={!tab.granted && (!canGrant || !!tab.error)}
        onClick={() => send({ type: tab.granted ? 'release' : 'grant', id })} />
    </div>
    {tab.granted && <div className="browser-control-status" role="status">
      <Icon name="sparkles" size="sm" />{tab.busy ? 'AI 正在操作此页' : '已允许 AI 在本轮查看和操作此页'}
      <button type="button" onClick={() => send({ type: 'release', id })}>接管</button>
    </div>}
  </>;
}

// A native WebContentsView sits above DOM content. Temporarily remove it whenever
// a dialog or overlapping menu needs the same pixels. This does not release control.
function useViewport(id: string | undefined, dragging: boolean, send: Send) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !id) return;
    let last = '', frame = 0;
    const update = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const covered = dragging || !rect.width || !rect.height || !!document.querySelector('.workspace[data-resizing-sidebar=true]') ||
        Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],.mantine-Popover-dropdown,.composer-suggestions')).some(element => {
          const box = element.getBoundingClientRect();
          if (!box.width || !box.height || getComputedStyle(element).visibility === 'hidden') return false;
          return element.matches('[role="dialog"],[role="alertdialog"]') ||
            (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top);
        });
      const x = Math.ceil(rect.left), y = Math.ceil(rect.top);
      const width = Math.floor(rect.right) - x, height = Math.floor(rect.bottom) - y;
      const command: BrowserCommand = covered || width < 1 || height < 1 ? { type: 'obscure' } : { type: 'bounds', id, x, y, width, height };
      const key = JSON.stringify(command);
      if (last !== key) { last = key; send(command); }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const overlays = new MutationObserver(schedule);
    overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'data-resizing-sidebar'] });
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    update();
    return () => {
      resize.disconnect();
      overlays.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
      send({ type: 'obscure' });
    };
  }, [id, dragging, send]);
  return ref;
}

export function ProjectBrowser({ scope, visible, title, canGrant, onQuote, children }: {
  scope: BrowserScope; visible: boolean; title: string; canGrant: boolean; onQuote: (text: string) => boolean; children: ReactNode;
}) {
  const app = useApp();
  const key = browserKey(scope);
  // A first send changes the draft into a conversation with the same route key.
  // Keep the host and grant alive across that transition.
  const session = useMemo(() => ({ scope, active: false, revision: 0 }), [key]);
  session.scope = scope;
  const [snapshot, setSnapshot] = useState<BrowserState | null>(null);
  const [hidden, setHidden] = useState(() => collapsed.has(key));
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const { root, width, divider, dragging } = useSplit();
  const tabs = snapshot && browserKey(snapshot.scope) === key ? snapshot.tabs : [];
  const tab = tabs.find(item => item.id === snapshot?.activeId);
  const shown = !hidden && !!tab && visible;
  const narrow = width === null;
  const full = shown && expanded;
  const send = useCallback<Send>(command => {
    const api = window.workday.browser;
    if (!api) return;
    const layout = ['bounds', 'obscure', 'hide', 'leave'].includes(command.type);
    if (!layout) setError('');
    const revision = layout ? session.revision : ++session.revision;
    void api(session.scope, command).then(result => {
      if (!session.active) return;
      if (!result.ok) {
        if (command.type !== 'hide' && command.type !== 'obscure') setError(result.error.message);
        return;
      }
      if (command.type === 'quote' && result.value.quote) {
        if (onQuote(result.value.quote)) setExpanded(false);
        else setError('当前无法编辑消息，请稍后再引用。');
        return;
      }
      if (!layout && session.revision === revision) setSnapshot(result.value);
    }).catch(reason => { if (session.active) setError(reason instanceof Error ? reason.message : '浏览器操作失败'); });
  }, [session, onQuote]);

  useLayoutEffect(() => {
    if (!visible) return;
    session.active = true;
    setHidden(collapsed.has(key));
    setExpanded(false);
    const stop = window.workday.onBrowser?.(state => {
      if (browserKey(state.scope) !== key) return;
      session.revision++;
      if(state.reveal){collapsed.delete(key);setHidden(false);}
      setSnapshot(state);
    });
    send({ type: 'state' });
    return () => {
      session.active = false;
      stop?.();
      send({ type: 'leave' });
    };
  }, [key, visible, session, send]);

  const show = useCallback(() => { collapsed.delete(key); setHidden(false); }, [key]);
  const openBrowser = useCallback((target: BrowserTarget) => { show(); send({ type: 'open', target }); }, [show, send]);
  const runtime = useMemo(() => ({ ...app, openBrowser }), [app, openBrowser]);
  const viewport = useViewport(shown && tab && !tab.error ? tab.id : undefined, dragging, send);
  function collapse() {
    collapsed.add(key);
    setHidden(true);
    setExpanded(false);
    send({ type: 'hide' });
  }
  function toggle() {
    if (shown) { collapse(); return; }
    show();
    if (!tab) send({ type: 'new' });
  }
  useLayoutEffect(() => {
    if (!visible) return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      if (key === 't' && !event.shiftKey) { event.preventDefault(); show(); send({ type: 'new' }); }
      if (key === 'b' && event.shiftKey) { event.preventDefault(); toggle(); }
      if (shown && key === 'l') { event.preventDefault(); root.current?.querySelector<HTMLInputElement>('.browser-address input')?.select(); }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const warning = error && <div role="alert" className="browser-warning"><span>{error}</span><Control icon="x" label="关闭浏览器提示" onClick={() => setError('')} /></div>;
  return <RuntimeContext.Provider value={runtime}>
    <div className="project-browser" ref={root} data-full={full} data-stacked={shown && narrow && !full} data-dragging={dragging}>
      <div className="browser-chat" inert={full}>
        <div className="browser-header">
          <strong title={title}>{title}</strong>
          <Control icon="globe" label={shown ? '隐藏右侧浏览器' : '打开浏览器'} active={shown} onClick={toggle} />
        </div>
        {!shown && warning}
        {children}
      </div>
      {shown && tab && <section className="browser-panel" aria-label="浏览器与文件预览" style={full ? undefined : { width: width ?? undefined }}>
        {!full && divider}
        <BrowserToolbar tabs={tabs} tab={tab} full={full} narrow={narrow} canGrant={canGrant}
          toggleFull={() => setExpanded(value => !value)} collapse={collapse} send={send} />
        {warning}
        <div className="browser-viewport" ref={viewport}>
          {tab.error ? <div className="browser-empty" role="alert"><Icon name="triangle-alert" size="empty" /><p>{tab.error}</p>
            <button type="button" onClick={() => send({ type: 'reload', id: tab.id })}>重试</button></div> :
            !tab.url && <div className="browser-empty"><Icon name="globe" size="empty" /><p>{tab.granted ? '在对话中告诉 AI 要打开的网址' : '输入网址、打开本地文件，或点星光让 AI 浏览'}</p>
              <button type="button" onClick={() => send({ type: 'pick' })}>选择文件</button></div>}
        </div>
      </section>}
    </div>
  </RuntimeContext.Provider>;
}
