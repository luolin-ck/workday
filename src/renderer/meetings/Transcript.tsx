import { Button, NativeSelect, Textarea, TextInput, UnstyledButton } from '@mantine/core';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MeetingRecord, MeetingTurn } from '../../shared/meeting-records';
import { Field, Hint, InputError, Modal, stamp, useAction, useApp } from '../shared/ui';
import { Icon } from '../shared/icons';
import { RecordingControls, RecordingStatus } from './MeetingRow';
import { MinutesDocument } from './MinutesDocument';
import { elapsed, useRecording } from './recording';
import { recordingOffsets } from '../../shared/meeting-time';
import { batchSize, correctionOptions, displayedTurns, speakerName, summaryTarget, transcriptPage } from './transcript-model';

export function MeetingHistory({ onClose }: { onClose: () => void }) {
  const { state: { records, active }, command } = useRecording();
  const [error, setError] = useState('');
  const { busy, run } = useAction(setError);
  return <Modal title="会议记录" onClose={onClose}>
    {error && <p role="alert" className="error">{error}</p>}
    {!records.length && <p className="muted">暂无会议记录</p>}
    {records.map(record => <UnstyledButton type="button" key={record.id} className="meeting-history-row"
      disabled={busy} onClick={() => void run(() => command({ type: 'open', id: record.id }))}>
      <strong>{record.title}</strong>
      <span>{stamp(record.startedAt)} · {record.endedAt ? elapsed(record.durationMs)
        : active?.id === record.id && active.status === 'finishing' ? '已停止收音 · 整理中' : '进行中'}</span>
    </UnstyledButton>)}
  </Modal>;
}

type Edit = { turn: MeetingTurn; name: string; all: boolean };

function EditTurn({ record, edit, close }: { record: MeetingRecord; edit: Edit; close: () => void }) {
  const { command } = useRecording();
  const { turn, all } = edit;
  const [name, setName] = useState(edit.name);
  const [text, setText] = useState(turn.text);
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState<'split' | 'merge' | null>(null);
  const [version] = useState(record.version);
  const speech = turn.kind === 'speech';
  const changedSpeaker = name.trim() !== edit.name;
  const changedText = text.trim() !== turn.text || turn.uncertain;
  const { at, next } = correctionOptions(record, turn, text, cursor);
  const unchanged = name === edit.name && text === turn.text && version === record.version;
  const disabled = mode ? !unchanged || (mode === 'merge' ? !next : !at)
    : (speech && !name.trim()) || !text.trim() || (!changedSpeaker && (all || !changedText));
  async function submit() {
    // Newly transcribed sentences can advance the version while this dialog is open.
    const current = record.turns.find(t => t.id === turn.id);
    if (!current || current.text !== turn.text || current.speaker !== turn.speaker || speakerName(record, current) !== edit.name) {
      throw new InputError('这句话已有修改，请关闭后重新编辑。');
    }
    const base = { id: record.id, version: record.version };
    if (all) return command({ ...base, type: 'rename', speaker: turn.speaker, name: name.trim() });
    if (mode === 'merge' && unchanged && next) return command({ ...base, type: 'merge', turnId: turn.id });
    if (mode === 'split' && unchanged && at) return command({ ...base, type: 'split', turnId: turn.id, at });
    if (mode) throw new InputError('请重新确认要修改的原句。');
    return command({ ...base, type: 'revise', turnId: turn.id, text: text.trim(),
      ...(changedSpeaker ? { speaker: name.trim() } : {}) });
  }
  return <Modal title={all ? '更改本场发言人姓名' : speech ? '修订这句话' : '编辑手记'}
    submit={mode === 'split' ? '确认拆分' : mode === 'merge' ? '确认合并' : '保存'}
    onClose={close} onSubmit={submit} submitDisabled={disabled}>
    {speech && <Field label={all ? '本场同一发言人' : '仅这句话的发言人'}>
      <TextInput maxLength={120} value={name} onChange={e => { setName(e.currentTarget.value); setMode(null); }} />
    </Field>}
    {!all && <Field label="内容">
      <Textarea autosize minRows={3} maxRows={10} maxLength={10000} value={text}
        onSelect={e => {
          const { selectionStart, selectionEnd } = e.currentTarget;
          setCursor(selectionStart === selectionEnd ? selectionStart : 0);
        }}
        onChange={e => { setText(e.currentTarget.value); setMode(null); }} />
    </Field>}
    {!all && speech && record.endedAt && <div className="transcript-correction">
      {unchanged ? <>
        <div className="transcript-meta">
          <UnstyledButton type="button" aria-pressed={mode === 'split'} disabled={!at}
            onClick={() => setMode(mode === 'split' ? null : 'split')}>从光标处拆分</UnstyledButton>
          {next && <UnstyledButton type="button" aria-pressed={mode === 'merge'}
            onClick={() => setMode(mode === 'merge' ? null : 'merge')}>合并下一句</UnstyledButton>}
        </div>
        {mode === 'merge' && next && <p>将下一句「{next.text}」并入本句，沿用首句发言人「{edit.name}」。</p>}
        {mode === 'split' && at && <p>拆成两句「{text.slice(0, at).trim()}」和「{text.slice(at).trim()}」。</p>}
      </> : <p className="muted">请保存修改后再拆分或合并。</p>}
    </div>}
    {!all && turn.original && <p className="muted">初稿　{turn.original}</p>}
  </Modal>;
}

