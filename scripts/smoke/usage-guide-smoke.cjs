const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-guide-')));
  const output = path.resolve('output/playwright/usage-guide');
  await fs.mkdir(output, { recursive: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: path.join(data, 'no-cli') };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  let app, page;
  async function launch(version) {
    const before = `(() => {
      const v = require(${JSON.stringify(path.resolve('dist/main/version.js'))});
      v.appVersion = ${JSON.stringify(version)};
      v.releaseGuide = v.guideForVersion(v.appVersion);
    })()`;
    app = await launchWithWeatherFixture(_electron, { executablePath: require('electron'), args: [path.resolve('.')], env },
      { credentials: true, mockHolidays: true, meetings: { status: 'ready', meetings: [] } }, before);
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data);
    page = await getMainFixturePage(app);
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(5500);
    const win = await app.browserWindow(page);
    await win.evaluate(w => { w.setContentSize(1140, 790); w.webContents.setBackgroundThrottling(false); });
    await page.locator('.day-panel').waitFor();
    return win;
  }
  const button = name => page.getByRole('button', { name, exact:true });
  const guide = () => page.getByRole('dialog', { name:'使用指南' });
  const capture = async name => {
    await page.mouse.move(1,1);
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
  };
  const choose = async name => {
    await guide().getByText(name, { exact: true }).click();
    await guide().getByRole('radio', { name, checked: true }).waitFor({ state: 'attached' });
  };
  const state = () => page.evaluate(async () => (await window.workday.call('state.get', {})).value);
  try {
    await launch('0.2.10');
    await button('设置').click();
    await button('使用指南').waitFor();
    assert.equal(await guide().count(), 0);
    await app.close();
    await launch('0.2.11');
    await guide().waitFor();
    assert.match(await guide().innerText(), /OpenAI 官方 API/);
    await capture('first-run');
    await guide().screenshot({ path:path.join(output, 'guide.png'), animations:'disabled' });
    await page.keyboard.press('Escape');
    await guide().waitFor({ state: 'hidden' });
    await app.close();
    const win = await launch('0.2.11');
    await button('设置').click();
    await button('使用指南').waitFor();
    assert.equal(await guide().count(), 0);
    console.log('Passed unlisted version, upgrade, Esc and restart with the same isolated profile');
    await app.evaluate(({ net, safeStorage, shell }) => {
      safeStorage.isEncryptionAvailable = () => true;
      safeStorage.encryptString = text => Buffer.from(text);
      safeStorage.decryptString = bytes => bytes.toString();
      const fetch = net.fetch.bind(net);
      globalThis.__guideCalls = [];
      shell.openExternal = async () => { throw Error('No external pages in this fixture'); };
      net.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? input);
        if (url.hostname !== 'api.openai.com') return fetch(input, init);
        globalThis.__guideCalls.push(url.pathname);
        if (url.pathname !== '/v1/models') throw Error('Unexpected request');
        return Response.json({ data: [{ id: 'gpt-4.1-mini' }, { id:'gpt-image-1' }] });
      };
    });
    await button('使用指南').click();
    const auto = guide().getByRole('checkbox');
    await auto.uncheck();
    await guide().getByRole('button', {name:'添加模型源'}).click();
    const editor = page.getByRole('dialog', { name: '添加模型源' });
    await editor.waitFor();
    assert.ok(await editor.getByRole('radio', { name:'OpenAI 官方 API' }).isChecked());
    assert.equal(await editor.getByRole('link', { name:'创建 API Key' }).getAttribute('href'), 'https://platform.openai.com/api-keys');
    await editor.getByLabel('API Key', {exact:true}).fill('synthetic-guide-only');
    await editor.getByRole('button', {name:'保存',exact:true}).click();
    await editor.waitFor({state:'hidden'});
    const source = (await state()).sources[0];
    const pick = (name, value) => selectDropdown(page.getByRole('combobox', { name, exact:true }), value);
    const reference = id => JSON.stringify([source.id, id]);
    await pick('添加对话模型', 'gpt-4.1-mini');
    await button('选择默认模型').click();
    await page.getByRole('button', { name:'默认模型', exact:true, pressed:true }).waitFor();
    await pick('选择模型与模型源', reference('gpt-4.1-mini'));
    await button('到首页填入示例').click();
    const input = page.locator('.new-chat textarea');
    await page.waitForFunction(() => document.querySelector('.new-chat textarea')?.value.startsWith('帮我'));
    assert.ok(await button('发送消息').isEnabled());
    await input.fill('保留这个草稿');
    await button('设置').click();
    await button('使用指南').click();
    await guide().waitFor();
    assert.equal(await guide().getByRole('checkbox').isChecked(), false);
    await guide().getByRole('button', {name:'到首页填入示例'}).click();
    await input.waitFor();
    await page.waitForFunction(() => document.activeElement === document.querySelector('.new-chat textarea'));
    assert.equal(await input.inputValue(), '保留这个草稿');
    assert.deepEqual(await app.evaluate(() => globalThis.__guideCalls), []);
    console.log('Passed official preset, add chat model, select default, example, opt-out and draft preservation');
    await input.fill('');
    await setFixtureTheme(page, 'dark', 'standard');
    await win.evaluate(w => w.setContentSize(660,620));
    await button('设置').click();
    await button('使用指南').click();
    await choose('生成图片');
    await capture('image-narrow');
    assert.ok(await guide().evaluate(el => {
      const rect = el.getBoundingClientRect();
      const body = el.querySelector('.modal-body');
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth + 1 && body.scrollHeight <= body.clientHeight + 1;
    }));
    await guide().getByRole('checkbox').check();
    await guide().getByRole('button', { name:'去添加模型' }).click();
    await button('获取模型').click();
    await page.getByText('gpt-image-1', {exact:true}).first().waitFor();
    await capture('image-settings');
    await pick('添加生图模型', 'gpt-image-1');
    await button('选择默认模型').click();
    await page.getByRole('button', { name:'默认模型', exact:true, pressed:true }).waitFor();
    await pick('默认生图模型', reference('gpt-image-1'));
    await button('到首页填入示例').click();
    await page.waitForFunction(() => document.querySelector('.new-chat textarea')?.value.startsWith('生成一张'));
    assert.ok(await button('发送消息').isEnabled());
    assert.equal((await state()).conversations.length, 0);
    assert.deepEqual(await app.evaluate(() => globalThis.__guideCalls), ['/v1/models']);
    assert.deepEqual(errors, []);
    console.log('Passed image model via simulated catalog, dark 660×620, prompt only, no sends');
  } catch (error) {
    if (page && !page.isClosed()) await capture('failure').catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(data, { recursive:true, force:true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
