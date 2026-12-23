import { afterEach, expect, it, vi } from 'vitest';
import { holidayGreetingFor } from '../../src/shared/dates';
import { createGreetingHistory, scheduleGreeting } from '../../src/renderer/calendar/holiday-greeting';
import eve from '../../src/renderer/calendar/holiday-art/eve.svg?raw';
import day from '../../src/renderer/calendar/holiday-art/day.svg?raw';

afterEach(() => vi.useRealTimers());

it('keeps the two approved scenes self-contained and finishes drawing before the countdown', () => {
  expect(eve).toContain('愿平安夜里，家家灯火暖，岁岁人平安');
  expect(day).toContain('愿圣诞树上的每盏灯，都照亮一个心愿');
  for (const part of ['village', 'candle', 'apple']) expect(eve).toContain(`data-art="${part}"`);
  for (const part of ['fir', 'snowman']) expect(day).toContain(`data-art="${part}"`);
  expect(day.match(/data-art="gift"/g)).toHaveLength(3);
  for (const svg of [eve, day]) {
    expect(svg).not.toMatch(/<(script|foreignObject|image|iframe)\b|\son\w+=|\bhref=|url\((?!#)/i);
    const strokes = [...svg.matchAll(/animation:\w+ (\d+)ms [^;"]*? (\d+)ms both/g)];
    expect(strokes.length).toBeGreaterThan(0);
    for (const [, duration, delay] of strokes) expect(Number(duration) + Number(delay)).toBeLessThanOrEqual(6500);
  }
});

it('maps only the two local December dates, independently of the year', () => {
  expect(holidayGreetingFor('2026-12-23')).toBeNull();
  expect(holidayGreetingFor('2026-12-24')).toBe('eve');
  expect(holidayGreetingFor('2026-12-25')).toBe('day');
  expect(holidayGreetingFor('2026-12-26')).toBeNull();
  expect(holidayGreetingFor('2027-12-24')).toBe('eve');
  expect(holidayGreetingFor('2027-11-25')).toBeNull();
});

it('records only a displayed greeting and remembers its full date across restarts', () => {
  const data = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const history = createGreetingHistory(storage);
  expect(history.seen('2026-12-24')).toBe(false);
  expect(data.size).toBe(0);
  history.mark('2026-12-24');
  const next = createGreetingHistory(storage);
  expect(next.seen('2026-12-24')).toBe(true);
  expect(next.seen('2026-12-25')).toBe(false);
  expect(next.seen('2027-12-24')).toBe(false);
});

it('does not reopen in this session when local storage is disabled', () => {
  const history = createGreetingHistory(() => { throw new Error('blocked'); });
  expect(history.seen('2026-12-25')).toBe(false);
  history.mark('2026-12-25');
  expect(history.seen('2026-12-25')).toBe(true);
});

it('waits for the animation before counting down, then allows a full replay', () => {
  vi.useFakeTimers();
  const tick = vi.fn(), close = vi.fn();
  const cancel = scheduleGreeting(false, tick, close);
  vi.advanceTimersByTime(6499);
  expect(tick).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4001);
  expect(tick.mock.calls.flat()).toEqual([5, 4, 3, 2, 1]);
  cancel();
  tick.mockClear();
  scheduleGreeting(false, tick, close);
  vi.advanceTimersByTime(11499);
  expect(tick.mock.calls.flat()).toEqual([5, 4, 3, 2, 1]);
  expect(close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(close).toHaveBeenCalledOnce();
});

it('starts the countdown immediately for a still and cancels it on manual close', () => {
  vi.useFakeTimers();
  const tick = vi.fn(), close = vi.fn();
  const cancel = scheduleGreeting(true, tick, close);
  expect(tick).toHaveBeenCalledWith(5);
  cancel();
  vi.runAllTimers();
  expect(close).not.toHaveBeenCalled();
  expect(tick).toHaveBeenCalledOnce();
});
