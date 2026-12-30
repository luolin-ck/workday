import { UnstyledButton } from '@mantine/core';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MeetingActive, MeetingCommand, MeetingState } from '../../shared/meeting-records';
import type { MenubarSnapshot } from '../../shared/menubar';
import { Hint } from '../shared/ui';
import { Icon } from '../shared/icons';
import { useMenuListFade } from '../calendar/menubar-scroll';
import { elapsed, initialState, packGuide } from './recording';
import { RecordingButtons, RecordingStatus } from './MeetingRow';

type ScheduledMeeting = MenubarSnapshot['meetings']['items'][number];

export function menuRecordingState(state: MeetingState, hidden: boolean, previous?: MeetingState): MeetingState {
  const latest = previous && previous.revision > state.revision ? previous : state;
  const { active } = latest;
  if (hidden || !active || active.status === 'finishing') {
    return { ...latest, preview: undefined, active: active && { ...active, partial: '' } };
  }
  // A level update can arrive before the response to the initial request on hover.
  if (latest !== state) {
    return !latest.preview && state.preview && active.id === state.active?.id
      ? { ...latest, preview: state.preview } : latest;
  }
  if (state.preview !== null) return state;
  return { ...state, preview: previous?.active?.id === active.id ? previous.preview : undefined };
}

export function useMenuRecording() {
  const [state, setState] = useState(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  function receive(next: MeetingState) {
    setState(last => menuRecordingState(next, document.hidden, last));
  }
  useEffect(() => {
    const bridge = window.workdayMenubar?.meetings;
    if (!bridge) return;
    // Keep the current session ready for the next hover without retaining hidden speech.
    const off = bridge.subscribe(receive);
    async function refresh() {
      if (!bridge) return;
      setError('');
      try {
        const response = await bridge.command({ type: 'state' });
        if (response.ok) receive(response.value);
        else setError(response.error.message);
      } catch { setError('无法读取录制状态。'); }
    }
    function visibility() {
      if (document.hidden) setState(last => menuRecordingState(last, true));
      else void refresh();
    }
    void refresh();
    document.addEventListener('visibilitychange', visibility);
    return () => { off(); document.removeEventListener('visibilitychange', visibility); };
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
  return { active: state.active, pack: state.pack, preview: state.preview, autoMinutes: state.autoMinutes, busy, error, send };
}

export type MenuRecording = ReturnType<typeof useMenuRecording>;

export function MenuRecordButton({ recording, meeting }: { recording?: MenuRecording; meeting: ScheduledMeeting }) {
  const label = '录制 ' + meeting.title;
  const hint = recording?.active ? '已有会议在录制' : recording?.pack.status === 'installed'
    ? (recording.autoMinutes === false ? '录制并在本机转写' : '录制 · 会后将原文发给默认 API 模型整理纪要')
    : '录制 · ' + packGuide(recording?.pack ?? initialState.pack).hint;
  return <Hint label={hint}>
    <UnstyledButton type="button" aria-label={label} className="meeting-control" data-record-meeting={meeting.id}
      disabled={Boolean(recording?.active || recording?.busy)}
      onClick={() => void recording?.send({ type: 'show', meeting: {
        ...meeting, startDate: meeting.allDay ? meeting.start.slice(0,10) : null,
        endDate: meeting.allDay ? meeting.end.slice(0,10) : null
      } })}>
      <Icon name="record" size="taskAction" />
    </UnstyledButton>
  </Hint>;
}

const SpeakerLines = memo(function SpeakerLines({ lines }: { lines: NonNullable<MeetingState['preview']> }) {
  return <ol>{lines.map(({ id, startMs, speaker, text }) =>
    <li key={id}><time>{elapsed(startMs)}</time><span>{speaker}</span><span>{text}</span></li>
  )}</ol>;
});

export function MenuRecordingBar({ active, recording }: { active: MeetingActive; recording: MenuRecording }) {
  const [checking, setChecking] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const { fade, measure, refresh } = useMenuListFade(scroll, following);
  const preview = recording.preview;
  const partial = active.status === 'recording' ? active.partial : '';
  useLayoutEffect(() => {
    if (!preview && !partial) setFollowing(true);
    refresh();
  }, [preview, partial, active.status, active.message, refresh]);
  useEffect(() => {
    if (active.status !== 'interrupted') setChecking(false);
    const reset = () => { if (document.hidden) setChecking(false); };
    document.addEventListener('visibilitychange', reset);
    return () => document.removeEventListener('visibilitychange', reset);
  }, [active.status]);
  return <section className="menubar-recorder" aria-label="会议录制">
    <header>
      <strong title={active.title}>{active.title}</strong>
      {(active.status === 'recording' || active.status === 'paused') && <label>发言人数
        <select aria-label="实际发言人数" value={active.speakerCount ?? 0} disabled={recording.busy}
          onChange={event => void recording.send({ type: 'speakerCount', id: active.id, count: Number(event.currentTarget.value) })}>
          {Array.from({ length: 9 }, (_, n) => <option key={n} value={n}>{n ? n + ' 人' : '自动'}</option>)}
        </select>
      </label>}
    </header>
    <div className="menubar-recording-controls">
      <RecordingStatus active={active} />
      <div className="meeting-actions">
        {!following && <UnstyledButton className="menubar-latest" type="button"
          onClick={() => setFollowing(true)}>回到最新</UnstyledButton>}
        <RecordingButtons active={active} busy={recording.busy} check={() => setChecking(true)}
          perform={type => void recording.send({ type, id: active.id })} />
      </div>
    </div>
    {checking && active.status === 'interrupted' ? <div className="menubar-input-check">
      <span>请在系统设置中确认当前麦克风。</span>
      <button type="button" onClick={() => setChecking(false)}>取消</button>
      <button type="button" disabled={recording.busy} onClick={() => void recording.send({ type: 'resume', id: active.id })}>继续录制</button>
    </div> : active.message && <span role="status" title={active.message}>{active.message}</span>}
    {recording.error && <span role="alert">{recording.error}</span>}
    <div className="menubar-preview" ref={scroll} aria-label="实时转写" role="region" tabIndex={0} data-fade={fade}
      onScroll={({ currentTarget: view }) => {
        measure();
        setFollowing(view.scrollHeight - view.clientHeight - view.scrollTop < 16);
      }}>
      {preview?.length ? <SpeakerLines lines={preview} /> : null}
      {partial && <p className="menubar-partial"><span>识别中</span>{partial}</p>}
      {!preview?.length && !partial && <p>{active.status === 'recording' ? '等待发言…'
        : active.status === 'preparing' ? '正在准备转写…' : '暂无发言'}</p>}
    </div>
  </section>;
}
