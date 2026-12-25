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

it.each([{items:docs}, {items:[]}])('keeps the only search box above the directory with $items.length documents', ({items}) => {
  const html = render(items);
  const menu = html.match(/<nav[^>]*aria-label="项目资料"[\s\S]*?<\/nav>/)?.[0] ?? '';
  expect(menu).toMatch(/aria-label="搜索资料"[\s\S]*class="knowledge-groups"/);
  expect(html.match(/<input\b/g)).toHaveLength(1);
  expect(html).not.toMatch(/<select\b|筛选资料|reference-toolbar|1 MiB/);
});

it('groups manual documents with their categories, rendering only the selected body', () => {
  const html = render(docs.map(item=>item.id==='other'?{...item,content:'最新资料的内容'}:item));
  const rows = html.match(/<button[^>]+class="knowledge-leaf"[\s\S]*?<\/button>/g) ?? [];
  expect(rows).toHaveLength(5);
  expect(rows.filter(row => row.includes('未分类'))).toHaveLength(2);
  expect(rows.find(row => row.includes('评审记录'))).toContain('会议纪要');
  expect(rows.find(row => row.includes('旧版规范'))).toContain('API 文档');
  expect(html).toContain('最新资料的内容');
  expect(html).not.toContain('下一步计划');
});

it('retains editing, removal and insertion only for non-archived manual documents', () => {
  for(const doc of docs){
    const html = render([doc]);
    expect(html).not.toContain('已归档');
    for (const action of ['编辑','移除','在新聊天中引用']) {
      expect(html.includes('>'+action+'<')).toBe(doc.projectId!=='archived');
    }
  }
});

it.each([
  ['  评审 ', ['note']],
  ['下一步计划', ['note']],
  [' api 文档 ', ['archive']],
  ['未分类', ['legacy','empty']],
  ['会议纪要', ['other','note']],
  ['本周计划', ['empty','note']],
  ['已完成项目', ['archive']],
  ['完全不匹配', []],
  ['  ', ['other','legacy','empty','note','archive']]
] as const)('searches all local documents by keyword "%s" without changing their order in storage', (query, expected) => {
  const names = new Map([['p','本周计划'],['archived','已完成项目']]);
  const original = docs.map(doc=>doc.id);
  expect(referenceResults(docs, query, names).map(item => item.id)).toEqual(expected);
  expect(docs.map(doc=>doc.id)).toEqual(original);
});
