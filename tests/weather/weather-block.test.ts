import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { WeatherBlock, WeatherSettings } from '../../src/renderer/weather/weather';
import * as weather from '../../src/renderer/weather/weather-preference';
import type { WeatherPreference } from '../../src/shared/types';

const city = { name: '合成城市', country: '中国', region: '合成地区', latitude: 30.3, longitude: 120.2, timezone: 'Asia/Shanghai' };
const preferences: WeatherPreference[] = [{ mode: 'auto' }, { mode: 'manual', location: city }];

function render(children: ReturnType<typeof createElement>) {
  const call = vi.fn(async () => { throw new Error('SSR must not query'); });
  const runtime: Runtime = {
    state: { tasks: [], projects: [], conversations: [], sources: [], knowledge: [], skills: [], mcpServers: [], grants: [], plugins: [], drafts: [], schedules: [], runs: [], gitAccount: null, defaultModel: null,imageGeneration:{primary:null,fallback:null}, dataDirectory: '', appVersion: 'test' },
    call: call as Runtime['call'], refresh: async () => {}, report: () => {}, go: () => {}, openChat: () => {}, browseProject: () => {},
  };
  const html = renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono', children: createElement(RuntimeContext.Provider, { value: runtime }, children) }));
  expect(call).not.toHaveBeenCalled();
  return html;
}

describe('day panel weather illustrations', () => {
  const codes = {
    clear: 0, 'partly-cloudy': 2, overcast: 3, fog: 45, drizzle: 53,
    rain: 63, snow: 73, sleet: 67, thunderstorm: 95
  } satisfies Record<weather.WeatherArtKind, number>;

  afterEach(() => vi.restoreAllMocks());

  function forecast(code: number) {
    const day = { date: '2026-10-20', code, temperatureMin: 5, temperatureMax: 12 };
    const view = weather.describeWeather(day.date, city, { status: 'ready', location: city, day, message: null }, '', false);
    // Supply the resolved presentation during SSR, where the query effect never runs.
    vi.spyOn(weather, 'describeWeather').mockReturnValueOnce(view);
    return render(createElement(WeatherBlock, { date: day.date, preference: preferences[1] }));
  }

  it.each(Object.entries(codes))('renders a decorative inline %s after the forecast text', (kind, code) => {
    const html = forecast(code);
    const svg = html.match(/<svg\b[^>]*class="weather-art"[^>]*>[\s\S]*?<\/svg>/)?.[0];
    expect(html).not.toContain('<img');
    expect(svg).toContain(`data-weather-art="${kind}"`);
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
    expect(svg).toMatch(/<(path|circle)\b/);
    expect(svg).not.toMatch(/#[\da-f]{3,8}\b|<image\b/i);
    expect(html).toContain('5–12℃');
    expect(html.indexOf('5–12℃')).toBeLessThan(html.indexOf('class="weather-art"'));
  });

  it('preserves unknown forecasts as text only', () => {
    const html = forecast(4);
    expect(html).toContain('未知天气');
    expect(html).not.toMatch(/data-weather-art|<img/);
  });

  it('keeps weather art in normal flow next to the first line of copy', () => {
    const css = readFileSync(new URL('../../src/renderer/style.css', import.meta.url), 'utf8');
    const block = css.match(/\.weather-block\s*\{([^}]+)\}/)?.[1];
    const art = css.match(/\.weather-art\s*\{([^}]+)\}/)?.[1];
    expect(block).toMatch(/align-items:\s*(flex-)?start/);
    expect(art).toContain('var(--size-weatherArt)');
    expect(art).not.toMatch(/position:\s*absolute|opacity:|transform:/);
    expect(css).toMatch(/\.weather-temperature\s*\{[^}]*color:\s*var\(--text\)/);
  });
});

describe('day panel weather without a forecast', () => {
  it.each(preferences)('leaves the corner empty before a forecast arrives for $mode location', preference => {
    const html = render(createElement(WeatherBlock, { date: '2026-10-20', preference }));
    expect(html).not.toContain('weather-block');
    expect(html).not.toContain('weather-city');
    expect(html).not.toContain('weather-copy');
    expect(html).not.toMatch(/自动定位中|天气加载中|合成城市/);
  });

  it('keeps the location and search controls in weather settings', () => {
    const html = render(createElement(WeatherSettings, { preference: preferences[1], onChange: () => {} }));
    expect(html).toContain('当前位置');
    expect(html).toContain('合成城市 · 合成地区 · 中国');
    expect(html).toContain('aria-label="搜索天气城市"');
    expect(html).toContain('aria-label="恢复 IP 自动定位"');
  });
});

it('keeps weather in the day panel and today’s summary beside the WorkDay menu', () => {
  const main = readFileSync(new URL('../../src/renderer/main.tsx', import.meta.url), 'utf8');
  const bar = main.match(/<header className="titlebar">([\s\S]*?)<\/header>/)?.[1];
  expect(bar).toContain('className="wordmark"');
  expect(bar).toMatch(/<\/ShotMenu>\s*<TodaySummary\s*\/>/);
  expect(bar).not.toMatch(/快速打开|截图|<QuickOpen\b/);
  expect(main).toMatch(/<DayTasks .*weatherPreference=\{weatherPreference\}/);
});
