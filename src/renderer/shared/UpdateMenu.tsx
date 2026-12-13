import { ActionIcon, Button } from '@mantine/core';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { UpdateState } from '../../shared/updates';
import { Icon } from './icons';
import { WorkDayMark } from './workday-mark';
import './update-menu.css';

type Action = 'check' | 'install';
const busy = (state: UpdateState) => state.status === 'downloading' || state.status === 'installing';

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
  const heading = {
    idle: 'WorkDay', checking: '正在检查更新', current: '已是最新版本',
    available: 'WorkDay ' + version + ' 可用', downloading: '正在下载 ' + (version ?? ''),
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
      <div role="status">
        <strong>{heading}</strong>
        {status === 'downloading' && progress !== undefined && <span> {progress}%</span>}
        <div className="update-version">
          当前版本 {currentVersion}{failed && version && ' → ' + version}{(canInstall || working) && ' · 安装后自动重启'}
        </div>
      </div>
      <ActionIcon type="button" aria-label="关闭更新提示" onClick={() => onOpen(false)}>
        <Icon name="x" size="sm" />
      </ActionIcon>
    </div>
    {available && state.notes?.trim() && <div className="update-notes">{state.notes.trim()}</div>}
    {failed && state.error && <div className="update-error">{state.error}</div>}
    {status === 'downloading' && <progress aria-label="下载进度" value={progress} max={100} />}
    <div className="update-actions">
      <Button type="button" onClick={() => onOpen(false)}>{canInstall ? '稍后' : '收起'}</Button>
      {canInstall ? <Button type="button" className="primary" onClick={() => onAction('install')}>
        {failed ? '重试更新' : '立即更新'}
      </Button> : !working && status !== 'checking' &&
        <Button type="button" onClick={() => onAction('check')}>{failed ? '重新检查' : '检查更新'}</Button>}
    </div>
  </section>;
}

export function AppUpdates({ currentVersion }: {currentVersion:string}) {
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
      // Manual checks open the card immediately. Respect a dismissal while waiting.
      if (!running.current) setOpened(true);
    }
    if (next.status === 'error' && next.version && running.current !== 'check') setOpened(true);
  }
  const manualCheck = useEffectEvent(() => {
    setOpened(true);
    void run('check');
  });
  useEffect(() => {
    if (!api) return;
    const check = () => manualCheck();
    window.addEventListener('workday:check-updates', check);
    const stop = api.subscribe(receive);
    const initial = revision.current;
    // A pushed release or a manual check can overtake the initial snapshot.
    void api.state().then(next => {
      if (initial === revision.current) receive(next);
    }).catch(() => { /* Manual checking remains available. */ });
    return () => {
      revision.current++;
      stop();
      window.removeEventListener('workday:check-updates', check);
    };
  }, [api]);
  async function run(action: Action) {
    if (!api || running.current || busy(state) || state.status === 'checking') return;
    running.current = action;
    const sequence = ++revision.current;
    setState({...state, status:action === 'check' ? 'checking' : 'downloading', progress:undefined});
    try {
      const next = await api[action]();
      if (sequence === revision.current) receive(next);
    } catch {
      receive({...state, status:'error', error:'无法连接更新服务，请重试。'});
    } finally {
      running.current = null;
    }
  }
  if (!api) return null;
  return <UpdateMenu state={state} opened={opened} onOpen={setOpened} onAction={run} />;
}
