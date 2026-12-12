import { describe, expect, it } from 'vitest';
import { sourceActivity } from '../../src/renderer/settings/source-activity';

const samples = [
  { date: '2023-01-01', input: 100, output: 0, total: 100 },
  { date: '2024-02-29', input: 4, output: 3, total: 7 },
  { date: '2024-12-29', input: 8, output: 1, total: 9 },
  { date: '2024-12-30', input: 3, output: 2, total: 5 },
  { date: '2025-01-01', input: 8, output: 2, total: 10 },
  { date: '2025-01-02', input: 900, output: 0, total: 900 },
];

describe('source Token activity', () => {
  it('aligns 53 weeks from Monday, includes leap day and gaps, and ends at local today', () => {
    const chart = sourceActivity(samples, '2025-01-01', 'day');
    expect(chart.points[0].date).toBe('2024-01-01');
    expect(chart.points.at(-1)?.date).toBe('2025-01-01');
    expect(chart.points).toHaveLength(367);
    expect(chart.points.find(p => p.date === '2024-02-29')?.total).toBe(7);
    expect(chart.points.find(p => p.date === '2024-03-01')?.level).toBe(0);
    expect(chart.points.at(-1)?.level).toBe(4);
    expect(chart.total).toBe(31);
    expect(chart.months.at(-1)).toEqual({ column: 52, month: 1 });
  });

  it('combines input and output across year boundaries, without counting future usage', () => {
    const chart = sourceActivity(samples, '2025-01-01', 'week');
    expect(chart.points).toHaveLength(53);
    expect(chart.points.at(-2)?.total).toBe(9);
    expect(chart.points.at(-1)).toMatchObject({ date: '2024-12-30', end: '2025-01-01', input: 11, output: 4, total: 15 });
    expect(chart.total).toBe(31);
  });

  it('carries older recorded usage into cumulative values without double counting', () => {
    const chart = sourceActivity(samples, '2025-01-01', 'cumulative');
    expect(chart.points[0].total).toBe(100);
    expect(chart.points.at(-2)?.total).toBe(116);
    expect(chart.points.at(-1)).toMatchObject({ input: 123, output: 8, total: 131 });
    expect(chart.total).toBe(131);
  });

  it('keeps a neutral grid and readable month spacing across a DST change with no data', () => {
    const chart = sourceActivity([], '2026-03-10', 'day');
    expect(chart.points.every(p => p.level === 0)).toBe(true);
    expect(new Set(chart.points.map(p => p.date)).size).toBe(chart.points.length);
    expect(chart.months.every((m,i) => i === 0 || m.column - chart.months[i - 1].column >= 4)).toBe(true);
    expect(chart.total).toBe(0);
  });
});
