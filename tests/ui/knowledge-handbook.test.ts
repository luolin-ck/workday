import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it } from 'vitest';
import { KnowledgePage } from '../../src/renderer/knowledge/knowledge';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

const projectId = 'project';
const chat = { id: 'chat', projectId, title: '账目核对', archived: false };
const example = { updatedAt: '2026-01-01', id: 'invoice', title: '对账口径', projectId, conversationId: chat.id, kind: 'projectExperience',
  steps: [{ text: '批次号能区分重复付款。', evidence: [{ messageId: 'm1', quote: '同一张凭证有两批' }] }] };
const workflow = { ...example, id: 'work', title: '复核对账差异', kind: 'workflow',
  steps: [{ text: '按批次拆开，再核账。', evidence: [{ messageId: 'm2', quote: '我先区分批次，再检查金额' }] }] };

function render(entries: unknown[]) {
  const state = { projects: [{ id: projectId, name: '月报' }], sources: [], conversations: [chat], distillations: entries,
    autoMemoryEnabled: true, runs: [], knowledge: [{ id: 'old', name: '旧资料文件', content: '旧正文' }],
    handbook: { cases: [], predictions: [], sources: [], claims: [] } };
  return renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: { state } as unknown as Runtime }, createElement(KnowledgePage)) }));
}
it('opens one knowledge page with both collections and without document or judgment tabs', () => {
  const html = render([]);
  for (const label of ['知识库', '项目经验', '我的工作链路', '旧资料文件', '新建资料', 'aria-expanded="true"']) expect(html).toContain(label);
  for (const label of ['role="tab"', '项目资料', '影子验证', '创建资料', '任务案例', '从已有对话提炼', '搜索知识库', '项目范围', '全部项目', '自动沉淀', 'role="status"', 'knowledge-toolbar']) expect(html).not.toContain(label);
});
it('shows one synthesized item with its ordered steps and checkable quotes in the correct collection', () => {
  const html = render([example, workflow]);
  const start = html.indexOf('>项目经验<'), second = html.indexOf('>我的工作链路<');
  expect(start).toBeGreaterThan(-1);
  expect(second).toBeGreaterThan(start);
  const projects = html.substring(start, second), personal = html.substring(second);
  for (const label of [example.title, example.steps[0].text, example.steps[0].evidence[0].quote]) expect(projects).toContain(label);
  for (const label of [workflow.title, workflow.steps[0].text, workflow.steps[0].evidence[0].quote]) expect(personal).toContain(label);
  expect(projects).not.toContain(workflow.title);
  expect(personal).not.toContain(example.title);
  expect(html).toContain('账目核对');
});
