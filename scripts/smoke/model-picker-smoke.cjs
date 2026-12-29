const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { selectModel, storedModelValue } = require('../fixtures/model-picker-fixture.cjs');

async function checkStickyGroups(dropdown, output) {
  const view = dropdown.locator('.mantine-ScrollArea-viewport');
  const measure = scrollTop => view.evaluate(async (el, scrollTop) => {
    el.scrollTop = scrollTop;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = el.getBoundingClientRect();
    const labels = [...el.querySelectorAll('.mantine-Select-groupLabel')];
    const bounds = labels.map(label => {
      const rect = label.getBoundingClientRect();
      return { top: rect.top - box.top, bottom: rect.bottom - box.top, height: rect.height };
    });
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 1);
    return { scrollTop: el.scrollTop, bounds, topLabel: labels.findIndex(label => label.contains(hit)) };
  }, scrollTop);
  const start = await measure(0);
  const boundary = start.bounds[1].top;
  const middle = Math.round(boundary / 2);
  const firstGroup = await measure(middle);
  const transition = await measure(boundary - start.bounds[0].height / 2);
  await dropdown.screenshot({ path: path.join(output, 'group-handoff.png'), animations: 'disabled' });
  const secondGroup = await measure(boundary + 60);
  await dropdown.screenshot({ path: path.join(output, 'second-source.png'), animations: 'disabled' });
  const reverse = await measure(middle);
  const evidence = { start, firstGroup, transition, secondGroup, reverse };
  await fs.writeFile(path.join(output, 'sticky-geometry.json'), JSON.stringify(evidence, null, 2));
  for (const [state, i] of [[firstGroup, 0], [secondGroup, 1], [reverse, 0]]) {
    assert.ok(Math.abs(state.bounds[i].top) <= 1 && state.topLabel === i, 'Current source label stays on top: ' + JSON.stringify(state));
  }
  const [outgoing, incoming] = transition.bounds;
  assert.ok(outgoing.top < -1 && outgoing.bottom > 1 && Math.abs(outgoing.bottom - incoming.top) <= 1,
    'Next source pushes the previous label away: ' + JSON.stringify(transition));
  await measure(0);
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-model-picker-'));
  const stickyOnly = process.argv.includes('--sticky');
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/model-picker' + (stickyOnly ? '-sticky' : ''));
  await fs.mkdir(output, { recursive: true });
  await fs.rm(path.join(output, 'result.json'), { force: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  let app, page; const errors = [], checks = [], layouts = [], widthEvidence = [];
  async function call(op, input) {
    const result = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
  }
  const picker = () => page.getByRole('combobox', { name: '选择模型与模型源', exact: true });
  const option = value => page.locator(`[role="option"][value=${JSON.stringify(value)}]`);
  const valueOf = () => storedModelValue(picker());
  const select = value => selectModel(picker(), value);
  const contentGeometry = () => picker().evaluate(el => {
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d'); context.font = s.font;
    const expected = context.measureText(el.value || el.placeholder).width + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) + parseFloat(s.borderLeftWidth) + parseFloat(s.borderRightWidth);
    const composer = el.closest('.composer-input'), footer = composer.getBoundingClientRect(), style = getComputedStyle(composer), send = composer.querySelector('.composer-footer .send').getBoundingClientRect();
    return { text: el.value, width: r.width, expected, sendSize: [send.width, send.height], workflowRight: composer.querySelector('.composer-harness').getBoundingClientRect().right, modelLeft: r.left, footerRight: footer.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth), sendRight: send.right,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  async function checkContentWidth() {
    const geometry = await contentGeometry(); widthEvidence.push(geometry);
    assert.deepEqual(geometry.sendSize, [28, 28]);
    assert.ok(geometry.workflowRight <= geometry.modelLeft);
    assert.ok(Math.abs(geometry.width - geometry.expected) < 3, 'The trigger follows the selected text width: ' + JSON.stringify(geometry));
    assert.ok(Math.abs(geometry.footerRight - geometry.sendRight) <= 1, 'Send stays at the right edge');
    assert.equal(geometry.overflow, false); return geometry.width;
  }
  try {
    const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'), args: executable ? [] : [process.env.WORKDAY_APP_ROOT || root], env, timeout: 30000 }, { mockHolidays: true });
    await app.firstWindow();
    for (let attempt = 0; attempt < 100 && !page; attempt++) {
      for (const candidate of app.windows()) if (await candidate.evaluate(() => !!window.workday?.call).catch(() => false)) { page = candidate; break; }
      if (!page) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(page, 'Main WorkDay window must expose its bridge');
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    if (executable) {
      const launched = await app.evaluate(({ app }) => ({ executable: process.execPath, appPath: app.getAppPath(), electronIsPackaged: app.isPackaged, defaultApp: !!process.defaultApp, data: app.getPath('userData'), pid: process.pid }));
      const appPath = path.resolve(path.dirname(executable), '../Resources/app');
      const entry = fileURLToPath(page.url());
      assert.equal(launched.defaultApp, false);
      assert.equal(launched.executable, path.resolve(executable));
      assert.equal(launched.appPath, appPath);
      assert.equal(launched.data, data);
      assert.equal(entry, path.join(appPath, 'dist/renderer/index.html'));
      await fs.writeFile(path.join(output, 'packaged-window.json'), JSON.stringify({ ...launched, entry }, null, 2));
    }
    await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
      let main;
      for (const window of BrowserWindow.getAllWindows()) if (await window.webContents.executeJavaScript('!!window.workday?.call')) main = window;
      globalThis.__modelPickerWindowId = main.id;
      main.webContents.setBackgroundThrottling(false);
      const original = ipcMain._invokeHandlers.get('workday:call');
      globalThis.__pickerExternalCalls = [];
      globalThis.__pickerDefaults = [];
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => {
        if (op === 'settings.defaultModel') globalThis.__pickerDefaults.push(input);
        if (['chat.send', 'chat.retry', 'sources.test', 'sources.models', 'schedules.run'].includes(op)) {
          globalThis.__pickerExternalCalls.push(op); throw Error('Model requests disabled in picker fixture');
        }
        return original(event, op, input);
      });
    });
    const models = [
      { id: 'gpt-6-astra', name: 'gpt-6-astra', supportsTools: true },
      { id: 'shared', name: '同名模型', supportsTools: false },
      ...Array.from({ length: 16 }, (_, i) => ({ id: `model-${i}`, name: `model-${i}`, supportsTools: false })),
      { id: 'long-name', name: '用于验证超长模型名称自适应和窄窗口省略的显示名称'.repeat(4), supportsTools: false }
    ];
    let a = await call('sources.save', { name: 'OpenAI', baseUrl: 'https://fixture.invalid/v1', models });
    const secondModels = stickyOnly ? models.slice(1, -1) : [models[1]];
    let b = await call('sources.save', { name: stickyOnly ? '团队共享模型源的长名称用于验证完整标题'.repeat(3) : '另一个模型源', baseUrl: 'https://fixture.invalid/v1', models: secondModels });
    a = await call('sources.chatModels', { id: a.id, expectedVersion: a.version, chatModelIds: models.map(model => model.id) });
    b = await call('sources.chatModels', { id: b.id, expectedVersion: b.version, chatModelIds: secondModels.map(model => model.id) });
    const first = JSON.stringify([a.id, models[0].id]), sharedA = JSON.stringify([a.id, 'shared']), sharedB = JSON.stringify([b.id, 'shared']);
    await call('settings.defaultModel', { model: { sourceId: a.id, modelId: models[0].id } });
    await page.locator('.new-chat textarea').focus();
    await page.waitForFunction(() => document.querySelector('[aria-label="选择模型与模型源"]')?.value);
    assert.equal(await picker().inputValue(), 'gpt-6-astra', 'Selected model shows only its name');
    assert.equal(await page.evaluate(() => CSS.supports('field-sizing', 'content')), true);
    if (stickyOnly) {
      await picker().click();
      const dropdown = page.locator('.model-picker-dropdown');
      await checkStickyGroups(dropdown, output);
      checks.push('Source headers pin, push one another out at the boundary and restore on reverse scroll');
      const longGroup = dropdown.getByRole('group', { name: b.name, exact: true });
      const title = longGroup.getByTitle(b.name, { exact: true });
      assert.equal(await title.textContent(), b.name);
      const longName = await title.evaluate(el => ({ width: el.clientWidth, fullWidth: el.scrollWidth,
        ellipsis: getComputedStyle(el).textOverflow, wrapping: getComputedStyle(el).whiteSpace }));
      assert.ok(longName.fullWidth > longName.width && longName.ellipsis === 'ellipsis' && longName.wrapping === 'nowrap', JSON.stringify(longName));
      checks.push('A long source label uses one line and retains its full tooltip and accessible group name');
      await option(sharedB).click(); assert.equal(await valueOf(), sharedB);
      checks.push('Clicking a duplicate model name selects the model from its own source');
      const lastA = JSON.stringify([a.id, models.at(-1).id]);
      await select(lastA);
      await page.mouse.move(0, 0);
      await picker().focus(); await page.keyboard.press('ArrowDown');
      await page.getByRole('listbox').waitFor();
      await page.waitForFunction(value => document.querySelector(`[role="option"][value=${JSON.stringify(value)}]`)?.hasAttribute('data-combobox-selected'), lastA);
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
      assert.equal(await valueOf(), sharedB);
      await picker().click(); await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('listbox').count(), 0); assert.equal(await valueOf(), sharedB);
      checks.push('Arrow keys/Enter select across the source boundary and Escape closes without changing it');

      const fromIndex = 8, fromValue = JSON.stringify([b.id, secondModels[fromIndex].id]);
      await select(fromValue);
      await page.mouse.move(0, 0);
      await picker().focus(); await page.keyboard.press('ArrowDown');
      await page.waitForFunction(value => document.querySelector(`[role="option"][value=${JSON.stringify(value)}]`)?.hasAttribute('data-combobox-selected'), fromValue);
      for (let i = 0; i < fromIndex; i++) await page.keyboard.press('ArrowUp');
      const keyboard = await option(sharedB).evaluate(el => {
        const label = el.closest('[role="group"]').querySelector('.mantine-Select-groupLabel').getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return { active: el.hasAttribute('data-combobox-selected'), labelHeight: label.height, topBelowLabel: rect.top - label.bottom,
          textVisible: el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) };
      });
      await fs.writeFile(path.join(output, 'keyboard-geometry.json'), JSON.stringify(keyboard, null, 2));
      await page.locator('.model-picker-dropdown').screenshot({ path: path.join(output, 'keyboard-up.png') });
      assert.ok(keyboard.active && keyboard.textVisible && keyboard.topBelowLabel >= -1, 'Highlighted option stays below the source label: ' + JSON.stringify(keyboard));
      await page.keyboard.press('Enter');
      await page.waitForFunction(value => document.querySelector('.model-picker + input[type="hidden"]')?.value === value, sharedB);
      checks.push('Keyboard navigation keeps the highlighted option visible under a long source label');

      assert.deepEqual(errors, []); assert.deepEqual(await app.evaluate(() => globalThis.__pickerExternalCalls), []);
      await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, longName, keyboard, personalData: false, modelRequests: false }, null, 2));
      console.log(JSON.stringify({ passed: true, checks: checks.length, output }));
      return;
    }
    const firstWidth = await checkContentWidth();
    await picker().click();
    assert.deepEqual(await page.locator('.model-picker-dropdown .mantine-Select-groupLabel').allTextContents(), ['OpenAI', '另一个模型源']);
    assert.deepEqual(await page.locator('.model-picker-dropdown').getByRole('option').allTextContents(), [...models.map(m => m.name), models[1].name]);
    await option(first).click(); assert.equal(await valueOf(), first, 'Selecting the active option does not clear it');
    await select(sharedA); assert.equal(await valueOf(), sharedA);
    assert.ok(await checkContentWidth() < firstWidth, 'A shorter model name shrinks the trigger');
    await select(sharedB); assert.equal(await valueOf(), sharedB);
    assert.equal(await picker().inputValue(), '同名模型');
    checks.push('Grouped labels omit source/tool suffixes; duplicate model names retain distinct source IDs and active selection cannot be cleared');

    await select(first);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await picker().focus(); await page.keyboard.press('ArrowDown');
    await page.getByRole('listbox').waitFor();
    await page.waitForFunction(value => document.querySelector(`[role="option"][value=${JSON.stringify(value)}]`)?.hasAttribute('data-combobox-selected'), first);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await valueOf(), sharedA);
    await picker().click(); await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('listbox').count(), 0); assert.equal(await valueOf(), sharedA);
    checks.push('Arrow keys/Enter select an option and Escape closes without changing it');

    for (const theme of ['mono', 'system', 'dark']) {
      await setFixtureTheme(page, theme);
      await page.locator('.new-chat textarea').focus();
      for (const width of [1440, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__modelPickerWindowId).setSize(width, 900), width);
        await page.waitForFunction(width => innerWidth === width, width);
        await checkContentWidth();
        if (theme === 'mono' && width === 1440) await page.locator('.composer-input').screenshot({ path: path.join(output, 'composer-content.png') });
        await picker().click();
        const dropdown = page.locator('.model-picker-dropdown'); await dropdown.waitFor();
        const geometry = await dropdown.evaluate(el => {
          const r = el.getBoundingClientRect(), s = getComputedStyle(el), viewport = el.querySelector('[data-radix-scroll-area-viewport]') || el.querySelector('.mantine-ScrollArea-viewport');
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, radius: s.borderRadius, shadow: s.boxShadow,
            scrollable: viewport.scrollHeight > viewport.clientHeight, pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
        });
        assert.ok(geometry.left >= 0 && geometry.right <= width + 1 && geometry.top >= 0 && geometry.bottom <= 901, JSON.stringify(geometry));
        assert.ok(geometry.height < 400 && geometry.scrollable); assert.equal(geometry.pageOverflow, false);
        assert.ok(parseFloat(geometry.radius) > 0);
        layouts.push({ theme, width, ...geometry });
        await page.screenshot({ path: path.join(output, `${theme}-${width}.png`), animations: 'disabled' });
        await page.keyboard.press('Escape');
      }
    }
    checks.push('Three appearance modes at 1440/660px keep a rounded, scrollable menu inside the viewport');

    const sizing = await picker().evaluate(el => {
      const root = el.closest('.dropdown'), classes = root.className, style = root.getAttribute('style');
      root.classList.remove('dropdown-content'); root.classList.add('dropdown-fixed'); root.style.width = '180px';
      const fixed = root.getBoundingClientRect().width;
      root.classList.remove('dropdown-fixed'); root.classList.add('dropdown-fill'); root.style.removeProperty('width');
      const fill = root.getBoundingClientRect().width;
      root.className = classes;
      if (style === null) root.removeAttribute('style'); else root.setAttribute('style', style);
      return { fixed, fill, content: root.getBoundingClientRect().width };
    });
    assert.ok(Math.abs(sizing.fixed - 180) < 1, JSON.stringify(sizing));
    assert.ok(sizing.fill > sizing.fixed && sizing.fixed > sizing.content, JSON.stringify(sizing));
    widthEvidence.push(sizing);
    for (const width of [1440, 660]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__modelPickerWindowId).setSize(width, 900), width);
      await page.waitForFunction(width => innerWidth === width, width);
      await select(JSON.stringify([a.id, 'long-name']));
      const geometry = await contentGeometry(); widthEvidence.push({ viewport: width, ...geometry });
      assert.ok(geometry.width < geometry.expected, 'Long names shrink to the available row width');
      assert.equal(geometry.overflow, false); assert.ok(Math.abs(geometry.footerRight - geometry.sendRight) <= 1);
      assert.equal(await picker().evaluate(el => getComputedStyle(el).textOverflow), 'ellipsis');
      await page.locator('.composer-input').screenshot({ path: path.join(output, `composer-long-${width}.png`) });
      await select(first); await checkContentWidth();
    }
    checks.push('Fixed/fill/content widths render independently; long names truncate and shrink back without displacing Send');

    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    const formWidth = await picker().evaluate(el => {
      const root = el.closest('.dropdown'); return { width: root.getBoundingClientRect().width, parent: root.parentElement.clientWidth };
    });
    assert.ok(Math.abs(formWidth.width - formWidth.parent) <= 1, 'Settings keeps the default fill width');
    await select(sharedB);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await call('state.get', {})).defaultModel?.sourceId === b.id) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.deepEqual((await call('state.get', {})).defaultModel, { sourceId: b.id, modelId: 'shared' }, JSON.stringify(await app.evaluate(() => globalThis.__pickerDefaults)));
    await page.reload(); await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    assert.equal(await picker().inputValue(), '同名模型'); assert.equal(await valueOf(), sharedB);
    checks.push('Default model saves and restores the source/model pair after reload');

    await call('settings.defaultModel', { model: null });
    await page.waitForFunction(() => document.querySelector('.default-model input[role="combobox"]').value === '');
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    await page.getByRole('button', { name: '创建计划', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '创建定时任务' }); await dialog.waitFor();
    await dialog.getByLabel('计划名称', { exact: true }).fill('模型选择测试');
    await dialog.getByLabel('提示词', { exact: true }).fill('仅测试，不运行');
    await dialog.getByRole('button', { name: '保存为暂停', exact: true }).click();
    await dialog.getByText('请选择固定的模型源与模型。', { exact: true }).waitFor();
    assert.equal((await call('state.get', {})).schedules.length, 0);
    await select(first); assert.equal(await valueOf(), first);
    const pickerId = await picker().getAttribute('id');
    assert.equal(await dialog.locator(`label[for=${JSON.stringify(pickerId)}]`).textContent(), '固定模型 · 模型源');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    checks.push('The schedule dialog preserves label association, rejects an empty model, and accepts selection');

    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.locator('.new-chat textarea').focus();
    await select(first);
    await call('sources.save', { id: a.id, name: a.name, baseUrl: a.baseUrl, models: a.models.filter(m => m.id !== 'gpt-6-astra'), expectedVersion: a.version });
    await page.waitForFunction(() => document.querySelector('.model-picker input[role="combobox"]').value === '');
    await picker().click(); assert.equal(await option(first).count(), 0);
    await page.keyboard.press('Escape');
    checks.push('Removed models are cleared from new-chat drafts and do not appear as menu options');
    assert.deepEqual(errors, []); assert.deepEqual(await app.evaluate(() => globalThis.__pickerExternalCalls), []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, layouts, widthEvidence, personalData: false, modelRequests: false }, null, 2));
    console.log(JSON.stringify({ passed: true, checks: checks.length, output }));
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 5000 }).catch(() => {});
    throw error;
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
