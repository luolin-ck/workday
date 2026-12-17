const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { createMockServer } = require('../fixtures/mock-model.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-debate-')));
  const output = path.join(root, 'output/playwright/model-debate');
  await fs.mkdir(output, { recursive: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data, CODEX_HOME: path.join(data, 'codex'), WORKDAY_CODEX_CLI: path.join(data, 'missing-cli') };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [], proposals = [], syntheses = [];
  const goal = '比较通勤方案，给出一份可执行的建议。';
  const finalAnswer = '综合两份方案，建议工作日乘地铁，周末骑车。';
  const { server } = createMockServer({ respond: ({ body }) => {
    if (!body.tools?.length) {
      proposals.push(body);
      return { text: 'proposal-' + body.model + '-' + proposals.filter(p => p.model === body.model).length };
    }
    syntheses.push(body);
    return { text: finalAnswer };
  }});
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + server.address().port;
  let app, page;
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: require('electron'), args: [root], env, timeout: 35000
    }, { mockHolidays: true, meetings: { status: 'ready', meetings: [] }, credentials: true });
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:\/\//, route => route.abort());
    await app.evaluate(({ app, net }, { data, base }) => {
      if (app.getPath('userData') !== data) throw Error('Unexpected user data directory');
      const fetch = net.fetch.bind(net);
      net.fetch = (url, init) => {
        const target = new URL(typeof url === 'string' ? url : url.url ?? url.href);
        if (target.origin !== base && !['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(target.hostname)) throw Error('Expected localhost only');
        return fetch(url, init);
      };
    }, { data, base });
    const win = await app.browserWindow(page);
    const resize = (width, height) => win.evaluate((w, size) => {
      w.webContents.setBackgroundThrottling(false);
      w.setContentSize(...size);
      w.showInactive();
    }, [width, height]);
    const call = async (op, payload = {}) => {
      const result = await page.evaluate(([op, payload]) => window.workday.call(op, payload), [op, payload]);
      if (!result.ok) throw Error(op + ' ' + result.error.message);
      return result.value;
    };
    const role = (kind, name) => page.getByRole(kind, { name, exact: true });
    const nav = name => role('navigation', '全局导航').getByRole('button', { name, exact: true }).click();
    const shot = async name => {
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    };
    const input = role('textbox', '消息输入'), picker = role('combobox', '选择工作流');
    const dialog = role('dialog', '双模型对抗'), confirm = role('button', '开始对抗');
    await input.waitFor();
    await call('knowledge.setAutoMemory', { enabled: false });
    const source = await call('sources.save', { name: '演示模型源', baseUrl: base + '/v1', models: [
      { id: 'alpha', name: '通用模型', supportsTools: true },
      { id: 'beta', name: '推理模型', supportsTools: false, toolPolicy: 'disabled' }
    ]});
    await call('sources.chatModels', { id: source.id, expectedVersion: source.version, chatModelIds: ['alpha', 'beta'] });
    await call('settings.defaultModel', { model: { sourceId: source.id, modelId: 'alpha' } });
    const h = (await call('harness.list')).find(h => h.name === '对抗评审');
    const workflow = JSON.stringify([h.id, 3, h.versions.find(v => v.version === 3).hash]);
    for (const [theme, density, width, height] of [['dark', 'standard', 660, 620], ['mono', 'compact', 1150, 820]]) {
      await resize(width, height);
      await setFixtureTheme(page, theme, density);
      if (theme === 'mono') await nav('项目');
      await input.fill(goal);
      await selectDropdown(picker, workflow);
      await input.press('Enter');
      await dialog.waitFor();
      assert.ok(await confirm.isDisabled());
      await selectDropdown(role('combobox', '模型 B'), JSON.stringify([source.id, 'beta']));
      assert.ok(await confirm.isEnabled());
      await shot(theme + '-pair');
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await input.inputValue(), goal);
      assert.equal(proposals.length, 0);
      console.log('PASS', theme, density, 'choose and cancel without sending');
    }
    await role('button', '发送消息').click();
    await dialog.waitFor();
    await selectDropdown(role('combobox', '模型 B'), JSON.stringify([source.id, 'beta']));
    await confirm.click();
    await page.getByText(finalAnswer, { exact: true }).waitFor();
    assert.deepEqual(proposals.map(b => b.model).sort(), ['alpha', 'alpha', 'beta', 'beta']);
    assert.ok(proposals.every(b => JSON.stringify(b.input).includes(goal)));
    for (const b of proposals.slice(0, 2)) assert.doesNotMatch(JSON.stringify(b.input), /proposal-/);
    for (const b of proposals.slice(2)) for (const m of ['alpha', 'beta']) assert.ok(JSON.stringify(b.input).includes('proposal-' + m + '-1'));
    assert.equal(syntheses.length, 1);
    assert.equal(syntheses[0].model, 'alpha');
    for (const m of ['alpha', 'beta']) assert.ok(JSON.stringify(syntheses[0].input).includes('proposal-' + m + '-2'));
    await shot('result');
    await nav('工作流');
    await page.locator('.harness-catalog').getByRole('button', { name: /对抗评审 内置模板 · v3/ }).click();
    assert.deepEqual(await page.locator('.harness-node strong').allTextContents(), ['双模型对抗', '汇总交付', '交付验收']);
    await shot('workflow');
    assert.deepEqual(errors, []);
    console.log('PASS two independent proposals, two peer revisions, one synthesis and v3 workflow');
  } catch (error) {
    await page?.screenshot({ path: path.join(output, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
