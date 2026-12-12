// Real mouse/keyboard acceptance in an isolated Electron profile; no personal data or model calls.
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..'), data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-task-order-')));
  const output = path.resolve(root, process.env.WORKDAY_TASK_ORDER_OUTPUT || 'output/playwright/task-order'); await fs.mkdir(output, { recursive: true });
  const testedApp = process.env.WORKDAY_TEST_APP;
  if (testedApp) assert.ok(path.isAbsolute(testedApp), 'Test App must be an absolute path');
  const date = new Intl.DateTimeFormat('sv-SE').format(new Date()), checks = [], layouts = [], errors = [];
  let app, page, result;
  const record = message => { checks.push(message); console.log(message); };
  async function until(check, label) {
    for (let n = 0; n < 160; n++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw Error('Timed out: ' + label);
  }
  async function call(op, input = {}) {
    const response = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(response.ok, true, JSON.stringify(response)); return response.value;
  }
  const tasks = async () => (await call('state.get')).tasks;
  const order = () => page.locator('.day-items .task-row[data-task-id]').evaluateAll(rows => rows.map(row => row.dataset.taskId));
  const row = id => page.locator(`.task-row[data-task-id="${id}"]`);
  const handle = id => row(id).locator('.task-drag-handle');
  const saved = async id => (await tasks()).find(task => task.id === id);
  const inputs = task => ({ id: task.id, expectedVersion: task.version, title: task.title, notes: task.notes, date: task.date, dueDate: task.dueDate, completed: task.completed, projectId: task.projectId });
  const expectOrder = expected => until(async () => JSON.stringify(await order()) === JSON.stringify(expected), 'order ' + expected.join(','));
  async function count() { return app.evaluate(() => globalThis.__taskOrderFixture.reorders.length); }
  async function launch() {
    const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: testedApp ? path.join(testedApp, 'Contents/MacOS/Electron') : require('electron'), args: testedApp ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true, meetings: { status: 'ready', meetings: [] } });
    if (testedApp) {
      const identity = await app.evaluate(({app}) => ({executable:app.getPath('exe'),appPath:app.getAppPath(),userData:app.getPath('userData')}));
      assert.deepEqual(identity, {executable:path.join(testedApp,'Contents/MacOS/Electron'),appPath:path.join(testedApp,'Contents/Resources/app'),userData:data});
    }
    await app.firstWindow();
    await until(async () => {
      for (const window of app.windows()) if (await window.evaluate(() => !!window.workday?.call).catch(() => false)) { page = window; return true; }
      return false;
    }, 'main window');
    page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    await app.evaluate(async ({ BrowserWindow, ipcMain, net }) => {
      let window;
      for (const candidate of BrowserWindow.getAllWindows()) if (await candidate.webContents.executeJavaScript('!!window.workday?.call')) window = candidate;
      window.setContentSize(1400, 900); window.showInactive(); window.webContents.setBackgroundThrottling(false);
      globalThis.__taskOrderFixture = { id: window.id, reorders: [], external: [], fail: false, hold: false };
      const originalFetch = net.fetch.bind(net);
      net.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
        if (!['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(url.hostname)) {
          globalThis.__taskOrderFixture.external.push(url.origin); throw Error('External requests blocked');
        }
        return originalFetch(input, init);
      };
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', async (event, op, input) => {
        const fixture = globalThis.__taskOrderFixture;
        if (['chat.send', 'chat.retry', 'chat.continue', 'sources.test', 'sources.models', 'mcp.call', 'schedules.run'].includes(op)) {
          fixture.external.push(op); throw Error('Model operations blocked');
        }
        if (op === 'tasks.reorder') {
          fixture.reorders.push(input);
          if (fixture.hold) await new Promise(resolve => fixture.release = resolve);
          if (fixture.fail) return { ok: false, error: { code: 'CONFLICT', message: '合成排序保存失败' } };
        }
        return original(event, op, input);
      });
    });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    console.log('Isolated main window ready');
  }
  async function begin(id) {
    await until(async () => await handle(id).getAttribute('draggable') === 'true', 'previous save completed');
    await page.evaluate(() => {
      if (window.__dragTrace) return;
      window.__dragTrace = [];
      for (const type of ['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend']) document.addEventListener(type, event => {
        window.__dragTrace.push({ type, target: event.target.tagName, row: event.target.closest?.('.task-row')?.dataset.taskId, x: event.clientX, y: event.clientY, types: [...event.dataTransfer.types], dragging: document.querySelector('[data-dragging]')?.dataset.taskId, drop: document.querySelector('[data-drop-position]')?.dataset.dropPosition });
        if (window.__dragTrace.length > 120) window.__dragTrace.shift();
      }, true);
    });
    await row(id).scrollIntoViewIfNeeded(); await row(id).hover();
    const b = await handle(id).boundingBox(); assert.ok(b && b.width >= 16 && b.height >= 16);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 8, b.y + b.height / 2 + 8, { steps: 3 });
    await until(async () => await row(id).getAttribute('data-dragging') === 'true', 'native drag started');
  }
  async function target(id, after) {
    const b = await row(id).boundingBox();
    const x = b.x + b.width / 2, y = b.y + (after ? b.height - 7 : 7);
    await page.mouse.move(x, y, { steps: 10 });
    // The last step can enter a new child; a second movement emits dragover there.
    await page.mouse.move(x + 1, y);
    await until(async () => await row(id).getAttribute('data-drop-position') === (after ? 'after' : 'before'), 'insertion line');
  }
  async function drag(from, to, after) { await begin(from); await target(to, after); await page.mouse.up(); }
  async function leave() { await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur?.()); }
  async function keyboardFocusHandle(id) {
    await row(id).getByRole('checkbox').focus();
    await page.keyboard.press('Shift+Tab');
    assert.ok(await handle(id).evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
  }
  try {
    await launch();
    const seeds = [];
    for (const title of ['整理项目方案', '复核本周工作清单', '准备讨论材料', '整理已完成记录']) seeds.push(await call('tasks.save', { title, notes: '合成测试数据', date, dueDate: null, priority: 'P2', completed: title === '整理已完成记录', projectId: null }));
    const [a, b, c, d] = seeds.map(task => task.id); await expectOrder([a, b, c, d]);
    if (process.argv.includes('--grip-only')) {
      const coordinates = () => row(a).evaluate(el => ['.mantine-Checkbox-root', '.task-title input', '.task-priority-picker'].map(selector => {
        const box = el.querySelector(selector).getBoundingClientRect();
        return { x: box.x, rowY: box.y-el.getBoundingClientRect().y, width: box.width, height: box.height };
      }));
      for (const width of [1400, 660]) {
        const size = await app.evaluate(({ BrowserWindow }, width) => {
          const win = BrowserWindow.fromId(globalThis.__taskOrderFixture.id);
          win.setContentSize(width, 900); return win.getContentSize();
        }, width);
        await until(async () => await page.evaluate(() => innerWidth) === size[0], 'window resize');
        await row(a).scrollIntoViewIfNeeded(); await leave();
        const idle = await coordinates();
        const group = await page.locator('.day-items .day-group-heading').boundingBox();
        const usualPadding = await row(a).evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--space-10')));
        assert.ok(idle[0].x <= group.x + usualPadding + 1, 'Hidden grip indents checkbox from heading by ' + (idle[0].x-group.x) + ' px; ordinary row padding is ' + usualPadding);
        assert.equal(await handle(a).evaluate(el => getComputedStyle(el).opacity), '0');
        await page.locator('.day-panel').screenshot({path:path.join(output, 'idle-'+width+'.png')});
        await row(a).hover();
        assert.equal(await handle(a).evaluate(el => getComputedStyle(el).opacity), '1');
        assert.deepEqual(await coordinates(), idle, 'Hover moved row contents');
        assert.equal(await handle(b).evaluate(el => getComputedStyle(el).opacity), '0');
        const grip = await handle(a).boundingBox();
        assert.ok(grip.width >= 16 && grip.x + grip.width <= idle[0].x + 1);
        await handle(a).hover();
        assert.equal(await handle(a).evaluate(el => {
          const box = el.getBoundingClientRect();
          return getComputedStyle(el).opacity === '1' && el.contains(document.elementFromPoint(box.x+box.width/2, box.y+box.height/2));
        }), true, 'Revealed grip must remain visible and reachable');
        await page.locator('.day-panel').screenshot({path:path.join(output, 'hover-'+width+'.png')});
        await leave();
        await row(a).getByRole('textbox').focus();
        assert.equal(await handle(a).evaluate(el => getComputedStyle(el).opacity), '0');
        await keyboardFocusHandle(a);
        assert.equal(await handle(a).evaluate(el => getComputedStyle(el).opacity), '1');
        await page.getByRole('button',{name:'新增待办',exact:true}).click();
        const draft = await page.locator('.task-new-row .mantine-Checkbox-root').boundingBox();
        assert.ok(Math.abs(idle[0].x-draft.x) < 1, 'Draft and saved task checkboxes must align');
        await page.getByRole('textbox',{name:'新增待办内容',exact:true}).press('Escape');
        layouts.push({width,checkboxIndent:idle[0].x-group.x,idle,grip});
      }
      await drag(c, a, false); await expectOrder([c,a,b,d]);
      await handle(c).focus(); await page.keyboard.press('ArrowDown'); await expectOrder([a,c,b,d]);
      assert.deepEqual(await app.evaluate(() => globalThis.__taskOrderFixture.external), []);
      assert.deepEqual(errors, []);
      record('Idle rows, hovered rows and new tasks align; mouse and keyboard can reorder at 660px');
      result = {passed:true,checks,layouts,dataIsolation:true}; return;
    }
    if (!process.argv.includes('--scroll-only')) {
    for (const theme of ['mono', 'blue', 'custom']) {
      await setFixtureTheme(page, theme); await row(a).waitFor();
      if (theme === 'custom') {
        await page.evaluate(() => new Promise((resolve, reject) => {
          const request = indexedDB.open('workday-appearance', 1);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const database = request.result, transaction = database.transaction('appearance', 'readwrite');
            transaction.objectStore('appearance').put({ schemaVersion: 1, theme: 'custom', custom: { canvas: '#16191e', surface: '#22262d', card: '#2b3039', text: '#eeeeee', muted: '#b3bdcb', accent: '#79aaff', border: '#505965' }, background: null }, 'current');
            transaction.oncomplete = () => { database.close(); resolve(); }; transaction.onabort = () => { database.close(); reject(transaction.error); };
          };
        }));
        await page.reload(); await row(a).waitFor();
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'dark');
      }
      for (const width of [1400, 660]) {
        const native = await app.evaluate(({ BrowserWindow }, width) => { const win = BrowserWindow.fromId(globalThis.__taskOrderFixture.id); win.setContentSize(width, 900); return win.getContentSize(); }, width);
        await page.waitForFunction(width => innerWidth === width, native[0]); await row(a).scrollIntoViewIfNeeded(); await leave();
        assert.equal(await handle(a).evaluate(e => getComputedStyle(e).opacity), '0');
        const before = await row(a).locator('.task-title input').boundingBox(); await row(a).hover();
        assert.equal(await handle(a).evaluate(e => getComputedStyle(e).opacity), '1');
        assert.deepEqual(await row(a).locator('.task-title input').boundingBox(), before);
        const geometry = await row(a).evaluate(e => {
          const box = node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
          const button = e.querySelector('.task-drag-handle'), h = box(button);
          return { row: box(e), handle: h, check: box(e.querySelector('.mantine-Checkbox-root')), input: box(e.querySelector('.task-title')), hit: button.contains(document.elementFromPoint((h.left + h.right) / 2, (h.top + h.bottom) / 2)), scheme: document.documentElement.dataset.mantineColorScheme, color: getComputedStyle(button).color };
        });
        assert.ok(geometry.hit && geometry.handle.right <= geometry.check.left && geometry.check.right <= geometry.input.left && geometry.input.width > 30, JSON.stringify(geometry));
        layouts.push({ theme, width, native, geometry });
        console.log(`Verified layout ${theme} ${width}`);
        await handle(a).focus();
        await page.locator('.day-panel').screenshot({ path: path.join(output, `${theme}-${width}-hover.png`), animations: 'disabled' });
        assert.equal(await handle(a).evaluate(e => getComputedStyle(e).opacity), '1');
        await leave(); await keyboardFocusHandle(a); assert.equal(await handle(a).evaluate(e => getComputedStyle(e).opacity), '1');
      }
    }
    record('Hover/focus reveals a leading grip without moving text; 3 themes × desktop/narrow widths remain usable');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__taskOrderFixture.id).setContentSize(1400, 900));
    await leave();
    await begin(c); await target(a, false);
    await page.locator('.day-panel').screenshot({ path: path.join(output, 'insertion.png'), animations: 'disabled' });
    await page.mouse.up(); await expectOrder([c, a, b, d]);
    await drag(c, b, true); await expectOrder([a, b, c, d]);
    assert.equal(await count(), 2); record('Real mouse dragging moves open tasks up/down, leaving completed tasks at the bottom');

    const cancelledCount = await count(), snapshot = await tasks();
    await begin(b); await target(a, false); await page.keyboard.press('Escape'); await page.mouse.up();
    await until(async () => await page.locator('[data-dragging],[data-drop-position]').count() === 0, 'cancel clears hints');
    await begin(b); await page.mouse.move(10, 80, { steps: 10 }); await page.mouse.up();
    await row(a).dispatchEvent('drop', { dataTransfer: await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.setData('application/x-workday-task', 'foreign'); return dt; }) });
    assert.equal(await count(), cancelledCount); assert.deepEqual(await tasks(), snapshot); await expectOrder([a, b, c, d]);
    record('Escape, outside drop and foreign drag payloads do not save or disturb order');

    await handle(b).focus(); await page.keyboard.press('ArrowUp'); await expectOrder([b, a, c, d]);
    assert.equal(await handle(b).evaluate(e => e === document.activeElement), true);
    const topCount = await count(); await page.keyboard.press('ArrowUp'); assert.equal(await count(), topCount);
    await page.keyboard.press('ArrowDown'); await expectOrder([a, b, c, d]);
    record('Keyboard movement keeps focus; moving beyond the first row is a no-op');

    await row(a).getByRole('textbox').fill('暂未保存的编辑');
    assert.equal(await handle(b).getAttribute('draggable'), 'false');
    await row(a).getByRole('textbox').press('Escape');
    await until(async () => await handle(b).getAttribute('draggable') === 'true', 'edit cancel unlocks sorting');
    await page.getByRole('button', { name: '新增待办', exact: true }).click();
    assert.equal(await handle(b).getAttribute('draggable'), 'false'); await page.getByRole('textbox', { name: '新增待办内容', exact: true }).press('Escape');
    await until(async () => await handle(b).getAttribute('draggable') === 'true', 'new item cancel unlocks sorting');
    await app.evaluate(() => globalThis.__taskOrderFixture.hold = true);
    await drag(b, a, false);
    await until(() => app.evaluate(() => !!globalThis.__taskOrderFixture.release), 'held reorder');
    assert.equal(await row(a).getByRole('checkbox').isDisabled(), true);
    assert.equal(await row(a).getByRole('textbox').getAttribute('readonly'), '');
    assert.equal(await row(a).locator('.task-priority-picker').isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '新增待办', exact: true }).isDisabled(), true);
    assert.equal(await handle(a).getAttribute('draggable'), 'false');
    await app.evaluate(() => { globalThis.__taskOrderFixture.hold = false; globalThis.__taskOrderFixture.release(); delete globalThis.__taskOrderFixture.release; });
    await expectOrder([b, a, c, d]); record('Unsaved/new edits block sorting, and saving a reorder disables competing edits');

    const beforeFailure = await tasks(); await app.evaluate(() => globalThis.__taskOrderFixture.fail = true);
    await drag(a, b, false);
    await until(() => app.evaluate(() => globalThis.__feedbackNotifications.calls.length > 0), 'system error notification');
    await expectOrder([b, a, c, d]); assert.deepEqual(await tasks(), beforeFailure);
    await app.evaluate(() => globalThis.__taskOrderFixture.fail = false);
    await row(a).getByRole('textbox').fill('已修改的方案标题'); await row(a).getByRole('textbox').press('Enter');
    await until(async () => (await saved(a)).title === '已修改的方案标题', 'inline edit');
    await row(a).locator('.task-priority-picker').click(); await page.getByRole('menuitem', { name: 'P0', exact: true }).click();
    await until(async () => (await saved(a)).priority === 'P0', 'priority save');
    await row(a).getByRole('checkbox').click(); await until(async () => (await saved(a)).completed && await row(a).getByRole('checkbox').isChecked(), 'completion save');
    await expectOrder([b, c, a, d]);
    await row(a).getByRole('checkbox').click(); await until(async () => !(await saved(a)).completed && !await row(a).getByRole('checkbox').isChecked(), 'uncheck save');
    await expectOrder([b, a, c, d]);
    await row(a).getByRole('checkbox').click(); await until(async () => (await saved(a)).completed && await row(a).getByRole('checkbox').isChecked(), 'second completion save');
    await expectOrder([b, c, a, d]);
    await drag(d, a, false); await expectOrder([b, c, d, a]);
    const boundaryCount = await count(); await handle(c).focus(); await page.keyboard.press('ArrowDown');
    await handle(d).focus(); await page.keyboard.press('ArrowUp');
    await begin(d); const forbidden = await row(b).boundingBox();
    await page.mouse.move(forbidden.x + 90, forbidden.y + 7, {steps:10}); await page.mouse.move(forbidden.x + 91, forbidden.y + 7);
    assert.equal(await page.locator('[data-drop-position]').count(), 0); await page.mouse.up();
    await until(async () => await page.locator('[data-dragging]').count() === 0, 'cross-group drop cancelled');
    assert.equal(await count(), boundaryCount); await expectOrder([b, c, d, a]);
    await page.locator('.day-panel').screenshot({path:path.join(output,'completed-bottom.png'),animations:'disabled'});
    record('Checking moves tasks below open items, unchecking restores the open group; completed items reorder only within their group');
    record('Save failure keeps order; keyboard and drag cannot cross the completion boundary');

    const countBeforeUpdate = await count(); await begin(c);
    await call('tasks.save', { ...inputs(await saved(b)), title: '外部更新的合成待办' });
    await until(async () => await page.locator('[data-dragging]').count() === 0, 'external update cancels drag');
    const dest = await row(a).boundingBox(); await page.mouse.move(dest.x + 90, dest.y + 4); await page.mouse.up();
    assert.equal(await count(), countBeforeUpdate); await expectOrder([b, c, d, a]);
    await page.locator('.day').filter({ has: page.locator('.today') }).click();
    record('Concurrent task updates cancel an in-progress drag without writing an outdated snapshot');
    }

    for (let n = 0; n < 24; n++) await call('tasks.save', { title: `长列表合成事项 ${n + 1}`, notes: '', date, completed: false, projectId: null });
    await until(async () => (await order()).length === 28, 'long list rendered');
    const longOrder = await order(), savedTasks = await tasks();
    const openOrder = longOrder.filter(id => !savedTasks.find(task => task.id === id).completed), completedOrder = longOrder.filter(id => !openOrder.includes(id));
    const first = openOrder[0], last = openOrder.at(-1);
    await begin(first);
    const listBox = await page.locator('.task-list').boundingBox();
    const edgeX = listBox.x + listBox.width / 2, edgeY = listBox.y + listBox.height - 4;
    const initialScroll = await page.locator('.task-list').evaluate(e => e.scrollTop);
    await page.mouse.move(edgeX, edgeY, { steps: 12 });
    await page.mouse.move(edgeX + 1, edgeY);
    await until(() => page.locator('.task-list').evaluate(e => e.scrollTop + e.clientHeight >= e.scrollHeight - 4), 'edge autoscroll reaches last row');
    assert.ok(await page.locator('.task-list').evaluate(e => e.scrollTop) > initialScroll);
    await target(last, true); await page.mouse.up();
    const bottomOrder = [...openOrder.slice(1), first, ...completedOrder]; await expectOrder(bottomOrder);
    await begin(first); await page.mouse.move(edgeX, listBox.y + 4, { steps: 12 }); await page.mouse.move(edgeX + 1, listBox.y + 4);
    await until(() => page.locator('.task-list').evaluate(e => e.scrollTop === 0), 'edge autoscroll reaches first row');
    await target(bottomOrder[0], false); await page.mouse.up();
    const finalOrder = longOrder; await expectOrder(finalOrder);
    if (process.argv.includes('--scroll-only')) await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      window.__scrollWrites = [];
      Object.defineProperty(Element.prototype, 'scrollTop', { ...descriptor, set(value) {
        if (this.matches('.task-list')) { window.__scrollWrites.push({ value, dragging: document.querySelector('[data-dragging]')?.dataset.taskId, stack: new Error().stack }); if (window.__scrollWrites.length > 30) window.__scrollWrites.shift(); }
        descriptor.set.call(this, value);
      } });
    });
    const beforeScrollCancel = await count(); await begin(first);
    await page.mouse.move(edgeX, edgeY, { steps: 12 }); await page.mouse.move(edgeX + 1, edgeY);
    await until(() => page.locator('.task-list').evaluate(e => e.scrollTop > 160), 'scroll before cancel');
    // Playwright's Escape short-circuits to CDP dragCancel; also exercise Electron's real key path.
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.fromId(globalThis.__taskOrderFixture.id).webContents;
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    });
    await page.keyboard.press('Escape'); await page.mouse.up();
    await until(async () => await page.locator('[data-dragging],[data-drop-position]').count() === 0, 'scroll cancellation applied');
    const scrollFrames = await page.evaluate(() => new Promise(resolve => {
      const values = [document.querySelector('.task-list').scrollTop];
      const tick = () => { values.push(document.querySelector('.task-list').scrollTop); values.length === 11 ? resolve(values) : requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }));
    assert.ok(scrollFrames.every(value => value === scrollFrames[0]), 'Scroll after cancellation: ' + JSON.stringify(scrollFrames));
    assert.equal(await count(), beforeScrollCancel); await expectOrder(finalOrder);
    record('Holding a drag at either edge scrolls a 28-item list to first/last; Escape stops scrolling without a write');

    assert.deepEqual(await app.evaluate(() => globalThis.__taskOrderFixture.external), []);
    await app.close(); app = null; await launch(); await expectOrder(finalOrder);
    await page.reload(); await expectOrder(finalOrder);
    assert.deepEqual(await app.evaluate(() => globalThis.__taskOrderFixture.external), []);
    assert.deepEqual(errors, []); record('Order survives a full Electron restart and renderer reload; no model calls or page errors');
    result = { passed: true, testedApp: testedApp || null, checks, layouts, dataIsolation: true, realModelCalls: 0 };
  } catch (error) {
    result = { passed: false, checks, layouts, error: String(error.stack || error), pageErrors: errors };
    if (page) {
      result.dragTrace = await page.evaluate(() => window.__dragTrace).catch(() => []);
      result.scrollWrites = await page.evaluate(() => window.__scrollWrites).catch(() => []);
      result.scrollState = await page.locator('.task-list').evaluate(e => ({ top: e.scrollTop, height: e.clientHeight, content: e.scrollHeight, overflow: getComputedStyle(e).overflowY, sorting: e.dataset.taskSorting, bounds: e.getBoundingClientRect().toJSON(), bundle: document.querySelector('script[type="module"]')?.src })).catch(() => null);
      await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    }
    throw error;
  } finally {
    if (app) await app.close().catch(() => {});
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
