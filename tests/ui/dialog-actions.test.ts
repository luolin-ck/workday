import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { SkillDetail } from '../../src/renderer/skill/SkillDetail';
import { QuickOpen } from '../../src/renderer/shared/QuickOpen';
import { ShortcutProvider } from '../../src/renderer/shared/ShortcutProvider';
import { ShotMenu } from '../../src/renderer/screenshots/ShotMenu';
import { MessageActions, SentAttachments } from '../../src/renderer/chat/ChatMessageContent';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { Message, Skill } from '../../src/shared/types';

// Render portalled contents in place even for dialogs awaiting activation.
vi.mock('@mantine/core', async original => {
  const inline = ({ children }: { children: ReactNode }) => children;
  return { ...await original<typeof import('@mantine/core')>(),
    Modal: Object.assign(inline, { Root: inline, Content: inline, Body: inline, Overlay: () => null, Title: 'h2' }) };
});

const skill = { name: '写作', enabled: true, content: '说明', description: '辅助写作' } as Skill;
const message = { role: 'user', content: '消息', snapshot: { attachments: [{ name: '图.png', mime: 'image/png', size: 42 }] } } as Message;
it.each([
  ['Skill', createElement(SkillDetail, { skill, onClose: vi.fn() }), ['关闭', '立即试用']],
  ['quick open', createElement(QuickOpen, { onOpen: vi.fn(), children:()=>null }), ['关闭']],
  ['capture error', createElement(ShotMenu, { onQuickOpen:vi.fn(), children:'WorkDay' }), ['知道了']],
  ['message details', createElement(MessageActions, { message, model: '' }), ['关闭']],
  ['image preview', createElement(SentAttachments, { message }), ['关闭']]
] as const)('keeps %s dialog actions together in one footer', (_, element, actions) => {
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: { state: { plugins: [] } } as unknown as Runtime }, createElement(ShortcutProvider, { children: element })) }));
  const parts = html.split(/<div class="[^"]*\bmodal-footer\b[^"]*">/);
  expect(parts).toHaveLength(2);
  const footer = parts[1].split('</div>')[0];
  expect(Array.from(footer.matchAll(/<button\b.*?<\/button>/gs), button => button[0].replace(/<[^>]*>/g, ''))).toEqual(actions);
});
