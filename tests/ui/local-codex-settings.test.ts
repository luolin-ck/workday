import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Settings } from '../../src/renderer/settings/settings';
import { defaultAppearance } from '../../src/renderer/shared/appearance';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { Source } from '../../src/shared/types';

it('shows CLI authentication and chat models in local source settings', () => {
  const source: Source = {
    id: 'fixture-source', name: '本机帐号', version: 1, configVersion: 1, createdAt: '', updatedAt: '',
    protocol: 'codex-cli', baseUrl: '', enabled: true, testedAt: null, testStatus: null,
    credentialConfigured: false, models: [{ id: 'codex-default', name: 'CLI 默认模型', supportsTools: false }],
    chatModelIds: ['codex-default']
  };
  const runtime: Runtime = {
    state: {
      sources: [source], tasks: [], projects: [], conversations: [], knowledge: [], skills: [], mcpServers: [],
      grants: [], plugins: [], drafts: [], schedules: [], runs: [], gitAccount: null, defaultModel: null,
      imageGeneration: { primary: null, fallback: null }, dataDirectory: '', appVersion: 'test'
    },
    call: vi.fn(), refresh: vi.fn(), report: vi.fn(), go: vi.fn(), openChat: vi.fn(), browseProject: vi.fn()
  };
  const settings = createElement(Settings, { appearance: defaultAppearance(), appearanceDisabled: false, initialTab: 'models',
    onAppearanceChange: vi.fn(), weatherPreference: { mode: 'auto' }, onWeatherChange: vi.fn() });
  const html = renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono',
    children: createElement(RuntimeContext.Provider, { value: runtime }, settings) }));
  expect(html).toContain('本地 Codex CLI');
  expect(html).toContain('正在检测 Codex CLI');
  expect(html).toContain('aria-label="重新检测 Codex CLI"');
  expect(html).toContain('CLI 默认模型');
  expect(html).toContain('aria-label="对话模型列表"');
  expect(html).toContain('测试连接');
  expect(html).toMatch(/aria-description="[^"]*全局 AGENTS\.md[^"]*"/);
  expect(html).not.toMatch(/Base URL|API Key|OpenAI 兼容|aria-label="(?:生图|视频|音频)模型列表"/);
});
