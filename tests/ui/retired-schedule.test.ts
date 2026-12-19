import { MantineProvider } from '@mantine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Schedules } from '../../src/renderer/calendar/schedules';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

const oldFlow = { id: '9f769e41-48db-490f-bfc7-1bb01d914465', version: 1, hash: 'a'.repeat(64) };
const oldModel = { sourceId: '4ed0af0f-7c20-4536-af5c-261cb82b7e01', modelId: 'ComfyUI' };
const model = { sourceId: 'fixture', modelId: 'plain' };
const harness = { ...oldFlow, id: 'standard' };

function render(binding: {model: typeof model; harness?: typeof harness}, details = false) {
  const item = {
    ...binding, id: 'saved', name: '保留的任务', prompt: '保留的提示词', status: 'paused', enabled: false,
    projectId: null, spec: {kind: 'daily', time: '08:30', timezone: 'Asia/Shanghai'}
  };
  const state = { schedules: [item], runs: [], projects: [], sources: [], harnesses: [] };
  const value = { state, call: vi.fn(), report: vi.fn() } as unknown as Runtime;
  const children = createElement<{initialScheduleId?:string}>(Schedules, {initialScheduleId: details ? item.id : undefined});
  const markup = renderToStaticMarkup(createElement(MantineProvider, {
    children: createElement(RuntimeContext.Provider, {value, children})
  }));
  expect(value.call).not.toHaveBeenCalled();
  return markup;
}

function disabled(html: string, label: string) {
  const button = html.match(/<button\b[^>]*>/g)?.find(tag => tag.includes('aria-label="' + label + '"'));
  expect(button, label).toBeDefined();
  return button!.includes(' disabled');
}

it.each([
  {harness: oldFlow, model: oldModel},
  {harness: oldFlow, model},
  {harness: undefined, model: oldModel}
])('keeps retired schedules inspectable without offering execution or activation ($model.modelId)', binding => {
  const html = render(binding);
  expect(disabled(html, '立即运行')).toBe(true);
  expect(disabled(html, '启用')).toBe(true);
  for (const label of ['编辑绑定', '运行记录', '查看 保留的任务']) expect(disabled(html, label)).toBe(false);
  expect(html).toContain('工作流已停用');
  const details = render(binding, true);
  expect(details).toContain('保留的提示词');
  expect(details).toContain('工作流已停用');
  expect(details).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*?立即运行/);
});

it('keeps paused native schedules available for manual runs and activation', () => {
  const html = render({harness, model});
  for (const label of ['立即运行', '启用', '编辑绑定', '运行记录']) expect(disabled(html, label)).toBe(false);
  expect(html).not.toContain('工作流已停用');
});
