// Isolated renderer checks. Native page rendering is covered by project-browser-smoke.cjs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../..');
const fixture = `
import '@mantine/core/styles.css';
import { Modal } from '@mantine/core';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ProjectBrowser } from '../../src/renderer/projects/ProjectBrowser';
import { RuntimeContext } from '../../src/renderer/shared/ui';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { defaultAppearance, applyAppearance } from '../../src/renderer/shared/appearance';
import '../../src/renderer/style.css';
window.setDensity = density => applyAppearance(document.documentElement, { ...defaultAppearance(), theme: 'dark', density });
window.setDensity('compact');
const listeners = new Set();
const tab = { id: 'page', url: 'https://example.invalid/', title: '示例页面', kind: 'web', back: false, forward: false, loading: false, busy: false, granted: false };
window.trace = [];
window.useTab = busy => {
  tab.busy = busy;
  tab.granted = true;
  for (const fn of listeners) fn({ scope: window.trace.at(-1).scope, tabs: [{...tab}], activeId: tab.id });
};
window.workday = {
  onBrowser(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  async browser(scope, command) {
    window.trace.push({ scope, ...command });
    if (['hide', 'leave', 'release'].includes(command.type)) tab.granted = tab.busy = false;
    return { ok: true, value: { scope, tabs: [{...tab}], activeId: tab.id } };
  }
};
function Demo() {
  const [saved, save] = useState(false), [modal, show] = useState(false), [visible, setVisible] = useState(true);
  const scope = { projectId: 'project', draftKey: saved ? 'next' : 'first', conversationId: saved ? 'first' : null };
  return <WorkDayProvider appearance="dark"><RuntimeContext.Provider value={{}}>
    <div className="app-shell"><button onClick={() => setVisible(v => !v)}>切换页面</button>
      <main className="workspace projects"><div className="workspace-surface panel"><div className="workspace-content">
        <div className="project-sidebar">合成项目</div>
        <aside className="conversation-column" hidden={!visible}>
          <ProjectBrowser title={saved ? '已保存对话' : '新聊天'} hasMessages={saved} scope={scope} visible={visible}>
            <div className="chat"><button onClick={() => save(true)}>发送首条消息</button>
              <button onClick={() => show(true)}>查看详情</button>
              <Modal opened={modal} onClose={() => show(false)} title="测试浮层" transitionProps={{duration:0}}>对话详情</Modal>
              <textarea aria-label="输入"/>
            </div>
          </ProjectBrowser>
        </aside>
      </div></div></main>
    </div>
  </RuntimeContext.Provider></WorkDayProvider>
}
createRoot(document.getElementById('root')).render(<Demo/>);
`;

async function main() {
  const output = path.join(root, 'output/playwright/project-browser-ui');
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(path.join(root, 'test-data'), { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'test-data/browser-ui-'));
  let browser;
  try {
    await fs.writeFile(path.join(dir, 'index.html'), '<meta charset="utf-8"><div id="root"></div><script type="module" src="./fixture.tsx"></script>');
    await fs.writeFile(path.join(dir, 'fixture.tsx'), fixture);
    const { build } = await import('vite');
    await build({ root: dir, configFile: false, publicDir: false, logLevel: 'error', oxc: { jsx: { runtime: 'automatic' } } });
    browser = await chromium.launch({ executablePath: process.env.WORKDAY_BROWSER_EXECUTABLE });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://fixture.invalid') return route.abort();
      return route.fulfill({ path: path.join(dir, 'dist', url.pathname === '/' ? 'index.html' : url.pathname) });
    });
    await page.goto('https://fixture.invalid');
    const button = name => page.getByRole('button', { name, exact: true });
    const waitForLast = type => page.waitForFunction(t => window.trace.at(-1)?.type === t, type);
    const takeover = button('接管浏览器');
    const checkIdle = async () => {
      assert.equal(await takeover.count(), 0);
      assert.equal(await button('允许 AI 操作此页').count(), 0);
      assert.equal(await button('引用选中文本').count(), 0);
      assert.equal(await page.locator('.browser-control-status,.browser-navigation .lucide-sparkle,[role="dialog"]').count(), 0);
    };
    await waitForLast('bounds');
    await checkIdle();
    await page.screenshot({ path: path.join(output, 'idle.png') });
    const viewport = page.locator('.browser-viewport');
    const idleBox = await viewport.boundingBox();
    await page.evaluate(() => window.useTab(true));
    await takeover.waitFor();
    assert.equal(await takeover.getAttribute('aria-description'), 'AI 正在操作此页');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.deepEqual(await viewport.boundingBox(), idleBox);
    await button('发送首条消息').click();
    await page.getByText('已保存对话').waitFor();
    await takeover.waitFor();
    assert.equal(await page.evaluate(() => window.trace.some(c => c.type === 'hide')), false);
    await button('查看详情').click();
    await waitForLast('obscure');
    await page.keyboard.press('Escape');
    await waitForLast('bounds');
    assert.equal(await page.evaluate(() => window.trace.at(-1).scope.conversationId), 'first');
    await page.evaluate(() => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.style.cssText = 'position:fixed;right:50px;bottom:50px;width:100px;height:100px;';
      document.body.append(menu);
    });
    await waitForLast('obscure');
    await page.evaluate(() => document.querySelector('[role=menu]').remove());
    await waitForLast('bounds');
    await page.evaluate(() => window.useTab(false));
    await page.locator('[aria-label="接管浏览器"]:not([aria-description])').waitFor();
    assert.deepEqual(await viewport.boundingBox(), idleBox);
    await page.screenshot({ path: path.join(output, 'split.png') });
    await page.evaluate(() => window.setDensity('standard'));
    await page.setViewportSize({ width: 660, height: 620 });
    await page.locator('.project-browser[data-stacked=true]').waitFor();
    await page.waitForFunction(() => {
      const r = document.querySelector('.browser-viewport').getBoundingClientRect();
      const c = window.trace.at(-1);
      return c.type === 'bounds' && c.width > 0 && c.height > 0 && Math.abs(c.width - r.width) < 2 && Math.abs(c.y - r.y) < 2;
    });
    await page.getByLabel('输入').fill('窄窗仍可输入');
    await page.screenshot({ path: path.join(output, 'narrow.png') });
    await page.evaluate(() => window.useTab(true));
    await page.locator('[aria-description="AI 正在操作此页"]').waitFor();
    await takeover.click();
    await takeover.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.trace.find(c => c.type === 'release')?.id), 'page');
    await checkIdle();
    await button('展开浏览器').click();
    await button('恢复上下分栏').waitFor();
    assert.equal(await button('引用选中文本').count(), 0);
    await button('恢复上下分栏').click();
    await button('展开浏览器').waitFor();
    assert.equal(await page.getByLabel('输入').inputValue(), '窄窗仍可输入');
    await button('切换页面').click();
    await page.waitForFunction(() => window.trace.some(c => c.type === 'leave'));
    await button('切换页面').click();
    await waitForLast('bounds');
    await checkIdle();
    assert.equal(await page.evaluate(() => window.trace.some(c => c.type === 'grant' || c.type === 'quote')), false);
    assert.deepEqual(errors, []);
    console.log('Renderer checks passed: automatic access, stable viewport, takeover, draft promotion, dialog/menu occlusion, narrow split, no quote button, draft preservation, expansion and navigation.');
  } finally {
    await browser?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
