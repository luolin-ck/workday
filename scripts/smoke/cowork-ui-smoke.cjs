// Isolated renderer acceptance. Fixture mode supplies synthetic main-process IPC state;
// it does not exercise the model/runtime or claim a real model acceptance run.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { offlineCanvas, openConversationFlows } = require('./comfy-navigation.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function installControlledIPC(app) {
  await app.evaluate(async ({ BrowserWindow, ipcMain, net }) => {
    let main;
    for (const window of BrowserWindow.getAllWindows()) if (await window.webContents.executeJavaScript('!!window.workday?.call')) main = window;
    if (!main) throw new Error('Missing main renderer bridge');
    main.setSize(1400, 960); main.showInactive(); main.webContents.setBackgroundThrottling(false);
    const { createHash, randomUUID } = process.getBuiltinModule('node:crypto');
    const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const now = new Date().toISOString();
    const graph = { nodes: [{ id: 'author', type: 'agent', label: '作者', instructions: '完成工作目标', model: null }, { id: 'verify', type: 'verify', label: '交付验收' }], budget: { maxModelCalls: 32, maxToolCalls: 64, maxDurationMs: 600000, maxAgentRounds: 12 } };
    const standard = { id: 'e922a8bc-0131-4ac2-b6e4-51fa28aba101', name: '标准执行', description: '合成 UI 模板', builtin: true, archived: false, version: 1, createdAt: now, updatedAt: now, draft: null, versions: [{ version: 1, hash: hash(graph), graph, publishedAt: now }] };
    const fixture = globalThis.__coworkUI = { windowId: main.id, calls: [], external: [], harnesses: [standard], works: [], schedules: [], defaultHarness: { id: standard.id, version: 1, hash: hash(graph) }, failSave: false, opened: [], protocols: {}, modelRequests: 0 };
    const emit = () => main.webContents.send('workday:event', { type: 'stateChanged' });
    fixture.emit = emit;
    const originalFetch = net.fetch.bind(net);
    net.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
      if (!['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(url.hostname)) { fixture.external.push(url.origin); throw new Error('External HTTP blocked in controlled UI fixture'); }
      return originalFetch(input, init);
    };
    const original = ipcMain._invokeHandlers.get('workday:call');
    ipcMain.removeHandler('workday:call');
    ipcMain.handle('workday:call', async (event, op, input) => {
      fixture.calls.push({ op, input: JSON.parse(JSON.stringify(input)) });
      const ok = value => ({ ok: true, value: JSON.parse(JSON.stringify(value)) });
      const failure = message => ({ ok: false, error: { code: 'FIXTURE', message } });
      if (op === 'state.get') {
        const response = await original(event, op, input); if (!response.ok) return response;
        return ok({ ...response.value, harnesses: fixture.harnesses, workSessions: fixture.works, defaultHarness: fixture.defaultHarness, schedules: fixture.schedules, sources: response.value.sources.map(source => ({ ...source, protocol: fixture.protocols[source.id] ?? 'responses' })), conversations: response.value.conversations.map(conversation => {
          const active = fixture.works.find(work => work.conversationId === conversation.id && work.status === 'running');
          if (fixture.archivedId === conversation.id) return { ...conversation, archived: true, activeRequestId: null };
          return active ? { ...conversation, activeRequestId: active.requestId, harness: active.harness.ref } : conversation;
        }) });
      }
      if (op === 'sources.save') { const { protocol, ...rest } = input; const response = await original(event, op, rest); if (response.ok) { fixture.protocols[response.value.id] = protocol ?? 'responses'; return ok({ ...response.value, protocol: fixture.protocols[response.value.id] }); } return response; }
      if (['chat.send', 'chat.retry', 'chat.continue', 'sources.test', 'sources.models', 'mcp.call', 'schedules.run'].includes(op)) { fixture.modelRequests++; return failure('模型请求已由 UI 夹具阻止'); }
      if (op === 'harness.list') return ok(fixture.harnesses);
      if (op === 'harness.get') return ok(fixture.harnesses.find(item => item.id === input.id));
      if (op === 'harness.saveDraft') {
        if (fixture.failSave) return failure('合成保存失败，草稿尚未提交');
        let item = fixture.harnesses.find(item => item.id === input.id);
        if (item && item.version !== input.expectedVersion) return failure('Harness 版本冲突');
        if (!item) { item = { id: randomUUID(), version: 0, createdAt: now, updatedAt: now, builtin: false, archived: false, versions: [] }; fixture.harnesses.push(item); }
        Object.assign(item, { name: input.name, description: input.description, draft: input.graph, version: item.version + 1, validatedHash: undefined, trialHash: undefined }); emit(); return ok(item);
      }
      if (op === 'harness.validate' || op === 'harness.tryRun') {
        const item = fixture.harnesses.find(item => item.id === input.id), graph = item.draft;
        const trace = graph.nodes.flatMap(node => node.type === 'loop' ? Array.from({ length: node.iterations }, (_, index) => node.body.map(child => ({ nodeId: child.id, iteration: index + 1, role: child.type }))).flat() : [{ nodeId: node.id, iteration: 1, role: node.type }]);
        const result = { valid: true, hash: hash(graph), issues: [], ...(op === 'harness.tryRun' ? { trace } : {}) };
        item[op === 'harness.validate' ? 'validatedHash' : 'trialHash'] = result.hash; item.version++; emit(); return ok(result);
      }
      if (op === 'harness.publish') {
        const item = fixture.harnesses.find(item => item.id === input.id);
        if (input.expectedVersion !== item.version || item.validatedHash !== hash(item.draft) || item.trialHash !== hash(item.draft)) return failure('发布版本或验证 Hash 不匹配');
        item.versions.push({ version: item.versions.length + 1, hash: hash(item.draft), graph: item.draft, publishedAt: now }); item.draft = null; item.version++; emit(); return ok(item);
      }
      if (op === 'harness.setDefault') { fixture.defaultHarness = input.ref; emit(); return ok(input.ref); }
      if (op === 'harness.archive') { const item = fixture.harnesses.find(item => item.id === input.id); item.archived = input.archived; item.version++; emit(); return ok(item); }
      if (op === 'work.list') return ok(fixture.works.filter(work => work.conversationId === input.conversationId));
      if (op === 'conversations.history') {
        const work=fixture.works.find(item=>item.conversationId===input.id);
        if (work) return ok([
          {id:work.userMessageId,role:'user',content:work.goal},
          {id:work.assistantMessageId,role:'assistant',content:'已整理工作报告。'}
        ].map(message=>({...message,conversationId:input.id,requestId:work.requestId,createdAt:now,status:'complete'})));
      }
      if (op === 'work.get') return ok(fixture.works.find(work => work.id === input.id));
      if (['work.pause', 'work.resume', 'work.stop', 'work.steer'].includes(op)) {
        const work = fixture.works.find(work => work.id === input.id);
        if (op === 'work.steer') work.inbox.push({ id: input.inputId, text: input.text, revision: ++work.revision, createdAt: now, applied: false });
        else work.status = { 'work.pause': 'paused', 'work.resume': 'running', 'work.stop': 'stopped' }[op];
        work.updatedAt = new Date().toISOString(); if (op === 'work.stop') main.webContents.send('workday:event', { type: 'chatCancelled', conversationId: work.conversationId, requestId: work.requestId }); emit(); return ok(work);
      }
      if (op === 'work.artifact.read') return ok({ mime: 'text/html', text: '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://invalid.test/"></head><body><h1>合成工作报告</h1><script>window.previewScriptRan=true;fetch("https://invalid.test/leak")</script><a href="https://invalid.test/go" target="_top">外部链接</a><img src="https://invalid.test/image"><form action="https://invalid.test/post"><button>提交</button></form></body></html>' });
      if (op === 'work.artifact.open') { fixture.opened.push(input); return ok(true); }
      if (op === 'schedules.save') { const schedule = { ...input, id: input.id ?? randomUUID(), version: 1, enabled: false, status: 'paused', pauseReason: null, nextRunAt: null, nextSlot: null, sourceVersion: 1, createdAt: now, updatedAt: now }; fixture.schedules.push(schedule); emit(); return ok(schedule); }
      return original(event, op, input);
    });
  });
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-cowork-ui-')));
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/cowork-ui');
  const checks = [], errors = [], browserRequests = [];
  let app, page, result;
  await fs.mkdir(output, { recursive: true });
  async function until(check, label) {
    for (let i = 0; i < 120; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error('Timed out: ' + label);
  }
  const record = message => { checks.push(message); console.log(message); };
  const call = async (op, input = {}) => { const response = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input }); assert.equal(response.ok, true, JSON.stringify(response)); return response.value; };
  const nav = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true });
  const screenshot = name => page.screenshot({ path: path.join(output, name), animations: 'disabled' });
  try {
    const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: '/__workday_no_codex__/missing' };
    delete env.ELECTRON_RUN_AS_NODE;
    const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
    const appRoot=exe?path.resolve(path.dirname(exe),'../Resources/app'):root;
    app = await launchWithWeatherFixture(_electron, { executablePath: exe || require('electron'), args: exe ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true }, offlineCanvas('',appRoot));
    await app.firstWindow();
    await until(async () => { for (const candidate of app.windows()) { if (await candidate.evaluate(() => !!window.workday?.call).catch(() => false)) { page = candidate; return true; } } return false; }, 'main application bridge');
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    assert.equal(await nav('工作流').count(), 1);
    assert.equal(await nav('Harness').count(), 0);
    record('工作流 groups conversation and image workflows in the main navigation');
    if (process.env.WORKDAY_COWORK_UI_RED) { result = { passed: true, mode: 'navigation', checks, errors }; return; }
    const names = await page.getByRole('navigation', { name: '全局导航' }).getByRole('button').evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')));
    assert.equal(names.indexOf('工作流'), names.indexOf('插件') + 1);
    await installControlledIPC(app);
    await page.route(/^https?:/, route => { browserRequests.push(route.request().url()); return route.abort(); });
    const source = await call('sources.save', { name: 'Cowork UI 模型源', baseUrl: 'https://cowork-ui.invalid/v1', protocol: 'responses', models: [{ id: 'ui-model', name: 'UI 模型', supportsTools: true }] });
    const model = { sourceId: source.id, modelId: 'ui-model' };
    await call('settings.defaultModel', { model }); await page.reload(); await openConversationFlows(page);
    const template = (await call('harness.list'))[0], graph = structuredClone(template.versions[0].graph);
    graph.nodes.splice(1, 0, { id: 'loop', type: 'loop', label: '迭代循环', mode: 'exact', iterations: 2, body: [
      { id: 'evidence', type: 'agent', label: '补充证据', instructions: '核对交付物中的数据。', model },
      { id: 'review', type: 'review', label: '独立评审', instructions: '检查结果', model: null }
    ] });
    const draft = await call('harness.saveDraft', { name: '报告协作', description: 'Controlled fixture', graph });
    await call('harness.validate', { id: draft.id }); await call('harness.tryRun', { id: draft.id });
    const checked = await call('harness.get', { id: draft.id });
    const published = await call('harness.publish', { id: draft.id, expectedVersion: checked.version });
    await call('harness.setDefault', { ref: { id: published.id, version: 1, hash: published.versions[0].hash } });
    await page.getByRole('button', { name: /报告协作 自定义/ }).click();
    for (const name of ['新建 Harness', '复制新建', '保存草稿', '设为默认']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0);
    assert.equal(await page.locator('.harness-properties input,.harness-properties textarea,.harness-budget').count(), 0);
    const drawnIds = await page.locator('.harness-detail [data-node-id]').evaluateAll(elements => elements.map(element => element.dataset.nodeId));
    assert.deepEqual(drawnIds, graph.nodes.flatMap(node => node.type === 'loop' ? [node.id, ...node.body.map(child => child.id)] : [node.id]));
    record('Controlled IPC fixture changes refresh the read-only Harness directory and saved node graph');

    await nav('设置').click(); await page.getByRole('button', { name: '编辑配置', exact: true }).click();
    assert.equal(await page.getByRole('combobox', { name: '协议', exact: true }).inputValue(), 'Responses');
    await selectDropdown(page.getByRole('combobox', { name: '协议', exact: true }), 'chat-completions');
    await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const protocolSave = await app.evaluate(() => globalThis.__coworkUI.calls.filter(call => call.op === 'sources.save').at(-1));
    assert.equal(protocolSave.input.protocol, 'chat-completions');
    assert.equal(await page.getByRole('tab', { name: '生图', exact: true }).count(), 1);
    record('Protocol dropdown sends explicit Chat Completions while keeping existing image settings');
    await nav('定时任务').click(); await page.getByRole('button', { name: '创建计划', exact: true }).click();
    await page.getByRole('textbox', { name: '计划名称', exact: true }).fill('合成固定版本计划');
    await page.getByRole('textbox', { name: '提示词', exact: true }).fill('生成每日摘要');
    await page.getByRole('dialog').getByRole('button', { name: '保存为暂停', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const scheduled = await app.evaluate(() => globalThis.__coworkUI.schedules[0]);
    assert.deepEqual(scheduled.harness, { id: published.id, version: 1, hash: published.versions[0].hash });
    record('Schedule form binds an immutable Harness id/version/hash');

    const conversation = await call('conversations.create', { title: 'Cowork UI 验收', projectId: null, date: null, model });
    await app.evaluate(({ BrowserWindow }, { conversation, published, model }) => {
      const { randomUUID } = process.getBuiltinModule('node:crypto'); const now = new Date().toISOString(); const id = randomUUID();
      const version = published.versions[0];
      globalThis.__coworkUI.works.push({ id, conversationId: conversation.id, requestId: randomUUID(), userMessageId: randomUUID(), assistantMessageId: randomUUID(), goal: '读取今天待办与项目资料，生成 HTML 报告', revision: 1, epoch: 1, status: 'running', createdAt: now, updatedAt: now, harness: { ref: { id: published.id, version: version.version, hash: version.hash }, name: published.name, graph: version.graph }, model, sourceVersion: 1, projectId: null, deliverable: { format: 'html', required: true }, usage: { modelCalls: 3, toolCalls: 2 }, events: [{ seq: 1, at: now, type: 'node_started', nodeId: version.graph.nodes[1].body[0].id, iteration: 2, message: '开始核对工作资料' }], inbox: [], currentNodeId: version.graph.nodes[1].body[0].id, iteration: 2, plan: [{ id: 'read', title: '读取待办和项目资料', status: 'completed' }, { id: 'write', title: '整理 HTML 报告', status: 'running' }, { id: 'validate', title: '检查并交付报告', status: 'pending' }], artifacts: [{ id: randomUUID(), workId: id, name: '工作报告.html', revision: 1, mime: 'text/html', relativePath: 'report.html', bytes: 800, sha256: 'a'.repeat(64), createdAt: now, validation: { status: 'valid', checks: ['fixture'], errors: [] } }] });
      BrowserWindow.fromId(globalThis.__coworkUI.windowId).webContents.send('workday:event', { type: 'stateChanged' });
    }, { conversation, published, model });
    const reportButton=page.locator('article.assistant .message-artifacts').getByRole('button',{name:'预览 工作报告.html',exact:true});
    const openConversation = async () => { await nav('项目').click(); await page.getByRole('button', { name: 'Cowork UI 验收', exact: true }).click(); await reportButton.waitFor(); };
    await openConversation();
    assert.equal(await page.getByRole('region', { name: 'Cowork 工作状态' }).count(), 0);
    // Collapsed plan details remain in the DOM. Check the visible reply and current progress.
    const reply = await page.locator('article.assistant').innerText();
    assert.match(reply, /已整理工作报告。/);
    assert.doesNotMatch(reply, /读取待办和项目资料|检查并交付报告/);
    assert.ok((reply.match(/整理 HTML 报告/g) ?? []).length <= 1, 'Running step should appear at most once');
    const field=page.getByRole('textbox', { name: '消息输入', exact: true });
    await field.fill('请在报告中突出未完成事项');
    await field.press('Control+Enter');
    await page.waitForFunction(() => document.querySelector('[aria-label="消息输入"]').value === '');
    const guidance=page.locator('.message.user.work-guidance .message-content');
    await guidance.waitFor();
    assert.deepEqual(await guidance.allTextContents(),['请在报告中突出未完成事项']);
    const steering = await app.evaluate(() => globalThis.__coworkUI.calls.filter(call => call.op === 'work.steer'));
    assert.equal(steering.length, 1); assert.match(steering[0].input.inputId, /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i);
    assert.equal(steering[0].input.interrupt,true);
    assert.equal(await app.evaluate(() => globalThis.__coworkUI.modelRequests), 0);
    await page.locator('.composer-footer').getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '暂停生成', exact: true }).click();
    await page.locator('.composer-footer').getByRole('button', { name: '继续生成', exact: true }).waitFor();
    assert.equal(await app.evaluate(() => globalThis.__coworkUI.works[0].status), 'paused');
    await page.locator('.composer-footer').getByRole('button', { name: '继续生成', exact: true }).click();
    await page.locator('.composer-footer').getByRole('button', { name: '停止', exact: true }).waitFor();
    // Archived replies use the local sandboxed dialog instead of an active project browser.
    await app.evaluate((_electron,id)=>{globalThis.__coworkUI.archivedId=id;globalThis.__coworkUI.emit();},conversation.id);
    await page.getByRole('button',{name:'恢复聊天',exact:true}).waitFor();
    await reportButton.click();
    const preview = page.getByTitle('工作报告.html 安全预览', { exact: true }); await preview.waitFor();
    assert.equal(await preview.getAttribute('sandbox'), '');
    const doc = await preview.getAttribute('srcdoc'); assert.ok(doc.includes("default-src 'none'")); assert.equal(doc.includes('<script'), false); assert.equal(doc.includes('<form'), false); assert.equal(doc.includes('http-equiv="refresh"'), false);
    const frame = await (await preview.elementHandle()).contentFrame();
    assert.equal(await frame.evaluate(() => typeof window.workday), 'undefined');
    assert.equal(await frame.evaluate(() => typeof window.previewScriptRan), 'undefined');
    assert.equal(await frame.locator('a').getAttribute('href'), null);
    await screenshot('artifact-preview.png');
    await page.getByRole('dialog').getByRole('button', { name: '打开文件', exact: true }).click();
    assert.equal(await app.evaluate(() => globalThis.__coworkUI.opened.length), 1);
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await app.evaluate(()=>{delete globalThis.__coworkUI.archivedId;globalThis.__coworkUI.emit();});
    record('Controlled IPC: execution details stay hidden; composer steers/pauses/resumes the same work; artifact IDs reach main IPC; preview blocks scripts, bridge, forms and navigation');

    for (const theme of ['mono', 'custom']) {
      await setFixtureTheme(page, theme);
      if (theme === 'custom') {
        await nav('设置').click(); await page.getByRole('tab', { name: '系统', exact: true }).click();
        await page.getByText('更多外观设置', { exact: true }).click();
        for (const [label, value] of Object.entries({ 工作台底色: '#101823', 面板色: '#17202d', 正文色: '#edf2f7', 次级文字色: '#aab9ce', 强调色: '#91baff', 边框色: '#405168', 事项卡片色: '#243349' })) await page.getByRole('textbox', { name: label, exact: true }).fill(value);
        await page.getByRole('button', { name: '应用', exact: true }).click();
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.workspace-surface')).backgroundColor === 'rgb(23, 32, 45)');
      }
      for (const width of [1400, 660]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.fromId(globalThis.__coworkUI.windowId).setSize(width, width === 660 ? 620 : 960), width);
        await page.waitForFunction(width => innerWidth === width, width);
        await openConversationFlows(page);
        await page.getByRole('button', { name: /报告协作 自定义/ }).click();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'Harness viewport overflow');
        await screenshot(`${theme}-harness-${width}.png`);
        if (width === 660) {
          const properties = page.getByRole('complementary', { name: '节点详情' });
          await properties.scrollIntoViewIfNeeded();
          assert.equal(await properties.isVisible(), true);
          assert.doesNotMatch(await page.locator('.harness-detail').textContent(), /工作预算|模型调用上限|工具调用上限|单节点往返上限|总时限/);
          await screenshot(`${theme}-harness-details-${width}.png`);
        }
        await openConversation(); await reportButton.scrollIntoViewIfNeeded();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'Cowork viewport overflow');
        await screenshot(`${theme}-cowork-${width}.png`);
      }
    }
    await page.locator('.composer-footer').getByRole('button', { name: '停止', exact: true }).click();
    await page.getByRole('button', { name: '发送消息', exact: true }).waitFor();
    assert.equal(await app.evaluate(() => globalThis.__coworkUI.works[0].status), 'stopped');
    assert.equal(await page.locator('.composer-footer').getByRole('button', { name: '更多操作', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '发送消息', exact: true }).count(), 1);
    record('Light/dark and 1400px/660×620 layouts stay within the workspace; stopping restores regular send');
    assert.deepEqual(errors, []); assert.deepEqual(browserRequests, [], 'Generated preview must not dispatch network requests'); assert.deepEqual(await app.evaluate(() => globalThis.__coworkUI.external), []);
    result = { passed: true, mode: 'controlled-main-ipc-state', checks, errors, personalData: false, modelRequests: await app.evaluate(() => globalThis.__coworkUI.modelRequests), realRuntimeAcceptance: false, browserRequests };
  } catch (error) {
    result = { passed: false, checks, errors, error: String(error) };
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, process.env.WORKDAY_COWORK_UI_RED ? 'red.png' : 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.writeFile(path.join(output, process.env.WORKDAY_COWORK_UI_RED ? 'red-result.json' : 'result.json'), JSON.stringify({ ...result, finishedAt: new Date().toISOString() }, null, 2));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
