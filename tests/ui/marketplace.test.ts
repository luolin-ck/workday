import { MantineProvider } from '@mantine/core';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { featuredReferences } from '../../src/renderer/plugin/featured/references';
import { PluginsPage } from '../../src/renderer/plugin/plugins';
import { ExternalSkills, FeaturedResults } from '../../src/renderer/skill/ExternalSkills';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

function render(node: ReactNode) {
  const runtime = { state: { skills: [], plugins: [], mcpServers: [] }, call: vi.fn() } as unknown as Runtime;
  return renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: runtime }, node) }));
}

const list = (filter: string, query = '') => render(createElement(FeaturedResults, {
  items: [...featuredReferences, { kind: 'skill', name: 'huggingface-papers', description: 'Look up papers',
    installed: false, conflict: false }], filter, query, onOpen: vi.fn(),
}));
const headings = (html: string) => Array.from(html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs), match =>
  match[1].replace(/<[^>]*>/g, '').replace(/\s/g, ''));

it('names the single entry, heading, results and search consistently', () => {
  const entry = render(createElement(PluginsPage));
  const market = render(createElement(ExternalSkills, { onBack: vi.fn(), onAdded: vi.fn() }));
  expect(entry.match(/插件市场/g)).toHaveLength(1);
  expect(market).toContain('<h1>插件市场</h1>');
  expect(market).toContain('aria-label="搜索插件市场"');
  expect(market).toContain('aria-label="插件市场列表"');
  expect(market.match(/aria-label="筛选类型"/g)).toHaveLength(1);
  expect(entry + market).not.toMatch(/精选插件|最近同步/);
});

it('separates types in the all view with headings, filtered counts and named lists', () => {
  const html = list('all');
  expect(headings(html)).toEqual(['Skill1','MCP2','Plugin2']);
  expect(html.match(/role="list"/g)).toHaveLength(3);
  expect(html.match(/role="listitem"/g)).toHaveLength(5);
  expect(html).not.toContain('component-type');
  expect(headings(list('all','  server-memory '))).toEqual(['MCP1']);
  expect(headings(list('all','expo'))).toEqual(['Plugin1']);
  expect(headings(list('all','papers'))).toEqual(['Skill1']);
});

it('avoids repeated group labels for one type and announces an empty search once', () => {
  for (const filter of ['skill', 'mcp', 'plugin']) {
    expect(headings(list(filter))).toEqual([]);
    expect(list(filter).match(/role="list"/g)).toHaveLength(1);
    const empty = list(filter,'no-such-market-result');
    expect(empty).not.toMatch(/role="listitem"|<h2/);
    expect(empty.match(/role="status"/g)).toHaveLength(1);
  }
  expect(list('all','no-such-market-result')).toContain('没有匹配的结果');
});
