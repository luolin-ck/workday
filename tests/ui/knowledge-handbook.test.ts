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

function render(entries: { id: string }[]) {
  const state = { projects: [{ id: projectId, name: '月报' }], sources: [], conversations: [chat], distillations: entries,
    autoMemoryEnabled: true, runs: [], knowledge: [
      { id: 'old', name: '旧资料文件', content: '旧正文' }, { id: 'gone', removed: true, name: '已移除' },
      ...entries.map(entry => ({ id: entry.id, name: '自动提炼' }))
    ],
    handbook: { cases: [], predictions: [], sources: [], claims: [] } };
  return renderToStaticMarkup(createElement(MantineProvider, { env: 'test', children: createElement(RuntimeContext.Provider,
    { value: { state } as unknown as Runtime }, createElement(KnowledgePage)) }));
}
function tabs(html: string) {
  return [...html.matchAll(/<button[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g)].map(m => m[0]);
}

it('opens references directly with three counted tabs and compact empty collections', () => {
  const html = render([]);
  const buttons = tabs(html);
  expect(buttons.map(b => b.replace(/<[^>]*>|\s/g, ''))).toEqual(['我的资料1', '项目经验0', '我的工作链路0']);
  expect(buttons[0]).toContain('aria-selected="true"');
  expect(html.match(/class="empty empty-compact"/g)).toHaveLength(2);
  expect(html.match(/data-empty-art="knowledge"/g)).toHaveLength(2);
  for (const label of ['知识库', '旧资料文件', '未分类', '按分类筛选资料', '编辑', '移除', '对话中有依据的项目结论', '你在对话中采用的步骤']) expect(html).toContain(label);
  for (const label of ['新建资料', '导入文件', '导入至', 'reference-toggle', '已移除', '项目资料', '影子验证', '创建资料', '任务案例', '从已有对话提炼', '搜索知识库', '项目范围', '全部项目', '自动沉淀', 'role="status"', 'knowledge-toolbar']) expect(html).not.toContain(label);
});
it('separates references and both collections with their steps and checkable quotes', () => {
  const html = render([example, workflow]);
  expect(tabs(html).map(b => b.replace(/<[^>]*>|\s/g, ''))).toEqual(['我的资料1', '项目经验1', '我的工作链路1']);
  const [, docs, projects, personal] = html.split('role="tabpanel"');
  expect(docs).toContain('旧资料文件');
  expect(docs).not.toContain('自动提炼');
  expect(html).not.toContain('data-empty-art="knowledge"');
  for (const label of [example.title, example.steps[0].text, example.steps[0].evidence[0].quote]) expect(projects).toContain(label);
  for (const label of [workflow.title, workflow.steps[0].text, workflow.steps[0].evidence[0].quote]) expect(personal).toContain(label);
  expect(projects).not.toContain(workflow.title);
  expect(personal).not.toContain(example.title);
  expect(html).toContain('账目核对');
});
