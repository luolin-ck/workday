import { ActionIcon, Button } from '@mantine/core';
import { createContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import type { UpdateState } from '../../shared/updates';
import { Icon } from './icons';
import { WorkDayMark } from './workday-mark';
import './update-menu.css';

type Action = 'check' | 'install';
export const UpdateAvailableContext = createContext(false);
const busy = (state: UpdateState) => state.status === 'downloading' || state.status === 'installing';

function UpdateFooter({ notes = '', children }: { notes?: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const lines = notes.trim().split('\n').map(line => line.trim().replace(/^(?:•\s*|[-*]\s+)/, ''));
  const divider = lines.indexOf('');
  const isItem = (line: string) => line && !line.startsWith('注意：');
  const items = lines.filter(isItem);
  const notices = lines.filter(line => line.startsWith('注意：'));
  const highlights = divider < 0 ? items : lines.slice(0, divider).filter(isItem);
  const preview = highlights.slice(0, 3).map(line => line.replace(/^(.{21}).+$/u, '$1…'));
  const hasDetails = items.length > preview.length || preview.some((line, i) => line !== items[i]);
  return <>
    {(items.length > 0 || notices.length > 0) && <div className="update-notes">
      {items.length > 0 && <ul>
        {(expanded ? items : preview).map((line, i) => <li key={i}>{line}</li>)}
      </ul>}
      {notices.map((line, i) => <div className="update-notice" role="note" aria-label="升级提醒" key={i}>
        <Icon name="info" size="sm" />{line.slice('注意：'.length)}
      </div>)}
    </div>}
    <div className="update-actions">
      {hasDetails && <Button type="button" variant="subtle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起详情' : '查看详情'}<Icon name="chevron-right" size="sm" />
      </Button>}
      {children}
    </div>
  </>;
}

export function UpdateMenu({ state, opened, onOpen, onAction }: {
  state: UpdateState;
  opened: boolean;
  onOpen: (open: boolean) => void;
  onAction: (action: Action) => void;
}) {
  const card = useRef<HTMLElement>(null);
  const { status, version, currentVersion } = state;
  const available = status === 'available';
  const failed = status === 'error';
  const canInstall = !!version && (available || failed);
  const working = busy(state);
  const progress = state.progress === undefined ? undefined : Math.min(100, Math.max(0, Math.round(state.progress)));
  const downloadLabel = state.packageType === 'delta' ? '增量包下载中' :
    state.packageType === 'full' ? '完整包下载中' : '正在下载更新';
  const heading = {
    idle: 'WorkDay', checking: '正在检查更新', current: '已是最新版本',
    available: '发现新版本', downloading: progress === 100 ? '正在准备安装' : downloadLabel,
    installing: '正在安装更新', error: version ? '更新未完成' : '检查更新失败',
  }[status];
  useEffect(() => {
    if (!opened) return;
    const previous = document.activeElement;
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (!node?.contains(document.activeElement) && Array.from(document.querySelectorAll(
        '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]'
      )).some(el => el.checkVisibility({visibilityProperty:true}))) return;
      onOpen(false);
    }
    const node = card.current;
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      if (previous instanceof HTMLElement && (node?.contains(document.activeElement) || document.activeElement === document.body))
        previous.focus({preventScroll:true});
    };
  }, [opened, onOpen]);
  if (!opened) return null;
  return <section className="update-card" ref={card} aria-label="WorkDay 更新">
    <div className="update-heading">
      <WorkDayMark className="update-mark" />
      <div className="update-title" role="status">
        <strong>{heading}</strong>
        <span className="update-version">
          {currentVersion}{version && (canInstall || working) && <> → <b>{version}</b></>}
        </span>
        {status === 'downloading' && progress !== undefined && <span>{progress}%</span>}
      </div>
      <ActionIcon type="button" aria-label="关闭更新提示" onClick={() => onOpen(false)}>
        <Icon name="x" size="sm" />
      </ActionIcon>
    </div>
    {failed && state.error && <div className="update-error">{state.error}</div>}
    {status === 'downloading' && <progress aria-label="下载进度" value={progress} max={100} />}
    <UpdateFooter key={available ? version : undefined} notes={available ? state.notes : undefined}>
      {((failed && version) || working) && <span>安装后自动重启</span>}
      <Button type="button" variant="subtle" onClick={() => onOpen(false)}>{canInstall ? '稍后' : '收起'}</Button>
      {canInstall ? <Button type="button" className="primary" onClick={() => onAction('install')}>
        {failed ? '重试更新' : '更新并重启 WorkDay'}
      </Button> : !working && status !== 'checking' &&
        <Button type="button" onClick={() => onAction('check')}>{failed ? '重新检查' : '检查更新'}</Button>}
    </UpdateFooter>
  </section>;
}

export function AppUpdates({ currentVersion, inSettings, children }: {
  currentVersion: string;
  inSettings: boolean;
  children: ReactNode;
}) {
  const api = window.workday.updates;
  const [state, setState] = useState<UpdateState>({status:'idle', currentVersion});
  const [opened, setOpened] = useState(false);
  const announced = useRef<string | undefined>(undefined);
  const revision = useRef(0);
  const running = useRef<Action | null>(null);
  function receive(next: UpdateState) {
    revision.current++;
    setState(next);
    if (next.status === 'available' && next.version !== announced.current) {
      announced.current = next.version;
      // Settings uses the button indicator. Only unsolicited updates elsewhere open a card.
      if (!running.current && !inSettings) setOpened(true);
    }
    if (next.status === 'error' && next.version && running.current !== 'check') setOpened(true);
  }
  const onPush = useEffectEvent(receive);
  const checkOnEntry = useEffectEvent(() => { void run('checkOnEntry'); });
  const manualCheck = useEffectEvent(() => {
    setOpened(true);
    void run('check');
  });
  useEffect(() => {
    if (!api) return;
    const check = () => manualCheck();
    window.addEventListener('workday:check-updates', check);
    const stop = api.subscribe(next => onPush(next));
    const initial = revision.current;
    // A pushed release or a manual check can overtake the initial snapshot.
    void api.state().then(next => {
      if (initial === revision.current) onPush(next);
    }).catch(() => { /* Manual checking remains available. */ });
    return () => {
      revision.current++;
      stop();
      window.removeEventListener('workday:check-updates', check);
    };
  }, [api]);
  useEffect(() => {
    if (inSettings) checkOnEntry();
  }, [inSettings]);
  async function run(action: Action | 'checkOnEntry') {
    if (!api || running.current || busy(state) || state.status === 'checking') return;
    running.current = action === 'install' ? 'install' : 'check';
    const sequence = ++revision.current;
    setState({...state, status:action === 'install' ? 'downloading' : 'checking', progress:undefined});
    try {
      const next = await api[action]();
      if (sequence === revision.current) receive(next);
    } catch {
      if (sequence === revision.current) receive({...state, status:'error', error:'无法连接更新服务，请重试。'});
    } finally {
      running.current = null;
    }
  }
  return <>
    <UpdateAvailableContext.Provider value={!!state.version && !busy(state)}>{children}</UpdateAvailableContext.Provider>
    {api && <UpdateMenu state={state} opened={opened} onOpen={setOpened} onAction={run} />}
  </>;
}
