import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Textarea } from '@mantine/core';
import type { Meeting } from '../../shared/types';
import type { MeetingCommand, MeetingState } from '../../shared/meeting-records';
import { InputError, Modal, localDate, useApp, type Page } from '../shared/ui';
import { initialState, packGuide, RecordingContext, type MeetingOrigin } from './recording';
import { MeetingHistory, Transcript } from './Transcript';

export { MeetingTitlebar } from './MeetingRow';

type Request = MeetingOrigin & { needsSetup: boolean };

export function MeetingProvider({ children, page, date }: { children: ReactNode; page: Page; date: string }) {
  const { go, openDay } = useApp();
  const [state, setState] = useState(initialState);
  const [history, setHistory] = useState(false);
  const [request, setRequest] = useState<Request | null>(null);
  const [origin, setOrigin] = useState<MeetingOrigin | null>(null);
  const [focus, setFocus] = useState<MeetingOrigin | null>(null);
  const [failure, setFailure] = useState('');
  const [note, setNote] = useState<string>();
  const [rowVisible, showRow] = useState(false);
  const [dismissed, setDismissed] = useState('');
  const { active, pack, detail } = state;

  const latest = useRef(initialState);
  const receive = useCallback((next: MeetingState) => {
    if (next.revision < latest.current.revision) return;
    latest.current = next;
    setState(next);
    if (next.active) setRequest(null);
    if (next.detail) setHistory(false);
  }, []);
  const command = useCallback(async (cmd: MeetingCommand) => {
    const bridge = window.workday.meetings;
    if (!bridge) throw new InputError('当前版本无法使用会议转写。');
    const result = await bridge.command(cmd);
    if (!result.ok) throw new InputError(result.error.message);
    receive(result.value);
  }, [receive]);

  useEffect(() => {
    const bridge = window.workday.meetings;
    if (!bridge) return;
    const unsubscribe = bridge.subscribe(receive);
    const stopActivity = bridge.onActivity?.((revision, active) => {
      const state = latest.current;
      if (state.active?.id === active.id) receive({ ...state, revision, active });
    });
    const initialized = command({ type: 'state' }).catch(e => setFailure(e.message));
    let mounted = true;
    const off = bridge.onOpen(async meeting => {
      await initialized;
      if (!mounted || latest.current.active) return;
      setHistory(false);
      setRequest({ meeting, date: meeting?.startDate ?? localDate(meeting ? new Date(meeting.start) : new Date()),
        needsSetup: latest.current.pack.status !== 'installed' });
    });
    return () => { mounted = false; unsubscribe(); stopActivity?.(); off(); };
  }, [command, receive]);

  useEffect(() => {
    if (!state.error) setDismissed('');
  }, [state.error]);
  useEffect(() => {
    if (!focus) return;
    const timeout = setTimeout(() => setFocus(null), 8000);
    return () => clearTimeout(timeout);
  }, [focus]);

  function settings(source: MeetingOrigin) {
    setRequest(null);
    setOrigin(source);
    go('设置', 'meetingPack');
  }
  function back() {
    if (!origin) return;
    setOrigin(null);
    setFocus(origin);
    openDay?.(origin.date);
  }

  // An installation finishing while the prompt is open cannot turn "Settings" into "Start".
  const ready = !request?.needsSetup && pack.status === 'installed';
  const guide = packGuide(pack);
  const error = failure || (state.error !== dismissed ? state.error : '');
  return <RecordingContext.Provider value={{
    state, command, rowVisible: page === 'Home' && rowVisible, showRow,
    history: () => setHistory(true), request: meeting => setRequest({ meeting, date, needsSetup: pack.status !== 'installed' }),
    settings: meeting => settings({ meeting, date }), back: origin ? back : null,
    focus: page === 'Home' && focus?.date === date ? focus : null, focused: () => setFocus(null)
  }}>
    {children}
    {history && !detail && <MeetingHistory onClose={() => setHistory(false)} />}
    {detail && <Transcript key={detail.id} record={detail}
      onClose={() => void command({ type: 'open', id: null }).catch(e => setFailure(e.message))} />}
    {request && !active && <Modal confirmation title={ready ? '开始录制？' : '录制前' + guide.hint}
      submit={ready ? '开始录制' : '前往设置'} closeLabel={ready ? '取消' : guide.dismiss}
      onClose={() => setRequest(null)} onSubmit={async () => {
        if (!ready) {
          if (detail) await command({ type: 'open', id: null });
          settings(request);
          return;
        }
        await command({ type: 'start', meeting: request.meeting });
      }}>
      {ready ? <>
        <p>{request.meeting?.title ?? '临时会议'}</p>
        <p>使用系统当前麦克风在本机转写。戴耳机可能听不到对方。只保存文字，不能回放。</p>
        <p className="muted">请先告知参会人并取得同意。会议软件静音或离会后，WorkDay 仍会收音。</p>
      </> : <p>{guide.message}</p>}
    </Modal>}
    {error && !detail && !request && <Modal title={note === undefined ? '会议转写' : '写手记'}
      onClose={() => { setNote(undefined); setDismissed(state.error ?? ''); setFailure(''); }}
      onSubmit={note === undefined ? undefined : async () => { await command({ type:'saveNote', text:note }); setNote(undefined); }}
      submitDisabled={!note?.trim()}
      footerActions={note === undefined && !active && !failure && <>
        <Button type="button" onClick={() => setNote('')}>写手记</Button>
        {pack.status === 'failed' && <Button type="button" onClick={()=>{
          setDismissed(state.error ?? ''); go('设置', 'meetingPack');
        }}>前往设置</Button>}
      </>}>
      {note === undefined ? <p role="alert">{error}</p>
        : <Textarea aria-label="手记" value={note} minRows={4} autosize onChange={e=>setNote(e.currentTarget.value)} />}
    </Modal>}
  </RecordingContext.Provider>;
}
