// Real WorkDay IPC -> persisted coordinator -> local HTTP provider -> real tools/files.
// No workday IPC replacement or injected WorkSession state. OS file opening is captured
// only at shell.openPath after the real ArtifactService has validated the managed path.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { offlineCanvas, openConversationFlows } = require('./comfy-navigation.cjs');
const { selectDropdown } = require('../fixtures/model-picker-fixture.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { toolOutput } = require('../fixtures/mock-responses.cjs');
const { readPreview } = require('../fixtures/chat-artifact-preview.cjs');

const emptyContext = () => ({ date: null, taskIds: [], knowledgeRefs: [], skillRef: null, mcpRefs: [], pluginRefs: [], attachmentRefs: [], conversationRefs: [] });
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => part.text ?? '').join('\n') : '';
const native = body => body.input ?? body.messages ?? [];
const toolNames = body => (body.tools ?? []).map(tool => tool.name ?? tool.function?.name);
function outputs(body, currentTurn = true) {
  // Repeated nodes and follow-up turns preserve native history. Ignore receipts
  // from prior requests/iterations, but not supplements to the current turn.
  const history = native(body);
  const start = history.findLastIndex(item => item.role === 'user' && textOf(item.content).includes('[E2E_'));
  const items = currentTurn ? history.slice(start + 1) : history, names = new Map();
  for (const item of items) {
    if (item.type === 'function_call') names.set(item.call_id, item.name);
    for (const call of item.tool_calls ?? []) names.set(call.id, call.function.name);
  }
  return items.filter(item => item.type === 'function_call_output' || item.role === 'tool').map(item => {
    const raw = item.type === 'function_call_output' ? toolOutput(item) : textOf(item.content); let value; try { value = JSON.parse(raw); } catch { value = raw; }
    return { name: names.get(item.call_id ?? item.tool_call_id), value };
  });
}
function reviewContext(body) {
  if (!/你是独立只读评审/.test(body.instructions ?? textOf(body.messages?.find(item => item.role === 'system')?.content))) return null;
  for (const item of [...native(body)].reverse()) if (item.role === 'user') { try { const parsed = JSON.parse(textOf(item.content)); if (parsed.candidate?.hash) return parsed; } catch {} }
  throw new Error('Review did not receive a candidate');
}
function scenario(body) {
  const review = reviewContext(body);
  if (review) return { kind: review.goal.match(/\[E2E_(\w+)\]/)?.[1] ?? 'UNKNOWN', review };
  const markers = native(body).filter(item => item.role === 'user').map(item => textOf(item.content)).join('\n').match(/\[E2E_\w+\]/g) ?? [];
  return { kind: markers.at(-1)?.slice(5, -1) ?? 'UNKNOWN', review: null };
}

