import { Button, Popover, UnstyledButton } from '@mantine/core';
import { useEffect, useId, useRef, useState } from 'react';
import type { UpdateState } from '../../shared/updates';
import { Icon } from './icons';
import { WorkDayMark } from './workday-mark';
import './update-menu.css';

type Action = 'check' | 'install';
const busy = (state: UpdateState) => state.status === 'downloading' || state.status === 'installing';
const brand = <><WorkDayMark className="wordmark-logo" />WorkDay</>;

export function UpdateMenu({ state, opened, onOpen, onAction }: {
  state: UpdateState;
  opened: boolean;
  onOpen: (open: boolean) => void;
  onAction: (action: Action) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const { status, version, currentVersion } = state;
  const available = status === 'available';
  const failed = status === 'error';
  const canInstall = !!version && (available || failed);
  const working = busy(state);
  const progress = state.progress === undefined ? undefined : Math.min(100, Math.max(0, Math.round(state.progress)));
  const label = working ? '查看更新进度' : canInstall ? '查看更新' : '检查更新';
  const heading = {
    idle: 'WorkDay', checking: '正在检查更新', current: '已是最新版本',
    available: 'WorkDay ' + version + ' 可用', downloading: '正在下载 ' + (version ?? ''),
    installing: '正在安装更新', error: version ? '更新未完成' : '检查更新失败',
  }[status];
  function dismiss() {
    onOpen(false);
    trigger.current?.focus({preventScroll:true});
  }
  useEffect(() => {
    if (!opened) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      if (document.getElementById(id)?.contains(document.activeElement)) dismiss();
      else onOpen(false);
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [opened, onOpen, id]);
  return <Popover opened={opened} onChange={onOpen} position="bottom-start" width="var(--size-modelMenu)"
    withRoles={false} withinPortal={false} closeOnEscape={false} transitionProps={{duration:0}}>
    <Popover.Target>
      <UnstyledButton ref={trigger} type="button" className="wordmark update-trigger" aria-label={'WorkDay，' + label}
        title={'WorkDay ' + currentVersion + ' · ' + label} aria-expanded={opened} aria-controls={opened ? id : undefined}
        onClick={() => {
          onOpen(!opened);
          if (!opened && !working && !canInstall && status !== 'checking') onAction('check');
        }}>
        {brand}
        {working || canInstall
          ? <span className="update-hint">{working ? '更新中' : '新版本'}</span>
          : <Icon name="chevron-right" size="sm" className="update-chevron" />}
      </UnstyledButton>
    </Popover.Target>
    <Popover.Dropdown id={id} role="region" aria-label="WorkDay 更新" className="update-card">
      <div className="update-heading" role="status">
        <Icon name={failed ? 'triangle-alert' : status === 'current' ? 'check' : 'arrow-down'} size="md" />
        <strong>{heading}</strong>
        {status === 'downloading' && progress !== undefined && <span>{progress}%</span>}
      </div>
      {available && state.notes?.trim() && <div className="update-notes">{state.notes.trim()}</div>}
      {failed && state.error && <div className="update-error">{state.error}</div>}
      {status === 'downloading' && <progress aria-label="下载进度" value={progress} max={100} />}
      <div className="update-version">
        当前版本 {currentVersion}{failed && version && ' → ' + version}{(canInstall || working) && ' · 安装后自动重启'}
      </div>
      <div className="update-actions">
        <Button type="button" onClick={dismiss}>{canInstall ? '稍后' : '收起'}</Button>
        {canInstall ? <Button type="button" className="primary" onClick={() => onAction('install')}>
          {failed ? '重试更新' : '立即更新'}
        </Button> : !working && status !== 'checking' &&
          <Button type="button" onClick={() => onAction('check')}>{failed ? '重新检查' : '检查更新'}</Button>}
      </div>
    </Popover.Dropdown>
  </Popover>;
}

export function AppUpdates({ currentVersion }: {currentVersion:string}) {
  const api = window.workday.updates;
  const [state, setState] = useState<UpdateState>({status:'idle', currentVersion});
  const [opened, setOpened] = useState(false);
  const announced = useRef<string | undefined>(undefined);
  const revision = useRef(0);
  const lock = useRef(false);
  function receive(next: UpdateState) {
    revision.current++;
    setState(next);
    if (next.status === 'available' && next.version !== announced.current) {
      announced.current = next.version;
      setOpened(true);
    }
    if (next.status === 'error' && next.version) setOpened(true);
  }
  useEffect(() => {
    if (!api) return;
    const stop = api.subscribe(receive);
    const initial = revision.current;
    // A pushed release or a manual check can overtake the initial snapshot.
    void api.state().then(next => {
      if (initial === revision.current) receive(next);
    }).catch(() => { /* Manual checking remains available. */ });
    return () => { revision.current++; stop(); };
  }, [api]);
  async function run(action: Action) {
    if (!api || lock.current || busy(state) || state.status === 'checking') return;
    lock.current = true;
    const sequence = ++revision.current;
    setState({...state, status:action === 'check' ? 'checking' : 'downloading', progress:undefined});
    try {
      const next = await api[action]();
      if (sequence === revision.current) receive(next);
    } catch {
      receive({...state, status:'error', error:'无法连接更新服务，请重试。'});
    } finally {
      lock.current = false;
    }
  }
  if (!api) return <span className="wordmark">{brand}</span>;
  return <UpdateMenu state={state} opened={opened} onOpen={setOpened} onAction={run} />;
}
