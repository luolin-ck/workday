const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { chooseTheme } = require('../fixtures/appearance-fixture.cjs');

const root = path.resolve(__dirname, '../..');
const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/shortcuts', executable ? 'packaged' : 'source');
const defaults = { quickOpen: 'Command+K', region: 'Alt+A' };
const defaultLabels = ['⌘K', '⌥A'];
const custom = { quickOpen: 'Command+Shift+P', region: 'Command+Shift+J' };
const labels = { quickOpen: '快速打开', region: '截图' };

async function main() {
  await fs.mkdir(output, { recursive: true });
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-shortcuts-')));
  const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: '/nonexistent/workday-shortcuts' };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [], layouts = [];
  let app, page;
  const button = name => page.getByRole('button', { name, exact: true });
  const section = () => page.getByRole('region', { name: '快捷键', exact: true });
  const edit = action => button('修改' + labels[action] + '快捷键');
  async function beginRecording(action) {
    // Playwright can click a background window. Native shortcut recording requires focus.
    const win = await app.browserWindow(page);
    if (!await win.evaluate(w => w.isFocused())) {
      await app.evaluate(({ app }) => app.focus({ steal: true }));
      await win.evaluate(w => { w.show(); w.focus(); });
    }
    assert.ok(await win.evaluate(w => w.isFocused()), 'The native WorkDay window must have focus');
    await edit(action).click();
    await edit(action).getByText('请按组合键').waitFor();
  }
  const picker = () => page.getByRole('combobox', { name: '快速搜索' });
  const read = () => page.evaluate(() => window.workday.shortcuts.get());
  const screenshot = name => page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });

  async function checkCaptureKeys(active, retired) {
    for (const key of [active, retired]) {
      await page.keyboard.press(key);
      await page.waitForFunction(() => !document.querySelector('.titlebar button').disabled);
      assert.deepEqual(await app.evaluate(() => globalThis.__shortcutShots.splice(0)), key === active ? ['region'] : [], key);
    }
  }

  async function start() {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: executable || require('electron'), args: executable ? [] : [root], env, timeout: 30000
    }, { credentials: true, mockHolidays: true, meetings: { status: 'ready', meetings: [] } });
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data);
    // Exercise the real shortcuts and bridge without capturing the desktop.
    await app.evaluate(({ ipcMain }) => {
      globalThis.__shortcutShots = [];
      ipcMain.removeHandler('workday:shot:start');
      ipcMain.handle('workday:shot:start', (_, request) => { globalThis.__shortcutShots.push(request.kind); });
    });
    await button('设置').click();
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    await page.getByRole('heading', { name: '天气位置' }).waitFor();
    await section().waitFor();
    await edit('quickOpen').waitFor();
    assert.equal((await read()).regionStatus, 'local');
  }

  try {
    console.log('Started', new Date().toISOString(), executable || 'source');
    await start();
    assert.deepEqual((await read()).bindings, defaults);
    assert.deepEqual(await section().locator('kbd').allTextContents(), defaultLabels);
    await section().screenshot({ path: path.join(output, 'defaults.png'), animations: 'disabled' });
    await beginRecording('quickOpen');
    await screenshot('recording');
    await page.keyboard.press('p');
    assert.match(await section().getByRole('alert').innerText(), /功能键/);
    assert.deepEqual((await read()).bindings, defaults);
    for (const action of ['quickOpen', 'region']) {
      await beginRecording(action);
      if (action === 'quickOpen') await page.keyboard.press('Escape');
      else await section().getByRole('heading', { name: '快捷键' }).click();
      assert.equal(await section().getByRole('alert').count(), 0, 'A new recording clears the previous validation error');
      await page.keyboard.press('Meta+k');
      await picker().waitFor();
      await picker().press('Escape');
      await picker().waitFor({ state: 'hidden' });
      assert.deepEqual((await read()).bindings, defaults);
    }

    await beginRecording('region');
    await page.keyboard.press('Meta+k');
    await section().getByRole('alert').filter({ hasText: /快速打开/ }).waitFor();
    assert.equal(await picker().count(), 0);
    assert.deepEqual((await read()).bindings, defaults);
    await screenshot('conflict');

    for (const action of Object.keys(custom)) {
      await beginRecording(action);
      await page.keyboard.press('Meta+Shift+' + custom[action].at(-1).toLowerCase());
      await edit(action).getByText('⌘⇧' + custom[action].at(-1), { exact: true }).waitFor();
      assert.equal((await read()).bindings[action], custom[action]);
    }
    assert.deepEqual(await app.evaluate(() => globalThis.__shortcutShots), []);
    await app.close();
    app = undefined;
    page = undefined;
    // Simulate upgrading from the old three-key configuration.
    const shortcutsFile = path.join(data, 'shortcuts.json');
    assert.deepEqual(JSON.parse(await fs.readFile(shortcutsFile, 'utf8')), custom);
    await fs.writeFile(shortcutsFile, JSON.stringify({ ...custom, scroll: 'Command+Shift+Y' }));
    await start();
    assert.deepEqual((await read()).bindings, custom);
    const title = page.locator('.titlebar');
    const menu = button('WorkDay 菜单');
    assert.equal((await menu.innerText()).trim(), 'WorkDay');
    assert.equal(await title.locator('.today-summary').innerText(), '今日剩余待办 0 项，留一点时间给自己');
    assert.equal(await title.getByRole('button').count(), 1);
    await page.keyboard.press('Meta+k');
    assert.equal(await picker().count(), 0);
    await page.keyboard.press('Meta+Shift+p');
    await picker().waitFor();
    await picker().press('Escape');
    await picker().waitFor({ state: 'hidden' });
    await menu.click();
    for (const action of Object.keys(custom)) {
      const item = page.getByRole('menuitem', { name: labels[action], exact: true });
      assert.equal(await item.locator('kbd').innerText(), '⌘⇧' + custom[action].at(-1));
    }
    await page.getByRole('menuitem', { name: '快速打开' }).click();
    await picker().waitFor();
    await page.locator('.quick-picker input:focus').waitFor();
    await picker().press('Escape');
    await picker().waitFor({ state: 'hidden' });
    await page.locator('.title-menu:focus').waitFor();
    await menu.press('Enter');
    await page.getByRole('menuitem', { name: labels.region, exact: true }).click();
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !document.querySelector('.titlebar button').disabled);
    assert.deepEqual(await app.evaluate(() => globalThis.__shortcutShots.splice(0)), ['region']);
    await checkCaptureKeys('Meta+Shift+j', 'Meta+Shift+y');

    const win = await app.browserWindow(page);
    for (const density of ['紧凑', '标准']) {
      if (density === '标准') await chooseTheme(page, 'system');
      const choices = page.getByRole('group', { name: '界面密度' });
      await choices.getByRole('button', { name: density }).click();
      await choices.getByRole('button', { name: density, pressed: true, disabled: false }).waitFor();
      for (const width of [1320, 660]) {
        await win.evaluate((w, size) => w.setContentSize(size, size === 660 ? 620 : 820), width);
        await page.waitForFunction(size => innerWidth === size, width);
        const brand = await menu.boundingBox();
        assert.equal(brand.x, 80);
        assert.ok(Math.abs(brand.y + brand.height/2 - (await title.boundingBox()).height/2) <= 1);
        await menu.click();
        const dropdown = page.locator('.shot-menu');
        await dropdown.waitFor();
        const entries = await dropdown.getByRole('menuitem').evaluateAll(items => items.map(item => ({
          label: item.getAttribute('aria-label'),
          left: item.querySelector('.mantine-Menu-itemLabel').getBoundingClientRect().left,
          right: item.querySelector('kbd').getBoundingClientRect().right,
        })));
        assert.deepEqual(entries.map(item => item.label), Object.values(labels));
        assert.ok(entries.every(item => Math.abs(item.left - entries[0].left) <= 1 && Math.abs(item.right - entries[0].right) <= 1));
        await dropdown.getByRole('menuitem').first().press('Escape');
        await dropdown.waitFor({ state: 'hidden' });
        await section().scrollIntoViewIfNeeded();
        const layout = await section().evaluate(element => {
          const rows = [...element.querySelectorAll('button[aria-label^="修改"]')].map(button => {
            const { top, right, bottom, height } = button.getBoundingClientRect();
            return { top, right, bottom, height };
          });
          return { rows, fits: element.scrollWidth <= element.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1 };
        });
        assert.equal(layout.rows.length, 2);
        assert.ok(layout.fits && layout.rows.every((row, i, rows) =>
          Math.abs(row.right - rows[0].right) <= 1 && Math.abs(row.height - rows[0].height) <= 1 &&
          row.right <= width && row.height > 0 && (!i || row.top >= rows[i - 1].bottom)), JSON.stringify(layout));
        layouts.push({ density, width, entries, ...layout });
        await screenshot(density + '-' + width);
      }
    }
    await section().getByRole('button', { name: '恢复默认', exact: true }).click();
    await edit('quickOpen').getByText('⌘K', { exact: true }).waitFor();
    assert.deepEqual((await read()).bindings, defaults);
    assert.deepEqual(await section().locator('kbd').allTextContents(), defaultLabels);
    await checkCaptureKeys('Alt+a', 'Alt+q');
    assert.deepEqual(JSON.parse(await fs.readFile(shortcutsFile, 'utf8')), defaults);
    await page.keyboard.press('Meta+k');
    await picker().waitFor();
    await picker().press('Escape');
    await picker().waitFor({ state: 'hidden' });
    await chooseTheme(page, 'dark');
    await beginRecording('region');
    await screenshot('dark-recording');
    await page.keyboard.press('Escape');
    assert.deepEqual((await read()).bindings, defaults);
    await button('Home').click();
    await page.mouse.move(1, 1);
    await page.screenshot({ path: path.join(output, 'title-dark.png'), clip: {x:0,y:0,width:660,height:112} });
    await button('设置').click();
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    await chooseTheme(page, 'mono');
    await button('Home').click();
    await page.mouse.move(1, 1);
    await page.screenshot({ path: path.join(output, 'title-light.png'), clip: {x:0,y:0,width:660,height:112} });
    await menu.click();
    await page.getByRole('menuitem', { name: '快速打开' }).waitFor();
    assert.deepEqual(await page.getByRole('menu').locator('kbd').allTextContents(), defaultLabels);
    assert.ok(Math.abs((await page.getByRole('menu').boundingBox()).x - (await menu.boundingBox()).x) <= 1);
    await screenshot('workday-menu');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ isolated: true, custom, defaults, layouts }, null, 2));
    console.log('Passed shortcut editing, cancellation, conflicts, restart, actions, layout and reset', output);
  } catch (error) {
    if (page) await screenshot('failure').catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
