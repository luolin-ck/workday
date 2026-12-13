import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { UpdateState } from '../../src/shared/updates';
import { UpdateMenu } from '../../src/renderer/shared/UpdateMenu';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';

const available = { currentVersion:'0.1.0', version:'0.2.0', status:'available' } as const;
function render(state: UpdateState, opened = true) {
  const menu = createElement(UpdateMenu, { state, opened, onOpen:vi.fn(), onAction:vi.fn() });
  return renderToStaticMarkup(createElement(WorkDayProvider, {appearance:'mono', children:menu})).split('</style>').at(-1)!;
}

it('offers a one-click update in a floating card with version, restart notice, and inert release notes', () => {
  const html = render({...available, notes:'修复换页\n<img src=x onerror=alert(1)>'});
  for (const item of ['0.1.0','0.2.0','修复换页','立即更新','稍后','重启']) expect(html).toContain(item);
  expect(html).not.toContain('<img');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('role="dialog"');
  expect(html).not.toContain('wordmark');
  expect(html).toContain('关闭更新提示');
});

it('frees the title bar and workspace when the update card is dismissed', () => {
  const closed = render(available,false);
  expect(closed).not.toMatch(/查看更新|update-trigger|wordmark/);
  expect(closed).not.toContain('立即更新');
  const current = render({status:'current',currentVersion:'0.1.0'});
  expect(current).toContain('已是最新版本');
  expect(current).toContain('检查更新');
  expect(current).not.toContain('立即更新');
});

it('shows progress without a second install button and distinguishes check failures from interrupted downloads', () => {
  const downloading = render({...available,status:'downloading',progress:43});
  expect(downloading).toContain('43%');
  expect(downloading).toContain('<progress');
  expect(downloading).not.toContain('立即更新');
  const installing = render({...available,status:'installing'});
  expect(installing).toContain('正在安装');
  expect(installing).not.toContain('立即更新');
  const failed = render({...available,status:'error',error:'网络已断开'});
  expect(failed).toContain('网络已断开');
  expect(failed).toContain('重试更新');
  const offline = render({status:'error',currentVersion:'0.1.0',error:'稍后重试'});
  expect(offline).toContain('重新检查');
  expect(offline).not.toContain('重试更新');
});
