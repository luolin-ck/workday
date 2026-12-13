import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyContext } from '../../src/shared/types';
import { Chat } from '../../src/renderer/chat/chat';
import { composerDrafts } from '../../src/renderer/chat/composer-drafts';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

// Server rendering has no activeElement. Supply the same focus-within signal as
// the browser, keeping the real composer, context, and draft state in the test.
const focus = vi.hoisted(() => ({ within: false }));
vi.mock('@mantine/hooks', async original => ({
  ...await original<typeof import('@mantine/hooks')>(),
  useFocusWithin: () => ({ focused: focus.within, ref: vi.fn() })
}));

const key = 'home:none';
afterEach(() => {
  vi.restoreAllMocks();
  focus.within = false;
  composerDrafts.inputDrafts.delete(key);
  composerDrafts.pendingContexts.delete(key);
  composerDrafts.pendingContexts.delete('new:none');
});

function render(home = true) {
  const state = {
    sources: [{ id: 'source', enabled: true, models: [{ id: 'm', name: '测试模型' }], chatModelIds: ['m'] }],
    projects: [], conversations: [], skills: [], knowledge: [],
    grants: [], plugins: [], tasks: [], drafts: [], defaultModel: null
  };
  const chat = createElement(Chat, {
    date: '2026-12-13', conversationId: null, onProjectChange: home ? vi.fn() : undefined
  });
  const html = renderToStaticMarkup(createElement(MantineProvider, {
    children: createElement(RuntimeContext.Provider, { value: { state } as unknown as Runtime }, chat)
  }));
  return { html, wrapper: html.match(/<div class="composer"[^>]*>/)?.[0], textarea: html.match(/<textarea[^>]*>.*?<\/textarea>/s)?.[0] };
}

it.each([true, false])('keeps all three content-width pickers between context and send in the input footer (Home %s)', home => {
  focus.within = true;
  const { html } = render(home);
  const [above, box] = html.split('class="composer-input"');
  const footer = box.split('class="composer-footer"')[1];
  expect(footer.match(/aria-label="(添加上下文|所属项目|选择工作流|选择模型与模型源|发送消息)"/g)).toEqual(
    ['添加上下文', '所属项目', '选择工作流', '选择模型与模型源', '发送消息'].map(label => `aria-label="${label}"`)
  );
  expect(footer.match(/dropdown-content/g)).toHaveLength(3);
  expect(above).not.toMatch(/composer-project|composer-picker/);
});

it('reserves the line above the box for Home and keeps project draft recovery and task scope available inside', () => {
  vi.spyOn(composerDrafts, 'saved').mockReturnValue([{ owner: 'fixture', text: '测试', recovered: true }]);
  composerDrafts.pendingContexts.set('new:none', { ...emptyContext(), date: '2026-12-13', calendarTasks: true });
  const [home] = render().html.split('class="composer-input"');
  expect(home).toContain('恢复草稿');
  expect(home).toContain('12/13 · 0 项');
  expect(home).toContain('总结全天');
  const [above, box] = render(false).html.split('class="composer-input"');
  expect(above).not.toMatch(/恢复草稿|取消全天/);
  expect(box).toContain('恢复草稿');
  expect(box).toContain('取消全天');
});

it('collapses a blurred empty Home composer to a single prompt, leaving project chat alone', () => {
  const home = render();
  expect(home.wrapper).toContain('data-collapsed="true"');
  expect(home.textarea).toContain('placeholder="问 AI 或安排今天…"');
  expect(render(false).wrapper).not.toContain('data-collapsed');
});

it('expands on focus anywhere inside and collapses again after leaving an empty composer', () => {
  focus.within = true;
  expect(render().wrapper).toContain('data-collapsed="false"');
  focus.within = false;
  expect(render().wrapper).toContain('data-collapsed="true"');
});

it('keeps an unfocused draft visible immediately on returning Home', () => {
  composerDrafts.inputDrafts.set(key, '合成草稿');
  const home = render();
  expect(home.wrapper).toContain('data-collapsed="false"');
  expect(home.textarea).toContain('合成草稿');
});

it('keeps context and attachments visible without text or focus', () => {
  for (const selected of [
    { knowledgeRefs: [{ id: 'note', version: 1 }] },
    { attachmentRefs: [{ token: 'test', name: 'test.txt', mime: 'text/plain' as const, size: 1 }] },
    { calendarTasks: true, date: '2026-12-13' }
  ]) {
    composerDrafts.pendingContexts.set(key, { ...emptyContext(), ...selected });
    expect(render().wrapper).toContain('data-collapsed="false"');
  }
});
