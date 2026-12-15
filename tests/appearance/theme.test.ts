import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { componentTheme } from '../../src/renderer/shared/component-theme';
import { applyAppearance, defaultAppearance, parseAppearance } from '../../src/renderer/shared/appearance';
import { getTheme, resolveTheme, themeConfig, themeDefaults, themes, themeVariables, type ThemeDefinition } from '../../src/renderer/shared/theme';

const css = readFileSync(new URL('../../src/renderer/style.css', import.meta.url), 'utf8');
const narrow = css.match(/@media\s*\(max-width:\s*970px\)\s*\{([\s\S]*?)^\}/m)?.[1];

describe('theme configuration consumers', () => {
  it('reduces type, controls, icons and gaps in every palette without changing reading widths or hit areas for resizing', () => {
    for (const {id} of themes) {
      const standard = themeVariables(getTheme(id, 'standard'));
      const compact = themeVariables(getTheme(id, 'compact'));
      for (const key of ['--text-display','--text-content','--space-29','--icon-nav','--size-navButton','--size-settingsModelCardHeight','--size-conversationRow','--size-pluginListRow','--component-space-md'] as const)
        expect(parseFloat(compact[key]),key).toBeLessThan(parseFloat(standard[key]));
      for (const key of ['--mint','--size-messageReadingWidth','--size-projectSidebarHandle','--border-width-thin'] as const)
        expect(compact[key]).toBe(standard[key]);
      expect(themeVariables(getTheme(id, 'standard'))).toEqual(standard);
    }
  });
  it('registers preferences and color schemes from the same definitions', () => {
    expect(themes.map(t => t.id)).toEqual(Object.keys(themeConfig.themes));
    for (const { id, name } of themes) {
      const theme = getTheme(id);
      expect(theme.name).toBe(name);
      expect(parseAppearance({ theme: id, density: 'compact' })?.theme).toBe(id);
      expect(themeVariables(theme)['--color-scheme']).toBe(theme.colorScheme);
      expect(Object.keys(theme.palette).sort()).toEqual(Object.keys(getTheme('mono').palette).sort());
    }
    expect(themeConfig.defaultTheme in themeConfig.themes).toBe(true);
  });

  it('provides every application CSS variable without invalid variable media queries', () => {
    const variables = themeVariables(getTheme(themeConfig.defaultTheme));
    // Keep local measurements scoped to their owning component.
    const local = new Set(['--reply-caret-animation', '--media-width', '--media-ratio', '--icon-size', '--preview-frame', '--preview-card', '--preview-ink', '--project-sidebar-width', '--project-sidebar-default']);
    for (const key of ['--day-fill','--agenda-gutter','--agenda-inset','--agenda-gap','--project-indent',
      '--banner-bleed','--banner-inset','--banner-paper','--tree-inset','--model-controls-min']) {
      expect(css).toContain(key + ':');
      local.add(key);
    }
    for (const name of css.matchAll(/var\((--[\w-]+)/g)) expect(name[1] in variables || local.has(name[1]), name[1]).toBe(true);
    expect(css).not.toMatch(/@(?:media|container)[^{]*var\(/);
    expect(css).not.toMatch(/--(?:text|canvas|surface|preview-frame):#[\da-f]/i);
    expect(css).not.toMatch(/font-size:\d/);
  });

  it('places the titlebar mark before the WorkDay text', () => {
    const main = readFileSync(new URL('../../src/renderer/main.tsx', import.meta.url), 'utf8');
    const wordmark = main.match(/<span className="wordmark">([\s\S]*?)<\/span>/)?.[1];
    expect(wordmark).toMatch(/^\s*<WorkDayMark\b[^>]*\/>\s*WorkDay\s*$/);
  });

  it('keeps calendar hairlines out of button transitions when a date moves off the last row', () => {
    const day = css.match(/^\.day\s*\{([^}]+)\}/m)?.[1];
    expect(day).toMatch(/transition:\s*background-color var\(--motion-fast\)\s*;/);
    expect(css).toMatch(/\.day:nth-child\(7n\)\s*\{\s*border-right-width:\s*0\s*;?\s*\}/);
    expect(css).toMatch(/\.day:nth-last-child\(-n\+7\)\s*\{\s*border-bottom-width:\s*0\s*;?\s*\}/);
  });

  it('keeps the conversation column below the full calendar on narrow Home', () => {
    const primary = narrow?.match(/\.workspace\.home \.primary-area\s*\{([^}]+)\}/)?.[1];
    const expanded = narrow?.match(/\.workspace\.home \.workspace-content:has\(\.month-grid\)\s*\{([^}]+)\}/)?.[1];
    expect(primary).toMatch(/min-height:\s*auto\b/);
    expect(expanded).toMatch(/grid-template-rows:\s*max-content\s+minmax\(400px,\s*1fr\)/);
    expect(expanded).toMatch(/overflow-y:\s*auto\b/);
  });

  it('keeps the expanded Home composer anchored when scrolling on narrow screens', () => {
    const composer = narrow?.match(/\.workspace\.home \.composer\[data-collapsed=false\]\s*\{([^}]+)\}/)?.[1];
    // In the margin shorthand, the first and third values control the vertical gap.
    expect(composer).not.toMatch(/\bmargin(?:-top|-bottom|-block(?:-start|-end)?)?\s*:\s*(?:[^\s;]+\s+[^\s;]+\s+)?-/);
    expect(composer).toMatch(/overflow-y:\s*auto\b/);
  });

  it('keeps the chat and dialog hierarchy consistent in both densities', () => {
    for (const density of ['compact', 'standard'] as const) {
      const { fontSize } = getTheme('mono', density).tokens;
      expect(fontSize).toMatchObject({ chatControl: '12px', chatTitle: '13px', modalTitle: '15px' });
    }
  });

  it('scales empty scenes and badges by density while weather stays at 28px', () => {
    for (const { id } of themes) {
      for (const density of ['compact', 'standard'] as const) {
        const vars = themeVariables(getTheme(id, density));
        const compact = density === 'compact';
        expect(vars['--size-emptyArt']).toBe(compact ? '72px' : '88px');
        expect(vars['--size-emptyArtCompact']).toBe(compact ? '52px' : '64px');
        expect(vars['--size-componentIcon']).toBe(compact ? '28px' : '32px');
        expect(vars['--size-pluginDetailIcon']).toBe(compact ? '50px' : '60px');
        expect(vars['--size-weatherArt']).toBe('28px');
        expect(vars).not.toHaveProperty('--opacity-weather');
      }
    }
    expect(css).not.toContain('--weather-edge');
  });

  it('keeps chat text at its reading size on wide screens and caps code shrinkage at the minimum', () => {
    const styles = [...css.matchAll(/(?:^|\n)\s*\.message-content\s*\{([^}]+)\}/g)].map(match => match[1]);
    expect(styles.length).toBeGreaterThan(0);
    for (const style of styles) expect(style).toContain('font-size:var(--text-content)');
    const code = css.match(/\.message-markdown code\s*\{([^}]+)\}/)?.[1];
    expect(code).toContain('font-size:max(var(--text-xs),.9em)');
  });

  it('resolves a new theme and non-color overrides without mutating defaults or leaking between switches', () => {
    const custom: ThemeDefinition = {
      ...themeConfig.themes.mono, name: '定制', colorScheme: 'dark',
      palette: { ...themeConfig.themes.mono.palette, mint: '#8855aa', surface: '#fdf5ff' },
      tokens: { fontSize: { sm: '16px' }, radius: { md: '12px' }, size: { action: '42px' }, space: { 8: '10px' } }
    };
    const values = themeVariables(resolveTheme(custom));
    expect(values['--text-sm']).toBe('16px');
    expect(values['--radius-md']).toBe('12px');
    expect(values['--size-action']).toBe('42px');
    expect(values['--space-8']).toBe('10px');
    expect(values['--text-md']).toBe(themeDefaults.fontSize.md);
    const original = themeVariables(getTheme('mono'));
    expect(original['--text-sm']).toBe('12px');
    expect(original['--size-action']).toBe('2.125rem');
    const stored = new Map(Object.entries(values));
    const root = { dataset: {}, style: { setProperty: (key: string, value: string) => stored.set(key, value) } };
    applyAppearance(root as unknown as HTMLElement, {...defaultAppearance(), density:'standard'});
    for (const [key,value] of Object.entries(original)) expect(stored.get(key), key).toBe(value);
  });

  it('keeps Mantine and application controls bound to live CSS tokens', () => {
    const values = themeVariables(getTheme('dark'));
    for (const group of [componentTheme.fontSizes, componentTheme.radius, componentTheme.spacing, componentTheme.lineHeights]) {
      for (const value of Object.values(group ?? {})) {
        const variable = /var\((--[\w-]+)\)/.exec(String(value))?.[1];
        expect(variable && values[variable as keyof typeof values], String(value)).toBeTruthy();
      }
    }
    expect(componentTheme.fontFamily).toBe('var(--font-body)');
    expect(componentTheme.components?.ActionIcon?.defaultProps?.size).toBe('var(--size-action)');
    expect(css.includes('min-height:max(var(--size-dayListRow),var(--size-inlineInput) + 2 * var(--space-6))')).toBe(true);
    expect(css.includes('taskCornerAction')).toBe(false);
    for (const density of ['compact', 'standard'] as const) {
      const { size, iconSize } = getTheme('mono', density).tokens;
      expect(size.dayListRow).toBe(density === 'compact' ? '34px' : '40px');
      expect(size.taskAction).toBe('24px');
      expect(iconSize.taskAction).toBe('14px');
    }
    expect(css).toContain('font-size:var(--text-sm)');
    expect(css).toContain('border-radius:var(--radius-md)');
  });
});
