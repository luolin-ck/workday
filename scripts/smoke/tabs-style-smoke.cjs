const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-tabs-'));
  const output = path.join(root, 'output/playwright', process.env.WORKDAY_ELECTRON_EXECUTABLE ? 'tabs-style-stage' : 'tabs-style-source');
  await fs.mkdir(output, { recursive: true });
  await fs.rm(path.join(output, 'result.json'), { force: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const checks = [], errors = [];
  let app, page;
  const styleOf = tab => tab.evaluate(element => {
    const s = getComputedStyle(element), r = element.getBoundingClientRect();
    return { font: s.fontSize, weight: s.fontWeight, lineHeight: s.lineHeight, padding: s.padding,
      radius: s.borderRadius, border: s.borderWidth, background: s.backgroundColor,
      color: s.color, shadow: s.boxShadow, height: r.height };
  });
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'),
      args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true });
    page = await getMainFixturePage(app); page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    const win = await app.browserWindow(page);
    await win.evaluate(w => { w.showInactive(); w.webContents.setBackgroundThrottling(false); });
    await app.evaluate(({ ipcMain }) => {
      const original = ipcMain._invokeHandlers.get('workday:call');
      globalThis.__tabsExternalCalls = [];
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => {
        if (['chat.send', 'sources.models', 'sources.test', 'schedules.run', 'mcp.discover', 'mcp.call'].includes(op)) {
          globalThis.__tabsExternalCalls.push(op); throw new Error('External calls blocked in tab fixture');
        }
        return original(event, op, input);
      });
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await page.evaluate(async () => {
      const result = await window.workday.call('sources.save', { name: '示例模型源', baseUrl: 'https://fixture.invalid/v1',
        models: Array.from({ length: 8 }, (_, i) => ({ id: `model-${i + 1}`, name: `model-${i + 1}`, supportsTools: false })) });
      if (!result.ok) throw new Error('Could not create isolated source fixture');
    });
    for (const theme of ['mono', 'system', 'dark']) {
      await setFixtureTheme(page, theme);
      for (const width of [1440, 1100, 660]) {
        await win.evaluate((w, width) => w.setContentSize(width, 900), width);
        await page.waitForFunction(width => innerWidth === width, width);
        const pages = [];
        const go = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true }).click();
        const heading = name => page.getByRole('heading', { name, level: 1, exact: true }).boundingBox();
        await go('定时任务');
        const reference = await heading('定时任务');
        for (const [name, label, count] of [['设置', '设置分类', 4], ['插件', '插件类型', 3], ['知识库', '知识库分类', 2]]) {
          await go(name);
          const title = await heading(name);
          assert.ok(Math.abs(title.x - reference.x) < 1 && Math.abs(title.y - reference.y) < 1, name + ' title position');
          const list = page.getByRole('tablist', { name: label });
          const tabs = list.getByRole('tab');
          assert.equal(await tabs.count(), count);
          await tabs.first().click(); await page.mouse.move(0, 0);
          const selected = await styleOf(tabs.first()), idle = await styleOf(tabs.nth(1));
          await tabs.first().hover();
          assert.deepEqual(await styleOf(tabs.first()), selected, 'Hover must preserve the selected tab appearance');
          await page.mouse.move(0, 0);
          const bounds = await list.evaluate(element => {
            const s = getComputedStyle(element), r = element.getBoundingClientRect();
            const rects = [...element.children].map(e => e.getBoundingClientRect());
            const active = element.querySelector('[data-active]');
            const panel = document.getElementById(active.getAttribute('aria-controls'));
            return { gap: s.gap, padding: s.padding, background: s.backgroundColor, radius: s.borderRadius,
              divider: s.borderBottomWidth, before: getComputedStyle(element, '::before').display,
              overlap: active.getBoundingClientRect().bottom - r.bottom,
              panelBorder: panel ? getComputedStyle(panel).borderTopWidth : null,
              fits: r.left >= 0 && r.right <= innerWidth && element.scrollWidth <= element.clientWidth + 1,
              sameRow: rects.every(t => Math.abs(t.top - rects[0].top) <= 1),
              pageOverflow: element.closest('.page').scrollWidth > element.closest('.page').clientWidth + 1 };
          });
          await tabs.nth(1).hover();
          await tabs.nth(1).and(page.locator(':hover')).waitFor({ state: 'visible' });
          const hover = await styleOf(tabs.nth(1));
          assert.equal(hover.background, idle.background, 'Hover preserves the flat tab strip');
          assert.notEqual(hover.color, idle.color, name + ' hover should emphasize the label at ' + width + 'px (' + theme + ')');
          assert.equal(hover.height, idle.height, 'Hover must not shift the row');
          await page.mouse.move(0, 0); await tabs.first().focus();
          await page.keyboard.press('ArrowRight');
          assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true', 'ArrowRight must select the next tab');
          assert.equal(await tabs.nth(1).evaluate(e => document.activeElement === e), true);
          const focus = await tabs.nth(1).evaluate(e => ({ visible: e.matches(':focus-visible'), width: getComputedStyle(e).outlineWidth }));
          assert.ok(focus.visible && parseFloat(focus.width) > 0, 'Keyboard focus must remain visible');
          await page.keyboard.press('ArrowLeft');
          assert.equal(await tabs.first().getAttribute('aria-selected'), 'true', 'ArrowLeft must select the previous tab');
          for (let i = 0; i < await tabs.count(); i++) {
            await tabs.nth(i).click();
            const panel = page.getByRole('tabpanel');
            assert.equal(await panel.count(), 1);
            assert.equal(await panel.getAttribute('id'), await tabs.nth(i).getAttribute('aria-controls'));
          }
          await tabs.first().click(); await page.mouse.move(0, 0);
          pages.push({ name, selected, idle, hover, bounds });
          if (theme === 'mono') {
            await page.screenshot({ path: path.join(output, `${name}-${width}.png`), animations: 'disabled' });
          }
        }
        for (const p of pages) {
          for (const state of ['selected', 'idle', 'hover']) {
            assert.deepEqual(p[state], pages[0][state], p.name + ' should share tab styling for ' + state);
          }
          assert.ok(p.bounds.fits && p.bounds.sameRow && !p.bounds.pageOverflow, JSON.stringify(p.bounds));
          assert.equal(p.bounds.divider, '1px');
          assert.equal(p.bounds.before, 'none', 'Mantine must not add another divider');
          assert.equal(p.bounds.panelBorder, '0px');
          assert.ok(Math.abs(p.bounds.overlap) < 0.5, 'Active underline must overlap the divider');
          assert.match(p.selected.shadow, /inset/);
          assert.equal(p.idle.shadow, 'none');
          assert.equal(p.selected.background, p.idle.background);
          assert.ok(Number(p.selected.weight) > Number(p.idle.weight));
        }
        await go('工作流');
        const workflows = await heading('工作流');
        assert.ok(Math.abs(workflows.x - reference.x) < 1 && Math.abs(workflows.y - reference.y) < 1, '工作流 title position');
        await page.getByRole('complementary', { name: '对话流程目录' }).waitFor();
        assert.equal(await page.getByRole('tablist').count(), 0);
        assert.equal(await page.getByRole('group', { name: '工作流视图' }).count(), 0);
        if (theme === 'mono') {
          await page.screenshot({ path: path.join(output, `工作流-${width}.png`), animations: 'disabled' });
        }
        checks.push({ theme, width, pages }); console.log(JSON.stringify({ passed: true, theme, width }));
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(await app.evaluate(() => globalThis.__tabsExternalCalls), []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, dataDirectory: data, personalData: false, externalRequests: 0 }, null, 2));
    console.log(JSON.stringify({ passed: true, cases: checks.length, output }));
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
