import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { FileDraft } from '../../src/shared/types';
import { FileDraftPreview } from '../../src/renderer/chat/FileDraftPreview';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

const draft: FileDraft = {
  id:'draft', version:3, kind:'file', conversationId:'chat', projectId:'project', messageId:'reply', requestId:'turn',
  createdAt:'2026-12-16', updatedAt:'2026-12-16', status:'applied', binding:null,
  file:{path:'src/renderer/calendar/schedules.tsx',before:'old',after:'next',beforeHash:'a',afterHash:'b'}
};

function render(changes: Partial<FileDraft> = {}, readOnly = false, browser = true) {
  const runtime = {call:vi.fn(), report:vi.fn(), openBrowser:browser ? vi.fn() : undefined} as unknown as Runtime;
  const card = createElement(FileDraftPreview, { draft:{...draft, ...changes}, readOnly });
  const html = renderToStaticMarkup(createElement(WorkDayProvider, {appearance:'mono',
    children:createElement(RuntimeContext.Provider, {value:runtime}, card)})).split('</style>').at(-1)!;
  expect(runtime.call).not.toHaveBeenCalled();
  if (browser) expect(runtime.openBrowser).not.toHaveBeenCalled();
  return html;
}

it('separates filename, directory, status, comparison and current file preview', () => {
  const html = render();
  expect(html).toContain('<strong>schedules.tsx</strong>');
  expect(html).toContain('<small>src/renderer/calendar</small>');
  expect(html).toContain('已应用');
  expect(html).toContain('aria-label="查看修改前后内容 src/renderer/calendar/schedules.tsx"');
  expect(html).toContain('aria-label="预览文件"');
  expect(html).not.toMatch(/应用到文件夹|放弃|<pre/);
});

it.each([['pending','待确认','应用到文件夹'],['applying','应用待核对','核对并重试']] as const)(
  'keeps explicit decisions for %s and identifies a new file at the root', (status,label,action) => {
    const html = render({status, file:{...draft.file, path:'开工说明.md', before:null, beforeHash:null}});
    for (const text of ['开工说明.md','新建文件',label,action,'放弃']) expect(html).toContain(text);
    expect(html).not.toContain('预览文件');
  });

it.each([['unavailable','不可应用'],['discarded','已放弃']] as const)('shows %s without write actions', (status,label) => {
  const html = render({status,error:'原始文件已更改'});
  expect(html).toContain(label);
  expect(html).toContain('原始文件已更改');
  expect(html).not.toMatch(/核对并重试|应用到文件夹|预览文件/);
});

it('keeps both texts inline in archives and without a preview pane', () => {
  for (const html of [render({},true),render({status:'pending'},true),render({},false,false)]) {
    expect(html).toContain('<pre>old</pre>');
    expect(html).toContain('<pre>next</pre>');
    expect(html).not.toMatch(/<button|预览文件|应用到文件夹/);
  }
});
