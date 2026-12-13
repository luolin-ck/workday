const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-priority-ui-'));
  const output = path.join(root, 'output/playwright', process.env.WORKDAY_ELECTRON_EXECUTABLE ? 'task-controls-stage' : 'task-controls-source');
  await fs.mkdir(output, { recursive: true });
  await fs.rm(path.join(output, 'result.json'), { force: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const checks = [], errors = [];
  let app, page;
  const record = message => { checks.push(message); console.log(JSON.stringify({ check: checks.length, message })); };
  async function until(check, label) {
    for (let i = 0; i < 120; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error('Timed out: ' + label);
  }
  async function call(operation, input) {
    const result = await page.evaluate(({ operation, input }) => window.workday.call(operation, input), { operation, input });
    assert.equal(result.ok, true, JSON.stringify(result)); return result.value;
  }
  const tasks = async () => (await call('state.get', {})).tasks.filter(task => !task.deletedAt);
  const row = id => page.locator(`.task-row[data-task-id="${id}"]`);
  const priority = id => row(id).locator('.task-priority-picker');
  const notifications = () => app.evaluate(() => globalThis.__priorityNotifications.calls.flat());
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'),
      args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true });
    assert.equal(await app.evaluate(() => Array.isArray(globalThis.__priorityNotifications?.calls)), true, 'notification stub must be installed before entry');
    page = await app.firstWindow(); page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); window.setSize(1500, 980); window.hide();
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await app.evaluate(({ ipcMain }) => {
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, operation, input) => {
        if (['chat.send', 'chat.retry', 'sources.models', 'sources.test', 'mcp.call', 'schedules.run'].includes(operation)) throw new Error('External operations disabled in priority fixture');
        return original(event, operation, input);
      });
    });
    await page.getByRole('button', { name: '新增待办', exact: true }).click();
    await page.getByRole('textbox', { name: '新增待办内容', exact: true }).fill('合成优先级事项');
    await page.getByRole('textbox', { name: '新增待办内容', exact: true }).press('Enter');
    await until(async () => (await tasks()).length === 1, 'inline task saved');
    const original = (await tasks())[0];
    assert.equal(original.priority, 'P2');
    await until(async () => await priority(original.id).textContent() === 'P2', 'default priority');
    await page.mouse.move(0, 0);
    const visibility = () => row(original.id).locator('.task-priority-control,.task-project-control,.task-tools')
      .evaluateAll(controls => controls.map(control => getComputedStyle(control).opacity));
    assert.deepEqual(await visibility(), ['0','0','0']);
    assert.deepEqual(await notifications(), []);
    record('Inline creation defaults to P2 with no idle badge or OS notification');

    await priority(original.id).focus();
    assert.deepEqual(await visibility(), ['1','1','1']);
    await priority(original.id).press('Enter');
    const p0 = page.getByRole('menuitem', { name: 'P0', exact: true }); await p0.waitFor();
    await page.waitForFunction(() => document.activeElement?.closest('[role="menu"]'));
    assert.deepEqual(await visibility(), ['1','1','1']);
    await page.keyboard.press('ArrowDown');
    await until(() => p0.evaluate(element => element === document.activeElement), 'keyboard menu focuses first priority');
    await p0.press('Enter');
    await until(async () => (await tasks())[0].priority === 'P0', 'keyboard P0 save');
    await until(async () => (await notifications()).some(task => task.id === original.id), 'P0 fake desktop notification');
    assert.ok((await notifications()).every(task => task.priority === 'P0'));
    const notificationCount = (await notifications()).filter(task => task.id === original.id).length;
    record('Keyboard opens the menu and saves P0; the isolated notification stub receives only P0');

    await row(original.id).getByRole('textbox').fill('修改后合成事项');
    await row(original.id).getByRole('textbox').press('Enter');
    await until(async () => (await tasks())[0].title === '修改后合成事项', 'title saved');
    assert.equal((await tasks())[0].priority, 'P0');
    await row(original.id).getByRole('checkbox').click();
    await until(async () => (await tasks())[0].completed, 'complete saved');
    assert.equal((await tasks())[0].priority, 'P0');
    await until(() => row(original.id).evaluate(element => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--muted)';
      element.append(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      return element.matches('.completed') &&
        getComputedStyle(element.querySelector('.task-priority-picker')).color === muted &&
        getComputedStyle(element.querySelector('.task-title input')).color === muted &&
        getComputedStyle(element.querySelector('input[type="checkbox"]')).backgroundColor === muted;
    }), 'completed badge, title and checkbox use muted ink');
    await row(original.id).getByRole('checkbox').click();
    await until(async () => !(await tasks())[0].completed, 'reopen saved');
    assert.equal((await tasks())[0].priority, 'P0');
    assert.equal((await notifications()).filter(task => task.id === original.id).length, notificationCount);
    record('Title/completion edits preserve priority and do not repeat the same-day P0 notification');

    await row(original.id).getByRole('button', { name: /^编辑与改期/ }).focus(); await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog'); await dialog.waitFor();
    assert.equal(await dialog.getByRole('combobox', { name: '优先级', exact: true }).inputValue(), 'P0');
    await dialog.getByRole('combobox', { name: '优先级', exact: true }).selectOption('P1');
    await dialog.getByLabel('截止日期', { exact: true }).fill(original.date);
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await until(async () => (await tasks())[0].priority === 'P1', 'editor priority save');
    const saved = (await tasks())[0]; assert.equal(saved.dueDate, original.date); assert.equal(saved.title, '修改后合成事项');
    const positions = await row(original.id).evaluate(element => {
      const actions = [...element.querySelector('.task-actions').children];
      return ['.task-deadline', '.task-priority-picker', '.task-project-picker', '.task-tools'].map(selector => actions.findIndex(child => child.matches(selector) || child.querySelector(selector)));
    });
    assert.deepEqual(positions, [0,1,2,3]);
    record('Deadline, priority, project and row actions share a single trailing group');

    const directory = path.join(data, 'project'); await fs.mkdir(directory);
    const project = await call('projects.save', { name: '合成项目标签验证', description: '', directory });
    await row(original.id).hover();
    await row(original.id).locator('.task-project-picker').click();
    await page.getByRole('menuitem', { name: project.name, exact: true }).click();
    await until(async () => (await tasks())[0].projectId === project.id, 'project saved');
    await until(async () => await row(original.id).locator('.task-project-picker').textContent() === '合成项目标签…', 'six-character project label');
    assert.equal((await tasks())[0].priority, 'P1');
    await row(original.id).hover();
    await priority(original.id).click();
    await page.getByRole('menuitem', { name: 'P2', exact: true }).click();
    await until(async () => (await tasks())[0].priority === 'P2', 'P2 selected');
    assert.equal((await tasks())[0].projectId, project.id);
    record('Project selection preserves P1; priority selection preserves project and other metadata');

    await row(original.id).getByRole('textbox').fill('合成很长的事项标题用于验证单行省略和操作区间距'.repeat(5));
    await row(original.id).getByRole('textbox').press('Enter');
    for (const theme of ['mono', 'system', 'dark']) {
      await setFixtureTheme(page, theme); await priority(original.id).waitFor();
      await page.mouse.move(0, 0);
      assert.deepEqual(await visibility(), ['0','1','0']);
      await row(original.id).hover();
      const p2 = await priority(original.id).evaluate(button => {
        const style = getComputedStyle(button);
        const probe = document.createElement('span');
        probe.style.color = 'var(--muted)';
        button.append(probe);
        const muted = getComputedStyle(probe).color;
        probe.remove();
        return { color: style.color, background: style.backgroundColor, muted };
      });
      assert.equal(p2.color, p2.muted, theme + ' P2 should use secondary text');
      assert.equal(p2.background, 'rgba(0, 0, 0, 0)', theme + ' P2 should be unfilled');
      for (const width of [1500, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 980), width);
        await page.waitForFunction(width => innerWidth === width, width);
        await row(original.id).hover();
        const bounds = await row(original.id).evaluate(element => {
          const rect = element.getBoundingClientRect(), input = element.querySelector('input:not([type="checkbox"])'), style = getComputedStyle(input);
          const actions = [...element.querySelectorAll('.task-actions .task-deadline, .task-actions button')].map(child => child.getBoundingClientRect());
          return { overflow: document.documentElement.scrollWidth > innerWidth, inputWidth: actions[0].left - input.getBoundingClientRect().left,
            ellipsis: style.textOverflow, nowrap: style.whiteSpace,
            inside: actions.every(item => item.left >= rect.left && item.right <= rect.right + 1 && item.top >= rect.top && item.bottom <= rect.bottom),
            gaps: actions.slice(1).map((item, i) => item.left - actions[i].right),
            iconWidths: [...element.querySelectorAll('.task-deadline svg,.task-tools svg')].map(icon => icon.getBoundingClientRect().width) };
        });
        assert.ok(!bounds.overflow && bounds.inside && bounds.inputWidth > 0, JSON.stringify(bounds));
        assert.equal(bounds.ellipsis, 'ellipsis'); assert.equal(bounds.nowrap, 'nowrap');
        assert.equal(bounds.gaps.length, 6);
        assert.ok(bounds.gaps.every(gap => Math.abs(gap - 2) <= 1), JSON.stringify(bounds));
        assert.deepEqual(bounds.iconWidths, [14,14,14,14,14]);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
        await row(original.id).screenshot({ path: path.join(output, `${theme}-${width}.png`) });
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      }
    }
    assert.equal((await tasks())[0].priority, 'P2');
    assert.equal((await notifications()).filter(task => task.id === original.id).length, notificationCount);
    assert.deepEqual(errors, []);
    record('Three appearance modes and two widths keep long titles single-line, controls equally spaced, and saved priority across reload');
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, personalData: false, systemNotifications: false, modelRequests: 0, dataDirectory: data, executable: await app.evaluate(() => process.execPath) }, null, 2));
    console.log(JSON.stringify({ passed: true, checks: checks.length, output }));
  } catch (error) {
    if (page && !page.isClosed()) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive()).catch(() => {});
      await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    }
    throw error;
  } finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
