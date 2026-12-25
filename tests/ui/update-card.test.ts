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
  for (const item of ['0.1.0','0.2.0','修复换页','更新并重启 WorkDay','稍后']) expect(html).toContain(item);
  expect(html).not.toContain('安装后自动重启');
  expect(html).not.toContain('<img');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('role="dialog"');
  expect(html).not.toContain('wordmark');
  expect(html).toContain('关闭更新提示');
});

it('shows three highlights and keeps the upgrade notice visible outside the collapsed details', () => {
  const notes = '• 自定义快捷键\n- 窄窗口显示周历\r\n主题跟随系统\n\n更多操作说明\n注意：旧背景图不再沿用';
  const html = render({...available,notes});
  expect(html).toContain('发现新版本');
  expect(html.match(/<li>.*?<\/li>/g)).toEqual(['<li>自定义快捷键</li>', '<li>窄窗口显示周历</li>', '<li>主题跟随系统</li>']);
  expect(html).not.toContain('更多操作说明');
  expect(html).toContain('旧背景图不再沿用');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('查看详情');
});

it('folds details after the summary even when there is only one highlight', () => {
  const html = render({...available,notes:'- 一条变化\r\n\r\n注意：先备份\r\n\r\n- 操作步骤'});
  expect(html).toContain('一条变化');
  expect(html).toContain('先备份');
  expect(html).not.toContain('操作步骤');
  expect(html).toContain('查看详情');
});

it('keeps a single long paragraph compact and omits unnecessary controls for short or empty notes', () => {
  const long = render({...available,notes:'更新说明'.repeat(80) + '段落结尾'});
  expect(long).toContain('查看详情');
  expect(long).not.toContain('段落结尾');
  expect(render({...available,notes:'修复换页'})).not.toContain('查看详情');
  expect(render({...available,notes:'  \n '})).not.toContain('update-notes');
});

it('frees the title bar and workspace when the update card is dismissed', () => {
  const closed = render(available,false);
  expect(closed).not.toMatch(/查看更新|update-trigger|wordmark/);
  expect(closed).not.toContain('更新并重启');
  const current = render({status:'current',currentVersion:'0.1.0'});
  expect(current).toContain('已是最新版本');
  expect(current).toContain('检查更新');
  expect(current).not.toContain('更新并重启');
});

it('shows progress without a second install button and distinguishes check failures from interrupted downloads', () => {
  const downloading = render({...available,status:'downloading',progress:43});
  expect(downloading).toContain('43%');
  expect(downloading).toContain('<progress');
  expect(downloading).not.toContain('更新并重启');
  expect(render({...available,status:'downloading',progress:20,packageType:'delta'})).toContain('增量包下载中');
  expect(render({...available,status:'downloading',progress:0,packageType:'full'})).toContain('完整包下载中');
  const verifying = render({...available,status:'downloading',progress:100});
  expect(verifying).toContain('正在准备安装');
  expect(verifying).not.toContain('正在下载更新');
  expect(verifying).not.toContain('更新并重启');
  const installing = render({...available,status:'installing'});
  expect(installing).toContain('正在安装');
  expect(installing).not.toContain('更新并重启');
  const failed = render({...available,status:'error',error:'网络已断开'});
  expect(failed).toContain('网络已断开');
  expect(failed).toContain('重试更新');
  const offline = render({status:'error',currentVersion:'0.1.0',error:'稍后重试'});
  expect(offline).toContain('重新检查');
  expect(offline).not.toContain('重试更新');
});