async function createModelServer() {
  const requests = [], errors = [], held = [], authorRounds = new Map();
  const control = { pauseHeld: false, pauseReleased: false, stopHeld: false };
  const plan = complete => ({ steps: [
    { id: 'read', title: '读取待办与项目资料', status: complete ? 'completed' : 'running' },
    { id: 'write', title: '生成并检查 HTML 报告', status: complete ? 'completed' : 'pending' },
    { id: 'deliver', title: '独立评审并交付', status: complete ? 'completed' : 'pending' }
  ] });
  const call = (name, args) => ({ id: randomUUID(), name, arguments: JSON.stringify(args) });
  function reply(response, protocol, text = '', calls = [], privateMarker = false) {
    const id = 'mock-' + randomUUID();
    const value = protocol === 'responses' ? { id, status: 'completed', output: [
      ...(privateMarker ? [{ type: 'reasoning', id: 'reason-' + randomUUID(), summary: [], encrypted_content: 'E2E_AUTHOR_PRIVATE_NATIVE' }] : []),
      ...calls.map(item => ({ type: 'function_call', id: 'fc-' + randomUUID(), call_id: item.id, name: item.name, arguments: item.arguments, status: 'completed' })),
      ...(text ? [{ type: 'message', id: 'msg-' + randomUUID(), role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }] : [])
    ], usage: { input_tokens: 13, output_tokens: 7, total_tokens: 20 } } : { id, choices: [{ index: 0, finish_reason: calls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map(item => ({ id: item.id, type: 'function', function: { name: item.name, arguments: item.arguments } })) } : {}) } }], usage: { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 } };
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(value));
  }
  const server = http.createServer(async (request, response) => {
    try {
      let raw = ''; for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw), protocol = request.url.endsWith('/responses') ? 'responses' : request.url.endsWith('/chat/completions') ? 'chat-completions' : null;
      assert.ok(protocol, 'Only the configured native API endpoints are used');
      const { kind, review } = scenario(body), results = outputs(body).filter(item => item.name !== 'workday_skill_read');
      const entry = { index: requests.length + 1, protocol, kind, review: !!review, body, at: new Date().toISOString() }; requests.push(entry);
      assert.ok(toolNames(body).every(name => name !== 'workday_tool'));
      assert.ok((body.tools ?? []).every(tool => (tool.parameters ?? tool.function?.parameters)?.type === 'object'));
      if (review) {
        assert.equal(JSON.stringify(body).includes('E2E_AUTHOR_PRIVATE'), false, 'Private author instructions/native history must not reach Review');
      }
      const first = body.tools?.[0]?.function ?? body.tools?.[0];
      if (body.tools?.length === 1 && first.name === 'workday_skill_read') {
        const [skillId] = first.parameters.properties.skillId.enum;
        assert.ok(skillId);
        entry.systemEntry = true;
        return reply(response, protocol, '', [call('workday_skill_read', {skillId,path:'SKILL.md'})]);
      }
      if (review) {
        const allowed = ['workday_skill_read','workday_harness_read','workday_time','workday_tasks_list','workday_artifact_read','workday_artifact_validate'];
        if (kind === 'REPORT') allowed.push('workday_project_read','workday_knowledge');
        assert.deepEqual(toolNames(body).sort(), allowed.sort(), 'Review only receives the expected scoped read tools');
        if (review.candidate.artifacts.length && !results.length) return reply(response, protocol, '', [call('workday_artifact_read', { artifactId: review.candidate.artifacts.at(-1).id }), call('workday_artifact_validate', { artifactId: review.candidate.artifacts.at(-1).id })]);
        if (results.length) { assert.ok(results.some(item => item.name === 'workday_artifact_read' && item.value.text.includes('WorkDay API 验收报告'))); assert.ok(results.some(item => item.name === 'workday_artifact_validate' && item.value.artifact.validation.status === 'valid')); }
        return reply(response, protocol, JSON.stringify({ candidateHash: review.candidate.hash, verdict: 'pass', findings: [] }));
      }
      if (kind === 'STOP') { control.stopHeld = true; held.push(response); return; }
      if (kind === 'PAUSE') {
        if (!results.length) return reply(response, protocol, '', [call('workday_tasks_list', {})]);
        if (!control.pauseHeld) { control.pauseHeld = true; held.push(response); return; }
        control.pauseReleased = true;
        assert.equal(JSON.stringify(body).split('也列出逾期事项').length - 1, 1, 'Steer appears exactly once in resumed model input');
        return reply(response, protocol, '已按照补充要求，也列出逾期事项。');
      }
      if (kind === 'REPORT') {
        const has = name => results.some(item => item.name === name);
        if (!results.length) {
          authorRounds.set(body.model, (authorRounds.get(body.model) ?? 0) + 1);
          assert.ok(toolNames(body).includes('workday_project_read'));
          assert.ok(toolNames(body).includes('workday_knowledge'));
          return reply(response, protocol, '', [call('workday_time', {}), call('workday_plan_update', plan(false)), call('workday_tasks_list', {}), call('workday_project_read', { source: 'local', operation: 'list', path: '' })], true);
        }
        const project=results.find(item=>item.name==='workday_project_read'&&typeof item.value.text==='string')?.value;
        if (!project) {
          assert.ok(JSON.stringify(results.find(item=>item.name==='workday_project_read').value).includes('brief.md'));
          return reply(response, protocol, '', [call('workday_project_read', { source: 'local', operation: 'read', path: 'brief.md' })], true);
        }
        if (!has('workday_artifact_write')) {
          const tasks = results.find(item => item.name === 'workday_tasks_list').value.items;
          assert.ok(tasks.some(task => task.title === '完成 API 联调')); assert.ok(!JSON.stringify(tasks).includes('不在授权项目的事项'));
          assert.ok(!JSON.stringify(body).includes('资料证据：本地合成项目')); assert.ok(project.text.includes('项目证据：计划周五交付'));
          const round = authorRounds.get(body.model);
          const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>WorkDay API 验收报告</title><style>body{font:16px system-ui;padding:32px;color:#17202d}h1{font-size:28px}section{margin:24px 0;padding:20px;background:#f3f5f8}</style></head><body><h1>WorkDay API 验收报告</h1><p>第 ${round} 轮 · 已读取真实本地待办与资料</p><section><h2>待办</h2><p>${tasks.map(task => task.title).join('、')}</p></section><section><h2>项目资料</h2><p>${project.text}</p></section></body></html>`;
          return reply(response, protocol, '', [call('workday_artifact_write', { name: '工作报告.html', content: html })], true);
        }
        const artifact = results.find(item => item.name === 'workday_artifact_write').value.artifact;
        if (!has('workday_artifact_validate')) return reply(response, protocol, '', [call('workday_artifact_validate', { artifactId: artifact.id })], true);
        assert.equal(results.find(item => item.name === 'workday_artifact_validate').value.artifact.validation.status, 'valid');
        if (results.filter(item => item.name === 'workday_plan_update').length < 2) return reply(response, protocol, '', [call('workday_plan_update', plan(true))], true);
        return reply(response, protocol, '已生成并检查 HTML 工作报告；详见本地交付文件。', [], true);
      }
      if (['SCHEDULE', 'CHAT', 'FOLLOWUP'].includes(kind)) {
        if (!results.length) return reply(response, protocol, '', [call('workday_time', {})]);
        assert.ok(results[0].value.date);
        return reply(response, protocol, kind === 'SCHEDULE' ? '已完成固定版本计划的工作。' : kind === 'FOLLOWUP' ? '已接续前一轮并再次读取当前时间。' : '直接 API 工具往返完成。');
      }
      throw new Error('Unknown synthetic scenario ' + kind);
    } catch (error) {
      errors.push(String(error)); response.writeHead(500, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, url: `http://127.0.0.1:${server.address().port}/v1`, requests, errors, held, control, close: async () => { for (const response of held) response.destroy(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const exe = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const appRoot=exe?path.resolve(path.dirname(exe),'../Resources/app'):root;
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-cowork-api-')));
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/cowork-api'), evidence = path.join(root, 'test-results/cowork-api');
  await fs.mkdir(output, { recursive: true }); await fs.mkdir(evidence, { recursive: true });
  const checks = [], pageErrors = [], browserRequests = [], evidenceWorks = [], evidenceMetrics = [];
  let app, page, mock, result, buildBefore;
  async function builtSnapshot() {
    const files = [];
    async function visit(directory) { for (const item of await fs.readdir(directory, { withFileTypes: true })) { const file = path.join(directory, item.name); if (item.isDirectory()) await visit(file); else if (item.isFile()) files.push({ path: path.relative(appRoot, file), sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex') }); } }
    await visit(path.join(appRoot, 'dist'));
    for (const name of ['project-files', 'chat-attachments', 'image-gif']) { const file = path.join(appRoot, 'native', name); try { files.push({ path: path.relative(appRoot, file), sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex') }); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    files.sort((a, b) => a.path.localeCompare(b.path)); return { sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'), files };
  }
  const record = message => { checks.push(message); console.log(message); };
  async function until(check, label, count = 300) { for (let i = 0; i < count; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('Timed out: ' + label); }
  const call = async (op, input = {}) => { const response = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input }); assert.equal(response.ok, true, JSON.stringify(response)); return response.value; };
  const nav = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true });
  const readWork = async conversationId => (await call('work.list', { conversationId })).at(-1);
  async function settled(conversationId) {
    let work; await until(async () => { work = await readWork(conversationId); return work && work.status !== 'running'; }, 'work completion');
    if (work.status !== 'completed') throw new Error('Work failed: ' + JSON.stringify({ status: work.status, reason: work.stopReason, events: work.events.slice(-8) }));
    await until(async () => !(await call('state.get')).conversations.find(item => item.id === conversationId)?.activeRequestId, 'terminal chat persisted');
    evidenceWorks.push(work); return work;
  }
  async function openConversation(conversation) { await nav('项目').click(); const opener = page.getByRole('button', { name: conversation.title, exact: true }); if (!await opener.isVisible()) { const project = page.getByRole('button', { name: /API 验收项目/ }).first(); if (await project.count()) await project.click(); } await opener.click(); await page.getByRole('textbox', { name: '消息输入', exact: true }).waitFor(); }
  async function sendViaUI(conversation, text, ref, model) {
    const previousId = (await readWork(conversation.id))?.id;
    await openConversation(conversation);
    if (model) await selectDropdown(page.getByRole('combobox', { name: '选择模型与模型源', exact: true }), JSON.stringify([model.sourceId, model.modelId]));
    if (ref) await selectDropdown(page.getByRole('combobox', { name: '选择工作流', exact: true }), JSON.stringify([ref.id, ref.version, ref.hash]));
    await page.getByRole('textbox', { name: '消息输入', exact: true }).fill(text);
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await until(async () => { const work = await readWork(conversation.id); return work && work.id !== previousId; }, 'UI send created a new persisted work');
  }
  async function publishDraft(input) {
    const draft = await call('harness.saveDraft', input);
    await call('harness.validate', { id: draft.id });
    await call('harness.tryRun', { id: draft.id });
    return call('harness.publish', { id: draft.id, expectedVersion: draft.version });
  }
  try {
    buildBefore = await builtSnapshot(); await fs.writeFile(path.join(evidence, 'build-manifest.json'), JSON.stringify(buildBefore, null, 2));
    mock = await createModelServer();
    const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: '/__workday_no_codex__/missing' }; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: exe || require('electron'), args: exe ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true }, offlineCanvas(`require(${JSON.stringify(path.join(__dirname, 'cowork-no-codex-probe.cjs'))})`,appRoot));
    await app.firstWindow();
    await until(async () => { for (const candidate of app.windows()) if (await candidate.evaluate(() => !!window.workday?.call).catch(() => false)) { page = candidate; return true; } return false; }, 'main application bridge');
    page.setDefaultTimeout(10000); page.on('pageerror', error => pageErrors.push(error.message));
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    await app.evaluate(async ({ BrowserWindow, net, shell }, { data, origin }) => {
      if (!globalThis.__coworkNoCodex?.installed) throw new Error('No-Codex process probe was not installed before entry');
      let main; for (const window of BrowserWindow.getAllWindows()) if (await window.webContents.executeJavaScript('!!window.workday?.call')) main = window;
      main.setSize(1400, 960); main.showInactive(); main.webContents.setBackgroundThrottling(false);
      globalThis.__coworkApiCapture = { windowId: main.id, opened: [], external: [] };
      const original = net.fetch.bind(net);
      net.fetch = async (input, init) => { const url = new URL(typeof input === 'string' ? input : input.url ?? input.href); if (url.origin !== origin && !['ipwho.is', 'geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sousuo.www.gov.cn'].includes(url.hostname)) { globalThis.__coworkApiCapture.external.push(url.origin); throw new Error('Unexpected external request'); } return original(input, init); };
      shell.openPath = async file => { const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path'), crypto = process.getBuiltinModule('node:crypto'); const resolved = fs.realpathSync(file); if (!resolved.startsWith(path.join(data, 'work-artifacts') + path.sep)) throw new Error('Open target escaped managed work artifacts'); const stat = fs.statSync(resolved); globalThis.__coworkApiCapture.opened.push({ path: resolved, directory: stat.isDirectory(), ...(stat.isFile() ? { sha256: crypto.createHash('sha256').update(fs.readFileSync(resolved)).digest('hex') } : {}) }); return ''; };
    }, { data, origin: new URL(mock.url).origin });
    await page.route(/^https?:/, route => { browserRequests.push(route.request().url()); return route.abort(); });
    await page.evaluate(() => { window.__coworkApiEvents = []; window.workday.subscribe(event => window.__coworkApiEvents.push(event)); });
    record('Real app started with isolated data and a pre-entry Codex process rejection probe; IPC handlers remain original');

    await call('knowledge.setAutoMemory', {enabled:false});
    const responses = await call('sources.save', { name: '本地 Responses 验收源', baseUrl: mock.url, protocol: 'responses', models: [{ id: 'author-responses', name: 'Responses 作者', supportsTools: true }] });
    const chat = await call('sources.save', { name: '本地 Chat Completions 验收源', baseUrl: mock.url, protocol: 'chat-completions', models: [{ id: 'review-chat', name: 'Chat 评审', supportsTools: true }] });
    const authorModel = { sourceId: responses.id, modelId: 'author-responses' }, reviewModel = { sourceId: chat.id, modelId: 'review-chat' };
    for (const [source, model] of [[responses, authorModel], [chat, reviewModel]])
      await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:[model.modelId]});
    await call('settings.defaultModel', { model: authorModel });
    const projectPath = path.join(data, 'synthetic-project'); await fs.mkdir(projectPath); await fs.writeFile(path.join(projectPath, 'brief.md'), '项目证据：计划周五交付。所有内容为本地测试合成数据。');
    const project = await call('projects.save', { name: 'API 验收项目', description: '隔离合成项目', directory: projectPath });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    await call('tasks.save', { title: '完成 API 联调', notes: '合成验收待办', date: today, projectId: project.id, completed: false });
    await call('tasks.save', { title: '不在授权项目的事项', notes: '', date: today, projectId: null, completed: false });
    await call('knowledge.save', { name: '项目合成资料', content: '资料证据：本地合成项目，目标是让报告包含实际查询依据。', projectId: project.id });
    const builtins = await call('harness.list'), standard = builtins.find(item => item.name === '标准执行');
    const standardRef = { id: standard.id, version: 1, hash: standard.versions[0].hash };

    const graph = structuredClone(builtins.find(item => item.name === '迭代改进').versions[0].graph);
    graph.nodes[0].iterations = 2;
    graph.nodes[0].body[0].instructions = '完成实际交付，使用本地工具读取证据。E2E_AUTHOR_PRIVATE_INSTRUCTION';
    graph.nodes[0].body[1].model = reviewModel;
    const custom = await publishDraft({ name: 'API 双轮独立评审', description: 'API fixture', graph }), version1 = custom.versions[0], ref1 = { id: custom.id, version: version1.version, hash: version1.hash };
    await openConversationFlows(page); await page.getByRole('button', { name: /API 双轮独立评审 自定义/ }).click();
    assert.equal(await page.getByRole('button', { name: '复制新建', exact: true }).count(), 0);
    assert.equal(version1.graph.nodes[0].iterations, 2); assert.deepEqual(version1.graph.nodes[0].body[1].model, reviewModel);
    const drawn = await page.locator('.harness-detail [data-node-id]').evaluateAll(elements => elements.map(element => element.dataset.nodeId));
    assert.deepEqual(drawn, version1.graph.nodes.flatMap(node => node.type === 'loop' ? [node.id, ...node.body.map(child => child.id)] : [node.id]));
    assert.equal(mock.requests.length, 0, 'Structural trial must not call the provider');
    await page.screenshot({ path: path.join(output, 'real-harness-published.png'), animations: 'disabled' });
    record('Real Registry fixture published a two-round Loop; read-only UI renders the saved graph and simulation made zero model calls');

    const reportChat = await call('conversations.create', { title: 'API 报告验收', projectId: project.id, date: null, model: authorModel });
    await sendViaUI(reportChat, '读取今天待办与项目资料，生成可打开的 HTML 报告 [E2E_REPORT]', ref1, authorModel);
    const reportWork = await settled(reportChat.id);
    assert.equal(reportWork.artifacts.length, 2); assert.deepEqual(reportWork.harness.ref, ref1);
    const author = version1.graph.nodes[0].body[0], reviewer = version1.graph.nodes[0].body[1];
    const expectedNodes = [[author.id, 1], [reviewer.id, 1], [author.id, 2], [reviewer.id, 2], [version1.graph.nodes[1].id, 1]];
    assert.deepEqual(reportWork.events.filter(event => event.type === 'node_completed').map(event => [event.nodeId, event.iteration]), expectedNodes);
    const reportCalls = mock.requests.filter(request => request.kind === 'REPORT'); assert.equal(reportCalls.filter(request => !request.review && !request.systemEntry).length, 12); assert.equal(reportCalls.filter(request => request.review && !request.systemEntry).length, 4);
    assert.deepEqual(reportCalls.filter(request=>request.systemEntry).map(request=>request.review), [false,true]);
    assert.ok(reportCalls.filter(request => !request.review).every(request => request.protocol === 'responses')); assert.ok(reportCalls.filter(request => request.review).every(request => request.protocol === 'chat-completions'));
    for (const request of reportCalls.filter(item => !item.systemEntry)) {
      const entries = outputs(request.body,false).filter(output => output.name === 'workday_skill_read');
      assert.equal(entries.length,1,'Each role keeps exactly its own system entry in native history');
      const {skill,loadReceipt} = entries[0].value;
      assert.equal(skill.name,'workday-system');
      assert.equal(loadReceipt.end,loadReceipt.total);
      const [,nodeId,route] = JSON.parse(loadReceipt.role);
      assert.equal(nodeId,request.review ? reviewer.id : author.id);
      assert.equal(route.modelId,request.body.model);
      assert.equal(route.protocol,request.protocol);
    }
    assert.equal(reportWork.usage.modelCalls, reportCalls.length);
    assert.equal(reportWork.usage.inputTokens, 18 * 13); assert.equal(reportWork.usage.outputTokens, 18 * 7);
    assert.ok(reportWork.plan.length === 3 && reportWork.plan.every(step => step.status === 'completed'));
    const reportMessage = (await call('conversations.history', { id: reportChat.id })).find(message => message.id === reportWork.assistantMessageId);
    assert.equal(reportMessage.metrics.rounds, 18); assert.equal(reportMessage.metrics.completedRounds, 18); assert.equal(reportMessage.metrics.usage.totalTokens, 18 * 20); assert.equal(reportMessage.metrics.reportedRounds.totalTokens, 18);
    evidenceMetrics.push({ scenario: 'report', workId: reportWork.id, metrics: reportMessage.metrics });
    const toolDetails = page.locator('[data-message-id="' + reportWork.assistantMessageId + '"] details.tool-result');
    await until(async () => await toolDetails.count() === reportWork.usage.toolCalls, 'persisted tool details rendered');
    assert.equal(await page.locator('.message.tool .message-content').count(), 0); assert.equal(await page.locator('.message.tool .message-actions').count(), 0);
    assert.equal(await toolDetails.evaluateAll(elements => elements.some(element => element.open)), false);
    assert.equal(await toolDetails.last().isVisible(), false);
    await page.locator('[data-message-id="' + reportWork.assistantMessageId + '"] .reply-process>summary').click();
    await toolDetails.last().locator('summary').click(); await toolDetails.last().locator('pre').waitFor({ state: 'visible' });
    assert.ok((await toolDetails.last().locator('pre').innerText()).includes('validation'));
    await toolDetails.last().locator('summary').click();
    record('Tool receipts stay available in expandable details without duplicate raw JSON bodies or ordinary message actions');
    for (const artifact of reportWork.artifacts) {
      const bytes = await fs.readFile(path.join(data, artifact.relativePath)); assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256); assert.equal(bytes.length, artifact.bytes); assert.equal(artifact.validation.status, 'valid');
      const read = await call('work.artifact.read', { workId: reportWork.id, artifactId: artifact.id }); assert.equal(read.text, bytes.toString('utf8'));
      await fs.writeFile(path.join(evidence, `report-revision-${artifact.revision}.html`), bytes);
    }
    const reportActions = page.locator('[data-message-id="'+reportWork.assistantMessageId+'"] .message-artifacts');
    const latestReport=reportWork.artifacts.reduce((latest,file)=>file.revision>latest.revision?file:latest);
    const revisionButtons=reportActions.getByRole('button',{name:/^预览 工作报告\.html · v\d+$/});
    assert.equal(await revisionButtons.count(),reportWork.artifacts.length);
    await reportActions.getByRole('button',{name:'预览 '+latestReport.name+' · v'+latestReport.revision,exact:true}).click();
    const guest = await readPreview(app,page,'工作报告.html',{heading:'WorkDay API 验收报告',mime:'text/html'});
    const csp = await app.evaluate(async ({webContents},id) => {
      const wc=webContents.fromId(id);
      const response=await wc.session.fetch(wc.getURL(),{method:'HEAD'});
      return response.headers.get('content-security-policy');
    },guest.id);
    assert.ok(csp.includes("default-src 'none'"));
    const preview = page.getByRole('region',{name:'浏览器与文件预览'});
    await page.screenshot({ path: path.join(output, 'real-artifact-preview.png'), animations: 'disabled' });
    await preview.getByRole('button', { name: '打开文件', exact: true }).click();
    await until(async () => (await app.evaluate(() => globalThis.__coworkApiCapture.opened.length)) > 0, 'real shell open boundary reached');
    const opened = await app.evaluate(() => globalThis.__coworkApiCapture.opened); assert.equal(opened.at(-1).sha256, latestReport.sha256);
    await preview.getByRole('button', { name: '打开所在目录', exact: true }).click();
    await until(async () => await app.evaluate(() => globalThis.__coworkApiCapture.opened.at(-1)?.directory), 'managed artifact directory open');
    await preview.getByRole('button', { name: '收起浏览器', exact: true }).click();
    await reportActions.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'real-work-light.png'), animations: 'disabled' });
    record('Real dual-protocol model/tool loops produced two verified disk HTML versions; graph event IDs/rounds and 18 model calls match the published graph; Review reads actual files without author-private state or write tools');

    const pauseChat = await call('conversations.create', { title: 'API 暂停补充验收', projectId: project.id, date: null, model: authorModel });
    await sendViaUI(pauseChat, '读取待办后整理摘要 [E2E_PAUSE]', standardRef, authorModel);
    await until(() => mock.control.pauseHeld, 'delayed real HTTP request'); const beforePause = await readWork(pauseChat.id);
    assert.equal(await page.getByRole('region', { name: 'Cowork 工作状态' }).count(), 0);
    const composer = page.locator('.composer-footer');
    await composer.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '暂停生成', exact: true }).click();
    await composer.getByRole('button', { name: '继续生成', exact: true }).waitFor();
    const supplement=page.getByRole('textbox', { name: '消息输入', exact: true });
    await supplement.fill('也列出逾期事项');
    await supplement.press('Enter');
    const queue=page.getByRole('region',{name:'待发送消息',exact:true});
    await queue.getByRole('button',{name:'引导：也列出逾期事项',exact:true}).click();
    await queue.waitFor({state:'hidden'});
    await page.locator('.message.user.work-guidance .message-content').filter({hasText:'也列出逾期事项'}).waitFor();
    await until(async () => (await readWork(pauseChat.id)).inbox.length === 1, 'steer persisted');
    const paused = await readWork(pauseChat.id); assert.equal(paused.id, beforePause.id); assert.match(paused.inbox[0].id, /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i);
    assert.equal(paused.status,'paused','Steering must not resume a paused job');
    await composer.getByRole('button', { name: '继续生成', exact: true }).click();
    await until(async () => (await readWork(pauseChat.id)).epoch > paused.epoch, 'resume committed a new work epoch');
    const resumed = await settled(pauseChat.id);
    assert.equal(resumed.id, beforePause.id); assert.equal(resumed.requestId, beforePause.requestId); assert.equal(resumed.inbox[0].applied, true); assert.equal((await call('work.list', { conversationId: pauseChat.id })).length, 1);
    assert.equal((await call('conversations.history', { id: pauseChat.id })).filter(message => message.role === 'user').length, 1);
    assert.equal(resumed.usage.toolCalls, 2); assert.equal(resumed.usage.modelCalls, 4);
    assert.equal(resumed.usage.inputTokens, 3 * 13); assert.equal(resumed.usage.outputTokens, 3 * 7);
    const resumedMessage = (await call('conversations.history', { id: pauseChat.id })).find(message => message.id === resumed.assistantMessageId);
    assert.equal(resumedMessage.metrics.rounds, 1); assert.equal(resumedMessage.metrics.completedRounds, 1); assert.equal(resumedMessage.metrics.usage.totalTokens, 20); assert.equal(resumedMessage.metrics.reportedRounds.totalTokens, 1);
    evidenceMetrics.push({ scenario: 'pause-resume', workId: resumed.id, metrics: resumedMessage.metrics, cumulativeWorkUsage: resumed.usage });
    const stopChat = await call('conversations.create', { title: 'API 停止验收', projectId: null, date: null, model: authorModel });
    await sendViaUI(stopChat, '等待停止 [E2E_STOP]', standardRef, authorModel); await until(() => mock.control.stopHeld, 'stop delayed request');
    await page.locator('.composer-footer').getByRole('button', { name: '停止', exact: true }).click(); await until(async () => (await readWork(stopChat.id)).status === 'stopped', 'work stopped');
    evidenceWorks.push(await readWork(stopChat.id)); await page.getByRole('button', { name: '发送消息', exact: true }).waitFor();
    record('Real delayed HTTP pause -> UI steer UUID -> resume kept one work/request/user message and one system entry plus one task receipt; stop terminated another in-flight request');

    const ccChat = await call('conversations.create', { title: 'API Chat 多轮验收', projectId: null, date: null, model: reviewModel });
    await sendViaUI(ccChat, '读取时间并回答 [E2E_CHAT]', standardRef, reviewModel); await settled(ccChat.id);
    await sendViaUI(ccChat, '接着上一轮读取时间 [E2E_FOLLOWUP]', standardRef, reviewModel); await settled(ccChat.id);
    assert.ok(mock.requests.filter(request => request.kind === 'CHAT' || request.kind === 'FOLLOWUP').every(request => request.protocol === 'chat-completions'));
    assert.deepEqual(mock.requests.filter(request=>request.kind === 'CHAT' || request.kind === 'FOLLOWUP').map(request=>request.kind), ['CHAT','CHAT','CHAT','FOLLOWUP','FOLLOWUP']);
    const followup = mock.requests.find(request => request.kind === 'FOLLOWUP'); assert.ok(JSON.stringify(followup.body).includes('直接 API 工具往返完成。'));
    record('Chat Completions completed native tool pairing and a second ordinary conversation turn from visible history');

    const schedule = await call('schedules.save', { name: 'API 固定 v1 计划', prompt: '执行固定版本的工作 [E2E_SCHEDULE]', projectId: null, model: authorModel, context: emptyContext(), spec: { kind: 'once', date: '2099-01-01', time: '09:00', timezone: 'Asia/Shanghai' }, harness: ref1 });
    const editedGraph = structuredClone(version1.graph); editedGraph.nodes[0].iterations = 1;
    await publishDraft({ id: custom.id, expectedVersion: custom.version, name: custom.name, description: custom.description, graph: editedGraph });
    await openConversationFlows(page); await page.getByRole('button', { name: /API 双轮独立评审 自定义/ }).click();
    const latest = await call('harness.get', { id: custom.id }); assert.equal(latest.versions.at(-1).version, 2); assert.equal(latest.versions.at(-1).graph.nodes[0].iterations, 1); assert.deepEqual((await call('work.get', { id: reportWork.id })).harness.ref, ref1);
    const run = await call('schedules.run', { id: schedule.id, triggerId: randomUUID() }); let scheduleRun;
    await until(async () => { scheduleRun = (await call('schedules.runs', { id: schedule.id })).find(item => item.id === run.id); return scheduleRun.status !== 'running'; }, 'schedule run completed'); assert.equal(scheduleRun.status, 'success', JSON.stringify(scheduleRun));
    const scheduledWork = await settled(scheduleRun.conversationId); assert.deepEqual(scheduledWork.harness.ref, ref1); assert.equal(scheduledWork.harness.graph.nodes[0].iterations, 2);
    assert.equal(scheduledWork.events.filter(event => event.type === 'node_completed' && event.nodeId === author.id).length, 2);
    record('Real schedule stayed fixed to Harness v1/two rounds after UI published v2/one round');

    const imageSource = await call('sources.save', { name: '合成生图配置', baseUrl: mock.url, protocol: 'responses', models: [{ id: 'image-primary', name: '图片主模型', supportsTools: false, supportsChat: false }, { id: 'image-fallback', name: '图片备选模型', supportsTools: false, supportsChat: false }] });
    await call('sources.imageModels', { id: imageSource.id, expectedVersion: imageSource.version, imageModelIds: ['image-primary', 'image-fallback'] });
    const imagePolicy = { primary: { sourceId: imageSource.id, modelId: 'image-primary' }, fallback: { sourceId: imageSource.id, modelId: 'image-fallback' } }; await call('settings.imageGeneration', imagePolicy);
    await nav('设置').click(); await page.getByRole('tab', { name: '生图', exact: true }).click(); assert.equal(await page.getByRole('combobox', { name: '默认生图模型', exact: true }).inputValue(), '图片主模型'); assert.equal(await page.getByRole('combobox', { name: '备选生图模型', exact: true }).inputValue(), '图片备选模型'); assert.deepEqual((await call('state.get')).imageGeneration, imagePolicy);
    record('Existing primary/fallback image preferences persist and render on the real service; no image generation is invoked by this UI smoke');

    await setFixtureTheme(page, 'custom'); await nav('设置').click(); await page.getByRole('tab', { name: '系统', exact: true }).click();
    await page.getByText('更多外观设置', { exact: true }).click();
    for (const [label, value] of Object.entries({ 工作台底色: '#101823', 面板色: '#17202d', 正文色: '#edf2f7', 次级文字色: '#aab9ce', 强调色: '#91baff', 边框色: '#405168', 事项卡片色: '#243349' })) await page.getByRole('textbox', { name: label, exact: true }).fill(value);
    await page.getByRole('button', { name: '应用', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.fromId(globalThis.__coworkApiCapture.windowId).setSize(660, 620)); await page.waitForFunction(() => innerWidth === 660);
    await openConversation(reportChat); await reportActions.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false); await page.screenshot({ path: path.join(output, 'real-work-dark-narrow.png'), animations: 'disabled' });
    record('Actual completed work and sandboxed artifact preview render in light desktop and dark 660×620 without viewport overflow');
    const probe = await app.evaluate(() => globalThis.__coworkNoCodex), capture = await app.evaluate(() => globalThis.__coworkApiCapture);
    assert.deepEqual(probe.blocked, []); assert.deepEqual(capture.external, []); assert.deepEqual(browserRequests, []); assert.deepEqual(mock.errors, []); assert.deepEqual(pageErrors, []);
    await fs.writeFile(path.join(evidence, 'works.json'), JSON.stringify(evidenceWorks, null, 2));
    await fs.writeFile(path.join(evidence, 'metrics.json'), JSON.stringify(evidenceMetrics, null, 2));
    await fs.writeFile(path.join(evidence, 'requests.json'), JSON.stringify(mock.requests, null, 2));
    const buildAfter = await builtSnapshot(); assert.equal(buildAfter.sha256, buildBefore.sha256, 'Built app changed during E2E; rerun against one fixed build');
    result = { passed: true, buildHash: buildBefore.sha256, stage: process.env.WORKDAY_E2E_STAGE ?? 'final', checks, realRuntimeAcceptance: true, ipcReplacement: false, modelProvider: 'local HTTP synthetic responses', realVendorTested: false, personalData: false, modelRequests: mock.requests.length, noCodexProbe: probe, capturedOpen: capture.opened, shellOpenBoundary: 'real IPC/path/hash validated; native shell launch captured, no OS application opened', browserRequests, pageErrors, mockErrors: mock.errors };
  } catch (error) {
    result = { passed: false, checks, error: String(error), pageErrors, mockErrors: mock?.errors ?? [] };
    if (page && !page.isClosed()) { await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); const state = await page.evaluate(() => window.workday.call('state.get', {})).catch(() => null); await fs.writeFile(path.join(evidence, 'failure-state.json'), JSON.stringify(state, null, 2)); }
    if (mock) await fs.writeFile(path.join(evidence, 'requests.json'), JSON.stringify(mock.requests, null, 2));
    throw error;
  } finally {
    if (app) await app.close(); if (mock) await mock.close();
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({ ...result, finishedAt: new Date().toISOString() }, null, 2));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
