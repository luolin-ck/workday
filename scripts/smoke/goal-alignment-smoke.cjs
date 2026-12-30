// Isolated renderer acceptance. All replies and work transitions are synthetic.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { getMainFixturePage, launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

function prepare(root) {
  const controls = [];
  const blocked = [];
  const deny = kind => () => { blocked.push(kind); throw Error('Blocked in isolated goal fixture: ' + kind); };
  const child = require('node:child_process');
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[method] = deny('child');
  require('node:module').syncBuiltinESMExports();
  globalThis.fetch = deny('network');
  for (const protocol of ['node:http','node:https']) for (const method of ['request','get']) require(protocol)[method] = deny('network');
  const { BrowserWindow } = require('electron');
  const { emptyContext } = require(root + '/dist/shared/types.js');
  const { BUILTIN_HARNESS_IDS } = require(root + '/dist/shared/cowork.js');
  const { AppService } = require(root + '/dist/main/service.js');
  const original = AppService.prototype.call;
  const conversationId = '00000000-0000-4000-8000-000000000001', now = new Date().toISOString();
  const emit = () => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('workday:event', { type: 'stateChanged' });
  };
  const question = () => ({ id: require('node:crypto').randomUUID(), kind: 'goal_confirm', prompt: '确认本次目标后再执行', options: ['按这个做'], allowText: true });
  const work = {
    id: require('node:crypto').randomUUID(), conversationId, requestId: 'request', userMessageId: 'user', assistantMessageId: 'assistant',
    goal: '调整会议转写面板', revision: 1, epoch: 1, status: 'waiting_user', createdAt: now, updatedAt: now,
    model: { sourceId: 'fixture', modelId: 'fixture' }, sourceVersion: 1, projectId: null,
    deliverable: { format: 'answer', required: false }, usage: { modelCalls: 1, toolCalls: 0 }, events: [], inbox: [], artifacts: [],
    alignment: { revision: 1, summary: '录音期间用整个菜单栏面板显示实时文字稿', constraints: ['不弹窗'], criteria: ['录音结束后恢复月历和待办'], assumption: '只显示当前会议' },
    question: question()
  };
  globalThis.goalFixture = { work, emit, blocked, controls };
  AppService.prototype.call = async function (op, input) {
    if (/^(chat\.|work\.start|sources\.(models|test)|schedules\.run)/.test(op)) return deny('model')();
    if (op === 'components.session') return null;
    if (op === 'conversations.history') return ['user', 'assistant'].map(role => ({
      id: role, role, conversationId, requestId: work.requestId, createdAt: now,
      status: role === 'user' || work.status === 'completed' ? 'complete' : work.status === 'paused' ? 'cancelled' : work.status,
      content: role === 'user' ? '/对齐 ' + work.goal : work.status === 'completed' ? '已核对录音和恢复月历的行为。' : ''
    }));
    if (op === 'work.list') return [work];
    if (op === 'work.get') return work;
    if (op.startsWith('work.')) {
      if (input.id !== work.id) throw Error('Unknown fixture work');
      controls.push({ op, input });
      if (op === 'work.answer') {
        if (work.status !== 'waiting_user' || input.questionId !== work.question.id) throw Error('Stale question');
        if (input.answer === '按这个做' || work.question.kind === 'goal_clarify') {
          delete work.question;
          work.status = 'running';
          work.plan = [{ id: '1', title: '调整菜单栏', status: 'running' }];
        } else {
          work.alignment = { ...work.alignment, revision: ++work.revision, summary: input.answer.slice(3) };
          work.question = question();
        }
      } else if (op === 'work.pause' && work.status === 'running') work.status = 'paused';
      else if (op === 'work.steer' && work.status === 'paused') {
        work.inbox.push({ id: input.inputId, text: input.text, revision: ++work.revision, applied: false, createdAt: now });
        delete work.alignment;
      } else if (op === 'work.resume' && work.status === 'paused') {
        work.status = 'running'; work.epoch++;
        work.alignment ??= { summary: work.inbox.at(-1).text.slice(3), revision: work.revision, constraints: [], criteria: [] };
      } else throw Error('Unexpected fixture transition ' + op);
      emit();
      return work;
    }
    if (op === 'state.get' && !this.store.get('conversations', conversationId)) {
      // The preview pane validates conversation ownership against the store.
      await this.store.transaction(() => this.store.put('conversations', {
        id: conversationId, engine: 'workday', title: '目标对齐验收', projectId: null, archived: false, version: 1,
        createdAt: now, updatedAt: now, model: null, context: emptyContext(), activeRequestId: null
      }));
    }
    const result = await original.call(this, op, input);
    if (op !== 'state.get') return result;
    const standard = result.harnesses.find(item => item.id === BUILTIN_HARNESS_IDS.standard);
    const version = standard.versions.at(-1);
    if (version.version !== 4) throw Error('Missing standard v4 in the tested build');
    work.harness = { ref: { id: standard.id, version: 4, hash: version.hash }, name: standard.name, graph: version.graph };
    return { ...result, workSessions: [work], defaultHarness: work.harness.ref };
  };
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'test-results/goal-ui/window');
  await fs.mkdir(output, { recursive: true });
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-goal-')));
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  for (const key of Object.keys(env)) if (/TOKEN|SECRET|API_KEY|PASSWORD/.test(key) || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
  const stage = env.WORKDAY_ELECTRON_EXECUTABLE;
  const fixtureRoot = stage ? path.resolve(path.dirname(stage), '../Resources/app') : root;
  let app, page;
  const result = { passed: false, errors: [], checks: [] };
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: stage || require('electron'), args: stage ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true, credentials: true }, '(' + prepare.toString() + ')(' + JSON.stringify(fixtureRoot) + ')');
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data);
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => result.errors.push(error.stack));
    await page.route(/^https?:/, route => route.abort());
    const button = name => page.getByRole('button', { name, exact: true });
    const edit = page.getByRole('textbox', { name: '纠正目标' });
    const goal = page.locator('.work-goal');
    const checkLayout = async name => {
      await goal.scrollIntoViewIfNeeded();
      const overflow = await page.locator('.work-goal, .work-goal-body, .work-goal-question, .work-question-answer, .work-question-options').evaluateAll(nodes =>
        nodes.some(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1));
      assert.equal(overflow, false, name + ' overflow');
      assert.equal(await page.getByText('对话不存在', { exact: true }).count(), 0);
      assert.equal(await page.getByRole('alert').count(), 0);
      await page.screenshot({ path: path.join(output, name + '.png') });
      result.checks.push(name);
    };
    for (const [theme, density, width] of [['mono', 'compact', 1200], ['dark', 'standard', 660]]) {
      await setFixtureTheme(page, theme, density);
      await button('项目').click();
      await button('目标对齐验收').click();
      await (await app.browserWindow(page)).evaluate((window, width) => window.setContentSize(width, 780), width);
      await page.waitForFunction(width => innerWidth === width, width);
      await button('按这个做').waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await button('纠正').count(), 1);
      assert.equal(await goal.evaluate(el => el.open), true);
      await checkLayout(theme + '-confirm');
      await button('纠正').click();
      await edit.fill('只显示最近五行');
      await checkLayout(theme + '-edit');
      await edit.press('Escape');
      await button('按这个做').waitFor();
    }
    await button('纠正').click();
    await edit.fill('只显示最近五行');
    await button('更新目标').click();
    await goal.getByText('只显示最近五行').waitFor();
    await button('按这个做').click();
    await page.locator('.work-goal + .work-plan').waitFor();
    await button('纠正').click();
    await edit.waitFor();
    await button('取消').click();
    await button('停止').waitFor();
    await button('纠正').click();
    await edit.fill('显示本场全部文字稿');
    await button('更新目标').click();
    await goal.getByText('显示本场全部文字稿').waitFor();
    await checkLayout('running');
    const calls = await app.evaluate(() => globalThis.goalFixture.controls);
    assert.deepEqual(calls.map(c => c.op), ['work.answer','work.answer','work.pause','work.resume','work.pause','work.steer','work.resume']);
    assert.deepEqual(calls.filter(c => c.op === 'work.answer').map(c => c.input.answer), ['纠正：只显示最近五行','按这个做']);
    assert.equal(calls[5].input.text, '纠正：显示本场全部文字稿');
    await app.evaluate(() => {
      const { work, emit } = globalThis.goalFixture;
      work.status = 'waiting_user';
      work.question = { id: '00000000-0000-4000-8000-000000000002', kind: 'goal_clarify', prompt: '需要显示哪些内容？', options: ['完整原文'], allowText: true };
      emit();
    });
    await page.getByRole('group', { name: '目标澄清' }).waitFor();
    assert.equal(await button('纠正').count(), 0);
    await button('完整原文').click();
    await button('停止').waitFor();
    await app.evaluate(() => {
      const { work, emit } = globalThis.goalFixture;
      work.status = 'completed'; work.plan[0].status = 'completed'; emit();
    });
    await page.locator('.work-goal:not([open]) + .work-plan:not([open])').waitFor();
    assert.equal(await button('纠正').count(), 0);
    await checkLayout('completed');
    const field = page.getByRole('textbox', { name: '消息输入', exact: true });
    await field.fill('/');
    await page.getByRole('option', { name: /先确认目标/ }).click();
    assert.equal(await field.inputValue(), '/对齐 ');
    assert.deepEqual(await app.evaluate(() => globalThis.goalFixture.blocked), []);
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.error = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify(result));
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
