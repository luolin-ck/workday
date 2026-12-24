import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MessageBody, SentAttachments } from '../../src/renderer/chat/ChatMessageContent';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import type { Message } from '../../src/shared/types';

function render(child: ReactNode, available = true) {
  const value = { openBrowser: available ? () => {} : undefined } as unknown as Runtime;
  return renderToStaticMarkup(createElement(WorkDayProvider, { appearance: 'mono',
    children: createElement(RuntimeContext.Provider, { value }, child) }));
}

it('opens web and project links explicitly in the conversation, keeping unsupported schemes and images inert', () => {
  const content = '[网页](https://example.com) [报告](./报告.pdf) [本地](file:///tmp/demo.html) [危险](javascript:alert) ![图片](https://example.com/test.png)';
  const child = createElement(MessageBody, { message: { role: 'assistant', content } });
  const html = render(child);
  expect(html.match(/<button\b/g)).toHaveLength(3);
  expect(html).not.toMatch(/<a\s|<img\s|javascript:/);
  expect(render(child, false)).not.toContain('<button');
});

it('provides a preview button for a sent PDF even without an inline thumbnail', () => {
  const message = { id: 'message', conversationId: 'conversation',
    snapshot: { attachments: [{ name: '报告.pdf', mime: 'application/pdf', size: 42 }] } } as unknown as Message;
  const child = createElement(SentAttachments, { message });
  expect(render(child)).toContain('aria-label="预览 报告.pdf"');
  expect(render(child, false)).not.toContain('aria-label="预览 报告.pdf"');
});

it('renders a single standalone HTML link as a website card and retains ordinary user text around a URL', () => {
  const card = render(createElement(MessageBody, { message: { role: 'assistant', content: '[报告](report.html)' } }));
  expect(card).toContain('message-resource-card');
  expect(card).toContain('网站');
  const text = render(createElement(MessageBody, { message: { role: 'user', content: '看 https://example.com/a，保留正文' } }));
  expect(text).toMatch(/<button[^>]*>https:\/\/example\.com\/a<\/button>，保留正文/);
});

it('keeps space for chat, clamps the draggable panel and uses the full area in a narrow window', async () => {
  const { splitWidth } = await import('../../src/renderer/projects/ProjectBrowser');
  expect(splitWidth(1000, 320, 350, null)).toBe(500);
  expect(splitWidth(1000, 320, 350, 790)).toBe(680);
  expect(splitWidth(1000, 320, 350, 100)).toBe(350);
  expect(splitWidth(669, 320, 350, 400)).toBeNull();
});

it.each([
  [null, false, '新聊天'],
  ['empty', false, '已保存的空对话'],
  ['history', true, '已有消息']
] as const)('keeps only the browser toggle until %s has visible messages', async (conversationId, hasMessages, title) => {
  const { ProjectBrowser } = await import('../../src/renderer/projects/ProjectBrowser');
  const props = {
    scope: { projectId: null, conversationId, draftKey: 'draft' },
    title, hasMessages, visible: true, canGrant: true, onQuote: () => false, children: null
  };
  const html = render(createElement(ProjectBrowser, props));
  const header = html.match(/<div class="browser-header"[^>]*>.*?<\/div>/s)?.[0];
  expect(header).toContain('aria-label="打开浏览器"');
  expect(header?.includes(title)).toBe(hasMessages);
  expect(header?.includes('<strong')).toBe(hasMessages);
});

it('shows distinct controls for tabs, navigation and releasing AI control', async () => {
  const { BrowserToolbar } = await import('../../src/renderer/projects/ProjectBrowser');
  const tab = { id: 'web', kind: 'web' as const, title: '测试页', url: 'https://example.com', loading: false, back: true, forward: false, granted: true, busy: false };
  const html = render(createElement(BrowserToolbar, { tabs: [tab, { ...tab, id: 'file', kind: 'file', title: '报价单', granted: false }],
    tab, full: false, narrow: false, canGrant: true, toggleFull: () => {}, collapse: () => {}, send: () => {} }));
  for (const label of ['接管浏览器','收起浏览器','新建标签页','打开文件预览','网址','后退','前进','关闭 报价单']) {
    expect(html).toContain('aria-label="'+label+'"');
  }
  expect(html).toContain('aria-selected="true"');
});

