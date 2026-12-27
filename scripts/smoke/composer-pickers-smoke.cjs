const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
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
  function catalog(items) {
    const standard = items.find(h => h.builtin && h.name === '标准执行');
    const variants = Array.from({length: 16}, (_, i) => ({
      ...standard, id: 'c5cbc39b-4d7e-4f0b-9aab-' + String(i).padStart(12,'0'),
      version: 1, versions: [standard.versions[0]], source: 'user', builtin: false,
      name: i === 15 ? '用于验证动态宽度的很长工作流名称'.repeat(5) : '对话流程 ' + (i+1)
    }));
    return [...items, ...variants];
  }
  Service.prototype.call = async function (op, input) {
    if (/^(chat\.(send|retry|continue)|work\.start|sources\.(models|test)|schedules\.run)$/.test(op)) return deny('model')();
    const result = await call.call(this, op, input);
    if (op === 'harness.list') return catalog(result);
    if (op !== 'state.get') return result;
    const projects = result.projects.slice().sort((a,b)=>a.name.length-b.name.length);
    return { ...result, projects, harnesses:catalog(result.harnesses) };
  };
}

(async () => {
  const root = path.resolve(__dirname, '../..'), data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-composer-pickers-'));
  await fs.chmod(data, 0o700);
  const output = path.join(root, 'output/playwright/composer-pickers', process.env.WORKDAY_CHECK_LABEL || 'current');
  await fs.mkdir(output, { recursive: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: path.join(data,'missing-codex') };
  for (const key of Object.keys(env)) if (/TOKEN|SECRET|API_KEY|PASSWORD/.test(key) || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
  const stage = process.env.WORKDAY_STAGE_APP, fixtureRoot = stage ? path.join(stage, 'Contents/Resources/app') : root;
  const executablePath = stage ? path.join(stage, 'Contents/MacOS/Electron') : require('electron');
  const result = { passed: false, checks: [], geometry: [] };
  let app, page;
  try {
    app = await launchWithWeatherFixture(_electron, { executablePath, args: stage ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true }, '(' + prepare.toString() + ')(' + JSON.stringify(fixtureRoot) + ')');
    for (let n = 0; n < 100 && !page; n++) {
      for (const candidate of app.windows()) if (await candidate.evaluate(() => !!window.workday && !window.workdayMenubar).catch(() => false)) { page = candidate; break; }
      if (!page) await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(page, 'main renderer window');
    page.setDefaultTimeout(6000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('button', { name: 'Home', exact: true }).waitFor();
    const footer = page.locator('.composer-input > .composer-footer');
    const project = () => footer.getByRole('combobox', { name: '所属项目', exact: true });
    const harness = () => footer.getByRole('combobox', { name: '选择工作流', exact: true });
    for (const name of ['甲','用于验证动态宽度的很长项目名称'.repeat(5)]) {
      const directory = await fs.mkdtemp(path.join(data,'project-'));
      const saved = await page.evaluate(input=>window.workday.call('projects.save',input),{name,description:'',directory});
      assert.equal(saved.ok,true,JSON.stringify(saved.error));
    }
    const state = await page.evaluate(async () => (await window.workday.call('state.get', {})).value);
    const longHarness = state.harnesses.at(-1), version = longHarness.versions.at(-1);
    const longRef = JSON.stringify([longHarness.id, version.version, version.hash]);
    const longLabel = longHarness.name + ' · v' + version.version;
    async function checkWorkflowMenu() {
      await harness().click();
      const menu = page.locator('.dropdown-menu:visible');
      const first = menu.getByRole('option', {name:'普通聊天', exact:true});
      const last = menu.getByRole('option', {name:longLabel, exact:true});
      await last.waitFor();
      assert.equal(await menu.getByRole('option').first().innerText(), '普通聊天');
      assert.equal(await menu.getByRole('option', {name:/查找工作流/}).count(), 0);
      assert.equal(await menu.getByRole('option', {name:/文字色卡|ComfyUI/}).count(), 0);
      const measure = () => menu.evaluate(el => {
        const options = [...el.querySelectorAll('[role=option]')];
        const left = option => {
          const range = document.createRange(); range.selectNodeContents(option.querySelector('span') || option);
          return range.getBoundingClientRect().left;
        };
        const bounds = el.getBoundingClientRect();
        const last = options.at(-1).getBoundingClientRect();
        return {aligned:options.every(o=>Math.abs(left(o)-left(options[0]))<=1),
          fits:el.scrollWidth<=el.clientWidth+1, lastVisible:last.top>=bounds.top-1 && last.bottom<=bounds.bottom+1};
      });
      await first.scrollIntoViewIfNeeded();
      const start = await measure();
      assert.deepEqual(start, {aligned:true, fits:true, lastVisible:false});
      await last.scrollIntoViewIfNeeded();
      const end = await measure();
      assert.deepEqual(end, {aligned:true, fits:true, lastVisible:true});
      const box = await menu.boundingBox();
      const viewport = await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      assert.ok(box.x>=0 && box.x+box.width<=viewport.width+1 && box.y>=0 && box.y+box.height<=viewport.height+1);
      assert.ok(box.width<=420,'Very long workflow names must wrap in a compact menu');
      await last.click();
      assert.equal(await harness().inputValue(), longLabel);
    }
    async function geometry() {
      return page.evaluate(() => {
        const input = document.querySelector('.composer-input'), footer = input.querySelector('.composer-footer');
        const p = footer.querySelector('.project-picker input[role=combobox]'), h = footer.querySelector('.harness-picker input[role=combobox]');
        const rect = el => {
          if (!el) return null;
          const {x, y, width, height, right, bottom} = el.getBoundingClientRect();
          return {x, y, width, height, right, bottom};
        };
        return {
          project: rect(p), harness: rect(h), input: rect(input), send: rect(footer.querySelector('.send')),
          plus: rect(footer.querySelector('.composer-context')), model: rect(footer.querySelector('.composer-model-controls')),
          calendar: rect(document.querySelector('.composer-meta .composer-calendar')),
          sharedContentWidth: [p, h].every(el => el.closest('.dropdown-content')),
          icons: [...footer.querySelectorAll('.composer-picker > .icon')].map(el => rect(el).width),
          inputStyles: [p, h].map(el => {
            const s = getComputedStyle(el);
            return [s.height, s.padding, s.fontSize, s.borderWidth, s.textOverflow];
          }),
          overflow: input.scrollWidth > input.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1
        };
      });
    }
    for (const theme of ['dark', 'mono']) {
      await setFixtureTheme(page, theme);
      if (theme==='dark') {
        await page.getByRole('button',{name:'设置',exact:true}).click();
        await page.getByRole('tab',{name:'系统',exact:true}).click();
        const density = page.getByRole('group',{name:'界面密度',exact:true});
        await density.getByRole('button',{name:'标准',exact:true}).click();
        await density.getByRole('button',{name:'标准',exact:true,pressed:true,disabled:false}).waitFor();
      }
      for (const width of [1500, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => { for (const w of BrowserWindow.getAllWindows()) if (w.getSize()[0] > 400) w.setSize(width, width===660 ? 620 : 980); }, width);
        for (const surface of ['Home', '项目']) {
          await page.getByRole('button', { name: surface, exact: true }).click();
          const field = page.getByRole('textbox',{name:'消息输入',exact:true});
          async function changeProject(id) {
            await selectDropdown(project(), id);
            if (surface === 'Home') await field.focus();
          }
          if (surface === 'Home') await field.focus();
          await project().scrollIntoViewIfNeeded();
          await changeProject(state.projects[0].id);
          await selectDropdown(harness(), '');
          const short = await geometry();
          await checkWorkflowMenu();
          const flow = await geometry();
          assert.ok(!flow.overflow && flow.harness.right<=flow.input.right+1);
          assert.equal(!!flow.calendar, surface === 'Home');
          assert.ok(flow.project.width>=short.project.width-1,'A long workflow label must not hide a short project name');
          assert.ok(await page.getByRole('button',{name:'添加上下文',exact:true}).isVisible());
          assert.ok(await footer.locator('.model-picker,.configure-model').isVisible());
          await page.screenshot({path:path.join(output,[theme,width,surface,'workflow.png'].join('-')),animations:'disabled'});
          await selectDropdown(harness(),'');
          assert.ok(await page.getByRole('button',{name:'添加上下文',exact:true}).isVisible());
          assert.ok(Math.abs(short.project.y - short.harness.y) < 1, 'Project and Harness share one row: ' + JSON.stringify(short));
          assert.equal(short.sharedContentWidth, true); assert.deepEqual(short.inputStyles[0], short.inputStyles[1]);
          await changeProject(state.projects[1].id); await selectDropdown(harness(), longRef);
          const long = await geometry();
          assert.ok(Math.abs(long.project.y - long.harness.y) < 1); assert.ok(long.project.right <= long.harness.x); assert.ok(long.harness.right <= long.input.right + 1);
          assert.equal(long.overflow, false);
          assert.deepEqual(long.icons, [14, 14]);
          assert.deepEqual(long.inputStyles[0].slice(2), ['12px', '0px', 'ellipsis']);
          assert.ok(long.project.width <= 160 && long.harness.width <= 160);
          assert.ok(long.plus.right <= long.project.x && long.harness.right <= long.model.x && long.send.right <= long.input.right);
          assert.deepEqual([long.send.width, long.send.height], [28, 28]);
          assert.equal(!!long.calendar, surface === 'Home');
          if (long.calendar) assert.ok(long.calendar.bottom <= long.input.y && long.calendar.right <= long.input.right + 1);
          if (width === 1500) assert.ok(long.harness.width > short.harness.width, 'Harness expands with its label');
          await harness().click(); const menu = page.locator('.dropdown-menu:visible');
          const box = await menu.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width + 1);
          await page.keyboard.press('Escape');
          await changeProject(state.projects[0].id); await selectDropdown(harness(), '');
          assert.ok(Math.abs((await geometry()).harness.width - short.harness.width) < 1, 'Harness shrinks back');
          result.geometry.push({ theme, width, surface, short, long, flow });
          await page.screenshot({ path: path.join(output, theme + '-' + width + '-' + (surface === 'Home' ? 'home' : 'chat') + '.png') });
        }
      }
    }
    await harness().focus(); await page.keyboard.press('ArrowDown'); await page.getByRole('listbox').waitFor(); await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('listbox').count(), 0); assert.deepEqual(errors, []);
    result.guard = await app.evaluate(() => ({ ...globalThis.__pickerGuard, credential: globalThis.__credentialFixture.credentialCalls }));
    assert.deepEqual(result.guard, { child: 0, network: 0, model: 0, credential: 0 });
    result.checks.push('Home and chat: single row, shared sizing/styles, expands and shrinks, long labels truncate, calendar preserved, menu bounded at 1500/660px in dark/mono', 'keyboard dropdown opens and closes');
    result.checks.push('Native workflow menu scrolls to its last item, aligns options and keeps context and model controls available');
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