function SummaryConsent({ record, close, onStart }: { record: MeetingRecord; close: () => void; onStart: () => void }) {
  const { state } = useApp();
  const { command } = useRecording();
  const [target] = useState(() => summaryTarget(state.sources, state.defaultModel));
  const [version] = useState(record.version);
  if (!target) return <Modal title="需要默认对话模型" onClose={close}>
    <p>请在「设置 → 模型 → 默认模型」选择已启用的 API 对话模型。原文和已有记录可继续查看。</p>
  </Modal>;
  return <Modal title="发送转写文字整理纪要？" confirmation submit="发送并整理" onClose={close}
    onSubmit={async () => {
      await command({ type: 'summarize', id: record.id, version, model: target.model, configVersion: target.configVersion });
      onStart();
    }}>
    <p>{target.source} · {target.name}{target.name !== target.model.modelId && '（' + target.model.modelId + '）'}</p>
    <p>仅发送本场原文和匿名发言人编号。原话可能包含姓名，不发送录音、手记、日程或姓名表。</p>
    <p className="muted">请确认有权发送原文。{record.minutes.length > 0 && '生成成功后会替换现有内容。'}</p>
  </Modal>;
}

type View = '原文' | '纪要';
const speakerCounts = Array.from({ length: 9 }, (_, n) => ({ value: String(n), label: n ? n + ' 人' : '自动' }));

