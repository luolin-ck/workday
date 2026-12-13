import { Children, createElement, isValidElement, useRef, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { McpManager } from '../../src/renderer/plugin/plugins';
import { Modal, RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

// Render the dialog inline so the real confirmation callback can run without a portal.
vi.mock('../../src/renderer/shared/ui', async original => ({
  ...await original<typeof import('../../src/renderer/shared/ui')>(),
  Modal: vi.fn(({ children }) => createElement('dialog', null, children))
}));

const schema = { type: 'object', properties: { topic: { type: 'string' } } };
const limited = { type: 'object', properties: { topic: { const: '计划' } } };
const server = { id: 'mcp', name: '资料服务', ownerPluginId: null, enabled: true, configVersion: 3, prompts: [],
  tools: [{ name: 'lookup', inputSchema: schema }], resources: [{ name: '指南', uri: 'fixture://guide' }] };
const grant = { id: 'old', version: 2, mcpId: server.id, configVersion: 3, scopeType: 'conversation', scopeId: 'chat-id',
  capabilityType: 'tool', capabilityName: 'lookup', allowedSchema: limited };

function clickAction(node: ReactNode, action: string) {
  Children.forEach(node, child => {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) return;
    if (child.props.children === action) child.props.onClick?.();
    else clickAction(child.props.children, action);
  });
}

function render(action?: string, scheduleId?: string) {
  const call = vi.fn();
  const state = { mcpServers: [server], grants: [grant], conversations: [{ id: 'chat-id', title: '月末核对' }],
    schedules: [{ id: 'schedule-id', name: '每周简报' }] };
  function Manager() {
    const clicked = useRef(false);
    const tree = McpManager({ initialServerId: server.id, scheduleId });
    if (action && !clicked.current) {
      clicked.current = true;
      clickAction(tree, action);
    }
    return tree;
  }
  vi.mocked(Modal).mockClear();
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: { state, call } as unknown as Runtime }, createElement(Manager)) }));
  const modal: ComponentProps<typeof Modal> | undefined = vi.mocked(Modal).mock.calls[0]?.[0];
  return { html, call, modal, dialog: html.match(/<dialog>(.*?)<\/dialog>/s)?.[1] ?? '' };
}

it('offers grant controls without the manual tool or resource console', () => {
  const { html } = render();
  for (const label of ['授权只读范围', '授权此资源', '编辑范围', '撤销']) expect(html).toContain(label);
  expect(html.match(/手动调用|读取资源/g)).toBeNull();
});

it('confirms a named chat and tool with optional collapsed limits and no mandatory checkbox', async () => {
  const { modal, dialog, call } = render('授权只读范围');
  expect(modal?.title).toBe('授权只读能力');
  expect(modal?.submit).toBe('授权');
  for (const label of ['资料服务', '工具 · lookup', '聊天 · 月末核对', '仅允许只读调用，可随时撤销。',
    '<details><summary>高级：限定参数范围（JSON Schema）</summary>']) expect(dialog).toContain(label);
  expect(dialog).not.toMatch(/chat-id|checkbox/);
  expect(call).not.toHaveBeenCalled();
  await modal!.onSubmit!();
  expect(call).toHaveBeenCalledExactlyOnceWith('grants.save', { scopeType: 'conversation', scopeId: 'chat-id', mcpId: 'mcp',
    configVersion: 3, capabilityType: 'tool', capabilityName: 'lookup', readOnly: true, allowedSchema: schema });
});

it('shows the schedule and resource names but binds the exact resource URI', async () => {
  const { modal, dialog, call } = render('授权此资源', 'schedule-id');
  expect(dialog).toContain('定时计划 · 每周简报');
  expect(dialog).toContain('资源 · 指南');
  expect(dialog).not.toContain('schedule-id');
  await modal!.onSubmit!();
  expect(call).toHaveBeenCalledExactlyOnceWith('grants.save', { scopeType: 'schedule', scopeId: 'schedule-id', mcpId: 'mcp',
    configVersion: 3, capabilityType: 'resource', capabilityName: 'fixture://guide', readOnly: true,
    allowedSchema: { type: 'object', properties: { uri: { const: 'fixture://guide' } }, required: ['uri'], additionalProperties: false } });
});

it('revokes once before replacing a grant, preserving existing restrictions on retry', async () => {
  const { modal, call } = render('编辑范围');
  call.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('save failed'));
  await expect(modal!.onSubmit!()).rejects.toThrow('save failed');
  await modal!.onSubmit!();
  expect(call.mock.calls.map(([operation]) => operation)).toEqual(['grants.revoke', 'grants.save', 'grants.save']);
  expect(call.mock.calls[0][1]).toEqual({ id: 'old', expectedVersion: 2 });
  expect(call.mock.calls[2][1].allowedSchema).toEqual(limited);
});
