import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CatalogListItem } from '../../src/renderer/shared/CatalogListItem';
import { PluginDetail } from '../../src/renderer/plugin/PluginDetail';

it.each([false, true])('keeps status beside the description with inlineActions=%s', inlineActions => {
  const row = createElement(CatalogListItem, {
    name: '评审', description: '整理材料', meta: 'v1', status: { icon: 'check', label: '已启用' },
    icon: null, inlineActions, onOpen: vi.fn(), children: null
  });
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: row }));
  const summary = html.match(/class="plugin-item-summary">(.*?)<\/button>/s)?.[1] ?? '';
  expect(summary).toContain('整理材料</span><span class="plugin-item-summary-status"');
  expect(summary).toMatch(/role="img" aria-label="已启用"><svg.*?<\/svg>已启用<\/span>/);
  expect(html).toContain('aria-description="整理材料 · 已启用"');
  expect(html.includes('aria-label="更多操作 评审"')).toBe(!inlineActions);
  expect(html.includes('aria-label="评审操作"')).toBe(inlineActions);
});

it.each([true, false])('shows plugin state and respects disabled trials when enabled=%s', enabled => {
  const entity = { version: 1, createdAt: '', updatedAt: '', description: '' };
  const detail = createElement(PluginDetail, {
    plugin: { ...entity, id: 'p', pluginKey: 'review', packageVersion: '1.0', name: '评审', enabled, skillIds: ['s'], mcpIds: [] },
    skills: [{ ...entity, id: 's', ownerPluginId: 'p', name: '检查', enabled: true, content: '' }],
    servers: [], busy: false, onBack: vi.fn(), onManage: vi.fn(), onUninstall: vi.fn(), onToggle: vi.fn(),
    onOpenSkill: vi.fn(), onOpenMcp: vi.fn(), onTry: vi.fn()
  });
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: detail }));
  const header = html.match(/<header.*?<\/header>/s)?.[0] ?? '';
  const example = html.match(/<button[^>]*aria-label="试用 检查".*?<\/button>/s)?.[0] ?? '';
  expect(header).toContain(`class="plugin-detail-state">${enabled ? '已启用' : '已停用'}`);
  expect(header).toMatch(/Plugin 更多操作.*?管理.*?立即试用/s);
  expect(example.includes('disabled=""')).toBe(!enabled);
  expect(example.includes('lucide-chevron-right')).toBe(true);
});
