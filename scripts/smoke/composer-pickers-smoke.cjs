const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { resolveLiveApp } = require('../release/archive-builds.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

function prepare(root) {
  const guard = globalThis.__pickerGuard = { child: 0, network: 0, model: 0 };
  const deny = kind => () => { guard[kind]++; throw Error('Isolated layout fixture blocked ' + kind); };
  const cp = require('node:child_process');
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[method] = deny('child');
  require('node:module').syncBuiltinESMExports();
  globalThis.fetch = deny('network');
  for (const protocol of ['node:http', 'node:https']) for (const method of ['request', 'get']) require(protocol)[method] = deny('network');
  const Service = require(root + '/dist/main/service.js').AppService, call = Service.prototype.call;
  Service.prototype.call = async function (op, input) {
    if (/^(chat\.(send|retry|continue)|work\.start|sources\.(models|test)|schedules\.run)$/.test(op)) return deny('model')();
    const result = await call.call(this, op, input);
    if (op !== 'state.get') return result;
    const now = new Date().toISOString();
    const projects = ['甲', '用于验证动态宽度的很长项目名称'.repeat(5)].map((name, i) => ({ id: '00000000-0000-4000-8000-00000000000' + (i + 1), name, folder: null, archived: false, version: 1, createdAt: now, updatedAt: now }));
    const harnesses = result.harnesses.map((h, i) => i === 1 ? { ...h, name: '用于验证动态宽度的很长 Harness 名称'.repeat(5) } : h);
    return { ...result, projects, harnesses };
  };
}

(async () => {
  const root = path.resolve(__dirname, '../..'), data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-composer-pickers-'));
  await fs.chmod(data, 0o700);
  const output = path.join(root, 'output/playwright/composer-pickers', process.env.WORKDAY_CHECK_LABEL || 'current');
  await fs.mkdir(output, { recursive: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  for (const key of Object.keys(env)) if (/TOKEN|SECRET|API_KEY|PASSWORD/.test(key) || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
  const stage = process.env.WORKDAY_STAGE_APP || resolveLiveApp(root), fixtureRoot = path.join(stage, 'Contents/Resources/app');
  const executablePath = path.join(stage, 'Contents/MacOS/Electron');
  const result = { passed: false, checks: [], geometry: [] };
  let app, page;
  try {
    app = await launchWithWeatherFixture(_electron, { executablePath, args: [], env, timeout: 30000 }, { mockHolidays: true, credentials: true }, '(' + prepare.toString() + ')(' + JSON.stringify(fixtureRoot) + ')');
    for (let n = 0; n < 100 && !page; n++) {
      for (const candidate of app.windows()) if (await candidate.evaluate(() => !!window.workday && !window.workdayMenubar).catch(() => false)) { page = candidate; break; }
      if (!page) await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(page, 'main renderer window');
    page.setDefaultTimeout(6000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('button', { name: 'Home', exact: true }).waitFor();
    const project = () => page.locator('.composer-project').getByRole('combobox', { name: '所属项目', exact: true });
    const harness = () => page.getByRole('combobox', { name: '选择 Harness', exact: true });
    const state = await page.evaluate(async () => (await window.workday.call('state.get', {})).value);
    const longHarness = state.harnesses[1], version = longHarness.versions[0];
    const longRef = JSON.stringify([longHarness.id, version.version, version.hash]);
    async function geometry() {
      return page.evaluate(() => {
        const p = document.querySelector('.composer-project .project-picker input[role=combobox]'), h = document.querySelector('.composer-harness input[role=combobox]');
        const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, right: r.right, height: r.height }; };
        return { project: rect(p), harness: rect(h), input: rect(document.querySelector('.composer-input')), calendar: document.querySelector('.composer-calendar') ? rect(document.querySelector('.composer-calendar')) : null, sharedContentWidth: p.closest('.dropdown').classList.contains('dropdown-content') && h.closest('.dropdown').classList.contains('dropdown-content'), inputStyles: [p, h].map(el => { const s = getComputedStyle(el); return [s.height, s.padding, s.fontSize, s.borderWidth, s.backgroundColor]; }), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
      });
    }
    for (const theme of ['blue', 'mono']) {
      await setFixtureTheme(page, theme);
      for (const width of [1500, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => { for (const w of BrowserWindow.getAllWindows()) if (w.getSize()[0] > 400) w.setSize(width, 980); }, width);
        for (const surface of ['Home', '项目']) {
          await page.getByRole('button', { name: surface, exact: true }).click();
          await project().scrollIntoViewIfNeeded();
          await selectDropdown(project(), state.projects[0].id);
          await selectDropdown(harness(), '');
          const short = await geometry();
          assert.ok(Math.abs(short.project.y - short.harness.y) < 1, 'Project and Harness share one row: ' + JSON.stringify(short));
          assert.equal(short.sharedContentWidth, true); assert.deepEqual(short.inputStyles[0], short.inputStyles[1]);
          await selectDropdown(project(), state.projects[1].id); await selectDropdown(harness(), longRef);
          const long = await geometry();
          assert.ok(Math.abs(long.project.y - long.harness.y) < 1); assert.ok(long.project.right <= long.harness.x); assert.ok(long.harness.right <= long.input.right + 1);
          assert.equal(long.overflow, false); if (long.calendar) assert.ok(long.harness.right <= long.calendar.x && long.calendar.right <= long.input.right + 1);
          assert.ok(long.harness.width > short.harness.width, 'Harness expands with its label');
          await harness().click(); const menu = page.locator('.dropdown-menu:visible');
          const box = await menu.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
          await page.keyboard.press('Escape');
          await selectDropdown(project(), state.projects[0].id); await selectDropdown(harness(), '');
          assert.ok(Math.abs((await geometry()).harness.width - short.harness.width) < 1, 'Harness shrinks back');
          result.geometry.push({ theme, width, surface, short, long });
          await page.screenshot({ path: path.join(output, theme + '-' + width + '-' + (surface === 'Home' ? 'home' : 'chat') + '.png') });
        }
      }
    }
    await harness().focus(); await page.keyboard.press('ArrowDown'); await page.getByRole('listbox').waitFor(); await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('listbox').count(), 0); assert.deepEqual(errors, []);
    result.guard = await app.evaluate(() => ({ ...globalThis.__pickerGuard, credential: globalThis.__credentialFixture.credentialCalls }));
    assert.deepEqual(result.guard, { child: 0, network: 0, model: 0, credential: 0 });
    result.checks.push('Home and chat: single row, shared sizing/styles, expands and shrinks, long labels truncate, calendar preserved, menu bounded at 1500/660px in blue/mono', 'keyboard dropdown opens and closes');
    result.passed = true;
  } catch (error) {
    result.error = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify({ passed: result.passed, output, checks: result.checks }));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
