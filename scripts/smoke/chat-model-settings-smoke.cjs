// Isolated source selection acceptance. No real model calls or personal data.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-chat-models-')));
  const output = path.join(root, 'output/playwright/chat-model-settings');
  const checks = [], errors = [], layouts = [];
  let app, page, result;
  await fs.mkdir(output, { recursive: true });
  const record = text => { checks.push(text); console.log(text); };
  const call = async (op, input = {}) => {
    const response = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(response.ok, true, JSON.stringify(response)); return response.value;
  };
  const state = () => call('state.get');
  const navigate = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true }).click();
  const picker = () => page.getByRole('combobox', { name: '选择模型与模型源', exact: true });
  const add = () => page.getByRole('combobox', { name: '添加对话模型', exact: true });
  const cards = () => page.getByRole('list', { name: '对话模型列表', exact: true }).getByRole('listitem');
  const remove = name => page.getByRole('button', { name: '移除对话模型 ' + name, exact: true }).click();
  async function until(check, label) {
    for (let n = 0; n < 100; n++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw Error('Timed out: ' + label);
  }
  async function options(control) {
    await control.click(); const listId = await control.getAttribute('aria-controls');
    const labels = await page.locator(`[id=${JSON.stringify(listId)}]`).getByRole('option').allTextContents();
    await page.keyboard.press('Escape'); return labels;
  }
  async function launch() {
    const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: require('electron'), args: [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true });
    await app.firstWindow();
    await until(async () => {
      for (const window of app.windows()) if (await window.evaluate(() => !!window.workday?.call).catch(() => false)) { page = window; return true; }
      return false;
    }, 'main window');
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    await app.evaluate(async ({ BrowserWindow, ipcMain, net }) => {
      let window;
      for (const candidate of BrowserWindow.getAllWindows()) if (await candidate.webContents.executeJavaScript('!!window.workday?.call')) window = candidate;
      window.setSize(1400, 960); window.showInactive(); window.webContents.setBackgroundThrottling(false);
      globalThis.__chatModelFixture = { id: window.id, external: [], failSave: false };
      const fetch = net.fetch.bind(net);
      net.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
        if (!['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(url.hostname)) {
          globalThis.__chatModelFixture.external.push(url.origin); throw Error('External requests blocked');
        }
        return fetch(input, init);
      };
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => {
        if (['chat.send', 'chat.retry', 'chat.continue', 'sources.test', 'sources.models', 'mcp.call', 'schedules.run'].includes(op)) {
          globalThis.__chatModelFixture.external.push(op); throw Error('Model operations blocked');
        }
        if (op === 'sources.chatModels' && globalThis.__chatModelFixture.failSave) return { ok: false, error: { code: 'CONFLICT', message: '合成保存失败，请重试' } };
        return original(event, op, input);
      });
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
  }
  async function screenshot(name) { await page.mouse.move(0, 0); await page.screenshot({ path: path.join(output, name), animations: 'disabled' }); }
  try {
    await launch();
    const models = [
      { id: 'plain', name: '日常对话', supportsTools: true },
      { id: 'review', name: '评审模型', supportsTools: true },
      { id: 'unused', name: '未选模型', supportsTools: false },
      { id: 'image', name: '生图模型 A', supportsTools: false, supportsChat: false }
    ];
    const source = await call('sources.save', { name: '示例模型源', baseUrl: 'https://chat-model-settings.invalid/v1', models });
    const current = async () => (await state()).sources.find(s => s.id === source.id);
    await navigate('设置');
    assert.equal(await cards().count(), 0);
    assert.deepEqual(await options(add()), ['日常对话', '评审模型', '未选模型']);
    await selectDropdown(add(), 'plain'); await until(async () => (await current()).chatModelIds?.includes('plain'), 'immediate add');
    await until(async () => await cards().count() === 1, 'first card');
    assert.deepEqual(await options(add()), ['评审模型', '未选模型']);
    await selectDropdown(add(), 'review'); await until(async () => await cards().count() === 2, 'second card');
    await selectDropdown(page.getByRole('combobox', { name: '添加生图模型', exact: true }), 'image');
    await until(async () => (await current()).imageModelIds?.includes('image'), 'image selection unaffected');
    const matching = await page.evaluate(() => {
      const chat = getComputedStyle(document.querySelector('[aria-label="对话模型列表"] .model-card'));
      const image = getComputedStyle(document.querySelector('[aria-label="生图模型列表"] .model-card'));
      return ['backgroundColor', 'borderRadius', 'fontSize', 'minHeight'].every(name => chat[name] === image[name]);
    });
    assert.ok(matching);
    assert.deepEqual(await options(picker()), ['日常对话', '评审模型']);
    await selectDropdown(picker(), JSON.stringify([source.id, 'plain']));
    await until(async () => (await state()).defaultModel?.modelId === 'plain', 'default selection');
    record('Dropdown immediately adds cards, excludes duplicates and image-only models; chat/image styling matches');

    await app.evaluate(() => globalThis.__chatModelFixture.failSave = true);
    await remove('评审模型');
    await until(() => app.evaluate(() => globalThis.__feedbackNotifications.calls.includes('操作失败，请检查输入、连接或磁盘空间后重试。')), 'system error feedback');
    assert.equal(await cards().count(), 2); assert.deepEqual((await current()).chatModelIds, ['plain', 'review']);
    await app.evaluate(() => globalThis.__chatModelFixture.failSave = false);
    await remove('评审模型'); await until(async () => await cards().count() === 1, 'remove card');
    assert.deepEqual(await options(picker()), ['日常对话']);
    record('Failed save preserves selections; removal updates default-picker options immediately');

    let second = await call('sources.save', { name: '另一个模型源', baseUrl: 'https://other-models.invalid/v1', models: [models[0], models[2]] });
    second = await call('sources.chatModels', { id: second.id, expectedVersion: second.version, chatModelIds: ['plain'] });
    await navigate('Home');
    assert.deepEqual(await options(picker()), ['日常对话', '日常对话']);
    await selectDropdown(picker(), JSON.stringify([second.id, 'plain']));
    second = await call('sources.toggle', { id: second.id, expectedVersion: second.version, enabled: false });
    await until(async () => await picker().inputValue() === '', 'disabled draft model cleared');
    assert.deepEqual(await options(picker()), ['日常对话']);
    record('Chat menu includes only selected models across sources and omits disabled sources');

    const old = await call('conversations.create', { title: '已有对话', projectId: null, date: null, model: { sourceId: source.id, modelId: 'review' } });
    await navigate('项目'); await page.locator('.conversation-list').getByRole('button', { name: '已有对话', exact: true }).click();
    assert.equal(await picker().inputValue(), '评审模型');
    assert.deepEqual(await options(picker()), ['日常对话']);
    assert.deepEqual((await state()).conversations.find(c => c.id === old.id).model, { sourceId: source.id, modelId: 'review' });
    const schedule = await call('schedules.save', { name: '已有计划', prompt: '仅验证配置，不执行', projectId: null,
      model: old.model, context: old.context, spec: { kind: 'daily', time: '09:00', timezone: 'Asia/Shanghai' } });
    await navigate('定时任务');
    const scheduleCard = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: '查看 已有计划', exact: true }) });
    await scheduleCard.getByRole('button', { name: '编辑绑定', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '编辑定时任务', exact: true });
    assert.equal(await picker().inputValue(), '评审模型');
    assert.deepEqual(await options(picker()), ['日常对话']);
    await editor.getByRole('textbox', { name: '计划名称', exact: true }).fill('保留原模型的计划');
    await editor.getByRole('button', { name: '保存', exact: true }).click(); await editor.waitFor({ state: 'detached' });
    assert.deepEqual((await state()).schedules.find(s => s.id === schedule.id).model, old.model);
    await navigate('设置'); await remove('日常对话');
    await until(async () => (await state()).defaultModel === null, 'removed default cleared');
    assert.deepEqual(await options(picker()), []);
    await navigate('Home'); await page.getByRole('button', { name: '添加对话模型', exact: true }).waitFor();
    await page.getByRole('button', { name: '添加对话模型', exact: true }).click();
    await selectDropdown(add(), 'plain'); await until(async () => await cards().count() === 1, 're-add after empty');
    record('History keeps its model without adding an unselected menu option; an empty selection clears default and links to settings');

    for (const theme of ['blue', 'custom']) {
      await setFixtureTheme(page, theme); await navigate('设置');
      if (theme === 'custom') {
        await page.getByRole('tab', { name: '系统', exact: true }).click();
        await page.getByText('更多外观设置', { exact: true }).click();
        for (const [label, value] of Object.entries({ 工作台底色: '#101823', 面板色: '#17202d', 正文色: '#edf2f7', 次级文字色: '#aab9ce', 强调色: '#91baff', 边框色: '#405168', 事项卡片色: '#243349' }))
          await page.getByRole('textbox', { name: label, exact: true }).fill(value);
        await page.getByRole('button', { name: '应用', exact: true }).click();
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.workspace-surface')).backgroundColor === 'rgb(23, 32, 45)');
        await page.getByRole('tab', { name: '模型源', exact: true }).click();
      }
      for (const width of [1400, 700]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__chatModelFixture.id).setSize(width, 960), width);
        await page.waitForFunction(width => innerWidth === width, width);
        const geometry = await page.locator('.settings-page').evaluate(element => ({
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          components: [...element.querySelectorAll('.source-selected-models, .image-model-card')].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)
        }));
        assert.equal(geometry.overflow, false); assert.deepEqual(geometry.components, []); layouts.push({ theme, width, ...geometry });
        await screenshot(`${theme}-${width}.png`);
      }
    }
    assert.deepEqual(await app.evaluate(() => globalThis.__chatModelFixture.external), []);
    await app.close(); app = null; await launch(); await navigate('设置');
    await until(async () => await cards().count() === 1, 'persisted card after restart');
    assert.deepEqual((await current()).chatModelIds, ['plain']); assert.deepEqual((await current()).imageModelIds, ['image']);
    await navigate('Home'); assert.deepEqual(await options(picker()), ['日常对话']);
    record('Restart preserves selections; light/dark desktop/narrow settings have no overflow');
    assert.deepEqual(errors, []); assert.deepEqual(await app.evaluate(() => globalThis.__chatModelFixture.external), []);
    result = { passed: true, checks, layouts, errors, personalData: false, modelRequests: 0 };
  } catch (error) {
    result = { passed: false, checks, layouts, errors, error: String(error) };
    if (page && !page.isClosed()) await screenshot('failure.png').catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
