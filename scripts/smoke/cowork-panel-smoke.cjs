const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { getMainFixturePage, launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { resolveLiveApp } = require('../release/archive-builds.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

function prepare(root) {
  const fixture = globalThis.__panelFixture = { guard: { child: 0, network: 0, model: 0 }, works: null, controls: [], opened: [], archived: false };
  const deny = kind => () => { fixture.guard[kind]++; throw Error('Isolated panel fixture blocked ' + kind); };
  const cp = require('node:child_process');
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[method] = deny('child');
  require('node:module').syncBuiltinESMExports();
  globalThis.fetch = deny('network');
  for (const protocol of ['node:http', 'node:https']) for (const method of ['request', 'get']) require(protocol)[method] = deny('network');
  const { emptyContext } = require(root + '/dist/shared/types.js');
  const Service = require(root + '/dist/main/service.js').AppService, call = Service.prototype.call;
  Service.prototype.call = async function (op, input) {
    if (/^(chat\.(send|retry|continue)|work\.start|sources\.(models|test)|schedules\.run)$/.test(op)) return deny('model')();
    const now = '2026-11-12T00:00:00Z', conversationId = '00000000-0000-4000-8000-000000000001';
    if (op === 'components.session') return null;
    if (op === 'work.list') return fixture.works ?? [];
    if (op === 'work.artifact.read') return { mime: 'text/html', text: '<!doctype html><html><body><h1>合成文件内容</h1></body></html>' };
    if (op === 'work.artifact.open') { fixture.opened.push(input); return true; }
    if (['work.pause', 'work.resume', 'work.stop', 'work.steer'].includes(op)) {
      const work = fixture.works.find(work => work.id === input.id);
      if (!work) throw new Error('Unknown fixture work');
      fixture.controls.push({ op, input });
      if (op === 'work.steer') work.inbox.push({ id: input.inputId, text: input.text, applied: false, revision: ++work.revision, createdAt: now });
      else work.status = { 'work.pause': 'paused', 'work.resume': 'running', 'work.stop': 'stopped' }[op];
      for (const window of require('electron').BrowserWindow.getAllWindows()) window.webContents.send('workday:event', { type: 'stateChanged' });
      return work;
    }
    if (op === 'conversations.history') return ['', '-second'].flatMap(suffix =>
      ['user','assistant'].map((role,i) => ({id:role+suffix,conversationId,requestId:'request'+suffix,role,
        content:(i ? '合成回复，内容保留。' : '合成问候')+suffix,status:'complete',createdAt:now})));
    const result = await call.call(this, op, input);
    if (op !== 'state.get') return result;
    const harness = result.harnesses[0], version = harness.versions[0];
    if (!fixture.works) fixture.works = [{ id: 'work', conversationId, requestId: 'request', userMessageId: 'user', assistantMessageId: 'assistant', goal: '合成工作目标', status: 'completed', revision: 1, epoch: 1, createdAt: now, updatedAt: now, harness: { ref: { id: harness.id, version: version.version, hash: version.hash }, name: harness.name, graph: version.graph }, model: { sourceId: 'fixture', modelId: 'fixture' }, sourceVersion: 1, projectId: null, deliverable: { format: 'answer', required: false }, usage: { modelCalls: 1, toolCalls: 0 }, events: [], inbox: [], artifacts: [] }];
    return { ...result, workSessions: fixture.works, conversations: [{ id: conversationId, title: '合成面板验收', projectId: null, archived: fixture.archived, version: 1, createdAt: now, updatedAt: now, model: null, context: emptyContext(), activeRequestId: null }] };
  };
}

(async () => {
  const root = path.resolve(__dirname, '../..'), data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-panel-'));
  await fs.chmod(data, 0o700);
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/cowork-panel'); await fs.mkdir(output, { recursive: true });
  const exe = process.env.WORKDAY_ELECTRON_EXECUTABLE || path.join(process.env.WORKDAY_STAGE_APP || resolveLiveApp(root), 'Contents/MacOS/Electron');
  const fixtureRoot = path.resolve(path.dirname(exe),'../Resources/app');
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  for (const key of Object.keys(env)) if (/TOKEN|SECRET|API_KEY|PASSWORD/.test(key) || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
  let app, page; const result = { passed: false, checks: [], errors: [] };
  try {
    app = await launchWithWeatherFixture(_electron, { executablePath: exe, args: [], env, timeout: 30000 }, { mockHolidays: true, credentials: true }, '(' + prepare.toString() + ')(' + JSON.stringify(fixtureRoot) + ')');
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(10000); page.on('pageerror', error => result.errors.push(error.stack));
    await page.getByRole('button', { name: '项目', exact: true }).click();
    await page.getByRole('button', { name: '合成面板验收', exact: true }).click();
    const outputs = page.locator('.message-artifacts .message-artifact');
    const firstOutput = page.locator('#message-assistant').getByRole('button',{name:'预览 合成报告.html',exact:true});
    const secondOutput = page.locator('#message-assistant-second').getByRole('button',{name:'预览 第二份报告.html',exact:true});
    async function setWork(status, artifact = false) {
      await app.evaluate(({ BrowserWindow }, { status, artifact }) => {
        const work = globalThis.__panelFixture.works[0]; work.status = status;
        work.artifacts = artifact ? [{ id: 'artifact', workId: work.id, name: '合成报告.html', revision: 1, mime: 'text/html', relativePath: 'report.html', bytes: 100, sha256: 'b'.repeat(64), createdAt: work.createdAt, validation: { status: 'valid', checks: [], errors: [] } }] : [];
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('workday:event', { type: 'stateChanged' });
      }, { status, artifact });
    }
    const composer = page.locator('.composer-footer');
    const control = name => composer.getByRole('button', { name, exact: true });
    const field = page.getByRole('textbox', { name: '消息输入', exact: true });
    for (const theme of ['dark', 'mono']) {
      await setFixtureTheme(page, theme);
      await page.getByRole('button', { name: '项目', exact: true }).click();
      await page.getByRole('button', { name: '合成面板验收', exact: true }).click();
      for (const width of [1500, 660]) {
        await (await app.browserWindow(page)).evaluate((w,width)=>w.setContentSize(width,width===660?620:900),width);
        await page.waitForFunction(width=>innerWidth===width,width);
        for (const status of ['running', 'completed']) {
          await setWork(status);
          await control(status === 'running' ? '更多操作' : '发送消息').waitFor();
          assert.equal(await outputs.count(), 0);
          assert.equal(await page.getByRole('region', { name: 'Cowork 工作状态' }).count(), 0);
          await page.getByText('合成回复，内容保留。', { exact: true }).waitFor();
          assert.equal(await page.getByText('合成工作目标', { exact: true }).count(), 0);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          if (status === 'running') {
            assert.equal(await composer.getByRole('button',{name:/^(暂停生成|立即引导|排队发送)$/}).count(),0);
            const stop = await control('停止').boundingBox();
            await field.fill('运行中输入后续消息');
            const queue = await control('排队发送').boundingBox();
            const more = await control('更多操作').boundingBox();
            assert.ok(stop && queue && more && Math.abs(stop.x-queue.x)<2 && Math.abs(more.y+more.height/2-queue.y-queue.height/2)<2, 'Queue and Stop occupy one stable slot on the bottom composer row');
            assert.equal(await control('停止').count(),0);
            assert.ok(await page.locator('.composer-input').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            await field.fill('');
            await control('停止').waitFor();
          }
          await page.screenshot({ path: path.join(output, theme + '-' + width + '-' + status + '.png') });
        }
      }
    }
    await setWork('running');
    await control('更多操作').click();
    await page.getByRole('menuitem', { name: '暂停生成', exact: true }).click();
    await control('继续生成').waitFor();
    await field.fill('合成补充要求');
    await control('排队发送').waitFor();
    await field.press('Meta+Enter');
    await page.locator('.message.user.work-guidance .message-content').filter({hasText:'合成补充要求'}).waitFor();
    await control('继续生成').click();
    await control('停止').waitFor();
    await field.fill('保留停止前的草稿');
    await control('更多操作').click();
    await page.getByRole('menuitem', { name: '停止', exact: true }).click();
    await control('发送消息').waitFor();
    assert.equal(await field.inputValue(),'保留停止前的草稿');
    await field.fill('');
    assert.deepEqual(await app.evaluate(() => globalThis.__panelFixture.controls.map(call => [call.op, call.input.id])), [['work.pause', 'work'], ['work.steer', 'work'], ['work.resume', 'work'], ['work.stop', 'work']]);
    for (const status of ['paused', 'waiting_user', 'interrupted', 'failed', 'budget_exhausted', 'stopped']) {
      await setWork(status);
      await composer.getByRole('button', { name: ['paused', 'waiting_user', 'interrupted'].includes(status) ? '继续生成' : '发送消息', exact: true }).waitFor();
      assert.equal(await page.getByRole('region', { name: 'Cowork 工作状态' }).count(), 0);
      assert.equal(await outputs.count(), 0);
      const labels={paused:'已暂停',waiting_user:'等待你补充',interrupted:'执行中断',failed:'执行失败',budget_exhausted:'回复未完成',stopped:'已停止'};
      await page.locator('#message-assistant .message-status').getByText(labels[status],{exact:true}).waitFor();
      assert.equal(await page.locator('#message-assistant-second .message-status').count(),0);
    }
    await setWork('running', true);
    await firstOutput.waitFor();
    await app.evaluate(({ BrowserWindow }) => { const works = globalThis.__panelFixture.works; works.push({ ...works[0], id: 'second', requestId:'request-second', userMessageId:'user-second', assistantMessageId:'assistant-second', status:'completed', artifacts: [{ ...works[0].artifacts[0], id: 'second-artifact', workId: 'second', name: '第二份报告.html' }] }); for (const w of BrowserWindow.getAllWindows()) w.webContents.send('workday:event', { type: 'stateChanged' }); });
    await secondOutput.waitFor();
    assert.equal(await outputs.count(),2);
    await setWork('completed');
    await firstOutput.waitFor({state:'hidden'});
    await secondOutput.waitFor();
    assert.equal(await page.getByRole('combobox', { name: '查看工作记录', exact: true }).count(), 0);
    await app.evaluate(({ BrowserWindow }) => { globalThis.__panelFixture.archived = true; for (const w of BrowserWindow.getAllWindows()) w.webContents.send('workday:event', { type: 'stateChanged' }); });
    await page.getByRole('button', { name: '恢复聊天', exact: true }).waitFor();
    assert.equal(await page.locator('.composer-footer').count(), 0);
    await secondOutput.click();
    await page.getByTitle('第二份报告.html 安全预览', { exact: true }).waitFor();
    await page.getByRole('dialog').getByRole('button',{name:'打开文件',exact:true}).click();
    assert.deepEqual(await app.evaluate(()=>globalThis.__panelFixture.opened),[{workId:'second',artifactId:'second-artifact',directory:false}]);
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    result.guard = await app.evaluate(() => ({ ...globalThis.__panelFixture.guard, credential: globalThis.__credentialFixture.credentialCalls }));
    assert.deepEqual(result.guard, { child: 0, network: 0, model: 0, credential: 0 }); assert.deepEqual(result.errors, []);
    result.checks = ['Work status belongs to its assistant reply at desktop and narrow widths', 'Composer pause/steer/resume/stop target the original work', 'Both replies keep their own files and archived files can be previewed']; result.passed = true;
  } catch (error) { result.error = error.stack; if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error; }
  finally { if (app) await app.close(); await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n'); }
  console.log(JSON.stringify(result));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
