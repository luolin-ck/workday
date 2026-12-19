import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ComponentIcon, componentNames } from '../../src/renderer/shared/ComponentIcon';
import { Icon } from '../../src/renderer/shared/icons';
import { pageLinks } from '../../src/renderer/shared/navigation';
import { contextIcons, slashCommands } from '../../src/renderer/chat/composer-commands';
import { Empty } from '../../src/renderer/shared/ui';
import { WorkDayMark } from '../../src/renderer/shared/workday-mark';

function decorativeDrawing(html: string, grid: number) {
  const svg = html.match(/<svg\b[^>]*>/g) ?? [];
  expect(svg).toHaveLength(1);
  expect(svg[0]).toContain(`viewBox="0 0 ${grid} ${grid}"`);
  expect(svg[0]).toContain('aria-hidden="true"');
  expect(svg[0]).toContain('focusable="false"');
  expect(html).not.toMatch(/<img\b|<image\b|#[\da-f]{3,8}\b/i);
  expect(html).toMatch(/<(path|rect|circle)\b/);
  expect(html.match(/\bart-accent(?=[" ])/g)).toHaveLength(1);
}

describe('inline illustrations', () => {
  const scenes = ['plugins', 'knowledge', 'schedules', 'skills', 'mcp', 'models', 'runHistory', 'chat', 'tasks'] as const;
  it.each(scenes)('renders the %s scene inside Empty', art => {
    const html = renderToStaticMarkup(createElement(Empty, { art, title: '空态标题', compact: true }, '说明'));
    decorativeDrawing(html, 96);
    expect(html).toContain('class="empty empty-compact"');
    expect(html).toContain('class="empty-art"');
    expect(html).toContain(`data-empty-art="${art}"`);
    expect(html).toContain('art-face');
    expect(html).toContain('<h3>空态标题</h3><p>说明</p>');
  });

  it.each(['skill', 'mcp', 'plugin'] as const)('gives %s a single badge and a decorative glyph', kind => {
    const html = renderToStaticMarkup(createElement(ComponentIcon, { kind }));
    decorativeDrawing(html, 24);
    expect(html).toContain(`<span class="component-badge" data-kind="${kind}"`);
    expect(html).toContain('stroke-width="1.6"');
    expect(html).toContain('stroke="currentColor"');
  });

  it('uses a distinct drawing and the matching display name for each component kind', () => {
    const kinds = ['skill', 'mcp', 'plugin'] as const;
    expect(kinds.map(kind => componentNames[kind])).toEqual(['Skill', 'MCP', 'Plugin']);
    const drawings = kinds.map(kind => renderToStaticMarkup(createElement(ComponentIcon, { kind }))
      .match(/<svg\b.*?<\/svg>/s)?.[0]);
    expect(new Set(drawings).size).toBe(kinds.length);
  });

  it('reuses component drawings in navigation, commands and context icons', () => {
    expect(pageLinks.插件.icon).toBe('plugin');
    for (const kind of ['skill', 'mcp', 'plugin'] as const) {
      expect(contextIcons[kind]).toBe(kind);
      if (kind !== 'mcp') expect(slashCommands.find(command => command.id === kind)?.icon).toBe(kind);
      const badge = renderToStaticMarkup(createElement(ComponentIcon, { kind }));
      const compact = renderToStaticMarkup(createElement(Icon, { name: contextIcons[kind], size: 'sm' }));
      const paths = (html: string) => html.match(/<svg\b[^>]*>(.*?)<\/svg>/s)?.[1];
      expect(paths(compact)).toEqual(paths(badge));
    }
  });

  it('keeps the paths and optical weights in sync between the UI mark and the brand file', () => {
    const ui = renderToStaticMarkup(createElement(WorkDayMark));
    const asset = readFileSync(new URL('../../assets/branding/workday-logo.svg', import.meta.url), 'utf8');
    const paths = (svg: string) => [...svg.matchAll(/<path d="([^"]+)"/g)].map(match => match[1]);
    expect(paths(ui)).toHaveLength(3);
    expect(paths(ui)).toEqual(paths(asset));
    for (const svg of [ui, asset]) {
      expect(svg).toMatch(/<(?:svg|g)\b[^>]*stroke-width="56"/);
      expect(svg).toMatch(/<path\b[^>]*stroke-width="64"/);
    }
  });

  it('keeps packaged PNGs out of renderer imports and CSS URLs', () => {
    const root = new URL('../../src/renderer/', import.meta.url);
    const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.(?:[jt]sx?|css)$/.test(file));
    const png = /(?:\bfrom\s*|\b(?:import|require|url|new URL)\s*\(?\s*)["']?[^"'()\s]+\.png\b/i;
    expect(sources.filter(file => png.test(readFileSync(new URL(file, root), 'utf8')))).toEqual([]);
  });
});
