import { activityCalendarDays } from '../../shared/dates';
import type { SourceUsageDay } from '../../shared/types';

export type ActivityMode = 'day' | 'week' | 'cumulative';
type Counts = Omit<SourceUsageDay, 'date'>;
type Point = SourceUsageDay & { end: string; level: number };
const zero = { input: 0, output: 0, total: 0 };

function add(target: Counts, day: Counts) {
  target.input += day.input;
  target.output += day.output;
  target.total += day.total;
}

export function sourceActivity(days: SourceUsageDay[], today: string, mode: ActivityMode) {
  const dates = activityCalendarDays(today);
  const byDate = new Map(days.map(day => [day.date, day]));
  const months: { column: number; month: number }[] = [];
  const points: Point[] = [];
  const sum = { ...zero };
  if (mode === 'cumulative') {
    for (const day of days) if (day.date < dates[0]) add(sum, day);
  }
  dates.forEach((date, index) => {
    if (date.endsWith('-01')) months.push({ column: Math.floor(index / 7), month: Number(date.slice(5, 7)) });
    const day = byDate.get(date) ?? zero;
    add(sum, day);
    if (mode === 'day' || index % 7 === 0) points.push({ ...zero, date, end: date, level: 0 });
    const point = points[points.length - 1];
    point.end = date;
    if (mode === 'cumulative') Object.assign(point, sum);
    else add(point, day);
  });
  const peak = Math.max(...points.map(p => p.total));
  // A square-root scale keeps quiet days visible alongside occasional large requests.
  for (const p of points) p.level = peak ? Math.ceil(4 * Math.sqrt(p.total / peak)) : 0;
  return { points, months, peak, total: sum.total };
}
