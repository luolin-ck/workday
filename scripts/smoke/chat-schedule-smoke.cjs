const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { getMainFixturePage, launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { createMockServer } = require('../fixtures/mock-model.cjs');
const { toolOutput } = require('../fixtures/mock-responses.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..'), executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/chat-schedule', executable ? 'stage' : 'source');
  await fs.mkdir(output, { recursive: true });
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-chat-schedule-'));
  const name = '合成晨间摘要', prompt = '总结当天的待办事项', timezone = 'Asia/Shanghai';
  // Keep the synthetic task safely away from its first scheduled minute even on a morning rerun.
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit' }).format(new Date());
  const time = hour === '08' ? '11:00' : '09:00';
  const spec = { kind: 'daily', time, timezone };
  const text = '请创建定时任务「' + name + '」，每天早上' + (time === '09:00' ? '九' : '十一') + '点（北京时间）' + prompt + '。';
  const tool = 'workday_schedule_create', receipts = [], seenTools = new Set();
  const beforeTime = '我先确认本地时间。', beforeSave = '时间已确认，接下来保存晨间摘要。';
  const finalText = '晨间摘要已启用，每天北京时间 ' + time + ' 汇总当天待办。';
  let release;
  const beforeFinal = new Promise(resolve => { release = resolve; });
  const mock = createMockServer({ respond: async ({ body }) => {
    for (const definition of body.tools || []) seenTools.add(definition.name);
    const previous = (body.input || []).find(item => item.type === 'function_call' && item.name === tool);
    const result = previous && body.input.find(item => item.type === 'function_call_output' && item.call_id === previous.call_id);
    if (result) {
      receipts.push(JSON.parse(toolOutput(result)));
      await beforeFinal;
      return { text: finalText };
    }
    if (body.tools?.some(definition => definition.name === tool)) {
      if (!body.input.some(item => item.type === 'function_call' && item.name === 'workday_time'))
        return { text: beforeTime, tool: { name: 'workday_time', args: {} } };
      return { text: beforeSave, tool: { name: tool, args: { name, prompt, spec } } };
    }
    return { text: '本轮没有可用的定时任务创建工具。' };
  } });
  let app, page, scheduleCount = 0;
  try {
    await new Promise((resolve, reject) => mock.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, WORKDAY_DATA_DIR: data };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'), args: executable ? [] : [root], env }, { mockHolidays: true });
    page = await getMainFixturePage(app);
    const nav = page.getByRole('navigation', { name: '全局导航' });
    await nav.waitFor();
    const call = (op, input = {}) => page.evaluate(async ({ op, input }) => {
      const result = await window.workday.call(op, input);
      if (!result.ok) throw Error(result.error.message);
      return result.value;
    }, { op, input });
    const source = await call('sources.save', { name: '回环模型', baseUrl: 'http://127.0.0.1:' + mock.server.address().port + '/v1',
      models: [{ id: 'workday-mock', name: '合成模型', supportsTools: true }] });
    const model = { sourceId: source.id, modelId: 'workday-mock' };
    await call('settings.defaultModel', { model });
    await nav.getByRole('button', { name: '项目', exact: true }).click();
    await page.getByRole('button', { name: '新建聊天', exact: true }).click();
    const picker = page.locator('.composer-footer').getByRole('combobox', { name: '选择工作流', exact: true });
    assert.equal(await picker.inputValue() || await picker.getAttribute('placeholder'), '普通聊天');
    assert.equal((await call('state.get')).schedules.length, 0);
    await page.getByRole('textbox', { name: '消息输入', exact: true }).fill(text);
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const log = page.getByRole('log', { name:'对话记录' });
    const reply = log.locator('article.assistant');
    const savedLabel = '已创建定时任务 · ' + name;
    const processToggle = reply.locator('.reply-process>summary');
    const lines = () => reply.locator('.reply-flow>.message-content,.activity-log>.model-activity-text,.activity-log>.tool-result>summary').allTextContents();
    const expected = [beforeTime,'已查询本地时间',beforeSave,savedLabel];
    await processToggle.filter({hasText:'2 次工具调用'}).waitFor({timeout:30000});
    assert.equal(await reply.locator('.activity-log').isVisible(),false);
    await processToggle.press('Enter');
    await reply.getByText(savedLabel, {exact:true}).waitFor();
    assert.deepEqual((await lines()).slice(-4),expected);
    assert.equal(await log.locator('article.tool').count(),0);
    const details = reply.locator('details.tool-result').filter({has:page.getByText(savedLabel,{exact:true})});
    await details.locator('summary').press('Enter');
    await details.locator('pre').waitFor();
    assert.match(await details.locator('pre').innerText(),/nextRunAt/);
    await details.locator('summary').press('Enter');
    await page.getByRole('textbox',{name:'消息输入',exact:true}).click();
    await reply.screenshot({path:path.join(output,'inline-running.png'),scale:'css'});
    release();
    await reply.getByText(finalText,{exact:true}).waitFor();
    await reply.getByRole('button',{name:'重新生成',exact:true}).waitFor();
    await reply.locator('.activity-log').waitFor();
    assert.deepEqual((await lines()).slice(-5),[...expected,finalText]);
    await processToggle.click();
    assert.equal(await reply.locator('.activity-log').isVisible(),false);
    await log.locator('.messages-content').screenshot({path:path.join(output,'inline-complete.png'),scale:'css'});
    const state = await call('state.get');
    scheduleCount = state.schedules.length;
    assert.ok(mock.requests.length, 'the chat must reach the loopback model');
    assert.ok(seenTools.has(tool), 'ordinary chat must offer ' + tool + ' on its actual model request');
    assert.equal(scheduleCount, 1, 'one chat request must create exactly one real schedule');
    const schedule = state.schedules[0];
    const receipt = receipts.at(-1);
    assert.equal(receipt?.id, schedule.id, 'the model must see the persisted schedule ID');
    assert.equal(receipt.nextRunAt, schedule.nextRunAt);
    assert.equal(receipt.enabled, true);
    assert.deepEqual(schedule.spec, spec);
    assert.deepEqual(schedule.model, model);
    assert.equal(schedule.projectId, null);
    assert.equal(schedule.name, name);
    assert.equal(schedule.prompt, prompt);
    assert.equal(schedule.enabled, true);
    assert.equal(schedule.status, 'active');
    assert.ok(Date.parse(schedule.nextRunAt) > Date.now());
    assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(schedule.nextRunAt)), time);
    assert.equal(state.runs.length, 0);
    await nav.getByRole('button', { name: '定时任务', exact: true }).click();
    const card = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: '查看 ' + name, exact: true }) });
    await card.getByRole('img', { name: '已启用', exact: true }).waitFor();
    assert.match(await card.textContent(), /每天/);
    await page.screenshot({ path: path.join(output, 'schedule-list.png') });
    await card.getByRole('button', { name: '查看 ' + name, exact: true }).click();
    const detail = page.getByRole('article', { name: name + ' 定时任务详情' });
    assert.ok((await detail.textContent()).includes(timezone));
    await detail.getByRole('button', { name: '返回定时任务', exact: true }).click();
    await page.reload();
    await nav.getByRole('button',{name:'项目',exact:true}).click();
    await page.locator('.conversation-list').getByRole('button',{name:state.conversations[0].title,exact:true}).click();
    await reply.getByText(finalText,{exact:true}).waitFor();
    assert.equal(await processToggle.count(),1);
    assert.equal(await reply.locator('.activity-log').isVisible(),false);
    await processToggle.click();
    assert.deepEqual((await lines()).slice(-5),[...expected,finalText]);
    assert.equal(await log.locator('article.tool').count(),0);
    const window = await app.browserWindow(page);
    await window.evaluate(w => w.setSize(660,800));
    assert.equal(await log.evaluate(el => el.scrollWidth > el.clientWidth + 1),false);
    await reply.screenshot({path:path.join(output,'inline-reopened-narrow.png')});
    await nav.getByRole('button', { name: '定时任务', exact: true }).click();
    await card.waitFor();
    assert.equal((await call('state.get')).schedules[0].id, schedule.id);
    const result = { passed: true, executable: await app.evaluate(() => process.execPath), modelNetwork: 'loopback', scheduleCount, tool, status: schedule.status, spec, nextRunAt: schedule.nextRunAt, runs: state.runs.length };
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, toolNames: [...seenTools], scheduleCount, modelRequests: mock.requests.length, receipts: receipts.length }, null, 2));
    throw error;
  } finally {
    release();
    if (app) await app.close();
    await new Promise(resolve => mock.server.close(resolve));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
