const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { createMockServer } = require('../fixtures/mock-model.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-distillation-'));
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright', executable ? 'distillation-stage' : 'distillation-source');
  const projectFact = '复核后确认，批次号可以识别重复付款。';
  const firstAction = '我先按批次分组，再核对金额。';
  const correction = '我只在批次金额不一致时查原始凭证。';
  const suggestion = '我建议向所有人发送每张凭证。';
  const failures = [];
  let rejectOnce = true;
  const mock = createMockServer({ onError: error => failures.push(error.message), respond: ({ user, body }) => {
    if (body.tools?.length) return { text: suggestion };
    const { sources } = JSON.parse(user);
    const sourceFor = quote => {
      const source = sources.find(s => s.role === 'user' && s.text.includes(quote));
      assert.ok(source, quote);
      return { messageId: source.messageId, quote };
    };
    const corrected = sources.some(s => s.role === 'user' && s.text.includes(correction));
    if (corrected && rejectOnce) { rejectOnce = false; return { text: '模拟上游响应格式错误' }; }
    const steps = [{ text: firstAction, evidence: [sourceFor(firstAction)] }];
    if (corrected) steps.push({ text: correction, evidence: [sourceFor(correction)] });
    return { text: JSON.stringify([
      { kind: 'projectExperience', title: '重复付款识别', steps: [{ text: projectFact, evidence: [sourceFor(projectFact)] }] },
      { kind: 'workflow', title: '批次对账', steps }
    ]) };
  }});
  await new Promise((resolve, reject) => mock.server.once('error', reject).listen(0, '127.0.0.1', resolve));
  let app;
  try {
    await fs.mkdir(output, { recursive: true });
    const env = { ...process.env, WORKDAY_DATA_DIR: data };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'),
      args: executable ? [] : [root], env }, { mockHolidays: true, credentials: true });
    const page = await getMainFixturePage(app);
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const call = (operation, input) => page.evaluate(async ({ operation, input }) => {
      const r = await window.workday.call(operation, input);
      if (!r.ok) throw Error(r.error.message);
      return r.value;
    }, { operation, input });
    const directory = path.join(data, 'fixture-project');
    await fs.mkdir(directory);
    const project = await call('projects.save', { name: '合成对账项目', directory, description: '' });
    const source = await call('sources.save', { name: '本地验收模型', baseUrl: 'http://127.0.0.1:' + mock.server.address().port + '/v1',
      models: [{ id: 'workday-mock', name: '合成模型', supportsTools: true }] });
    const model = { sourceId: source.id, modelId: 'workday-mock' };
    const chat = await call('conversations.create', { title: '合成对账会话', projectId: project.id, date: null, model });
    const send = text => call('chat.send', { conversationId: chat.id, model, text,
      context: { date: null, taskIds: [], knowledgeRefs: [], skillRef: null, mcpRefs: [] } });
    const waitForIdle = async predicate => {
      const until = Date.now() + 20000;
      let events = [];
      do {
        const state = await call('state.get', {});
        const conversation = state.conversations.find(c => c.id === chat.id);
        events = state.workSessions.filter(w => w.conversationId === chat.id).flatMap(w => w.events.map(e => e.type));
        if (!conversation.activeRequestId && predicate(state, events)) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < until);
      throw Error('Synthetic chat did not reach expected state: ' + JSON.stringify({events, failures}));
    };
    await send(projectFact + firstAction);
    await waitForIdle(state => state.distillations?.filter(e => e.conversationId === chat.id).length === 2);
    await send(correction);
    await waitForIdle((_, events) => events.includes('memory_failed'));
    const nav = page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: '知识库', exact: true });
    await nav.click();
    const projectTab = page.getByRole('tab', { name: /^项目经验\s*1$/ });
    const flowTab = page.getByRole('tab', { name: /^我的工作链路\s*1$/ });
    const projectSection = page.getByRole('tabpanel', { name: /^项目经验/ });
    const flowSection = page.getByRole('tabpanel', { name: /^我的工作链路/ });
    await page.getByRole('tab', { name: /^我的资料\s*0$/, selected: true }).waitFor();
    assert.equal(await page.getByRole('tab').count(), 3);
    await projectTab.click();
    await projectSection.getByRole('heading', { name: '重复付款识别' }).waitFor();
    await flowTab.click();
    await flowSection.getByRole('heading', { name: '批次对账' }).waitFor();
    const home = page.locator('.knowledge-page');
    for (const [role, name] of [['button', '从已有对话提炼'], ['textbox', '搜索知识库'], ['combobox', '项目范围'], ['checkbox', '自动沉淀']]) {
      assert.equal(await home.getByRole(role, { name, exact: true }).count(), 0);
    }
    const rebuild = () => call('knowledge.rebuild', { conversationId: chat.id });
    assert.deepEqual(await rebuild(), { processed: 2, skipped: 0, failed: 0, findings: 2 });
    await flowSection.getByRole('listitem').filter({ hasText: correction }).waitFor();
    assert.deepEqual(await rebuild(), { processed: 0, skipped: 2, failed: 0, findings: 0 });
    assert.equal(await home.getByRole('status').count(), 0);
    const entries = (await call('state.get', {})).distillations.filter(e => e.conversationId === chat.id);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.find(e => e.kind === 'workflow').steps.map(s => s.text), [firstAction, correction]);
    assert.ok(!JSON.stringify(entries).includes(suggestion));
    const appWindow = await app.browserWindow(page);
    for (const [width, theme] of [[1120, 'dark'], [660, 'mono']]) {
      await appWindow.evaluate((w, size) => w.setContentSize(size, 760), width);
      await page.waitForFunction(width => innerWidth === width, width);
      await setFixtureTheme(page, theme);
      await nav.click();
      for (const [tab, section] of [[projectTab, projectSection], [flowTab, flowSection]]) {
        await tab.click();
        await section.locator('article').waitFor();
        assert.equal(await home.getByRole('tabpanel').count(), 1);
        assert.ok(await section.evaluate(el => {
          const r = el.getBoundingClientRect(), list = el.closest('.knowledge-page').querySelector('.tabs').getBoundingClientRect();
          return Math.abs(r.left - list.left) <= 1 && Math.abs(r.right - list.right) <= 1 &&
            r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
        }), 'Each collection should fill the available width');
      }
      await page.locator('.workspace-surface').screenshot({ path: path.join(output, theme + '-knowledge.png') });
    }
    await flowSection.locator('summary').click();
    const quote = flowSection.locator('blockquote').filter({ hasText: correction });
    await quote.waitFor();
    const messageId = entries.find(e => e.kind === 'workflow').steps[1].evidence[0].messageId;
    await quote.locator('..').getByRole('button', { name: '定位原话' }).click();
    await page.waitForFunction(id => document.activeElement?.id === 'message-' + id, messageId);
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
    console.log('Passed: three sibling tabs, no manual toolbar or receipt, automatic capture, cross-turn correction, assistant exclusion, API retry and idempotence, source navigation, narrow and wide themed layouts.');
  } finally {
    if (app) await app.close();
    mock.server.closeAllConnections();
    await new Promise(resolve => mock.server.close(resolve));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
