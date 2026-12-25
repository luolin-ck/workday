import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { KnowledgePage, knowledgeBranches } from '../../src/renderer/knowledge/knowledge';
import { referenceResults } from '../../src/renderer/knowledge/References';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { Knowledge } from '../../src/shared/types';

const projectId = 'project';
const chat = { id: 'chat', projectId, title: '周二核对账目', archived: false };
const article = {
  id: 'invoice', version: 1, createdAt: '2026-01-01', updatedAt: '2026-02-01', projectId,
  category: '财务', topic: '对账', title: '同一笔款，为何在账上出现两次？',
  lead: '账单上两个相同的数字，有时指向两次不同的付款。',
  sections: [
    { heading: '先确定批次', body: '把凭证放回它所属的批次。\n\n不同批次分开复核。' },
    { heading: '再核对金额', body: '只在同一批里核对合计金额。' }
  ],
  // Even if older metadata is present, only the published article is rendered.
  kind: 'projectExperience', conversationId: chat.id,
  steps: [{ text: '原始要求', evidence: [{ messageId: 'm1', quote: '同一张凭证有两批' }] }]
};
const other = { ...article, id: 'receipt', topic: '收据', title: '收据存档', lead: '另一篇的导语' };
const third = { ...article, id: 'story', category: '写作', topic: '叙事', title: '留白的节奏',
  lead: '读者需要喘息的空当。', sections: [{ heading: '转折之前', body: '在动作之间留一点空白。' }] };

const manual = { id:'old', name:'旧资料文件', content:'旧正文', projectId:null, createdAt:'2025-11-01', updatedAt:'2025-11-01', removed:false, version:1 };
function render(entries: (Omit<typeof article, 'projectId'> & { projectId: string | null })[], autoMemoryEnabled = true, knowledgePending = 0, docs: Knowledge[] = [manual]) {
  const call = vi.fn();
  const state = { projects: [{ id: projectId, name: '月报' }, { id: 'archived', name: '年报', archived: true }], conversations: [chat], distillations: entries,
    autoMemoryEnabled, knowledgePending, knowledge: [
      ...docs, { id: 'gone', removed: true, name: '已移除' },
      ...entries.map(entry => ({ id: entry.id, name: '自动提炼', projectId }))
    ] };
  const html = renderToStaticMarkup(createElement(MantineProvider, { env: 'test', children: createElement(RuntimeContext.Provider,
    { value: { state, call } as unknown as Runtime }, createElement(KnowledgePage, { onInsert: vi.fn() })) }));
  expect(call).not.toHaveBeenCalled();
  return html;
}

