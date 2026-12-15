import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Settings } from '../../src/renderer/settings/settings';
import { defaultAppearance } from '../../src/renderer/shared/appearance';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { ShortcutProvider } from '../../src/renderer/shared/ShortcutProvider';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

it('shows the installed WorkDay version and a single check action in the settings header', () => {
  const runtime = {
    state: { sources: [], defaultModel: null, appVersion: '9.12.35' },
    call: vi.fn(), report: vi.fn()
  } as unknown as Runtime;
  const settings = createElement(Settings, {
    appearance: defaultAppearance(), appearanceDisabled: false,
    onAppearanceChange: vi.fn(), weatherPreference: { mode: 'auto' }, onWeatherChange: vi.fn()
  });
  const html = renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono',
    children: createElement(RuntimeContext.Provider, { value: runtime }, createElement(ShortcutProvider, { children: settings })) }));
  const header = html.match(/<header class="settings-topbar">([\s\S]*?)<\/header>/)?.[1] ?? '';
  expect(header).toContain('aria-label="更新应用"');
  expect(header).toContain('WorkDay 9.12.35');
  expect(header.match(/<button[^>]*aria-label="使用指南"/g)).toHaveLength(1);
  expect(header.match(/<button[^>]*aria-label="检查更新"/g)).toHaveLength(1);
  expect(header.indexOf('aria-label="检查更新"')).toBeLessThan(header.indexOf('role="tablist"'));
  expect(runtime.call).not.toHaveBeenCalled();
});
