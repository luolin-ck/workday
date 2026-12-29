import { UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { MeetingActive, MeetingCommand, MeetingState } from '../../shared/meeting-records';
import type { MenubarSnapshot } from '../../shared/menubar';
import { Hint } from '../shared/ui';
import { Icon } from '../shared/icons';
import { initialState, packGuide } from './recording';
import { RecordingButtons, RecordingStatus } from './MeetingRow';

type ScheduledMeeting = MenubarSnapshot['meetings']['items'][number];

export function useMenuRecording() {
  const [state, setState] = useState(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  function receive(next: MeetingState) {
    setState(last => next.revision >= last.revision ? next : last);
  }
  useEffect(() => {
    const bridge = window.workdayMenubar?.meetings;
    if (!bridge) return;
    const off = bridge.subscribe(next => { if (!document.hidden) receive(next); });
    async function refresh() {
      if (document.hidden || !bridge) return;
      setError('');
      try {
        const response = await bridge.command({ type: 'state' });
        if (response.ok) receive(response.value);
        else setError(response.error.message);
      } catch { setError('无法读取录制状态。'); }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { off(); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  async function send(cmd: MeetingCommand) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await window.workdayMenubar?.meetings?.command(cmd);
      if (!result) setError('当前版本无法使用会议转写。');
      else if (result.ok) receive(result.value);
      else setError(result.error.message);
    } catch { setError('操作失败，请重试。'); }
    finally { pending.current = false; setBusy(false); }
  }
  return { active: state.active, pack: state.pack, busy, error, send };
}

export type MenuRecording = ReturnType<typeof useMenuRecording>;

export function MenuRecordButton({ recording, meeting }: { recording?: MenuRecording; meeting?: ScheduledMeeting }) {
  const label = meeting ? '录制 ' + meeting.title : '录制临时会议';
  const hint = recording?.active ? '已有会议在录制' : [
    meeting ? '录制' : label, recording?.pack?.status === 'installed' ? '只保存文字' : packGuide(recording?.pack ?? initialState.pack).hint
  ].join(' · ');
  return <Hint label={hint}>
    <UnstyledButton type="button" aria-label={label} className="meeting-control" data-record-meeting={meeting?.id}
      disabled={Boolean(recording?.active || recording?.busy)}
      onClick={() => void recording?.send({ type: 'show', meeting: meeting ? {
        ...meeting, startDate: meeting.allDay ? meeting.start.slice(0,10) : null,
        endDate: meeting.allDay ? meeting.end.slice(0,10) : null
      } : null })}>
      <Icon name="record" size="taskAction" />
    </UnstyledButton>
  </Hint>;
}

export function MenuRecordingBar({ active, recording }: { active: MeetingActive; recording: MenuRecording }) {
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (active.status !== 'interrupted') setChecking(false);
    const reset = () => { if (document.hidden) setChecking(false); };
    document.addEventListener('visibilitychange', reset);
    return () => document.removeEventListener('visibilitychange', reset);
  }, [active.status]);
  return <div className="menubar-recorder">
    <span title={active.title}>{active.title}</span>
    <RecordingStatus active={active} />
    <div className="meeting-actions">
      <RecordingButtons active={active} busy={recording.busy} check={() => setChecking(true)}
        perform={type => void recording.send({ type, id: active.id })} />
    </div>
    {checking && active.status === 'interrupted' ? <div className="menubar-input-check">
      <span>请在系统设置中确认当前麦克风。</span>
      <button type="button" onClick={() => setChecking(false)}>取消</button>
      <button type="button" disabled={recording.busy} onClick={() => void recording.send({ type: 'resume', id: active.id })}>继续录制</button>
    </div> : active.message && <span role="status" title={active.message}>{active.message}</span>}
  </div>;
}
