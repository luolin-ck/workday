import { Button, Popover, UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { Meeting } from '../../shared/types';
import type { MeetingActive } from '../../shared/meeting-records';
import { Hint, Modal, useAction } from '../shared/ui';
import { Icon, type IconName } from '../shared/icons';
import { elapsed, packGuide, useRecording } from './recording';

function Control({ label, icon, onClick, disabled }: { label: string; icon: IconName; onClick: () => void; disabled?: boolean }) {
  return <Hint label={label}>
    <UnstyledButton type="button" className="meeting-control" aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size="taskAction" />
    </UnstyledButton>
  </Hint>;
}

function RecordButton({ meeting }: { meeting: Meeting }) {
  const { state: { pack, active, autoMinutes }, request, settings, focus, focused } = useRecording();
  const [opened, setOpened] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const ready = pack.status === 'installed';
  const installing = pack.status === 'downloading' || pack.status === 'verifying';
  const guide = packGuide(pack);
  const hint = active ? '已有会议在录制' : ready ? (autoMinutes === false ? '录制并在本机转写' : '录制 · 会后将原文发给默认 API 模型整理纪要')
    : installing ? '查看安装进度' : '录制 · ' + guide.hint;

  useEffect(() => {
    if (!focus || focus.meeting.id !== meeting.id || focus.meeting.start !== meeting.start) return;
    button.current?.scrollIntoView({ block: 'nearest' });
    button.current?.focus({ preventScroll: true });
    focused();
  }, [focus, focused, meeting]);
  useEffect(() => {
    if (ready || active) setOpened(false);
  }, [ready, active]);

  return <Popover opened={opened} onChange={setOpened} position="bottom-end" width="min(294px, calc(100vw - 24px))"
    trapFocus returnFocus closeOnEscape closeOnClickOutside>
    <Hint label={hint}>
      <Popover.Target>
        <UnstyledButton type="button" ref={button} className="meeting-control" data-meeting-record={meeting.id}
          aria-label={hint} disabled={Boolean(active)} onClick={() => {
            if (ready) request(meeting);
            else if (installing) settings(meeting);
            else setOpened(value => !value);
          }}>
          <Icon name="record" size="taskAction" />
        </UnstyledButton>
      </Popover.Target>
    </Hint>
    <Popover.Dropdown className="meeting-install-guide">
      <strong>录制前{guide.hint}</strong>
      <p>{guide.message}</p>
      <div className="actions">
        <Button type="button" data-autofocus onClick={() => setOpened(false)}>{guide.dismiss}</Button>
        <Button type="button" className="primary" onClick={() => { setOpened(false); settings(meeting); }}>前往设置</Button>
      </div>
    </Popover.Dropdown>
  </Popover>;
}

export function MeetingShortcuts({ onAdd }: { onAdd: () => void }) {
  const { history } = useRecording();
  return <>
    <div className="task-add">
      <UnstyledButton type="button" aria-label="新增会议" aria-haspopup="dialog" onClick={onAdd}>
        <Icon name="plus" size="md" />新增会议
      </UnstyledButton>
    </div>
    <div className="meeting-actions"><Control label="会议记录" icon="history" onClick={history} /></div>
  </>;
}

function ViewText({ id }: { id: string }) {
  const { command } = useRecording();
  const { busy, run } = useAction();
  return <Control label="查看原文" icon="file" disabled={busy}
    onClick={() => void run(() => command({ type: 'open', id }))} />;
}

export function RecordingStatus({ active }: { active: MeetingActive }) {
  const state = {
    preparing: '准备中', recording: '录制中', paused: '已暂停收音',
    interrupted: '收音中断', finishing: '已停止收音 · 整理中'
  }[active.status];
  return <div className="recording-status" data-status={active.status}>
    <span>{state}</span>
    {active.device && active.status !== 'finishing' && <Hint label={active.device}><span className="recording-device">{active.device}</span></Hint>}
    {active.status === 'recording' && <meter min={0} max={1} value={active.level} aria-label="输入音量" />}
    {active.status !== 'preparing' && <time>{elapsed(active.durationMs)}</time>}
  </div>;
}

export type RecordingAction = 'cancelStart' | 'pause' | 'resume' | 'finish';

export function RecordingButtons({ active, busy, perform, check }: {
  active: MeetingActive; busy: boolean; perform: (type: RecordingAction) => void; check: () => void;
}) {
  if (active.status === 'preparing') return <Control label="取消准备" icon="x" disabled={busy} onClick={() => perform('cancelStart')} />;
  if (active.status === 'finishing') return null;
  return <>
    {active.status === 'recording' ? <Control label="暂停" icon="pause" disabled={busy} onClick={() => perform('pause')} />
      : active.status === 'interrupted' ? <Control label="检查输入" icon="play" disabled={busy} onClick={check} />
      : <Control label="继续" icon="play" disabled={busy} onClick={() => perform('resume')} />}
    <Control label="结束" icon="square" disabled={busy} onClick={() => perform('finish')} />
  </>;
}

export function RecordingControls({ active, view = false }: { active: MeetingActive; view?: boolean }) {
  const { command } = useRecording();
  const [error, setError] = useState('');
  const [check, setCheck] = useState(false);
  const { busy, run } = useAction(setError);
  const perform = (type: RecordingAction) =>
    void run(() => command({ type, id: active.id }));
  return <div className="meeting-actions">
    {view && active.status !== 'preparing' && <ViewText id={active.id} />}
    <RecordingButtons active={active} busy={busy} perform={perform} check={() => setCheck(true)} />
    {check && active.status === 'interrupted' && <Modal title="检查输入" submit="继续录制" confirmation
      onClose={() => setCheck(false)} onSubmit={() => command({ type: 'resume', id: active.id })}>
      <p>{active.message}</p><p>在「系统设置 → 声音 → 输入」确认当前麦克风。继续后将使用该设备收音。</p>
    </Modal>}
    {error && <Modal title="会议录制" onClose={() => setError('')}><p role="alert">{error}</p></Modal>}
  </div>;
}

export function MeetingTitlebar() {
  const { state: { active }, rowVisible, notice } = useRecording();
  if (!active || rowVisible) return notice || null;
  return <div className="meeting-titlebar" aria-label={active.title}>
    <RecordingStatus active={active} /><RecordingControls active={active} view />
  </div>;
}

export function MeetingRow({ meeting, time, active, onEdit }: { meeting: Meeting | null; time?: string; active: MeetingActive | null; onEdit?: () => void }) {
  const { state: { records }, showRow } = useRecording();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active || !row.current || !showRow) return;
    const observer = new IntersectionObserver(([entry]) => showRow(entry.intersectionRatio >= 0.95), { threshold: 0.95 });
    observer.observe(row.current);
    return () => { observer.disconnect(); showRow(false); };
  }, [active?.id, showRow]);
  const last = records.find(record => record.meetingId === meeting?.id);
  const title = meeting?.title ?? active?.title;
  const label = [time, title].filter(Boolean).join(' ');
  const content = <>
    {time && <span className="meeting-time">{time}</span>}
    <span className="meeting-title">{title}</span>
  </>;
  return <div ref={row} className="meeting-row" role="group" aria-label={label}>
    {onEdit && !active
      ? <Hint label={label + ' · 编辑会议'}><UnstyledButton type="button" className="meeting-label" aria-label={'编辑会议 ' + title}
          aria-haspopup="dialog" onClick={onEdit}>{content}</UnstyledButton></Hint>
      : <Hint label={label}><div className="meeting-label" tabIndex={0}>{content}</div></Hint>}
    {active && <RecordingStatus active={active} />}
    {active?.message && <span className="recording-message">{active.message}</span>}
    {active ? <RecordingControls active={active} view /> : <div className="meeting-actions">
      {last && <ViewText id={last.id} />}
      {meeting && <RecordButton meeting={meeting} />}
    </div>}
  </div>;
}
