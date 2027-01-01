import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Settings } from '../../src/renderer/settings/settings';
import { SourceActivity } from '../../src/renderer/settings/SourceActivity';
import { defaultAppearance } from '../../src/renderer/shared/appearance';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { ShortcutProvider } from '../../src/renderer/shared/ShortcutProvider';
import { useSourceUsage } from '../../src/renderer/shared/source-usage';
import { localDate, RuntimeContext, type Runtime, type SettingsTarget } from '../../src/renderer/shared/ui';

vi.mock('../../src/renderer/shared/source-usage', () => ({ useSourceUsage: vi.fn() }));
const emptyUsage = { usage: [], loading: false, error: null, refresh: vi.fn() };

function settings(initialTab?: SettingsTarget, computerUseEnabled?: boolean) {
  vi.mocked(useSourceUsage).mockReturnValue(emptyUsage);
  const source = {
    id: 'test', name: '测试源', enabled: true, baseUrl: 'https://fixture.invalid/v1',
    models: [{ id: 'one', name: '示例', supportsTools: false }], imageModelIds: ['one']
  };
  const runtime = {
    state: { projects: [], sources: [source], defaultModel: null, computerUseEnabled, appVersion: 'test', gitAccount: null },
    call: vi.fn(), report: vi.fn()
  } as unknown as Runtime;
  const page = createElement(Settings, {
    appearance: defaultAppearance(), appearanceDisabled: false, initialTab,
    onAppearanceChange: vi.fn(), weatherPreference: { mode: 'auto' }, onWeatherChange: vi.fn()
  });
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono',
    children: createElement(RuntimeContext.Provider, { value: runtime }, createElement(ShortcutProvider, { children: page })) }));
}

it('opens general with four task-based categories and no model or feature settings', () => {
  const tabs = settings().match(/<button[^>]*role="tab"[^>]*>.*?<\/button>/g);
  expect(tabs?.map(tab => tab.replace(/<[^>]+>/g, ''))).toEqual(['通用', '模型', '功能与权限', '数据与连接']);
  expect(tabs?.[0]).toContain('aria-selected="true"');
  expect(settings()).not.toMatch(/默认模型|模型源|允许 AI 操作应用|可选功能包|会议转写/);
});

it('keeps data settings brief and explains the backup and restore boundaries before GitHub', () => {
  const data = settings('links');
  expect([...data.matchAll(/<h2>([^<]+)<\/h2>/g)].map(match => match[1])).toEqual(['本地数据','备份','恢复','GitHub','贾维斯手机查询']);
  expect(data).toContain('设置连接');
  expect(data).not.toMatch(/邮箱验证码|允许手机读取的项目|复制配对串/);
  expect(data).toContain('打开文件夹');
  expect(data).toContain('创建备份');
  expect(data).toContain('不含凭证和授权');
  expect(data).toContain('选择备份');
  expect(data).toContain('恢复为独立副本，不覆盖当前数据。');
  expect(data).not.toMatch(/非敏感|数据保存在本机|业务数据|先选择并验证/);
});

it('opens weather in general', () => {
  expect(settings('weather').includes('天气位置')).toBe(true);
});

it('routes the meeting installer and feature controls to the same uncluttered panel', () => {
  for (const target of ['features','meetingPack'] as const) {
    const panel = settings(target);
    expect(panel.indexOf('aria-label="可选功能包"')).toBeGreaterThan(panel.indexOf('允许 AI 操作应用'));
    expect(panel).toContain('会议转写');
    expect(panel).toContain('未安装');
    expect(panel).toContain('下载并安装');
    expect(panel).not.toMatch(/仅在首次录制时|在本机实时转写中英文|只保存文字|天气位置|新聊天默认模型|界面密度/);
  }
});

it('shows the saved app-wide computer-use switch only in features and permissions', () => {
  const panel = settings('features');
  expect(panel.match(/允许 AI 操作应用/g)).toHaveLength(1);
  expect(panel).toContain('选择并授权窗口');
  expect(panel).toMatch(/<input[^>]+role="switch"[^>]+ checked=""/);
  const disabled = settings('features', false).match(/<input[^>]+role="switch"[^>]*>/)?.[0];
  expect(disabled).toBeDefined();
  expect(disabled).not.toContain(' checked=');
  for (const tab of ['system', 'weather', 'defaults', 'models', 'links'] as const) {
    expect(settings(tab)).not.toMatch(/允许 AI 操作应用|会议转写/);
  }
});