function tabs(html: string) {
  return [...html.matchAll(/<button[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g)].map(m => m[0]);
}

it('opens the tree and keeps manual documents in their own panel', () => {
  const html = render([]);
  const buttons = tabs(html);
  expect(buttons.map(b => b.replace(/<[^>]*>|\s/g, ''))).toEqual(['知识树0', '我的资料1']);
  expect(buttons[0]).toContain('aria-selected="true"');
  const [, tree, docs] = html.split('role="tabpanel"');
  expect(tree).toContain('class="empty empty-compact"');
  expect(tree).toContain('data-empty-art="knowledge"');
  expect(tree).toContain('知识树还没有内容');
  expect(tree).toContain('工作方法');
  expect(tree).toContain('工作流程');
  expect(tree).not.toContain('旧资料文件');
  for (const label of ['旧资料文件', '搜索资料', '编辑', '移除']) expect(docs).toContain(label);
  expect(docs).not.toContain('已移除');
});

it('groups topics under collapsible categories and renders only one article with a chapter outline', () => {
  const html = render([other, article, third]);
  expect(tabs(html).map(b => b.replace(/<[^>]*>|\s/g, ''))).toEqual(['知识树3', '我的资料1']);
  const [, tree, docs] = html.split('role="tabpanel"');
  expect(tree).toContain('aria-label="搜索知识树"');
  expect(tree.match(/class="knowledge-branch"[^>]*aria-expanded="true"/g)).toHaveLength(2);
  expect(tree.match(/class="knowledge-leaf"/g)).toHaveLength(3);
  expect(tree.match(/class="knowledge-leaf"[^>]*aria-current="true"/g)).toHaveLength(1);
  expect(tree).toContain('class="knowledge-outline"');
  for (const label of ['财务', '写作', '对账', '收据', '叙事']) expect(tree).toContain(label);
  const readers = tree.match(/<article\b[\s\S]*?<\/article>/g) ?? [];
  expect(readers).toHaveLength(1);
  for (const label of ['月报', article.title, article.lead, '先确定批次', '再核对金额', '在新聊天中引用',
    '把凭证放回它所属的批次。</p><p>不同批次分开复核。']) expect(readers[0]).toContain(label);
  for (const label of [chat.title, '查看来源', '定位原话', '原始要求', '同一张凭证有两批', other.lead, '我的工作链路', '项目经验']) {
    expect(tree).not.toContain(label);
  }
  expect(docs).not.toContain('自动提炼');
});

it('explains pending work and disables manual organization when memory is off', () => {
  expect(render([], true, 2)).toContain('原模型');
  const disabled = render([], false, 2);
  expect(disabled).toContain('自动记忆已关闭');
  expect(disabled).not.toContain('点击「整理」');
  expect(disabled).toMatch(/<button[^>]+disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*?>整理</);
});

const latest = {
  ...manual, id:'current', projectId, category:'项目总结', name:'重复付款已经排除', createdAt:'2026-02-12T03:04:05Z',
  projectSummary:{projectName:'月度明细', lead:article.lead, sections:article.sections},
  content:[article.lead, ...article.sections.flatMap(section=>[section.heading, section.body])].join('\n')
};
const earlier = { ...latest, id:'early', name:'还有两笔付款待核实', createdAt:'2026-01-20', updatedAt:'2026-03-04',
  projectSummary:{...latest.projectSummary, lead:'初稿的导语'}, content:'初稿的导语' };
const archived = { ...latest, id:'archive', name:'年终核对', projectId:'archived', createdAt:'2026-01-25',
  projectSummary:{...latest.projectSummary, projectName:'年报'} };

it('groups saved editions by project, opens the newest first and keeps both the earlier and manual documents available', () => {
  const [heading, tree, docs] = render([article], true, 3, [earlier, archived, latest, manual]).split('role="tabpanel"');
  expect(heading).toContain('项目理解');
  expect(tree).not.toContain(latest.name);
  const menu = docs.match(/<nav[\s\S]*?<\/nav>/)?.[0] ?? '';
  expect(menu).toMatch(/aria-label="搜索资料"[\s\S]*class="knowledge-groups"/);
  expect(docs).not.toMatch(/<select\b|筛选资料|reference-toolbar/);
  expect(menu.match(/class="knowledge-branch"/g)).toHaveLength(3);
  expect(menu.match(/class="knowledge-leaf"/g)).toHaveLength(4);
  expect(menu).toMatch(/月报.*重复付款已经排除.*还有两笔付款待核实.*年报.*旧资料文件/);
  expect(menu).toContain('class="knowledge-outline"');
  const readers = docs.match(/<article\b[\s\S]*?<\/article>/g) ?? [];
  expect(readers).toHaveLength(1);
  for (const label of [latest.name, '月度明细', latest.createdAt, article.lead, '<h3>先确定批次</h3>',
    '把凭证放回它所属的批次。</p><p>不同批次分开复核。', 'Agent 的项目理解', '纠正', '移除']) expect(readers[0]).toContain(label);
  for (const label of ['编辑', '引用', '插入当前对话', '已纠正', '初稿的导语', manual.content]) expect(readers[0]).not.toContain(label);
  expect(docs).toContain('导入资料');
});

it('labels a locally corrected edition and keeps the original project understanding available', () => {
  const corrected = {...latest,id:'correction',createdAt:'2026-02-14',name:'仍有一笔付款待核实',
    projectSummary:{...latest.projectSummary,corrected:true as const,lead:'两笔里的另一笔已确认。'}};
  const docs = render([], true, 0, [latest, corrected]).split('role="tabpanel"')[2];
  const reader = docs.match(/<article\b[\s\S]*?<\/article>/)?.[0] ?? '';
  expect(docs.match(/class="knowledge-leaf"/g)).toHaveLength(2);
  expect(docs).toContain(latest.name);
  for(const text of [corrected.name, corrected.projectSummary.lead, '已纠正', '>纠正<']) expect(reader).toContain(text);
  expect(reader).not.toContain(article.lead);
  expect(reader).not.toContain('引用');
});

it('finds saved editions under their original and current project names and in their text', () => {
  const names = new Map([[projectId, '月报']]);
  const find = (text:string) => referenceResults([earlier, archived, latest, manual], text, names).map(item=>item.id);
  expect(find('月报')).toEqual(['current', 'early']);
  expect(find('月度明细')).toEqual(['current', 'early']);
  expect(find('初稿的导语')).toEqual(['early']);
  expect(find('旧正文')).toEqual(['old']);
});

it('presents saved project understanding the same way after archival, including corrections', () => {
  const docs = render([], true, 0, [archived]).split('role="tabpanel"')[2];
  expect(docs).toMatch(/<nav[^>]*aria-label="项目资料"[\s\S]*?>年报<\/span>/);
  expect(docs).not.toContain('归档');
  expect(docs).toContain(article.lead);
  expect(docs).toContain('纠正');
  expect(docs).toContain('移除');
  expect(docs).not.toContain('编辑');
  expect(docs).not.toContain('在新聊天中引用');
});

it('retains edit and insert controls for a manual document opened in a mixed collection', () => {
  const docs = render([], true, 0, [latest, {...manual, updatedAt:'2026-03-03'}]).split('role="tabpanel"')[2];
  const reader = docs.match(/<article\b[\s\S]*?<\/article>/)?.[0] ?? '';
  for(const label of [manual.name, manual.content, '编辑', '移除', '在新聊天中引用']) expect(reader).toContain(label);
  expect(reader).not.toContain(article.lead);
});

it('searches published text across a whole topic, never the hidden inputs', () => {
  const entries = [third, other, article];
  const byQuery = (query: string) => knowledgeBranches(entries, query)
    .map(([category, leaves]) => [category, leaves.map(leaf => leaf.id)]);
  expect(byQuery(' 财务 ')).toEqual([['财务', ['invoice', 'receipt']]]);
  expect(byQuery('先确定批次')).toEqual([['财务', ['invoice', 'receipt']]]);
  for (const term of ['叙事', '留白的节奏', '转折之前', '动作之间']) expect(byQuery(term)).toEqual([['写作', ['story']]]);
  expect(byQuery('另一篇的导语')).toEqual([['财务', ['receipt']]]);
  expect(byQuery('核对合计金额')).toEqual([['财务', ['invoice', 'receipt']]]);
  expect(byQuery('同一张凭证有两批')).toEqual([]);
  expect(entries.map(entry => entry.id)).toEqual(['story', 'receipt', 'invoice']);
});

it('uses the project name only where it disambiguates equal topic names in the tree', () => {
  const menu = render([article, other]).match(/<nav[\s\S]*?<\/nav>/)?.[0];
  expect(menu).not.toContain('月报');
  const choices = render([article, { ...article, id: 'invoice-2', projectId: null }]).match(/<nav[\s\S]*?<\/nav>/)?.[0];
  expect(choices).toContain('月报');
  expect(choices).toContain('不在项目中');
});
