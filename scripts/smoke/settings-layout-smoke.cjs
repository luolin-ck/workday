const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown, selectModel, storedModelValue } = require('../fixtures/model-picker-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-settings-layout-'));
  const output = path.join(root, 'output/playwright', process.env.WORKDAY_ELECTRON_EXECUTABLE ? 'settings-layout-stage' : 'settings-layout-source');
  await fs.mkdir(output, { recursive: true });
  await fs.rm(path.join(output, 'result.json'), { force: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const checks = [], layouts = [], errors = [];
  let app, page;
  const record = message => { checks.push(message); console.log(JSON.stringify({ check: checks.length, message })); };
  async function until(check, label) {
    for (let i = 0; i < 160; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error('Timed out: ' + label);
  }
  async function call(operation, input) {
    const result = await page.evaluate(({ operation, input }) => window.workday.call(operation, input), { operation, input });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
  }
  const sourceById = async id => (await call('state.get', {})).sources.find(source => source.id === id);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const defaultsButton = () => page.getByRole('button', { name: '默认模型', exact: true });
  const checkDefaults = async () => {
    assert.equal(await defaultsButton().getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.source-select[aria-pressed=true],.source-detail .model-catalog').count(), 0);
    await page.locator('.source-detail .default-models').waitFor();
  };
  const openSettings = async () => {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    assert.equal(await tab('通用').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.default-models,.system-computer-use,.system-meeting-pack').count(), 0);
  };
  const computerUse = () => page.getByRole('switch', { name: '允许 AI 操作应用', exact: true });
  const checkComputerUse = async () => {
    await tab('功能与权限').click();
    await page.locator('.feature-settings .system-meeting-pack').getByText('会议转写', { exact: true }).waitFor();
    const measured = await page.locator('.feature-settings .system-computer-use').evaluate(section => {
      const rect = section.getBoundingClientRect();
      const label = section.querySelector('label').getBoundingClientRect();
      const description = section.querySelector('p').getBoundingClientRect();
      const track = section.querySelector('.mantine-Switch-track').getBoundingClientRect();
      const pack = section.parentElement.querySelector('.system-meeting-pack h2').getBoundingClientRect();
      return {
        aligned: Math.abs(label.left - pack.left) <= 1 && Math.abs(description.left - label.left) <= 1 &&
          Math.abs(track.right - rect.right) <= 1,
        fits: section.scrollWidth <= section.clientWidth + 1 && description.right < track.left &&
          label.bottom <= description.top && rect.bottom < pack.top,
      };
    });
    assert.ok(measured.aligned && measured.fits, JSON.stringify(measured));
  };
  const resetScroll = async () => page.evaluate(() => {
    for (const element of document.querySelectorAll('*')) {
      if (element.scrollTop) element.scrollTop = 0;
      if (element.scrollLeft) element.scrollLeft = 0;
    }
    window.scrollTo(0, 0);
  });
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'),
      args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true });
    await app.firstWindow();
    await until(async () => { for (const candidate of app.windows()) { if (await candidate.evaluate(() => !!window.workday?.call).catch(() => false)) { page = candidate; return true; } } return false; }, 'main WorkDay window');
    page.setDefaultTimeout(10000);
    await page.addLocatorHandler(page.locator('dialog.holiday-greeting[open]'),
      dialog => dialog.evaluate(el => el.close()));
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(async ({ BrowserWindow, ipcMain }) => {
      let window;
      for (const candidate of BrowserWindow.getAllWindows()) if (await candidate.webContents.executeJavaScript('!!window.workday?.call')) window = candidate;
      if (!window) throw new Error('Main WorkDay bridge unavailable');
      globalThis.__settingsMainWindowId = window.id;
      window.webContents.setBackgroundThrottling(false); window.setSize(1440, 980); window.showInactive();
      const original = ipcMain._invokeHandlers.get('workday:call');
      globalThis.__settingsExternalOperations = [];
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, operation, input) => {
        if (['chat.send', 'chat.retry', 'sources.models', 'sources.test', 'mcp.call', 'schedules.run'].includes(operation)) {
          globalThis.__settingsExternalOperations.push(operation);
          throw new Error('External operations disabled in settings layout fixture');
        }
        if (operation === 'sources.usage' && globalThis.__settingsUsageSourceId) {
          return {ok:true,value:[{sourceId:globalThis.__settingsUsageSourceId, days:[
            {date:new Intl.DateTimeFormat('sv-SE').format(new Date()), input:1, output:2, total:3}
          ]}]};
        }
        return original(event, operation, input);
      });
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await page.getByRole('textbox', { name: '消息输入', exact: true }).click();
    await page.getByRole('button', {name: '配置模型源', exact: true}).click();
    assert.equal(await tab('模型').getAttribute('aria-selected'), 'true');
    assert.equal(await defaultsButton().getAttribute('aria-pressed'), 'false');
    await page.locator('.source-detail').getByText('还没有模型源', { exact: true }).waitFor();
    await page.getByRole('navigation', {name:'全局导航'}).getByRole('button', {name:'Home',exact:true}).click();
    record('The model setup action still opens the model sources directly');
    const longName = '合成模型源 · 用于检查很长名称在窄窗口中的整齐排版与省略显示';
    const sourceButton = page.locator('.source-select').filter({ hasText: longName });
    const alias = '自定义显示名称用于验证长模型别名和模型标识均完整保留'.repeat(2);
    const models = Array.from({ length: 13 }, (_, index) => {
      const id = `fixture-model-${String(index + 1).padStart(2, '0')}`;
      return { id, name: index === 0 ? alias : id, supportsTools: false, ...(index === 1 ? {supportsChat:false} : {}) };
    });
    const baseUrl = 'https://fixture.invalid/' + 'a-very-long-endpoint-segment/'.repeat(6) + 'v1';
    const sourceA = await call('sources.save', { name: longName, baseUrl, models });
    await call('sources.chatModels', { id: sourceA.id, expectedVersion: sourceA.version, chatModelIds: [models[12].id] });
    const sourceB = await call('sources.save', { name: 'Source B', baseUrl: 'https://fixture.invalid/v1', models: [{ id: 'source-b-model', name: 'source-b-model', supportsTools: false }] });
    await openSettings();
    assert.equal(await page.locator('.settings-page').count(), 1, 'Settings should retain its page layout');
    await tab('模型').click();
    await checkDefaults();
    await sourceButton.click();
    await tab('通用').click();
    await tab('模型').click();
    assert.equal(await defaultsButton().getAttribute('aria-pressed'), 'false');
    assert.equal(await sourceButton.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.default-models').count(), 0);
    const catalog = page.getByRole('list', { name: '可选模型列表', exact: true });
    await catalog.waitFor();
    const cards = catalog.locator('.model-card');
    assert.equal(await catalog.getByRole('table').count(), 0, 'Models should use simple cards instead of a table');
    assert.equal(await page.getByRole('list', { name: '可选模型列表', exact: true }).count(), 1, 'The model catalog should expose list semantics');
    assert.equal(await catalog.getByRole('listitem').count(), 13);
    assert.equal(await cards.count(), 13);
    const firstText = await cards.first().innerText();
    assert.ok(firstText.includes(alias) && firstText.includes(models[0].id), 'Alias and underlying model ID must both remain available');
    for (let index = 1; index < models.length; index++) {
      assert.equal((await cards.nth(index).innerText()).trim(), models[index].id, 'Identical name/ID should be shown once');
    }
    record('Thirteen accessible model cards remove duplicate names while preserving a custom alias and its actual model ID');

    const groups = page.locator('.source-selected-models');
    assert.deepEqual(await groups.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))),
      ['对话模型','生图模型'], 'Only chat and image models are configured in source details');
    const add = label => page.getByRole('combobox', {name:'添加' + label + '模型', exact:true});
    const optionsFor = async label => page.locator('[id=' + JSON.stringify(await add(label).getAttribute('aria-controls')) + ']');
    const remove = (label, model) => page.getByRole('button', {name:'移除' + label + '模型 ' + model.name, exact:true});
    await selectDropdown(add('生图'), models[1].id);
    await remove('生图', models[1]).waitFor();
    await add('生图').click();
    assert.equal(await (await optionsFor('生图')).getByRole('option',{name:models[1].name,exact:true}).count(),0);
    await page.keyboard.press('Escape');
    const persisted = await sourceById(sourceA.id);
    assert.deepEqual(persisted.chatModelIds,[models[12].id]);
    assert.deepEqual(persisted.imageModelIds,[models[1].id]);
    await page.locator('.source-select').filter({hasText:'Source B'}).click();
    assert.equal(await remove('生图', models[1]).count(),0);
    await page.locator('.source-select').filter({hasText:longName}).click();
    await remove('生图', models[1]).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'selected-models.png'),animations:'disabled'});
    record('Chat and image selections remain independent, deduplicated and scoped to each source');

    const activity = page.getByRole('region', { name: 'Token 活动' });
    const checkActivityDivider = async () => {
      const aligned = await activity.evaluate(section => {
        const test = section.parentElement.querySelector('.source-test').getBoundingClientRect();
        const rect = section.getBoundingClientRect();
        return getComputedStyle(section).borderTopWidth === '1px' &&
          Math.abs(test.left - rect.left) <= 1 && Math.abs(test.right - rect.right) <= 1;
      });
      assert.ok(aligned, 'Token activity divider should match the connection test row');
    };
    await activity.getByText('近 53 周暂无用量记录').waitFor();
    await checkActivityDivider();
    const slider = activity.getByRole('slider');
    assert.equal(await slider.count(), 0);
    assert.equal(await activity.getByRole('group').count(), 0);
    await app.evaluate((_, id) => { globalThis.__settingsUsageSourceId = id; }, sourceA.id);
    await page.reload();
    await openSettings();
    await tab('模型').click();
    await sourceButton.click();
    await remove('生图', models[1]).waitFor();
    await slider.waitFor();
    const dayCount = await slider.locator('.activity-cell').count();
    assert.ok(dayCount >= 365 && dayCount <= 371);
    await slider.press('Home');
    assert.equal(await slider.getAttribute('aria-valuenow'), '0');
    await slider.press('ArrowRight');
    assert.equal(await slider.getAttribute('aria-valuenow'), '7');
    assert.match(await slider.getAttribute('aria-valuetext'), /输入 0 · 输出 0/);
    for (const name of ['每周', '累计总量', '每天']) {
      await activity.getByRole('button', { name, exact: true }).click();
      assert.equal(await slider.locator('.activity-cell').count(), name === '每天' ? dayCount : 53);
    }
    record('Token activity supports calendar navigation, empty history and both weekly views');

    for (const theme of ['mono', 'system', 'dark']) {
      await setFixtureTheme(page, theme); await page.getByRole('navigation', { name: '全局导航' }).waitFor(); await openSettings();
      for (const width of [1440, 1000, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).setSize(width, 980), width);
        await page.waitForFunction(width => innerWidth === width, width);
        // Compare actual rendered geometry with the existing standalone pages so
        // a smaller settings-only cap cannot reintroduce large outer gutters.
        const references = [];
        for (const name of ['知识库', '定时任务']) {
          await page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true }).click();
          await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
          references.push(await page.locator('.page').evaluate(element => {
            const rect = element.getBoundingClientRect(), heading = element.querySelector('h1');
            const style = getComputedStyle(element), headingStyle = getComputedStyle(heading);
            return { name: heading.textContent.trim(), width: rect.width, left: rect.left,
              maxWidth: style.maxWidth, paddingLeft: style.paddingLeft, paddingRight: style.paddingRight,
              titleSize: headingStyle.fontSize,
              titleWeight: headingStyle.fontWeight, titleLineHeight: headingStyle.lineHeight };
          }));
        }
        await openSettings();
        const general = await page.locator('.system-settings').evaluate(section => {
          const appearance = section.querySelector('.appearance-settings').getBoundingClientRect();
          const shortcuts = section.querySelector('.shortcut-settings').getBoundingClientRect();
          const weather = section.querySelector('.system-weather').getBoundingClientRect();
          return { width: section.getBoundingClientRect().width, ordered: appearance.bottom < shortcuts.top && shortcuts.bottom < weather.top,
            fits: section.scrollWidth <= section.clientWidth + 1 && Math.abs(shortcuts.left - appearance.left) <= 1 &&
              Math.abs(weather.left - shortcuts.left) <= 1 };
        });
        assert.ok(general.ordered && general.fits && general.width <= 760, JSON.stringify(general));
        await tab('模型').click();
        await checkDefaults();
        const defaults = await page.locator('.source-detail .default-models').evaluate(section => {
          const detail = section.parentElement.getBoundingClientRect();
          const list = section.closest('.settings-layout').querySelector('.source-list');
          const button = list.querySelector('.model-defaults-select').getBoundingClientRect();
          const heading = list.querySelector('.section-heading').getBoundingClientRect();
          const card = list.querySelector('.source-card').getBoundingClientRect();
          const rect = section.getBoundingClientRect();
          const chat = section.querySelector('.default-model').getBoundingClientRect();
          const image = section.querySelector('.image-settings').getBoundingClientRect();
          return { width: detail.width, ordered: button.bottom <= heading.top && heading.bottom <= card.top,
            fits: section.scrollWidth <= section.clientWidth + 1 && Math.abs(rect.right - detail.right) <= 1 &&
              Math.abs(button.left - card.left) <= 1 && Math.abs(button.right - card.right) <= 1 && rect.right <= innerWidth,
            columns: image.left > chat.left ? 2 : 1 };
        });
        assert.ok(defaults.ordered && defaults.fits && defaults.width <= 760, JSON.stringify(defaults));
        assert.equal(defaults.columns, width <= 740 ? 1 : 2);
        if (theme === 'mono') await page.screenshot({ path: path.join(output, `defaults-${width}.png`), animations: 'disabled' });
        await checkComputerUse();
        assert.equal(await computerUse().isChecked(), true);
        await tab('模型').click(); await sourceButton.click(); await catalog.waitFor(); await slider.waitFor(); await resetScroll();
        await checkActivityDivider();
        for (const label of ['对话','生图']) {
          assert.ok(await add(label).evaluate(el=>{
            const group=el.closest('.source-selected-models');
            return group.scrollWidth<=group.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth;
          }), label+'模型选择应适应窗口宽度');
        }
        const bounds = await page.locator('.settings-page').evaluate(element => {
          const catalog = element.querySelector('.model-catalog'), list = element.querySelector('.source-list'), detail = element.querySelector('.source-detail');
          const rect = element.getBoundingClientRect(), listRect = list.getBoundingClientRect(), detailRect = detail.getBoundingClientRect();
          const catalogRect = catalog.getBoundingClientRect(), cardRects = [...catalog.querySelectorAll('.model-card')].map(card => card.getBoundingClientRect());
          const activity = detail.querySelector('.source-activity').getBoundingClientRect();
          const chart = detail.querySelector('.activity-grid').getBoundingClientRect();
          const input = element.querySelector('.test-connection select').getBoundingClientRect();
          const button = element.querySelector('.test-connection button').getBoundingClientRect();
          const headingElement = element.querySelector('h1'), heading = headingElement.getBoundingClientRect(), tabs = element.querySelector('.tabs').getBoundingClientRect();
          const workspace = element.closest('.workspace'), workspaceRect = workspace.getBoundingClientRect();
          const style = getComputedStyle(element), headingStyle = getComputedStyle(headingElement), catalogStyle = getComputedStyle(catalog);
          return {
            controlHeightDelta: Math.abs(input.height - button.height), controlTopDelta: Math.abs(input.top - button.top),
            headingGap: tabs.top - heading.bottom, headingLeftDelta: Math.abs(tabs.left - heading.left),
            titleSize: headingStyle.fontSize, titleWeight: headingStyle.fontWeight, titleLineHeight: headingStyle.lineHeight,
            viewportWidth: innerWidth, pageWidth: rect.width, pageLeft: rect.left, pageMaxWidth: style.maxWidth,
            pagePaddingLeft: style.paddingLeft, pagePaddingRight: style.paddingRight,
            workspaceWidth: workspaceRect.width, pageToWorkspaceRatio: rect.width / workspaceRect.width,
            sidebarWidth: listRect.width, catalogTop: catalogRect.top,
            detailWidth: detailRect.width, activityHeight: activity.height,
            activityAfterSettings: activity.top >= detail.querySelector('.source-test').getBoundingClientRect().bottom && activity.bottom <= detailRect.bottom + 1,
            chartWidth: chart.width, activityWidth: activity.width,
            catalogColumns: cardRects.filter(card => Math.abs(card.top - cardRects[0].top) <= 1).length,
            catalogRowGap: catalogStyle.rowGap, catalogColumnGap: catalogStyle.columnGap,
            documentOverflow: document.documentElement.scrollWidth > innerWidth + 1,
            workspaceOverflow: workspace.scrollWidth > workspace.clientWidth + 1,
            pageOverflow: element.scrollWidth > element.clientWidth + 1,
            catalogOverflowX: catalog.scrollWidth > catalog.clientWidth + 1,
            catalogHeight: catalog.clientHeight, catalogScrollHeight: catalog.scrollHeight,
            cardsContained: cardRects.every(card => card.left >= catalogRect.left - 1 && card.right <= catalogRect.right + 1),
            childrenContained: [listRect, detailRect].every(child => child.left >= rect.left - 1 && child.right <= rect.right + 1)
          };
        });
        assert.ok(!bounds.documentOverflow && !bounds.workspaceOverflow && !bounds.pageOverflow && !bounds.catalogOverflowX && bounds.childrenContained && bounds.cardsContained, JSON.stringify(bounds));
        assert.ok(bounds.detailWidth <= 760);
        assert.equal(await page.locator('.default-models').count(), 0);
        assert.ok(Math.abs(bounds.chartWidth - Math.min(bounds.activityWidth, 635)) <= 1, 'Compact activity chart should use up to 635px');
        assert.ok(bounds.activityAfterSettings && bounds.activityHeight > 0 && bounds.activityHeight < 260, 'Token activity should follow the model controls');
        assert.ok(bounds.controlHeightDelta <= 1 && bounds.controlTopDelta <= 1, 'Test input and button should align: ' + JSON.stringify(bounds));
        assert.ok(bounds.headingGap >= 8 && bounds.headingLeftDelta <= 1, 'Settings title should occupy its own row above the category tabs: ' + JSON.stringify(bounds));
        for (const reference of references) {
          assert.ok(Math.abs(bounds.pageWidth - reference.width) <= 2 && Math.abs(bounds.pageLeft - reference.left) <= 2,
            'Settings should use the same available page width as ' + reference.name + ': ' + JSON.stringify({ bounds, reference }));
          assert.deepEqual([bounds.pageMaxWidth, bounds.pagePaddingLeft, bounds.pagePaddingRight], [reference.maxWidth, reference.paddingLeft, reference.paddingRight],
            'Settings should share the page width constraint and horizontal padding of ' + reference.name);
          assert.deepEqual([bounds.titleSize, bounds.titleWeight, bounds.titleLineHeight], [reference.titleSize, reference.titleWeight, reference.titleLineHeight],
            'Settings title should match ' + reference.name);
        }
        if (width >= 1000) {
          assert.ok(bounds.catalogColumns >= 2, 'Wide windows should lay models out in at least two card columns: ' + JSON.stringify(bounds));
          assert.ok(bounds.sidebarWidth <= 220, 'The model-source rail should not consume a third of the page: ' + JSON.stringify(bounds));
          assert.ok(bounds.catalogTop < 400, 'Source metadata should stay compact: ' + JSON.stringify(bounds));
        }
        for (let index = 0; index < models.length; index++) {
          const card = cards.nth(index);
          await card.scrollIntoViewIfNeeded();
          const visible = await card.evaluate(element => {
            const card = element.getBoundingClientRect(), catalog = element.closest('.model-catalog').getBoundingClientRect();
            const workspace = element.closest('.workspace').getBoundingClientRect();
            return card.top >= Math.max(catalog.top, workspace.top, 0) - 1 &&
              card.bottom <= Math.min(catalog.bottom, workspace.bottom, innerHeight) + 1;
          });
          assert.ok(visible, `Model ${index + 1} should remain reachable at ${theme}/${width}`);
        }
        layouts.push({ theme, width, ...bounds, defaults, references });
        await resetScroll(); await page.mouse.move(0, 0);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).showInactive());
        await page.screenshot({ path: path.join(output, `${theme}-${width}.png`), animations: 'disabled' });
      }
    }
    record('Three appearance modes at 1440, 1000 and 660 pixels match standard page width and titles; responsive cards contain long names and all 13 models remain reachable');

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).setSize(660, 620));
    await page.waitForFunction(() => innerWidth === 660 && innerHeight <= 620);
    for (const label of ['对话','生图']) {
      await add(label).click();
      const list = await optionsFor(label);
      await list.getByRole('option',{name:models[3].name,exact:true}).waitFor();
      await page.keyboard.press('Escape');
    }
    await remove('生图',models[1]).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'models-narrow.png'),animations:'disabled'});
    record('Chat and image pickers open in the minimum window');

    await tab('通用').click();
    const chooseDensity = async name => {
      const group = page.getByRole('group', { name: '界面密度', exact: true });
      await group.getByRole('button', { name, exact: true }).click();
      await group.getByRole('button', { name, exact: true, pressed: true, disabled: false }).waitFor();
    };
    await chooseDensity('标准');
    await checkComputerUse();
    await computerUse().press('Space');
    await until(async () => !(await computerUse().isChecked()) && (await call('state.get', {})).computerUseEnabled === false,
      'computer use disabled');
    await page.reload();
    await openSettings();
    await checkComputerUse();
    assert.equal(await computerUse().isChecked(), false);
    await page.locator('.system-computer-use').evaluate(section=>section.scrollIntoView({block:'center',behavior:'instant'}));
    await page.screenshot({path:path.join(output,'computer-use-narrow.png'),animations:'disabled',scale:'css'});
    await page.getByText('允许 AI 操作应用', { exact: true }).click();
    await until(async () => (await computerUse().isChecked()) && (await call('state.get', {})).computerUseEnabled === true,
      'computer use enabled');
    await tab('通用').click();
    await chooseDensity('紧凑');
    await tab('模型').click();
    await sourceButton.click();
    record('Computer Use is on by default, survives reload while off, and aligns in both densities');

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).setSize(1440, 980));
    await page.waitForFunction(() => innerWidth === 1440); await resetScroll();
    await page.locator('.source-detail').getByRole('button', { name: /编辑/ }).click();
    let dialog = page.getByRole('dialog', { name: '编辑模型源', exact: true }); await dialog.waitFor();
    assert.equal(await dialog.getByLabel('源名称', { exact: true }).inputValue(), longName);
    assert.equal(await dialog.getByLabel('Base URL', { exact: true }).inputValue(), baseUrl);
    assert.equal(await dialog.getByLabel('协议', { exact: true }).inputValue(), 'Responses');
    assert.equal(await dialog.getByRole('textbox', { name: '模型 1 名称', exact: true }).inputValue(), alias);
    assert.equal(await dialog.getByRole('textbox', { name: '模型 1 ID', exact: true }).inputValue(), models[0].id);
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await page.locator('.source-list').getByRole('button', { name: /添加/ }).click();
    dialog = page.getByRole('dialog', { name: '添加模型源', exact: true }); await dialog.waitFor();
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.equal((await call('state.get', {})).sources.length, 2);
    record('Compact edit and add controls still open and dismiss the existing editor without losing source fields or creating data');

    await page.locator('.source-card').filter({ hasText: 'Source B' }).click();
    assert.equal(await cards.count(), 1);
    await page.locator('.source-detail').getByRole('button', { name: '停用', exact: true }).click();
    await until(async () => !(await sourceById(sourceB.id)).enabled, 'source disabled');
    assert.equal(await page.locator('.test-connection').getByRole('button', { name: '测试连接', exact: true }).isDisabled(), true);
    await page.locator('.source-detail').getByRole('button', { name: '启用', exact: true }).click();
    await until(async () => (await sourceById(sourceB.id)).enabled, 'source enabled');
    await page.locator('.source-card').filter({ hasText: longName }).click();
    assert.equal(await cards.count(), 13);
    const model = { sourceId: sourceA.id, modelId: models[12].id };
    await selectDropdown(add('生图'), models[2].id);
    await remove('生图', models[2]).waitFor();
    await defaultsButton().click();
    await checkDefaults();
    await selectModel(page.locator('.default-model').getByRole('combobox'), JSON.stringify([model.sourceId, model.modelId]));
    await until(async () => JSON.stringify((await call('state.get', {})).defaultModel) === JSON.stringify(model), 'default model saved');
    const imagePicker = name => page.getByRole('combobox', {name, exact:true});
    const primary = JSON.stringify([sourceA.id, models[1].id]), fallback = JSON.stringify([sourceA.id, models[2].id]);
    await selectDropdown(imagePicker('默认生图模型'), primary);
    await page.getByRole('button', {name:'添加备选模型'}).click();
    await selectDropdown(imagePicker('备选生图模型'), fallback);
    await until(async () => (await call('state.get', {})).imageGeneration.fallback?.modelId === models[2].id, 'fallback model saved');
    await page.reload(); await page.getByRole('navigation', { name: '全局导航' }).waitFor(); await openSettings();
    await tab('模型').click();
    await checkDefaults();
    assert.equal(await storedModelValue(page.locator('.default-model').getByRole('combobox')), JSON.stringify([model.sourceId, model.modelId]));
    assert.equal(await storedModelValue(imagePicker('默认生图模型')), primary);
    assert.equal(await storedModelValue(imagePicker('备选生图模型')), fallback);
    await page.screenshot({path:path.join(output,'model-defaults.png'),animations:'disabled',scale:'css'});
    record('Source switching and all three model defaults persist across reload');

    assert.deepEqual(await page.getByRole('tab').allTextContents(), ['通用', '模型', '功能与权限', '数据与连接']);
    for (const name of ['通用', '功能与权限', '数据与连接', '模型']) {
      const tab = page.getByRole('tab', { name, exact: true }); await tab.click();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      assert.equal(await page.getByRole('tabpanel').count(), 1);
      if (name !== '模型') assert.ok(await page.locator('.system-settings,.feature-settings,.data-settings').evaluate(el => el.getBoundingClientRect().width <= 760));
    }
    await checkDefaults();
    await sourceButton.click();
    assert.equal(await page.getByRole('list', { name: '可选模型列表', exact: true }).locator('.model-card').count(), 13);
    record('All settings categories switch without losing the selected source or defaults');

    for (let i = 1; i <= 6; i++) {
      await call('sources.save', { name: '测试源 ' + i, baseUrl: 'https://fixture.invalid/v1', models: [] });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).setSize(660, 620));
    await page.waitForFunction(() => innerWidth === 660 && document.querySelectorAll('.source-select').length === 8);
    await defaultsButton().click();
    await resetScroll();
    const picker = page.locator('.default-model').getByRole('combobox');
    assert.ok(await picker.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'Many model sources should leave the first default picker in view');
    const lastSource = page.locator('.source-select').last();
    await lastSource.click();
    assert.equal(await lastSource.getAttribute('aria-pressed'), 'true');
    assert.ok(await defaultsButton().evaluate(el => el.getBoundingClientRect().top >= 0), 'Scrolling the sources should keep defaults reachable');
    assert.deepEqual(await app.evaluate(() => globalThis.__settingsExternalOperations), []);
    assert.deepEqual(errors, []);
    record('The default picker and last of eight sources remain reachable in a narrow window without model requests');
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, layouts, personalData: false, modelRequests: 0, dataDirectory: data, executable: await app.evaluate(() => process.execPath) }, null, 2));
    console.log(JSON.stringify({ passed: true, checks: checks.length, output }, null, 2));
  } catch (error) {
    if (page && !page.isClosed()) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__settingsMainWindowId).showInactive()).catch(() => {});
      await page.screenshot({ path: path.join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
    }
    throw error;
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
