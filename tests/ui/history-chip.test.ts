import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { expect, it, vi } from 'vitest';
import { emptyContext } from '../../src/shared/types';
import { ContextPicker } from '../../src/renderer/chat/ContextPicker';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

function render(pressed?: boolean, withTask = false) {
  const state = { skills: [], plugins: [], grants: [], tasks: [{ id: 'task', title: '周报' }] };
  const picker = createElement(ContextPicker, {
    value: { ...emptyContext(), taskIds: withTask ? ['task'] : [] },
    owner: { projectId: null, conversationId: 'chat', draftKey: 'draft' },
    disabled: false, onChange: vi.fn(), onUpload: vi.fn(),
    history: pressed === undefined ? undefined : { from: 'A', to: 'B', pressed, onToggle: vi.fn() }
  });
  return renderToStaticMarkup(createElement(MantineProvider, { children: createElement(RuntimeContext.Provider,
    { value: { state } as unknown as Runtime }, picker) }));
}

it('offers history only for eligible transfers, in the same row as selected context', () => {
  expect(render()).not.toContain('带入此前对话');
  const off = render(false);
  expect(off).toMatch(/class="context-chips"[^>]*><button[^>]*aria-pressed="false"[^>]*>带入此前对话<\/button>/);
  expect(off).not.toContain('最近的提问');
  const on = render(true, true);
  expect(on.match(/class="context-chips"/g)).toHaveLength(1);
  expect(on).toContain('移除上下文 周报');
  expect(on).toMatch(/<button[^>]*aria-pressed="true"[^>]*>带入此前对话<\/button>/);
});
