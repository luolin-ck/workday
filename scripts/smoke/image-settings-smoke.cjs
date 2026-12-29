// Image settings acceptance. Only synthetic local data; all model operations are blocked.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown, storedDropdownValue } = require('../fixtures/model-picker-fixture.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-image-settings-')));
  const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/image-settings-source'));
  const checks = [], errors = [], layouts = [];
  let app, page, result;
  await fs.mkdir(output, { recursive: true });
  const record = message => { checks.push(message); console.log(message); };
  const call = async (op, input = {}) => {
    const response = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(response.ok, true, JSON.stringify(response)); return response.value;
  };
  const state = () => call('state.get');
  const openSettings = () => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: '设置', exact: true }).click();
  const tab = name => page.getByRole('tab', { name, exact: true });
  async function until(check, label) {
    for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error('Timed out: ' + label);
  }
  async function launch() {
    const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, {
      executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'),
      args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true, credentials: true });
    await app.firstWindow();
    await until(async () => { for (const candidate of app.windows()) { if (await candidate.evaluate(() => !!window.workday?.call).catch(() => false)) { page = candidate; return true; } } return false; }, 'main application window');
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(async ({ BrowserWindow, ipcMain, net }) => {
      let window;
      for (const candidate of BrowserWindow.getAllWindows()) if (await candidate.webContents.executeJavaScript('!!window.workday?.call')) window = candidate;
      if (!window) throw new Error('Main WorkDay bridge unavailable');
      window.setSize(1400, 960); window.showInactive();
      window.webContents.setBackgroundThrottling(false);
      globalThis.__imageSettingsFixture = { windowId: window.id, external: [], saves: [], failImageSave: false };
      const fixtureFetch = net.fetch.bind(net);
      net.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
        if (!['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(url.hostname)) {
          globalThis.__imageSettingsFixture.external.push(url.origin); throw new Error('External HTTP blocked in image settings fixture');
        }
        return fixtureFetch(input, init);
      };
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => {
        if (['chat.send', 'chat.retry', 'chat.continue', 'sources.test', 'sources.models', 'mcp.call', 'schedules.run'].includes(op)) {
          globalThis.__imageSettingsFixture.external.push(op); throw new Error('Model operations blocked');
        }
        if (op === 'sources.imageModels' || op === 'settings.imageGeneration') {
          globalThis.__imageSettingsFixture.saves.push({ op, input });
          if (globalThis.__imageSettingsFixture.failImageSave) return { ok: false, error: { code: 'CONFLICT', message: '合成保存失败，请重试' } };
        }
        return original(event, op, input);
      });
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await page.route(/^https?:/, route => route.abort());
  }
  async function screenshot(name) {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(output, name), animations: 'disabled' });
  }
  async function geometry(label) {
    const layout = await page.locator('.settings-page').evaluate(element => {
      const rect = element.getBoundingClientRect();
      const overflowing = [...element.querySelectorAll('.source-image-models, .image-settings, .image-settings .field, .image-model-card')]
        .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className);
      return { width: innerWidth, right: rect.right, overflowing, bodyOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    assert.equal(layout.bodyOverflow, false, label + ' viewport overflow');
    assert.deepEqual(layout.overflowing, [], label + ' component overflow');
    layouts.push({ label, ...layout });
  }
  try {
    await launch();
    const models = [
      { id: 'demo-chat-agent', name: 'demo-chat-agent', supportsTools: true },
      { id: 'demo-vision-chat', name: 'demo-vision-chat', supportsTools: false },
      { id: 'demo-image-studio', name: 'demo-image-studio', supportsTools: false },
      { id: 'demo-image-fast', name: 'demo-image-fast', supportsTools: false }
    ];
    const source = await call('sources.save', { name: '示例模型源', baseUrl: 'https://image-settings.invalid/v1', models });
    await openSettings();
    assert.equal(await tab('通用').getAttribute('aria-selected'), 'true');
    assert.equal(await tab('生图').count(), 0);
    await tab('模型').click();
    await page.locator('.default-models').getByRole('heading', { name: '默认生图模型', exact: true }).waitFor();
    await page.locator('.source-select').filter({ hasText: source.name }).click();
    assert.equal(await page.locator('.default-models').count(), 0);
    assert.equal(await page.getByRole('combobox', { name: '添加生图模型', exact: true }).count(), 1, 'Source must have one add-image-model dropdown');
    record('Image defaults and source model selection share the Models tab with separate controls');
    if (process.env.WORKDAY_IMAGE_SETTINGS_RED) { result = { passed: true, checks, errors, layouts }; return; }
    await call('sources.save', { id: source.id, expectedVersion: source.version, name: source.name, baseUrl: source.baseUrl,
      models: models.map(model => model.id === 'demo-image-studio' || model.id === 'demo-image-fast' ? { ...model, supportsChat: false } : model) });
    await until(async () => (await state()).sources.find(item => item.id === source.id)?.models.find(model => model.id === 'demo-image-studio')?.supportsChat === false, 'image-only catalog metadata committed');
    await page.locator('.source-test option[value="demo-image-studio"]').waitFor({ state: 'detached' });
    assert.deepEqual(await page.locator('.source-test option').allTextContents(), ['选择模型', 'demo-chat-agent', 'demo-vision-chat']);
    record('Known image-only models stay out of the chat connection-test picker');

    const add = () => page.getByRole('combobox', { name: '添加生图模型', exact: true });
    const cards = () => page.getByRole('list', { name: '生图模型列表', exact: true }).getByRole('listitem');
    const currentSource = async () => (await state()).sources.find(item => item.id === source.id);
    await selectDropdown(add(), 'demo-image-studio');
    await until(async () => (await currentSource()).imageModelIds?.includes('demo-image-studio'), 'selection saved without a Save button');
    await until(async () => await cards().count() === 1, 'selected card rendered');
    assert.equal(await cards().count(), 1);
    assert.equal(await page.locator('.source-image-models').getByRole('checkbox').count(), 0);
    assert.equal(await page.locator('.source-image-models').getByRole('button', { name: /保存|验证|启用/ }).count(), 0);
    await add().click();
    assert.equal(await page.getByRole('option', { name: 'demo-image-studio', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await selectDropdown(add(), 'demo-image-fast');
    await until(async () => (await currentSource()).imageModelIds?.length === 2, 'second image model saved');
    await until(async () => await cards().count() === 2, 'two selected cards rendered');
    assert.equal(await cards().count(), 2);
    await page.getByRole('button', { name: '移除生图模型 demo-image-fast', exact: true }).click();
    await until(async () => (await currentSource()).imageModelIds?.length === 1, 'remove saved immediately');
    await selectDropdown(add(), 'demo-image-fast');
    await until(async () => (await currentSource()).imageModelIds?.length === 2, 're-add saved');
    await selectDropdown(add(), 'demo-chat-agent');
    await until(async () => (await currentSource()).imageModelIds?.length === 3, 'chat-capable model also designated for image use');
    assert.ok((await page.locator('.source-test option').allTextContents()).includes('demo-chat-agent'));
    await selectDropdown(add(), 'demo-vision-chat');
    await until(async () => (await currentSource()).imageModelIds?.length === 4, 'all models designated');
    await until(async () => await cards().count() === 4, 'all selected cards rendered');
    assert.equal(await add().isDisabled(), true);
    assert.equal(await add().getAttribute('placeholder'), '已添加全部模型');
    assert.equal(await page.locator('.source-image-models h3').innerText(), '生图模型 4');
    for (const name of ['demo-chat-agent', 'demo-vision-chat']) {
      await page.getByRole('button', { name: '移除生图模型 ' + name, exact: true }).click();
      await until(async () => !(await currentSource()).imageModelIds?.includes(name), name + ' removed');
    }
    const cardStyle = await page.evaluate(() => {
      const a = getComputedStyle(document.querySelector('[aria-label="可选模型列表"] .model-card'));
      const b = getComputedStyle(document.querySelector('[aria-label="生图模型列表"] .model-card'));
      return { matching: ['backgroundColor', 'borderRadius', 'fontSize', 'minHeight'].every(name => a[name] === b[name]) };
    });
    assert.equal(cardStyle.matching, true, 'Image models share ordinary model card styling');
    record('Select immediately persists, excludes duplicates, counts all selected models and removes/re-adds cards; image designation keeps chat capability');

    await page.getByRole('button', { name: '默认模型', exact: true }).click();
    const primary = () => page.getByRole('combobox', { name: '默认生图模型', exact: true });
    const fallback = () => page.getByRole('combobox', { name: '备选生图模型', exact: true });
    const primaryRef = { sourceId: source.id, modelId: 'demo-image-studio' };
    const fallbackRef = { sourceId: source.id, modelId: 'demo-image-fast' };
    const value = ref => JSON.stringify([ref.sourceId, ref.modelId]);
    await selectDropdown(primary(), value(primaryRef));
    await until(async () => (await state()).imageGeneration?.primary?.modelId === primaryRef.modelId, 'primary saved');
    await page.getByRole('button', { name: '添加备选模型', exact: true }).click();
    await fallback().click();
    assert.equal(await page.getByRole('option', { name: 'demo-image-studio', exact: true }).count(), 0, 'Primary cannot be selected as its own fallback');
    await page.keyboard.press('Escape');
    await selectDropdown(fallback(), value(fallbackRef));
    await until(async () => (await state()).imageGeneration?.fallback?.modelId === fallbackRef.modelId, 'fallback saved');
    assert.equal(await page.getByRole('combobox', { name: '备选生图模型', exact: true }).count(), 1);
    record('Primary and one distinct optional fallback save through actual IPC');

    await app.evaluate(() => globalThis.__imageSettingsFixture.failImageSave = true);
    await page.getByRole('button', { name: '移除备选模型', exact: true }).click();
    await until(async () => (await state()).imageGeneration?.fallback?.modelId === fallbackRef.modelId, 'failed mutation keeps committed policy');
    await until(() => app.evaluate(() => globalThis.__feedbackNotifications.calls.some(message => message.startsWith('操作失败'))), 'failed save reports a system error');
    await app.evaluate(() => globalThis.__imageSettingsFixture.failImageSave = false);
    assert.equal(await storedDropdownValue(fallback()), value(fallbackRef));
    record('Failed save keeps the prior policy and displays an error');

    for (const theme of ['mono', 'system', 'dark']) {
      await setFixtureTheme(page, theme); await openSettings();
      for (const width of [1400, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__imageSettingsFixture.windowId).setSize(width, 960), width);
        await page.waitForFunction(width => innerWidth === width, width);
        await tab('模型').click();
        await page.locator('.source-select').filter({ hasText: source.name }).click();
        await page.locator('.source-image-models').scrollIntoViewIfNeeded(); await geometry(theme + '-source-' + width);
        await screenshot(theme + '-source-' + width + '.png');
        await page.getByRole('button', { name: '默认模型', exact: true }).click();
        await primary().scrollIntoViewIfNeeded(); await geometry(theme + '-image-' + width);
        await screenshot(theme + '-image-' + width + '.png');
      }
    }
    record('Source cards and image preferences render without overflow in all three appearance modes at desktop and narrow widths');
    assert.deepEqual(await app.evaluate(() => globalThis.__imageSettingsFixture.external), []);
    await app.close(); app = null;
    await launch(); await openSettings(); await tab('模型').click();
    assert.deepEqual((await currentSource()).imageModelIds, ['demo-image-studio', 'demo-image-fast']);
    assert.equal(await storedDropdownValue(primary()), value(primaryRef));
    assert.equal(await storedDropdownValue(fallback()), value(fallbackRef));
    record('A full Electron restart preserves source image models, default and fallback');
    const clearPrimary = page.getByRole('button', { name: '清空默认生图模型', exact: true });
    assert.equal(await clearPrimary.getAttribute('tabindex'), '0');
    await clearPrimary.focus(); await page.keyboard.press('Enter');
    await until(async () => !(await state()).imageGeneration?.primary, 'primary cleared');
    assert.equal((await state()).imageGeneration.fallback, null);
    await fallback().waitFor({ state: 'detached' });
    assert.equal(await fallback().count(), 0);
    record('The keyboard-accessible clear control clears both the primary and optional fallback');
    assert.deepEqual(errors, []);
    assert.deepEqual(await app.evaluate(() => globalThis.__imageSettingsFixture.external), []);
    result = { passed: true, checks, errors, layouts, personalData: false, modelRequests: 0, finishedAt: new Date().toISOString() };
  } catch (error) {
    result = { passed: false, checks, errors, layouts, error: String(error), finishedAt: new Date().toISOString() };
    if (page && !page.isClosed()) await screenshot('failure.png').catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result ?? { passed: false, checks, errors }, null, 2));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
