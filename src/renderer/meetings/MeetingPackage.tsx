import { Button, Switch } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { MeetingPack } from '../../shared/meeting-records';
import { Modal, useAction } from '../shared/ui';
import { packSize, useRecording } from './recording';

export function packageStatus(pack: MeetingPack) {
  if (pack.status === 'downloading' && pack.total) {
    const percent = Math.min(100, Math.floor(pack.bytes / pack.total * 100));
    return '下载中 ' + percent + '% · ' + packSize(pack, true);
  }
  const status = {
    absent: '未安装', outdated: pack.error ? '更新失败' : '待更新', downloading: '下载中', verifying: '校验中',
    installed: '已安装', removing: '移除中', failed: '安装失败', unsupported: '当前设备不支持'
  }[pack.status];
  return [status, packSize(pack)].filter(Boolean).join(' · ');
}

export function MeetingPackage({ focused }: { focused: boolean }) {
  const { state: { pack, active, autoMinutes = true }, command, back } = useRecording();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const { busy, run } = useAction(setError);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focused) return;
    const node = section.current;
    node?.scrollIntoView({ block: 'nearest' });
    const action = node?.querySelector<HTMLButtonElement>('button.primary:enabled')
      ?? node?.querySelector<HTMLButtonElement>('button:enabled');
    (action ?? node)?.focus({ preventScroll: true });
  }, [focused]);
  const installed = pack.status === 'installed';
  const outdated = pack.status === 'outdated';
  const installing = pack.status === 'downloading';
  const disabled = busy || pack.status === 'unsupported' || Boolean(active);
  return <section className="system-meeting-pack" ref={section} tabIndex={-1} aria-label="可选功能包">
    <h2>可选功能包</h2>
    <div className="meeting-pack-row">
      <div><strong>会议转写</strong><div className="muted" role="status"
        title={installed ? '版本 ' + pack.version : undefined}>{packageStatus(pack)}</div></div>
      {back && <Button type="button" onClick={back}>返回原会议</Button>}
      {(installed || outdated) && <Button type="button" disabled={disabled} title={active ? '请先结束当前录制' : undefined}
        onClick={() => setRemoving(true)}>移除</Button>}
      {(installing || outdated || pack.status === 'absent' || pack.status === 'failed') && <Button type="button"
        className={installing ? undefined : 'primary'} disabled={disabled}
        onClick={() => void run(() => command({ type: installing ? 'cancelInstall' : 'install' }))}>
        {installing ? '取消' : pack.error || pack.status === 'failed' ? '重试' : outdated ? '更新' : '下载并安装'}
      </Button>}
    </div>
    {(installed || active) && <div className="meeting-pack-row">
      <div>
        <strong><label htmlFor="auto-minutes">会后自动整理纪要</label></strong>
        <span id="auto-minutes-note" className="muted">结束后将转写文字和匿名编号发给默认 API 对话模型。</span>
      </div>
      <Switch id="auto-minutes" aria-describedby="auto-minutes-note" size="sm" color="var(--accent)"
        checked={autoMinutes} disabled={busy || (!!active && !autoMinutes)}
        onChange={() => void run(() => command({type:'autoMinutes', enabled:!autoMinutes}))} />
    </div>}
    {(error || pack.error) && <p className="error" role="alert">{error || pack.error}</p>}
    {removing && <Modal title="移除会议转写包？" confirmation submit="移除" submitDisabled={Boolean(active)}
      onClose={() => setRemoving(false)} onSubmit={() => command({ type: 'remove' })}>
      <p>{installed && '可释放' + packSize(pack) + '，'}保留已有原文、手记和纪要。下次录制需重新下载。</p>
    </Modal>}
  </section>;
}
