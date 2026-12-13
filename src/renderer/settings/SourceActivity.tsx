import { useMemo, useState } from 'react';
import { useSourceUsage } from '../shared/source-usage';
import { localDate } from '../shared/ui';
import { sourceActivity, type ActivityMode } from './source-activity';
import './source-activity.css';

const modes = { day: '每天', week: '每周', cumulative: '累计总量' } as const;
const format = (value: number) => value.toLocaleString('zh-CN');

export function SourceActivity({ sourceId }: { sourceId: string }) {
  const { usage, loading, error, refresh } = useSourceUsage();
  const [mode, setMode] = useState<ActivityMode>('day');
  const [cursor, setCursor] = useState<number | null>(null);
  const today = localDate();
  const days = usage.find(s => s.sourceId === sourceId)?.days;
  const chart = useMemo(() => sourceActivity(days ?? [], today, mode), [days, today, mode]);
  const { points, months, peak, total } = chart;
  const hasUsage = days?.some(day => day.date >= points[0].date && day.date <= today && day.total > 0);
  const retry = error && <button type="button" title={error} onClick={refresh}>加载失败，重试</button>;
  if (!hasUsage) return <section className="source-activity" aria-label="Token 活动" aria-busy={loading}>
    <div className="activity-heading"><h3>Token 活动</h3>{retry}</div>
    {!error && <p className="muted">{loading ? '正在读取…' : '近 53 周暂无用量记录'}</p>}
  </section>;
  const last = points.length - 1;
  const active = Math.min(cursor ?? last, last);
  const point = points[active];
  const column = mode === 'day' ? Math.floor(active / 7) : active;
  const date = mode === 'cumulative' ? '截至 ' + point.end : mode === 'day' ? point.date : point.date + ' 至 ' + point.end;
  const amount = format(point.total) + ' Token';
  const breakdown = '输入 ' + format(point.input) + ' · 输出 ' + format(point.output);
  const summary = mode === 'cumulative' ? '累计' : '近 53 周';

  return <section className="source-activity" aria-label="Token 活动" aria-busy={loading}>
    <div className="activity-heading">
      <h3>Token 活动</h3>
      <small title="仅统计 WorkDay 在本机记录的用量，未上报的消耗不计入">
        {retry || summary + ' · ' + format(total) + ' Token'}
      </small>
      <div role="group" aria-label="活动统计方式">
        {(Object.keys(modes) as ActivityMode[]).map(key => <button key={key} type="button"
          aria-pressed={key === mode} onClick={() => { setCursor(null); setMode(key); }}>{modes[key]}</button>)}
      </div>
    </div>
    <div className={'activity-grid activity-' + mode} role="slider" tabIndex={0} aria-label={modes[mode] + ' Token 用量'}
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={active} aria-valuetext={[date, amount, breakdown].join('，')}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setCursor(last); }}
      onBlur={() => setCursor(null)} onPointerLeave={() => setCursor(null)}
      onKeyDown={event => {
        const stride = mode === 'day' ? 7 : 1;
        const keys: Record<string, number | null> = {
          ArrowLeft: active - stride, ArrowRight: active + stride, ArrowUp: active - 1, ArrowDown: active + 1,
          Home: 0, End: last, Escape: null,
        };
        if (!(event.key in keys)) return;
        event.preventDefault();
        const next = keys[event.key];
        setCursor(next === null ? null : Math.max(0, Math.min(last, next)));
      }}>
      {points.map((p, index) => <span key={p.date} data-level={p.level}
        className={index === cursor ? 'activity-cell active' : 'activity-cell'}
        onPointerEnter={() => setCursor(index)} onPointerDown={() => setCursor(index)}>
        {mode !== 'day' && <i style={{ height: (peak ? p.total / peak * 100 : 0) + '%' }} />}
      </span>)}
      {cursor !== null && <div className="activity-tip" aria-hidden="true"
        style={{ left: 'clamp(0px, calc(' + (column + 0.5) / 53 * 100 + '% - var(--size-activityTip) / 2), 100% - var(--size-activityTip))' }}>
        {date}<strong>{amount}</strong>{breakdown}
      </div>}
    </div>
    <div className="activity-months" aria-hidden="true">
      {months.map(({ column, month }) => <span key={column} style={{ gridColumn: column + 1 }}
        className={column > 49 ? 'activity-month-end' : undefined}>{month}月</span>)}
    </div>
  </section>;
}
