import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Textarea } from '@mantine/core';
import type { Meeting } from '../../shared/types';
import type { MeetingCommand, MeetingState } from '../../shared/meeting-records';
import { InputError, Modal, localDate, useApp, type Page } from '../shared/ui';
import { initialState, packGuide, RecordingContext, type MeetingOrigin } from './recording';
import { MeetingHistory, Transcript } from './Transcript';

export { MeetingTitlebar } from './MeetingRow';

export function MeetingProvider({ children, page, date }: { children: ReactNode; page: Page; date: string }) {
  const { go, openDay } = useApp();
  const [state, setState] = useState(initialState);
  const [history, setHistory] = useState(false);
  const [setup, setSetup] = useState<MeetingOrigin | null>(null);
  const [origin, setOrigin] = useState<MeetingOrigin | null>(null);
  const [focus, setFocus] = useState<MeetingOrigin | null>(null);
  const [failure, setFailure] = useState('');
  const [note, setNote] = useState<string>();
  const [rowVisible, showRow] = useState(false);
  const [dismissed, setDismissed] = useState('');
  const { active, pack, detail } = state;

  const latest = useRef(initialState);
  const starting = useRef(false);
  const receive = useCallback((next: MeetingState) => {
    if (next.revision < latest.current.revision) return;
    latest.current = next;
    setState(next);
    if (next.active || next.pack.status === 'installed') setSetup(null);
    if (next.detail) setHistory(false);
  }, []);
  const command = useCallback(async (cmd: MeetingCommand) => {
    const bridge = window.workday.meetings;
    if (!bridge) throw new InputError('当前版本无法使用会议转写。');
    const result = await bridge.command(cmd);
    if (!result.ok) throw new InputError(result.error.message);
    receive(result.value);
  }, [receive]);

  // Only a record-button action starts capture. Installing the pack or
  // returning to the calendar never replays an earlier request.
  const record = useCallback(async (meeting: Meeting | null) => {
    if (starting.current || latest.current.active || latest.current.pack.status !== 'installed') return;
    starting.current = true;
    try {
      await command({ type: 'start', meeting });
    } catch (error) {
      setFailure(error instanceof InputError ? error.message : '无法开始录制，请重试。');
    } finally {
      starting.current = false;
    }
  }, [command]);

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
      if (latest.current.pack.status === 'installed') return record(meeting);
      setSetup({ meeting, date: meeting?.startDate ?? localDate(meeting ? new Date(meeting.start) : new Date()) });
    });
    return () => { mounted = false; unsubscribe(); stopActivity?.(); off(); };
  }, [command, receive, record]);

  useEffect(() => {
    if (!state.error) setDismissed('');
  }, [state.error]);
  useEffect(() => {
    if (!focus) return;
    const timeout = setTimeout(() => setFocus(null), 8000);
    return () => clearTimeout(timeout);
  }, [focus]);

  function settings(source: MeetingOrigin) {
    setSetup(null);
    setOrigin(source);
    go('设置', 'meetingPack');
  }
  function back() {
    if (!origin) return;
    setOrigin(null);
    setFocus(origin);
    openDay?.(origin.date);
  }

  const guide = packGuide(pack);
  const error = failure || (state.error !== dismissed ? state.error : '');
  return <RecordingContext.Provider value={{
    state, command, rowVisible: page === 'Home' && rowVisible, showRow,
    history: () => setHistory(true), request: record,
    settings: meeting => settings({ meeting, date }), back: origin ? back : null,
    focus: page === 'Home' && focus?.date === date ? focus : null, focused: () => setFocus(null)
  }}>
    {children}
    {history && !detail && <MeetingHistory onClose={() => setHistory(false)} />}
    {detail && <Transcript key={detail.id} record={detail}
      onClose={() => void command({ type: 'open', id: null }).catch(e => setFailure(e.message))} />}
    {setup && !active && <Modal confirmation title={'录制前' + guide.hint}
      submit="前往设置" closeLabel={guide.dismiss}
      onClose={() => setSetup(null)} onSubmit={async () => {
        if (detail) await command({ type: 'open', id: null });
        settings(setup);
      }}>
      <p>{guide.message}</p>
    </Modal>}
    {error && !detail && !setup && <Modal title={note === undefined ? '会议转写' : '写手记'}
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
