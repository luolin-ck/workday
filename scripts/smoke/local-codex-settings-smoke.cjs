const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { selectModel } = require('../fixtures/model-picker-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/local-codex-settings', executable ? 'stage' : 'source');
  await fs.mkdir(output, { recursive: true });
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-local-codex-')));
  const env = { ...process.env, WORKDAY_DATA_DIR: data, CODEX_HOME: path.join(data, 'codex-home'),
    WORKDAY_CODEX_CLI: path.join(data, 'missing-codex') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'),
    args: executable ? [] : [root], env, timeout: 30000 }, { credentials: true, mockHolidays: true });
  try {
    const page = await getMainFixturePage(app);
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const window = await app.browserWindow(page);
    const resize = async (width, height) => {
      await window.evaluate((win, size) => win.setSize(...size), [width, height]);
      await page.waitForFunction(width => innerWidth === width, width);
    };
    const capture = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    const state = () => page.evaluate(async () => {
      const result = await window.workday.call('state.get', {});
      if (!result.ok) throw Error(result.error.message);
      return result.value;
    });
    const nav = page.getByRole('navigation', { name: '全局导航' });
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    const picker = page.getByRole('combobox', { name: '选择模型与模型源', exact: true });
    await resize(1100, 820);
    await button(nav, '设置').click();
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    await button(page, '添加模型源').click();
    await dialog.getByLabel('API Key', { exact: true }).fill('discarded-synthetic-key');
    const switchTo = name => dialog.getByText(name, { exact: true }).click();
    await switchTo('本地 Codex CLI');
    const nameField = dialog.getByLabel('源名称', { exact: true });
    assert.equal(await nameField.inputValue(), '本地 Codex CLI');
    assert.match(await dialog.innerText(), /全局 AGENTS\.md/);
    assert.doesNotMatch(await dialog.innerText(), /Base URL|API Key|Chat Completions|手动添加/);
    await switchTo('自定义兼容源');
    assert.equal(await dialog.getByLabel('API Key', { exact: true }).inputValue(), '');
    await switchTo('本地 Codex CLI');
    await resize(660, 620);
    await dialog.getByRole('radio', { name: '本地 Codex CLI' }).focus();
    await nameField.fill('本机对话');
    await capture('add-compact-660');
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button(dialog, '保存').click();
    await dialog.waitFor({ state: 'hidden' });
    const source = (await state()).sources.find(row => row.name === '本机对话');
    assert.equal(source?.protocol, 'codex-cli');
    assert.equal(source.credentialConfigured, false);
    assert.deepEqual(source.chatModelIds, ['codex-default']);
    const detail = page.locator('.source-detail');
    assert.deepEqual(await detail.locator('.source-selected-models').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))), ['对话模型']);
    assert.doesNotMatch(await detail.innerText(), /Base URL|API Key/);
    await button(detail, '编辑配置').click();
    assert.equal(await nameField.inputValue(), source.name);
    assert.doesNotMatch(await dialog.innerText(), /Base URL|API Key|手动添加/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button(detail, '测试连接').click();
    await detail.locator('.connection-result[role="alert"]').filter({ hasText: /Codex|CLI/i }).waitFor();
    await button(detail, '获取模型').click();
    await detail.locator('p.error[role="alert"]').filter({ hasText: /Codex|CLI/i }).waitFor();
    await button(detail, '停用').click();
    await button(detail, '启用').waitFor();
    assert.ok(await button(detail, '测试连接').isDisabled());
    await button(detail, '启用').click();
    await button(detail, '停用').waitFor();
    await page.getByRole('tab', { name: '系统', exact: true }).click();
    await selectModel(picker, JSON.stringify([source.id, 'codex-default']));
    await button(page, '标准').click();
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    await resize(1100, 820);
    await capture('settings-standard-1100');
    await button(nav, 'Home').click();
    await page.locator('.new-chat textarea').focus();
    assert.equal(await picker.inputValue(), 'CLI 默认模型');
    assert.deepEqual((await state()).defaultModel, { sourceId: source.id, modelId: 'codex-default' });
    assert.deepEqual(errors, []);
    console.log('Passed isolated add/edit, credential reset, missing CLI feedback, enablement, chat selection and responsive settings.');
  } finally { await app.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
