import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { References, referenceResults } from '../../src/renderer/knowledge/References';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { Knowledge } from '../../src/shared/types';

const base = { removed:false, version:1, createdAt:'2026-01-01', updatedAt:'2026-01-01', projectId:null, content:'正文' };
const docs: Knowledge[] = [
  { ...base, id:'legacy', name:'旧资料' },
  { ...base, id:'empty', name:'清空分类的资料', category:null, projectId:'p' },
  { ...base, id:'note', name:'评审记录', category:'会议纪要', projectId:'p', content:'下一步计划' },
  { ...base, id:'other', name:'讨论记录', category:'会议纪要', updatedAt:'2026-01-02' },
  { ...base, id:'archive', name:'旧版规范', category:'API 文档', projectId:'archived' }
];

function render(items = docs) {
  const state = { projects:[{id:'p',name:'本周计划'},{id:'archived',name:'已完成项目',archived:true}] };
  const value = { state, call:vi.fn() } as unknown as Runtime;
  const children = createElement(References, { docs:items, onInsert:vi.fn() });
  const html = renderToStaticMarkup(createElement(MantineProvider, { env:'test',
    children:createElement(RuntimeContext.Provider, {value, children}) }));
  expect(value.call).not.toHaveBeenCalled();
  return html;
}

it('keeps closed references out of the page body and removes the obsolete file limit',()=>{
  expect(render([])).not.toContain('1 MiB');
  expect(render()).not.toContain('下一步计划');
});

it('shows categories beside each document and one filter choice per category', () => {
  const html = render();
  expect(html).toContain('aria-label="按项目筛选资料"');
  expect(html).toContain('aria-label="按分类筛选资料"');
  expect(html).toContain('aria-label="搜索资料"');
  expect(html.match(/<option[^>]*>会议纪要<\/option>/g)).toHaveLength(1);
  const summaries = html.match(/<summary>[\s\S]*?<\/summary>/g) ?? [];
  expect(summaries.filter(row => row.includes('未分类'))).toHaveLength(2);
  expect(summaries.find(row => row.includes('评审记录'))).toContain('会议纪要');
  expect(summaries.find(row => row.includes('旧版规范'))).toContain('API 文档');
});

it('retains editing, removal and insertion only for non-archived projects', () => {
  const html = render();
  expect(html).toContain('已归档');
  for (const action of ['编辑','移除','在新聊天中引用']) expect(html.split('>'+action+'<')).toHaveLength(5);
});

it('derives the choices from the selected project, without hiding options during a search', () => {
  const project = referenceResults(docs, 'p', '会议纪要', '下一步');
  expect(project.categories.sort()).toEqual(['会议纪要', '未分类']);
  expect(project.list.map(d => d.id)).toEqual(['note']);
  const personal = referenceResults(docs, '', '未分类', '');
  expect(personal.list.map(d => d.id)).toEqual(['legacy']);
  expect(referenceResults(docs, 'p', '未分类', '').list.map(d => d.id)).toEqual(['empty']);
  expect(referenceResults(docs, '*', '会议纪要', '').list.map(d => d.id)).toEqual(['other','note']);
});

it.each([
  ['  评审 ', ['note']],
  ['下一步计划', ['note']],
  [' api 文档 ', ['archive']],
  ['未分类', ['legacy','empty']],
  ['完全不匹配', []]
] as const)('searches names, bodies and categories with "%s"', (query, expected) => {
  expect(referenceResults(docs, '*', '', query).list.map(item => item.id)).toEqual(expected);
});

it('clears a category that disappeared after an edit and keeps the document visible', () => {
  const result = referenceResults(docs, 'p', '已不存在的分类', '');
  expect(result.selectedCategory).toBe('');
  expect(result.list.map(item => item.id)).toEqual(['empty','note']);
});