it('retains the draft route after the first send and separates other projects and chats', async () => {
  const { browserKey } = await import('../../src/renderer/projects/ProjectBrowser');
  const draft = { projectId: 'p', conversationId: null, draftKey: 'first' };
  const saved = { ...draft, draftKey: 'next', conversationId: 'first' };
  expect(browserKey(draft)).toBe(browserKey(saved));
  expect(browserKey({ ...saved, projectId: 'other' })).not.toBe(browserKey(draft));
  expect(browserKey({ ...saved, conversationId: 'other' })).not.toBe(browserKey(draft));
});

it('offers system file actions in the preview of a generated output', async () => {
  const { BrowserToolbar } = await import('../../src/renderer/projects/ProjectBrowser');
  const file = { id:'image', kind:'file' as const, title:'animation.gif', url:'animation.gif', loading:false,
    back:false, forward:false, granted:false, busy:false };
  for (const output of [undefined, {messageId:'message',artifactId:'gif'}, {workId:'work',artifactId:'document'}]) {
    const tab = {...file, output};
    const html = render(createElement(BrowserToolbar,{tabs:[tab],tab,full:false,narrow:false,canGrant:false,
      toggleFull:()=>{},collapse:()=>{},send:()=>{}}));
    for (const name of ['打开文件', '打开所在目录']) expect(html.includes('aria-label="'+name+'"')).toBe(!!output);
  }
});

it('allows expansion in narrow layouts so chat and browser remain reachable without cancelling access', async () => {
  const { BrowserToolbar } = await import('../../src/renderer/projects/ProjectBrowser');
  const tab = { id: 'w', kind: 'web' as const, title: '合成页面', url: 'https://example.com', loading: false, back: false, forward: false, granted: true, busy: true };
  const html = render(createElement(BrowserToolbar, { tabs: [tab], tab, full: false, narrow: true, canGrant: true, toggleFull: () => {}, collapse: () => {}, send: () => {} }));
  expect(html).toContain('aria-label="展开浏览器"');
  expect(html).toContain('AI 正在操作此页');
});

it('can share a blank tab and offers a separate quote button on a loaded page without granting AI access', async () => {
  const { BrowserToolbar } = await import('../../src/renderer/projects/ProjectBrowser');
  const tab = { id: 'w', kind: 'web' as const, title: '', url: '', loading: false, back: false, forward: false, granted: false, busy: false };
  function toolbar(url: string) {
    const current = { ...tab, url };
    return render(createElement(BrowserToolbar, { tabs: [current], tab: current, full: false, narrow: false, canGrant: true, toggleFull: () => {}, collapse: () => {}, send: () => {} }));
  }
  const button = (html: string, label: string) => html.match(new RegExp('<button[^>]*aria-label="' + label + '"[^>]*>'))?.[0];
  expect(toolbar('')).toContain('placeholder="Google 搜索或网址"');
  expect(toolbar('')).toContain('aria-description="输入网址或用 Google 搜索"');
  expect(toolbar('')).not.toContain('google.com');
  expect(button(toolbar(''), '允许 AI 操作此页')).not.toContain('disabled');
  expect(button(toolbar(''), '引用选中文本')).toContain('disabled');
  expect(button(toolbar('https://example.com/'), '引用选中文本')).not.toContain('disabled');
});

it('omits approval for an internal preview and only offers takeover while the agent uses it',async()=>{
  const {BrowserToolbar}=await import('../../src/renderer/projects/ProjectBrowser');
  const toolbar=(internal:boolean,granted=false)=>{
    const tab={id:'f',kind:'file' as const,title:'report.html',url:'report.html',loading:false,back:false,forward:false,busy:false,internal,granted};
    return render(createElement(BrowserToolbar,{tabs:[tab],tab,full:false,narrow:false,canGrant:true,
      toggleFull:()=>{},collapse:()=>{},send:()=>{}}));
  };
  expect(toolbar(true)).not.toMatch(/允许 AI 操作此页|接管浏览器|browser-control-status/);
  expect(toolbar(true)).not.toContain('Google');
  expect(toolbar(true,true)).toContain('接管浏览器');
  expect(toolbar(true,true)).not.toContain('browser-control-status');
  expect(toolbar(false)).toContain('允许 AI 操作此页');
});
