// Measure native scrolling in a settled transcript, without streaming text or contacting a model.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const executablePath = process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-scroll-')));
  let app;
  try {
    const env = { ...process.env, WORKDAY_DATA_DIR: data };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, {
      executablePath, args: process.env.WORKDAY_ELECTRON_EXECUTABLE ? [] : [path.resolve(__dirname, '../..')], env
    }, { mockHolidays: true, credentials: true, meetings: { status: 'ready', meetings: [] } });
    await app.firstWindow();
    let page;
    for (let i = 0; i < 150 && !page; i++) {
      for (const win of app.windows()) if (await win.evaluate(() => !!window.workday?.call).catch(() => false)) { page = win; break; }
      if (!page) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(page, 'Missing main window');
    const mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(win => { win.setContentSize(1280, 800); win.show(); win.focus(); win.webContents.setBackgroundThrottling(false); });
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
    const call = async (op, input) => {
      const result = await page.evaluate(([op, input]) => window.workday.call(op, input), [op, input]);
      assert.ok(result.ok, result.error?.message);
      return result.value;
    };
    const source = await call('sources.save', { name: 'Scroll fixture', baseUrl: 'http://127.0.0.1:1/v1', models: [{ id: 'test', name: 'test', supportsTools: false }] });
    const chat = await call('conversations.create', { title: '手动滚动验证', projectId: null, date: null, model: { sourceId: source.id, modelId: 'test' } });
    const messages = Array.from({ length: 64 }, (_, i) => {
      const user = { id: randomUUID(), requestId: randomUUID(), conversationId: chat.id, role: 'user', createdAt: new Date(i * 1000).toISOString(), status: 'complete', content: '问题 ' + i };
      return [user, { ...user, id: randomUUID(), role: 'assistant', replyToMessageId: user.id, content: '## 说明 ' + i + '\n\n- **第一点**\n- 第二点\n\n| 部分 | 状态 |\n| --- | --- |\n| 示例 | 正常 |' }];
    }).flat();
    await app.evaluate(({ app, ipcMain }, { id, messages, data }) => {
      if (app.getPath('userData') !== data) throw Error('Unexpected data path');
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => op === 'conversations.history' && input.id === id ? {ok:true, value:messages} : original(event, op, input));
    }, { id: chat.id, messages, data });
    await page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.conversation-list').getByRole('button', { name: chat.title, exact: true }).click();
    const log = page.getByRole('log', { name: '对话记录' });
    await log.locator('article').nth(messages.length - 1).waitFor({ state: 'attached' });
    await page.bringToFront();
    await log.evaluate(el => { el.scrollTop = el.scrollHeight / 2; });
    await page.waitForTimeout(650);
    const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus());
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const box = await log.boundingBox();
    const gesture = { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2), speed: 2400, gestureSourceType: 'mouse', preventFling: true };
    const start = await log.evaluate(el => {
      const sample = window.scrollSample = { frames: [], scans: 0, events: 0, active: true };
      const query = el.querySelectorAll;
      el.querySelectorAll = function(selector) { if (selector === '.message.user') sample.scans++; return query.call(this, selector); };
      el.addEventListener('scroll', () => { sample.events++; }, { passive: true });
      let last;
      function tick(now) { if (!sample.active) return; if (last) sample.frames.push(now - last); last = now; requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
      return el.scrollTop;
    });
    const before = await metrics();
    const distances = [];
    let last = start;
    for (const yDistance of [4800, -4800]) {
      await cdp.send('Input.synthesizeScrollGesture', { ...gesture, yDistance });
      const top = await log.evaluate(el => el.scrollTop);
      distances.push(Math.round(top - last));
      last = top;
    }
    const after = await metrics();
    const sample = await page.evaluate(() => {
      const s = window.scrollSample;
      s.active = false;
      const frames = s.frames.slice(1).sort((a, b) => a - b);
      return { scrollEvents:s.events, fullHistoryScans:s.scans, frames:frames.length, p95FrameMs:Math.round(frames[Math.floor(frames.length * .95)]), framesOver50ms:frames.filter(ms => ms > 50).length };
    });
    console.log(JSON.stringify({ messages:messages.length, distances, gpuCompositing:gpu.gpu_compositing, rasterization:gpu.rasterization, ...sample, scriptMs:Math.round((after.ScriptDuration-before.ScriptDuration)*1000), layoutMs:Math.round((after.LayoutDuration-before.LayoutDuration)*1000) }));
    assert.ok(distances[0] < -4500 && distances[1] > 4500, 'Both gestures must move the transcript');
    assert.ok(sample.frames > 0 && sample.scrollEvents > 0);
    await page.getByRole('button', { name: '滚动到底部', exact: true }).click();
    assert.ok(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight < 4));
    const rail = page.getByRole('navigation', { name: '对话快速跳转' });
    await rail.getByRole('button').nth(4).click();
    const originalTop = await log.evaluate(el => el.scrollTop);
    const target = log.locator('article').nth(8);
    assert.ok(await target.evaluate(el => el === document.activeElement));
    const requestId = randomUUID();
    await mainWindow.evaluate((win, { conversationId, requestId }) => {
      win.webContents.send('workday:event', { type:'chatStarted', conversationId, requestId });
      win.webContents.send('workday:event', { type:'chatDelta', conversationId, requestId, text:'scroll fixture response' });
    }, { conversationId:chat.id, requestId });
    await log.locator('article').filter({hasText:'scroll fixture response'}).waitFor({state:'attached'});
    assert.ok(Math.abs((await log.evaluate(el => el.scrollTop)) - originalTop) < 3, 'Streaming moved the reader');
    assert.equal(sample.fullHistoryScans, 0, 'Manual scrolling must not search the entire transcript on every event');
    if (process.env.WORKDAY_SCROLL_EXPECT_GPU === '1') assert.match(gpu.gpu_compositing, /^enabled/);
  } finally { if (app) await app.close(); await fs.rm(data, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
