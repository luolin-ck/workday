import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ChristmasTree from '../../src/renderer/calendar/holiday-art/ChristmasTree';
import NewYear from '../../src/renderer/calendar/holiday-art/NewYear';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { holidayGreetingFor } from '../../src/shared/dates';
import { createGreetingHistory, scheduleGreeting } from '../../src/renderer/calendar/holiday-greeting';
import eve from '../../src/renderer/calendar/holiday-art/eve.svg?raw';
import day from '../../src/renderer/calendar/holiday-art/day.svg?raw';

afterEach(() => vi.useRealTimers());

it.each(['2027', '2028'])('reads out the year and the New Year wish for %s', year => {
  const markup = renderToStaticMarkup(createElement(WorkDayProvider, {
    appearance: 'mono', children: createElement(NewYear, { still: true, year }),
  }));
  expect(markup).toContain(`aria-label="${year}，愿新的一年，所期皆如愿，所行皆坦途"`);
});

it('makes the Christmas wish accessible even without drawing a frame', () => {
  const markup = renderToStaticMarkup(createElement(WorkDayProvider, {
    appearance: 'mono', children: createElement(ChristmasTree, { still: true }),
  }));
  expect(markup).toContain('<canvas');
  expect(markup).toContain('aria-label="愿圣诞树上的每盏灯，都照亮一个心愿"');
});

it('keeps the ink scene and the non-canvas fallback self-contained and within their playback time', () => {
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

it('shows a New Year greeting on local January 1 only, every year', () => {
  expect(holidayGreetingFor('2026-12-31')).toBeNull();
  expect(holidayGreetingFor('2027-01-01')).toBe('newYear');
  expect(holidayGreetingFor('2027-01-02')).toBeNull();
  expect(holidayGreetingFor('2028-01-01')).toBe('newYear');
});

it('maps the two local December dates, independently of the year', () => {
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

it.each([['ink', 6500], ['particles', 9500]] as const)('finishes the %s scene before counting down and supports a full replay', (scene, duration) => {
  vi.useFakeTimers();
  const tick = vi.fn(), close = vi.fn();
  const cancel = scheduleGreeting(false, tick, close, scene);
  vi.advanceTimersByTime(duration - 1);
  expect(tick).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4001);
  expect(tick.mock.calls.flat()).toEqual([5, 4, 3, 2, 1]);
  cancel();
  tick.mockClear();
  scheduleGreeting(false, tick, close, scene);
  vi.advanceTimersByTime(duration + 4999);
  expect(tick.mock.calls.flat()).toEqual([5, 4, 3, 2, 1]);
  expect(close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(close).toHaveBeenCalledOnce();
});

it('starts the countdown immediately for a still and cancels it on manual close', () => {
  vi.useFakeTimers();
  const tick = vi.fn(), close = vi.fn();
  const cancel = scheduleGreeting(true, tick, close, 'particles');
  expect(tick).toHaveBeenCalledWith(5);
  cancel();
  vi.runAllTimers();
  expect(close).not.toHaveBeenCalled();
  expect(tick).toHaveBeenCalledOnce();
});
