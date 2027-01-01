import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { SkillDetail } from '../../src/renderer/skill/SkillDetail';
import { QuickOpen } from '../../src/renderer/shared/QuickOpen';
import { ShortcutProvider } from '../../src/renderer/shared/ShortcutProvider';
import { ShotMenu } from '../../src/renderer/screenshots/ShotMenu';
import { ShotPanels } from '../../src/renderer/screenshots/ShotPanels';
import { MessageActions, SentAttachments } from '../../src/renderer/chat/ChatMessageContent';
import { Modal, RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';
import type { Message, Skill } from '../../src/shared/types';

// Render portalled contents in place even for dialogs awaiting activation.
vi.mock('@mantine/core', async original => {
  const inline = ({ children }: { children: ReactNode }) => children;
  return { ...await original<typeof import('@mantine/core')>(),
    Modal: Object.assign(inline, { Root: inline, Content: inline, Body: inline, Overlay: () => null, Title: 'h2' }) };
});

const skill = { name: '写作', enabled: true, content: '说明', description: '辅助写作' } as Skill;
const message = { role: 'user', content: '消息', snapshot: { attachments: [{ name: '图.png', mime: 'image/png', size: 42 }] } } as Message;
const shotError = (permission: boolean, readFailed = false, canReset = false) => createElement(ShotPanels, {
  shot: { phase: 'error', permission, readFailed, canReset, message: permission ? '请允许 WorkDay 录制屏幕。' : '未获得画面。' },
  act: vi.fn(), busy: false, message: ''
});
it.each([true, false])('provides a manual alternative in the permission guide (drag enabled: %s)', canDrag => {
  const guide = createElement(ShotPanels, { shot: { phase: 'permission-guide', canDrag, step:'manual', canReset:false, canRestart:false }, act: vi.fn(), busy: false, message: '' });
  const html = renderToStaticMarkup(createElement(MantineProvider, { children: guide }));
  expect(html).toContain('重启 WorkDay');
  expect(html).toContain('「＋」');
  expect(html).toContain('「−」');
  expect(html).toMatch(/shot-permission-symbol[^>]*><svg[^>]+lucide-plus[\s\S]*?<svg[^>]+lucide-minus/);
  expect(html).not.toContain('shot-permission-actions');
  expect(html).toMatch(/shot-permission-copy[^>]*>[\s\S]*?重启 WorkDay。<\/p><\/div>/);
  expect(html).toContain('关闭录屏权限引导');
  expect(html.includes('draggable="true"')).toBe(canDrag);
  expect(html.includes('在访达中显示 WorkDay')).toBe(canDrag);
  expect(html).not.toContain('打开系统设置');
});

it.each(['enable','add'] as const)('shows only the relevant screenshot instruction (%s)', step => {
  const guide = createElement(ShotPanels, {shot:{phase:'permission-guide',canDrag:true,step,canReset:step==='enable',canRestart:true},act:vi.fn(),busy:false,message:''});
  const html = renderToStaticMarkup(createElement(MantineProvider,{children:guide}));
  expect(html).not.toContain('重新授权');
  expect(html).not.toContain('⌘Q');
  expect(html).not.toContain('「−」');
  expect(html).toContain('重启 WorkDay');
  expect(html).toContain('打开 WorkDay 右侧的开关');
  expect(html).toContain('shot-demo-toggle');
  if(step==='add'){
    expect(html).toContain('验证身份');
    expect(html).toContain('找不到');
    expect(html).not.toContain('把左侧图标拖进列表');
  }
  expect(html.includes('已开启，仍无法截图？')).toBe(step==='enable');
  expect(html).toContain('shot-permission-demo');
});

it.each([
  ['deadline', createElement(Modal, { title: '修改截止日期', onClose: vi.fn(), onSubmit: vi.fn(), submitDisabled: true,
    clearAction: { ariaLabel: '清除截止日期', onClear: vi.fn() }, children: createElement('input', { type: 'date' }) }), ['清除', '取消', '保存']],
  ['Skill', createElement(SkillDetail, { skill, onClose: vi.fn() }), ['关闭', '立即试用']],
  ['quick open', createElement(QuickOpen, { onOpen: vi.fn(), children:()=>null }), ['关闭']],
  ['capture error', createElement(ShotMenu, { onQuickOpen:vi.fn(), children:'WorkDay' }), ['知道了']],
  ['screen permission', shotError(true), ['取消', '去开启']],
  ['denied screen permission with a repair available', shotError(true,false,true), ['已开启，仍无法截图？','取消','去开启']],
  ['read error even with a stale repair flag', shotError(false,true,true), ['取消','重试截图']],
  ['screen read failed after a grant', shotError(false,true), ['取消', '重试截图']],
  ['capture window error', shotError(false), ['知道了']],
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
