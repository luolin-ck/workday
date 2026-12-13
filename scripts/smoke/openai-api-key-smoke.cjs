const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

const {createMockServer}=require('../fixtures/mock-model.cjs');
const { selectDropdown, selectModel, storedModelValue } = require('../fixtures/model-picker-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/openai-api-key', executable ? 'stage' : 'source'));
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wd-openai-key-')));
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  await fs.mkdir(output, { recursive: true });
  const checks = [];
  const mock=createMockServer({respond:()=>({text:'隔离模拟流式回复'})});
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  const localBase='http://127.0.0.1:'+mock.server.address().port;
  let app, outcome;
  try {
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'), args: executable ? [] : [root], env, timeout: 30000 }, { credentials: true, mockHolidays: true });
    const page = await getMainFixturePage(app);
    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(w => { w.setSize(1100, 940); w.webContents.setBackgroundThrottling(false); });
    page.setDefaultTimeout(6500);
    const fakeOfficial = 'synthetic-official-only', fakeProxy = 'synthetic-custom-only';
    const officialUrl = 'https://api.openai.com/v1', proxyUrl = 'https://fixture.invalid/v1';
    const defaultModel = 'gpt-4.1-mini';
    // Only synthetic credentials enter this process. No model request leaves the fixture.
    await app.evaluate(({ net, safeStorage, shell }, { fakeOfficial, fakeProxy, officialUrl, proxyUrl, defaultModel, localBase }) => {
      const opened = globalThis.__openaiKeyLinks = [];
      shell.openExternal = async url => { opened.push(url); };
      safeStorage.isEncryptionAvailable = () => true;
      safeStorage.encryptString = text => Buffer.from(text);
      safeStorage.decryptString = bytes => bytes.toString();
      const weather = net.fetch.bind(net);
      const requests = globalThis.__openaiFixture = [];
      net.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : String(input.url ?? input);
        if (['ipwho.is','geocoding-api.open-meteo.com','api.open-meteo.com','sousuo.www.gov.cn'].includes(new URL(url).hostname) && !new Headers(init.headers).has('authorization'))
          return weather(input, init);
        const isOfficial = url.startsWith(officialUrl + '/');
        const validTarget = isOfficial || url.startsWith(proxyUrl + '/');
        const correctKey = validTarget && new Headers(init.headers).get('authorization') === 'Bearer ' + (isOfficial ? fakeOfficial : fakeProxy);
        const body = init.body ? JSON.parse(init.body) : {};
        const probe = body.instructions === 'Reply OK.' && body.input?.length === 1 && body.input[0].content?.[0]?.text === 'Reply OK.';
        const skillEntry = body.tools?.length === 1 && body.tools[0].name === 'workday_skill_read';
        const request = { destination: isOfficial ? 'official' : validTarget ? 'custom' : 'unexpected', path: new URL(url).pathname, correctKey, model: body.model, streaming: body.stream, probe, store: body.store, skillEntry };
        requests.push(request);
        if (!correctKey || init.redirect !== 'error' || init.credentials !== 'omit') throw Error('Fixture rejected target, credential or redirect policy');
        if (request.path === '/v1/models') {
          const ids = isOfficial ? [...Array.from({length: 120}, (_, i) => 'text-embedding-' + i), defaultModel, 'gpt-4.1'] : ['custom-fixture-model'];
          return Response.json({data: ids.map(id => ({ id }))});
        }
        if (request.path !== '/v1/responses') throw Error('Unexpected fixture route');
        return weather(localBase+request.path,init);
      };
    }, { fakeOfficial, fakeProxy, officialUrl, proxyUrl, defaultModel, localBase });
    const snapshot = async () => {
      const result = await page.evaluate(() => window.workday.call('state.get', {}));
      assert.equal(result.ok, true); return result.value;
    };
    const requests = () => app.evaluate(() => globalThis.__openaiFixture);
    // Keep background memory extraction separate from chat and connection-test traffic.
    assert.ok((await page.evaluate(() => window.workday.call('knowledge.setAutoMemory', {enabled: false}))).ok);
    const nav = page.getByRole('navigation', { name: '全局导航' });
    await nav.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '添加模型源', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('radio', { name: 'OpenAI 官方 API', exact: true }).count(), 1, 'The add-source dialog must offer OpenAI 官方 API');
    checks.push('Official preset is visible from the settings plus button');
    const key = dialog.getByLabel('API Key', { exact: true });
    const createKey = dialog.getByRole('link', { name: '创建 API Key', exact: true });
    const keysUrl = 'https://platform.openai.com/api-keys';
    const openedUrls = () => app.evaluate(() => globalThis.__openaiKeyLinks);
    const verifyKeyRow = async () => {
      assert.equal(await createKey.count(), 1, 'Official source needs a 创建 API Key action');
      assert.equal(await createKey.getAttribute('href'), keysUrl);
      await createKey.scrollIntoViewIfNeeded();
      const label = await dialog.getByText('API Key', { exact: true }).boundingBox();
      const action = await createKey.boundingBox();
      const input = await key.boundingBox();
      assert.ok(label && action && input && action.x >= label.x + label.width &&
        Math.abs(action.y + action.height / 2 - label.y - label.height / 2) <= 3 &&
        action.x + action.width <= input.x + input.width + 1 && action.y + action.height <= input.y + 1,
        'The create-key action should fit beside the label above the password field');
    };
    const name = dialog.getByLabel('源名称', { exact: true });
    const url = dialog.getByLabel('Base URL', { exact: true });
    const save = dialog.getByRole('button', { name: '保存', exact: true });
    const add = page.getByRole('button', { name: '添加模型源', exact: true });
    const edit = page.getByRole('button', { name: '编辑配置', exact: true });
    const picker = page.getByRole('combobox', { name: '选择模型与模型源', exact: true });
    const switchType = type => dialog.getByText(type, { exact: true }).click();
    assert.equal(await dialog.getByRole('radio', { name: 'OpenAI 官方 API' }).isChecked(), true);
    assert.equal(await url.inputValue(), officialUrl); assert.equal(await url.isEditable(), false);
    assert.equal(await key.getAttribute('type'), 'password');
    await verifyKeyRow();
    assert.match(await dialog.innerText(), /OpenAI API 项目.*计费/);
    await save.click(); assert.equal(await key.evaluate(el => el.validity.valueMissing), true);
    await key.fill('   '); await save.click(); assert.equal(await key.evaluate(el => el.validity.patternMismatch), true);
    assert.equal((await snapshot()).sources.length, 0);
    await key.fill(fakeOfficial);
    await key.press('Shift+Tab');
    assert.ok(await createKey.evaluate(el => el === document.activeElement), 'Create key must be keyboard accessible');
    assert.ok(await createKey.evaluate(el => getComputedStyle(el).outlineStyle !== 'none'));
    await page.keyboard.press('Enter');
    assert.equal((await snapshot()).sources.length, 0);
    assert.deepEqual(await openedUrls(), [keysUrl]);
    assert.equal(await key.inputValue(), fakeOfficial);
    await switchType('自定义兼容源'); assert.equal(await key.inputValue(), '');
    assert.equal(await createKey.count(), 0);
    assert.equal(await url.inputValue(), ''); assert.equal(await url.isEditable(), true);
    await key.fill(fakeProxy); await switchType('OpenAI 官方 API'); assert.equal(await key.inputValue(), '');
    await switchType('本地 Codex CLI');
    assert.equal(await createKey.count(), 0);
    checks.push('Only the official preset opens the fixed API keys URL by keyboard without saving or losing the draft');
    checks.push('Fixed official URL, billing explanation, masked required Key, and both directions of draft switching');
    await switchType('自定义兼容源');
    await name.fill('OpenAI'); await url.fill(proxyUrl); await key.fill(fakeProxy);
    await save.click(); await dialog.waitFor({ state: 'hidden' });
    const proxy = (await snapshot()).sources.find(s => s.name === 'OpenAI');
    assert.ok(proxy?.credentialConfigured); assert.equal(proxy.baseUrl, proxyUrl);
    await edit.click(); assert.equal(await key.inputValue(), ''); assert.equal(await url.isEditable(), true);
    assert.equal(await createKey.count(), 0);
    await url.fill(officialUrl); await save.click(); await dialog.getByRole('alert').waitFor();
    assert.equal((await snapshot()).sources[0].baseUrl, proxyUrl);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await requests(), []);
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await page.locator('.model-catalog').getByText('custom-fixture-model', { exact: true }).waitFor();
    checks.push('A custom proxy named OpenAI remains editable and uses its own credential for discovery');
    await add.click();
    const officialName = await name.inputValue();
    assert.ok(officialName && officialName !== proxy.name);
    assert.equal(await dialog.getByRole('textbox', { name: '模型 1 ID' }).inputValue(), defaultModel);
    await dialog.screenshot({ path: path.join(output, 'add-official.png'), animations: 'disabled', scale: 'css' });
    await key.fill(fakeOfficial); await save.click(); await dialog.waitFor({ state: 'hidden' });
    await page.locator('.source-heading').getByRole('heading', { name: officialName, exact: true }).waitFor();
    const afterSave = await snapshot();
    const official = afterSave.sources.find(s => s.baseUrl === officialUrl);
    assert.ok(official?.credentialConfigured); assert.notEqual(official.id, proxy.id);
    assert.equal(official.models[0].id, defaultModel); assert.equal((await requests()).length, 1);
    for (const value of [fakeOfficial, fakeProxy]) assert.ok(!JSON.stringify(afterSave).includes(value), 'Secret present in public snapshot');
    await add.click();
    assert.notEqual(await name.inputValue(), official.name);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await edit.click(); assert.equal(await key.inputValue(), ''); assert.equal(await url.isEditable(), false);
    assert.equal(await dialog.getByRole('radiogroup').count(), 0);
    await verifyKeyRow();
    await name.fill('Unsaved fixture name');
    await createKey.hover();
    assert.equal(await createKey.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline');
    await createKey.click();
    assert.deepEqual((await snapshot()).sources, afterSave.sources);
    assert.deepEqual(await openedUrls(), [keysUrl, keysUrl]);
    assert.equal(await name.inputValue(), 'Unsaved fixture name');
    assert.equal(await key.inputValue(), '');
    await name.fill(officialName);
    checks.push('Editing an official source opens only the key management page without saving or revealing its credential');
    await save.click(); await dialog.waitFor({state: 'hidden'});
    checks.push('Key-only official save selects the new source, keeps existing proxy, and preserves the hidden credential on edit');
    const modelValue = JSON.stringify([official.id, defaultModel]);
    await selectDropdown(page.getByRole('combobox', { name: '添加对话模型', exact: true }), defaultModel);
    await page.getByRole('button', { name: '移除对话模型 ' + defaultModel, exact: true }).waitFor();
    await selectModel(picker, modelValue);
    await nav.getByRole('button', {name:'Home', exact:true}).click();
    assert.equal(await storedModelValue(picker), modelValue);
    await page.getByRole('textbox', {name:'消息输入', exact:true}).fill('隔离验收测试');
    await page.getByRole('button', {name:'发送消息', exact:true}).click();
    await page.getByText('隔离模拟流式回复', {exact:true}).waitFor();
    const conversation = (await snapshot()).conversations[0];
    await page.waitForFunction(async id => {
      const result = await window.workday.call('conversations.history', { id });
      return result.ok && result.value.some(m => m.role === 'assistant' && m.status === 'complete');
    }, conversation.id);
    const chatRequest = (await requests()).at(-1);
    assert.ok(chatRequest.correctKey && chatRequest.streaming && chatRequest.destination === 'official' && chatRequest.model === defaultModel);
    checks.push('Home sends the first chat with the default selection before any official discovery or probe; SSE reply is committed');
    await nav.getByRole('button', {name:'设置', exact:true}).click();
    await page.locator('.source-select').filter({hasText:officialName}).click();
    await page.getByRole('button', { name: '获取模型', exact: true }).click();
    await page.locator('.model-catalog').getByText('gpt-4.1', {exact:true}).waitFor();
    await page.getByRole('button', {name:'测试连接', exact:true}).click();
    await page.locator('.connection-result').getByText(/连接成功/).waitFor();
    const calls = await requests();
    assert.deepEqual(calls.map(r => [r.destination,r.path,!!r.skillEntry]), [
      ['custom','/v1/models',false], ['official','/v1/responses',true], ['official','/v1/responses',false],
      ['official','/v1/models',false], ['official','/v1/responses',false]
    ]);
    assert.ok(calls.every(r => r.correctKey));
    const connectionTest = calls.at(-1);
    assert.ok(connectionTest.probe && connectionTest.store === false && connectionTest.streaming === false);
    checks.push('Official discovery handles over 100 catalog entries and the connection probe sends only its fixed test message');
    for (const theme of ['blue', 'custom']) {
      await setFixtureTheme(page, theme);
      await nav.getByRole('button', { name: '设置', exact: true }).click();
      if (theme === 'custom') {
        await page.getByRole('tab', { name: '系统', exact: true }).click();
        await page.getByRole('button', { name: '标准', exact: true }).click();
        await page.locator('.appearance-settings[aria-busy="false"]').getByRole('button', { name: '标准', exact: true, pressed: true }).waitFor();
        await page.getByText('更多外观设置', { exact: true }).click();
        for (const [label, value] of Object.entries({ 工作台底色: '#101823', 面板色: '#17202d', 正文色: '#edf2f7', 次级文字色: '#aab9ce', 强调色: '#91baff', 边框色: '#405168', 事项卡片色: '#243349' }))
          await page.getByRole('textbox', { name: label, exact: true }).fill(value);
        await page.getByRole('button', { name: '应用', exact: true }).click();
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.workspace-surface')).backgroundColor === 'rgb(23, 32, 45)');
        await page.getByRole('tab', { name: '模型源', exact: true }).click();
      }
      await mainWindow.evaluate(w => w.setContentSize(660, 620));
      await page.waitForFunction(() => innerWidth === 660);
      await add.click();
      await key.waitFor();
      await verifyKeyRow();
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.screenshot({ path: path.join(output, 'add-official-' + theme + '-660.png'), animations: 'disabled', scale: 'css' });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(await openedUrls(), [keysUrl, keysUrl]);
    checks.push('Create-key action fits the label row in default, narrow blue and dark custom themes');
    outcome = { passed: true, checks, requests: calls, isolatedData: true, externalModelRequests: 0, executable: executable || 'development Electron' };
    console.log(JSON.stringify({ passed: true, checks: checks.length, output }));
  } catch (error) {
    outcome = { passed: false, checks, error: error.message };
    throw error;
  } finally {
    try { if (app) await app.close(); }
    finally {
      mock.server.closeAllConnections();await new Promise(resolve=>mock.server.close(resolve));
      await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(outcome, null, 2));
      await fs.rm(data, { recursive: true, force: true });
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