it('shows shortcuts between appearance and weather in general', () => {
  const system = settings('system');
  expect(system).toContain('天气位置');
  expect(system).toContain('界面密度');
  const shortcuts = system.indexOf('aria-label="快捷键"');
  expect(shortcuts).toBeGreaterThan(system.indexOf('界面密度'));
  expect(shortcuts).toBeLessThan(system.indexOf('天气位置'));
  expect(system.match(/aria-label="修改[^"]+快捷键"/g)).toEqual(['aria-label="修改快速打开快捷键"', 'aria-label="修改截图快捷键"']);
  expect(system).not.toMatch(/区域截图|滚动截图|⌥Q/);
  expect(system.includes('默认执行策略')).toBe(false);
});

it('shows two accessible appearance rows with preview buttons and no hidden editor', () => {
  const system = settings('system');
  const appearance = system.indexOf('class="appearance-settings"');
  const controls = system.slice(appearance, system.indexOf('<section', appearance));
  expect(controls).not.toMatch(/<details|type="file"|type="color"/);
  expect(controls).toContain('aria-label="主题"');
  expect(controls).toContain('aria-label="界面密度"');
  const buttons = [...controls.matchAll(/<button([^>]*aria-pressed="(true|false)"[^>]*)>(.*?)<\/button>/g)];
  expect(buttons.map(([, attrs, pressed, content]) => [
    attrs.match(/aria-label="([^"]+)"/)?.[1], content.replace(/<[^>]*>/g, ''), pressed
  ])).toEqual([
    ['浅色', '', 'true'], ['深色', '', 'false'], ['跟随系统', '', 'false'],
    [undefined, '紧凑', 'true'], [undefined, '标准', 'false']
  ]);
  for (const [, attrs, , content] of buttons.slice(0, 3)) {
    expect(attrs).not.toContain('title=');
    expect(content).toContain('class="theme-preview" aria-hidden="true"');
  }
});

it('offers only chat and image model sections for a remote source', () => {
  const labels = [...settings('models').matchAll(/<section class="source-selected-models [^"]+" aria-label="([^"]+)"/g)];
  expect(labels.map(match => match[1])).toEqual(['对话模型', '生图模型']);
});

it('shows defaults alongside the list of sources, with only the selected detail visible', () => {
  const defaults = settings('defaults');
  const order = ['默认模型', '添加模型源', '测试源', 'class="source-detail"', '新聊天默认模型', '<h3>默认生图模型</h3>',
    'aria-label="默认生图模型"', '添加备选模型'];
  const positions = order.map(text => defaults.indexOf(text));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(defaults).not.toMatch(/测试连接|Token 活动|天气位置|快捷键/);
  expect(defaults).toMatch(/<button(?=[^>]*model-defaults-select)[^>]*aria-pressed="true"[^>]*>.*?默认模型<\/button>/);
});

it('keeps source models, testing and usage in models without duplicating defaults', () => {
  const models = settings('models');
  expect(models).toContain('默认模型');
  expect(models).not.toContain('新聊天默认模型');
  const order = ['class="source-detail"', 'aria-label="生图模型列表"', '测试连接', 'Token 活动'];
  const positions = order.map(text => models.indexOf(text));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(models.includes('class="default-models"')).toBe(false);
});

it('uses one destructive confirmation that explains the impact before deletion', () => {
  const source = readFileSync(new URL('../../src/renderer/settings/settings.tsx', import.meta.url), 'utf8');
  const dialog = source.slice(source.indexOf('function SourceDelete('), source.indexOf('function SourceConnectionTest('));
  expect(dialog.match(/<Modal /g)).toHaveLength(1);
  expect(dialog).toContain('title="删除模型源？" submit="删除" confirmation');
  expect(dialog).toMatch(/API Key[\s\S]*定时任务将暂停[\s\S]*此操作无法撤销/);
});

it('replaces the grid with one muted line when only old or zero usage exists', () => {
  const days = [{ date: '2000-01-01', input: 2, output: 0, total: 2 }, { date: localDate(), input: 0, output: 0, total: 0 }];
  vi.mocked(useSourceUsage).mockReturnValue({ ...emptyUsage, usage: [{ sourceId: 'test', days }] });
  const html = renderToStaticMarkup(createElement(SourceActivity, { sourceId: 'test' }));
  expect(html).toContain('<h3>Token 活动</h3>');
  expect(html.includes('class="muted">近 53 周暂无用量记录')).toBe(true);
  expect(html.includes('activity-grid')).toBe(false);
  expect(html.includes('活动统计方式')).toBe(false);
});

it('keeps loading and retry distinct from an unused source', () => {
  for (const [state, message] of [
    [{ ...emptyUsage, loading: true }, '正在读取…'],
    [{ ...emptyUsage, error: '失败' }, '加载失败，重试'],
    [emptyUsage, '近 53 周暂无用量记录']
  ] as const) {
    vi.mocked(useSourceUsage).mockReturnValue(state);
    const html = renderToStaticMarkup(createElement(SourceActivity, { sourceId: 'test' }));
    expect(html).toContain(message);
    expect(html.includes('activity-grid')).toBe(false);
  }
});

it('retains the interactive grid for any recorded usage in the current period', () => {
  const days = [{ date: localDate(), input: 1, output: 0, total: 1 }];
  vi.mocked(useSourceUsage).mockReturnValue({ ...emptyUsage, usage: [{ sourceId: 'test', days }] });
  const html = renderToStaticMarkup(createElement(SourceActivity, { sourceId: 'test' }));
  expect(html).toContain('role="slider"');
  expect(html).toContain('近 53 周 · 1 Token');
  expect(html).toContain('活动统计方式');
});
