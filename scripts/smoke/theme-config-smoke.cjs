const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chooseTheme } = require('../fixtures/appearance-fixture.cjs');
const { stripTypeScriptTypes } = require('node:module');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');

// Compare real renderer output against a baseline of the current theme set, using isolated fixtures.
async function main() {
  const root = path.resolve(__dirname, '../..');
  const mode = process.argv[2] || 'compare';
  assert.ok(['baseline', 'compare'].includes(mode), 'usage: theme-config-smoke.cjs baseline|compare');
  const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'test-results'));
  await fs.mkdir(output, { recursive: true });
  const baselineFile = path.join(output, 'theme-config-baseline-v4.json');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-theme-config-'));
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const snapshots = {}, errors = [];
  let app, page, mainWindow;
  const nav = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const call = async (op, input) => {
    const result = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
  };
  const modes = ['mono', 'dark', 'system'];
  async function settings() {
    await nav('设置').click();
    await page.getByRole('tab', { name: '系统', exact: true }).click();
    await page.locator('.appearance-settings[aria-busy="false"]').waitFor();
  }
  async function resize(width, height) {
    await mainWindow.evaluate((win, size) => win.setSize(...size), [width, height]);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
    await settle();
  }
  async function capture(key, selectors, keepHover = false) {
    if (!keepHover) await page.mouse.move(0, 0);
    await settle();
    snapshots[key] = await page.evaluate(selectors => Object.fromEntries([...Object.entries(selectors).map(([name, selector]) => {
      const el = document.querySelector(selector);
      if (!el) throw Error('Missing baseline element ' + name + ': ' + selector);
      const css = getComputedStyle(el), rect = el.getBoundingClientRect();
      const properties = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'borderColor', 'borderWidth', 'borderRadius', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'boxShadow', 'opacity', 'colorScheme'];
      const style = Object.fromEntries(properties.map(p => [p, css[p]]));
      return [name, { style, geometry: { width: rect.width, height: rect.height, x: rect.x, y: rect.y } }];
    }), ['viewport', { style: {}, geometry: { width: innerWidth, height: innerHeight, x: 0, y: 0 } }]]), selectors);
  }
  const home = {
    root: 'html', canvas: '.app-shell', calendar: '.calendar', title: '.calendar h1', grid: '.month-grid',
    selectedDay: '.day[aria-pressed="true"]', taskCounts: '.day[aria-pressed="true"] .day-tasks',
    panel: '.day-panel', row: '.task-row', taskInput: '.task-title input', checkbox: '.task-row .mantine-Checkbox-input',
    project: '.task-project-picker', edit: '.task-row button[aria-label^="编辑与改期"]', add: '.task-add button',
    composer: '.composer[data-collapsed=true]', textarea: '.composer-input textarea', nav: 'nav button[aria-label="Home"]'
  };
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'),
      args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true, credentials: true });
    page = await getMainFixturePage(app); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
    mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(win => { win.webContents.setBackgroundThrottling(false); win.showInactive(); });
    await nav('Home').waitFor();
    await resize(1500, 800);
    const today = await page.evaluate(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()));
    await call('tasks.save', { title: '主题配置验证待办', notes: '隔离验证备注', date: today, dueDate: today, projectId: null, completed: false });
    await call('tasks.save', { title: '主题配置完成记录', notes: '', date: today, dueDate: null, projectId: null, completed: true });
    const directory = path.join(data, 'theme-project'); await fs.mkdir(directory);
    await call('projects.save', { name: '主题配置验证项目', description: '', directory });
    await page.reload(); await nav('Home').waitFor();
    await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
    // Keep the system snapshot deterministic across desktops.
    await page.emulateMedia({ colorScheme: 'dark' });
    const source = stripTypeScriptTypes(await fs.readFile(path.join(root, 'src/renderer/shared/theme.ts'), 'utf8'));
    const { getTheme, themeVariables } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    for (const theme of modes) {
      await settings();
      await chooseTheme(page, theme);
      const resolved = theme === 'system' ? 'dark' : theme;
      for (const [density, name] of [['standard', '标准'], ['compact', '紧凑']]) {
        const group = page.getByRole('group', { name: '界面密度' });
        await group.getByRole('button', { name, exact: true }).click();
        await group.getByRole('button', { name, exact: true, pressed: true, disabled: false }).waitFor();
        const expected = themeVariables(getTheme(resolved, density));
        const actual = await page.evaluate(names => Object.fromEntries(names.map(key =>
          [key, document.documentElement.style.getPropertyValue(key)])), Object.keys(expected));
        assert.deepEqual(actual, expected, theme + '/' + density + ' applies every configured variable');
        await capture(theme + '/settings-' + density, {
          panel: '.appearance-settings', choice: '.theme-setting button[aria-pressed=true]',
          preview: '.theme-setting button[aria-pressed=true] .theme-preview',
          button: '.density-setting button[aria-pressed=true]', tabs: '.mantine-Tabs-list'
        });
      }
      await nav('Home').click(); await capture(theme + '/home', home);
      await page.locator('.composer textarea').focus();
      await page.locator('.composer-footer .project-picker').waitFor();
      const material = await page.evaluate(() => ({
        shell: getComputedStyle(document.querySelector('.app-shell'), '::before').backdropFilter,
        controls: ['.day-panel', '.task-row', '.task-title input', '.composer-input textarea', '.composer-footer .project-picker .mantine-Select-input'].map(selector => {
          const style = getComputedStyle(document.querySelector(selector));
          return { selector, shadow: style.boxShadow, blur: style.backdropFilter };
        })
      }));
      assert.ok(Number(/blur\(([\d.]+)px\)/.exec(material.shell)?.[1]) > 0, 'Shared window chrome retains frosted material');
      for (const control of material.controls) {
        assert.equal(control.shadow, 'none', `${control.selector}: no glass inset edge`);
        assert.equal(control.blur, 'none', `${control.selector}: no nested glass layer`);
      }
      await nav('Home').hover(); await page.getByRole('tooltip', { name: '首页', exact: true }).waitFor();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="tooltip"]')).opacity === '1');
      await capture(theme + '/tooltip', { tooltip: '[role="tooltip"]' }, true);
      await page.mouse.move(0, 0); await page.getByRole('tooltip').waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '编辑与改期 主题配置验证待办', exact: true }).focus(); await page.keyboard.press('Enter');
      const modal = page.getByRole('dialog', { name: '编辑待办', exact: true }); await modal.waitFor();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1');
      await capture(theme + '/modal', { modal: '[role="dialog"]', title: '.mantine-Modal-title', header: '.modal-header', body: '.modal-body', footer: '.modal-footer', input: '.modal-body input', button: '.modal-footer button[type="submit"]' });
      await page.keyboard.press('Escape'); await modal.waitFor({ state: 'hidden' });
      await nav('项目').click();
      await capture(theme + '/projects', { sidebar: '.project-page', newChat: '.project-new-chat', heading: '.project-sidebar-heading', group: '.project-group-heading', toggle: '.project-toggle', project: '.project-select', action: '.project-more' });
      await page.getByRole('button', { name: '项目操作 主题配置验证项目', exact: true }).click();
      await page.getByRole('menu').waitFor(); await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="menu"]')).opacity === '1');
      await capture(theme + '/menu', { menu: '[role="menu"]', item: '[role="menuitem"]' });
      await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'hidden' });
      await nav('Home').click();
      await resize(660, 720); await page.locator('.week-strip').waitFor();
      await capture(theme + '/narrow', { calendar: '.calendar', grid: '.week-strip', panel: '.day-panel', row: '.task-row', composer: '.composer[data-collapsed=true]' });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await resize(1500, 800);
      console.log(theme + ': captured settings, Home, portal, tooltip, projects/menu and narrow layout');
    }
    assert.deepEqual(errors, []);
    await fs.mkdir(output, { recursive: true });
    if (mode === 'baseline') {
      await fs.writeFile(baselineFile, JSON.stringify({ schemaVersion: 4, themes: modes, date: today, snapshots }, null, 2));
      console.log('Baseline saved: ' + baselineFile);
    } else {
      const baseline = JSON.parse(await fs.readFile(baselineFile, 'utf8'));
      assert.equal(baseline.schemaVersion, 4, 'record a current baseline with: node scripts/smoke/theme-config-smoke.cjs baseline');
      assert.deepEqual(baseline.themes, modes, 'baseline must use the current theme set');
      assert.equal(today, baseline.date, 'run baseline and comparison on the same calendar date');
      const differences = [];
      assert.deepEqual(Object.keys(snapshots), Object.keys(baseline.snapshots), 'baseline must contain every sampled view');
      for (const [key, elements] of Object.entries(baseline.snapshots)) for (const [name, expected] of Object.entries(elements)) {
        const actual = snapshots[key]?.[name];
        if (!actual) { differences.push({ key, name, missing: true }); continue; }
        for (const [property, value] of Object.entries(expected.style)) if (actual.style[property] !== value) differences.push({ key, name, property, expected: value, actual: actual.style[property] });
        for (const [property, value] of Object.entries(expected.geometry)) if (Math.abs(actual.geometry[property] - value) > 1) differences.push({ key, name, property, expected: value, actual: actual.geometry[property] });
      }
      await fs.writeFile(path.join(output, 'theme-config-comparison.json'), JSON.stringify({ passed: !differences.length, differences, snapshots }, null, 2));
      assert.equal(differences.length, 0, `default rendering differs; see theme-config-comparison.json (${JSON.stringify(differences.slice(0, 3))})`);
      console.log('All three appearance modes match the current recorded styles and geometry (1px tolerance).');
    }
  } finally { if (app) await app.close(); await fs.rm(data, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
