import { UnstyledButton } from '@mantine/core';
import type { MeetingMinute, MeetingRecord, MeetingTurn } from '../../shared/meeting-records';
import { Icon } from '../shared/icons';
import { Hint } from '../shared/ui';

type Props = {
  record: MeetingRecord;
  timeOf: (turn: MeetingTurn) => string;
  hasSpeech: boolean;
  selected?: number;
  showSource: (id: string, index: number) => void;
};

function Flow({ title, steps }: { title: string; steps: string[] }) {
  const stacked = steps.length * Math.max(...steps.map(step => step.length)) > 48;
  return <figure>
    <figcaption>{title}</figcaption>
    <ol className="minutes-flow" data-stacked={stacked || undefined}>
      {steps.map((step, i) => <li key={i}>
        {i > 0 && <Icon name="arrow-right" size="taskAction" />}
        {step}
      </li>)}
    </ol>
  </figure>;
}

function heading(minute: MeetingMinute, previous?: MeetingMinute) {
  if (minute.kind === '概览') return '会议概览';
  if (minute.kind === '议题') return minute.heading || '讨论内容';
  if (minute.kind === '逻辑图' || previous?.kind === minute.kind) return;
  return minute.kind;
}

export function MinutesDocument({ record, hasSpeech, selected, showSource, timeOf }: Props) {
  const { minutes, generating, minutesError, endedAt } = record;
  if (!endedAt && !minutes.length) return <p className="muted">结束录制后，可用 AI 整理纪要。</p>;
  const turns = new Map(record.turns.map(turn => [turn.id, turn]));
  function sources(minute: MeetingMinute, index: number) {
    return <span className="minute-sources">
      {minute.stale && <span className="transcript-stale">待更新</span>}
      {minute.turnIds.map(id => {
        const turn = turns.get(id);
        if (!turn) return <span key={id}>来源已移除</span>;
        const time = timeOf(turn);
        return <Hint key={id} label={turn.text}>
          <UnstyledButton type="button" aria-label={'查看原文 ' + time} onClick={() => showSource(id, index)}>
            {time}
          </UnstyledButton>
        </Hint>;
      })}
    </span>;
  }
  return <>
    {generating && <p className="minutes-progress" role="status">正在整理纪要…</p>}
    {minutes[0]?.kind === '概览' ? <article className="minutes-document" aria-label="会议纪要">
      {minutes.map((minute, i) => {
        const title = heading(minute, minutes[i - 1]);
        return <div className="minute-block" key={i} data-kind={minute.kind} data-highlight={selected === i || undefined}>
          {title && <h3>{title}</h3>}
          {minute.kind === '逻辑图' && minute.steps && minute.steps.length > 1 ? <>
            <Flow title={minute.text} steps={minute.steps} />
            {sources(minute, i)}
          </> : <p>{minute.text}{sources(minute, i)}</p>}
        </div>;
      })}
    </article> : <>
      {endedAt && !generating && !minutesError && <p className="minutes-guide">
        {hasSpeech ? '点击「AI 整理纪要」，从原文中梳理讨论重点、结论和后续安排。' : '没有可整理的发言。'}
      </p>}
      {minutes.length > 0 && <details className="minutes-excerpts">
        <summary>原文摘录</summary>
        {minutes.map((minute, i) => <article className="transcript-entry" key={i} data-highlight={selected === i || undefined}>
          <div className="transcript-meta"><strong>{minute.kind}</strong>{sources(minute, i)}</div>
          <div>{minute.text}</div>
        </article>)}
      </details>}
    </>}
  </>;
}