export function Transcript({ record, onClose }: { record: MeetingRecord; onClose: () => void }) {
  const { state: { active, error }, command } = useRecording();
  const current = active?.id === record.id ? active : null;
  const partial = current?.status === 'recording' ? current.partial : '';
  const offsets = useMemo(() => recordingOffsets(record), [record]);
  function timeOf(turn: MeetingTurn) {
    const time = elapsed(offsets.get(turn.id) ?? 0);
    return turn.kind === 'gap' && turn.endMs > turn.startMs
      ? time + ' · 间隔 ' + elapsed(turn.endMs - turn.startMs) : time;
  }
  const speeches = record.turns.filter(turn => turn.kind === 'speech');
  const summaryLabel = record.generating ? '整理中…' : record.minutesError ? '重试整理'
    : record.minutes[0]?.kind === '概览' ? '重新整理' : 'AI 整理纪要';
  const [view, setView] = useState<View>(() => record.endedAt && (speeches.length || record.minutes.length) ? '纪要' : '原文');
  const [query, setQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<{ id: string; endedAt: string | null }>();
  const countAction = useAction();
  const [target, setTarget] = useState<string>();
  const [selected, setSelected] = useState<number>();
  const [edit, setEdit] = useState<Edit>();
  const [dialog, setDialog] = useState<'delete' | 'summarize' | 'note'>();
  const [note, setNote] = useState('');
  const [offset, setOffset] = useState<number | null>(current ? null : 0);
  const closeDialog = () => setDialog(undefined);
  const speakers = new Set(speeches.map(turn => turn.speaker));
  // A live speaker number may disappear or belong to someone else after final analysis.
  const speaker = speakerFilter && speakerFilter.endedAt === record.endedAt && speakers.has(speakerFilter.id)
    ? speakerFilter.id : '';
  const turns = displayedTurns(record, query, speaker, target);
  const page = transcriptPage(turns, offset, target);
  const live = Boolean(current && !query && !speaker && !target);
  const gaps = record.turns.filter(turn => turn.kind === 'gap');
  const positions = useRef({ transcript: 0, restore: false });
  const original = useRef<HTMLDivElement>(null);
  // The modal portal can mount after the reader's first layout effect.
  const attachOriginal = useCallback((element: HTMLDivElement | null) => {
    original.current = element;
    if (element && live && offset === null) element.scrollTop = element.scrollHeight;
  }, [live, offset]);
  const minutes = useRef<HTMLDivElement>(null);
  const originalVisible = view === '原文';
  const citations = new Map<string, number[]>();
  record.minutes.forEach((minute, index) => minute.turnIds.forEach(id => {
    citations.set(id, [...(citations.get(id) ?? []), index]);
  }));

  // Keep a reader's location across page changes, filtered searches and citation visits.
  useLayoutEffect(() => {
    const el = original.current;
    if (!el || !originalVisible || target) return;
    if (live && offset === null) el.scrollTop = el.scrollHeight;
    else if (positions.current.restore) el.scrollTop = positions.current.transcript;
    positions.current.restore = false;
  }, [originalVisible, target, query, speaker, partial, record.turns.length, offset, live]);
  useLayoutEffect(() => {
    if (originalVisible && target) original.current?.querySelector('[data-highlight]')?.scrollIntoView({ block: 'center' });
    if (!originalVisible && selected !== undefined) {
      const item = minutes.current?.querySelector('[data-highlight]');
      const excerpts = item?.closest('details');
      if (excerpts) excerpts.open = true;
      item?.scrollIntoView({ block: 'center' });
    }
  }, [originalVisible, target, selected]);

  function showSource(id: string, index?: number) {
    if (originalVisible && !target) positions.current.transcript = original.current?.scrollTop ?? 0;
    setSelected(index);
    setTarget(id);
    setView('原文');
  }
  function leaveSource() {
    positions.current.restore = true;
    setTarget(undefined);
  }
  function showProgress() {
    if (target) leaveSource();
    setSelected(undefined);
    setView('纪要');
    if (minutes.current) minutes.current.scrollTop = 0;
  }
  function navigate(start: number | null) {
    positions.current = { transcript: 0, restore: true };
    setOffset(start);
  }
  function filter(text: string, person: string) {
    setQuery(text);
    setSpeakerFilter(person ? { id: person, endedAt: record.endedAt } : undefined);
    navigate(current && !text && !person ? null : 0);
  }

  return <>
    <Modal title={<span className="transcript-title" title={record.title}>{record.title}</span>} wide onClose={onClose}
      closeLabel={current ? '收起' : '关闭'}
      footerActions={<>
        {current?.status === 'recording' && <Button type="button" onClick={() => setDialog('note')}>记重点</Button>}
        {!current && <Button type="button" className="primary" disabled={!speeches.length || record.generating}
          onClick={() => setDialog('summarize')}>{summaryLabel}</Button>}
      </>}>
      <div className="transcript">
        <div className="transcript-info">
          <span>{stamp(record.startedAt)}{!current && ' · ' + elapsed(record.durationMs)}</span>
          {(current?.status === 'recording' || current?.status === 'paused') &&
            <NativeSelect className="transcript-count" label="发言人数" aria-label="实际发言人数"
              value={String(current.speakerCount ?? 0)} data={speakerCounts} disabled={countAction.busy}
              onChange={event => {
                const count = Number(event.currentTarget.value);
                void countAction.run(() => command({ type: 'speakerCount', id: current.id, count }));
              }} />}
          {!current && <UnstyledButton type="button" className="meeting-control" aria-label="删除会议记录"
            onClick={() => setDialog('delete')}><Icon name="trash" size="taskAction" /></UnstyledButton>}
        </div>
        {active && <div className="transcript-controls">
          {!current && <span>{active.title}</span>}
          <RecordingStatus active={active} />
          <RecordingControls active={active} />
        </div>}
        {(active?.message || error) && <span role="status" className="recording-message">{active?.message || error}</span>}
        {record.reviewIncomplete && <span role="status" className="recording-message">发言人校正未完成，已保留实时结果。</span>}
        <div className="transcript-toolbar">
          <div role="group" aria-label="会议内容">
            {(['原文', '纪要'] as const).map(tab => <UnstyledButton type="button" key={tab}
              aria-pressed={view === tab} onClick={() => {
                if (target) leaveSource();
                setView(tab);
              }}>{tab}</UnstyledButton>)}
          </div>
          {originalVisible && (target ? <Button type="button" onClick={() => { leaveSource(); setView('纪要'); }}>返回纪要</Button> : <>
            <TextInput aria-label="搜索原文" placeholder="搜索原文" value={query} onChange={e => filter(e.currentTarget.value, speaker)} />
            <NativeSelect aria-label="筛选发言人" value={speaker} onChange={e => filter(query, e.currentTarget.value)}
              data={[{ value: '', label: '全部发言人' }, ...Array.from(speakers, id => ({ value: id,
                label: Object.hasOwn(record.names, id) ? record.names[id] : id }))]} />
          </>)}
        </div>
        {record.minutesStale && !record.minutes.some(item => item.stale) &&
          <span role="status" className="recording-message">原文已修改，纪要待更新。</span>}
        {record.minutesError && <span role="alert" className="error">{record.minutesError}</span>}
        {!target && (turns.length > batchSize || (live && offset !== null)) &&
          <nav className="transcript-pages" aria-label="原文分页" hidden={!originalVisible}>
            {turns.length > batchSize && <>
              <UnstyledButton type="button" disabled={page.start === 0}
                onClick={() => navigate(Math.max(0, page.start - batchSize))}>更早</UnstyledButton>
              <span>{page.start + 1}–{page.end} / {turns.length}</span>
              <UnstyledButton type="button" disabled={page.end === turns.length}
                onClick={() => navigate(page.end)}>更晚</UnstyledButton>
            </>}
            {live && offset !== null && <UnstyledButton type="button" className="transcript-latest" onClick={() => navigate(null)}>回到最新</UnstyledButton>}
          </nav>}
        <div hidden={!originalVisible} ref={attachOriginal} className="transcript-scroll"
          onScroll={e => {
            const el = e.currentTarget;
            if (target || !originalVisible) return;
            positions.current.transcript = el.scrollTop;
            if (!live) return;
            const atEnd = page.end === turns.length && el.scrollHeight - el.clientHeight - el.scrollTop < 24;
            if (offset === null && !atEnd) setOffset(page.start);
            if (offset !== null && atEnd) setOffset(null);
          }}>
          {!turns.length && (!partial || !live) && <p className="muted">
            {query || speaker ? '没有匹配的原文' : current?.status === 'recording' ? '等待发言…' : '暂无原文'}
          </p>}
          {page.entries.map(turn => {
            const name = speakerName(record, turn);
            return <article key={turn.id} className="transcript-entry" data-kind={turn.kind} data-highlight={target === turn.id || undefined}>
              <div className="transcript-meta">
                <time>{timeOf(turn)}</time>
                {turn.kind === 'speech' && turn.speaker !== '未知发言人' ? <Hint label="更改本场发言人姓名">
                  <UnstyledButton type="button" aria-label={'更改本场发言人姓名，' + name}
                    onClick={() => setEdit({ turn, name, all: true })}>{name}</UnstyledButton>
                </Hint> : <span>{name}</span>}
                {turn.uncertain && <span className="recording-message">待核对</span>}
                {(citations.get(turn.id) ?? []).map(i => <UnstyledButton type="button" key={i}
                  onClick={() => { setSelected(i); setView('纪要'); if (target) leaveSource(); }}>
                  {record.minutes[0].kind === '概览' ? record.minutes[i].kind : '摘录'} {i + 1}
                </UnstyledButton>)}
                {turn.kind !== 'gap' && <Hint label={turn.kind === 'speech' ? '修订这句话' : '编辑手记'}>
                  <UnstyledButton type="button" className="meeting-control" aria-label={'修订 ' + timeOf(turn)}
                    onClick={() => setEdit({ turn, name, all: false })}><Icon name="pen-line" size="taskAction" /></UnstyledButton>
                </Hint>}
              </div>
              <div>{turn.text}</div>
            </article>;
          })}
          {partial && live && page.end === turns.length && <div className="transcript-entry muted">识别中　{partial}</div>}
        </div>
        <div hidden={originalVisible} ref={minutes} className="transcript-scroll">
          <MinutesDocument record={record} selected={selected} showSource={showSource} hasSpeech={!!speeches.length} timeOf={timeOf} />
          {gaps.length > 0 && <div className="transcript-meta">
            <span>未记录时段</span>
            {gaps.map(gap => <UnstyledButton type="button" key={gap.id} onClick={() => showSource(gap.id)}>
              {timeOf(gap)}
            </UnstyledButton>)}
          </div>}
        </div>
      </div>
    </Modal>
    {edit && <EditTurn edit={edit} record={record} close={() => setEdit(undefined)} />}
    {dialog === 'summarize' && <SummaryConsent record={record} close={closeDialog} onStart={showProgress} />}
    {dialog === 'delete' && <Modal title="删除会议记录？" confirmation submit="删除" onClose={closeDialog}
      onSubmit={() => command({ type: 'delete', id: record.id, version: record.version })}>
      <p>将删除本次录制的原文、手记和纪要，无法撤销。日程不受影响。</p>
    </Modal>}
    {dialog === 'note' && <Modal title="记重点" submit="保存" submitDisabled={!note.trim() || current?.status !== 'recording'} onClose={closeDialog}
      onSubmit={async () => { await command({ type: 'note', id: record.id, text: note.trim() }); setNote(''); }}>
      <Textarea aria-label="手记" autosize minRows={3} maxRows={8} maxLength={10000} value={note} onChange={e => setNote(e.currentTarget.value)} />
      {current?.status !== 'recording' && <p role="status">收音已停止，手记未保存。</p>}
    </Modal>}
  </>;
}
