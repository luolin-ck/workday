const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { parseHolidayNotice } = require('../../dist/main/calendar/holidays');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-menubar-holidays-'));
  const executablePath = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const kind = executablePath ? 'stage' : 'source';
  const output = path.join(root, 'output/playwright/menubar-holidays-' + kind);
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(path.join(data, 'holidays'));
  for (const [year, noticePath] of [[2026, '202511/content_7047091.htm'], [2027, '202611/content_7085102.htm']]) {
    const notice = await fs.readFile(path.join(root, 'tests/fixtures/holidays-' + year + '.html'), 'utf8');
    const days = parseHolidayNotice(notice, year);
    const cache = { parserVersion: 1, year, days, queriedAt: new Date().toISOString(),
      sourceTitle: '国务院办公厅关于' + year + '年部分节假日安排的通知',
      sourceUrl: 'https://www.gov.cn/zhengce/zhengceku/' + noticePath };
    await fs.writeFile(path.join(data, 'holidays', year + '.json'), JSON.stringify(cache));
  }
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchWithWeatherFixture(_electron, {
    executablePath: executablePath || require('electron'), args: executablePath ? [] : [root], env,
  }, { mockHolidays: true, meetings: { status: 'ready', meetings: [] } });
  try {
    let popup;
    for (let i = 0; i < 100 && !popup; i++) {
      for (const candidate of app.windows()) {
        if (await candidate.evaluate(() => !!window.workdayMenubar)) popup = candidate;
      }
      if (!popup) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(popup, 'menu bar window');
    popup.setDefaultTimeout(6000);
    const win = await app.browserWindow(popup);
    await win.evaluate(w => { w.show(); w.focus(); w.webContents.send('workday:menubar:invalidate'); });
    const year = popup.getByRole('combobox', { name: '选择年份' });
    await year.selectOption('2026');
    for (let i = 0; i < 12 && await popup.locator('.menubar-month-stepper strong').textContent() !== '12月'; i++) {
      await popup.getByRole('button', { name: '下个月', exact: true }).click();
    }
    assert.equal(await popup.locator('.menubar-month-stepper strong').textContent(), '12月');
    const cell = date => popup.locator('button[data-date="' + date + '"]');
    async function expectMark(date, name, kind) {
      const button = cell(date);
      const mark = button.getByText(kind === 'rest' ? '休' : '班', { exact: true });
      await mark.waitFor();
      const label = await button.getAttribute('aria-label');
      assert.ok(label.includes(name) && label.includes(kind === 'rest' ? '休' : '班'), label);
      assert.equal(await button.getAttribute('data-holiday'), kind);
      const box = await button.boundingBox(), badge = await mark.boundingBox();
      assert.ok(badge.width > 0 && badge.height > 0 && badge.x >= box.x && badge.y >= box.y
        && badge.x + badge.width <= box.x + box.width + 1 && badge.y + badge.height <= box.y + box.height + 1);
    }
    for (const date of ['2027-01-01', '2027-01-02', '2027-01-03']) await expectMark(date, '元旦', 'rest');
    for (const date of ['2026-12-25', '2026-12-26', '2027-01-04']) assert.equal(await cell(date).getAttribute('data-holiday'), null);
    await popup.screenshot({ path: path.join(output, 'december.png') });
    const height = await win.evaluate(w => w.getContentBounds().height);
    await cell('2027-01-01').click();
    await expectMark('2027-01-01', '元旦', 'rest');
    await expectMark('2027-01-31', '春节', 'work');
    await cell('2027-01-31').click();
    await expectMark('2027-01-31', '春节', 'work');
    assert.equal(await cell('2027-01-31').getAttribute('aria-pressed'), 'true');
    await popup.screenshot({ path: path.join(output, 'january.png') });
    assert.equal(await win.evaluate(w => w.getContentBounds().height), height);
    await popup.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('workday-appearance', 1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('appearance', 'readwrite');
        tx.objectStore('appearance').put({ schemaVersion: 1, theme: 'custom', density: 'standard',
          custom: { canvas: '#101820', surface: '#18222d', text: '#f4f7fa', muted: '#b5c3cf', accent: '#b2dfdb' }, background: null }, 'current');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    }));
    await win.evaluate(w => w.webContents.send('workday:menubar:invalidate'));
    await popup.waitForFunction(() => document.documentElement.dataset.theme === 'custom');
    await expectMark('2027-01-01', '元旦', 'rest');
    await expectMark('2027-01-31', '春节', 'work');
    await popup.screenshot({ path: path.join(output, 'january-dark.png') });
    const result = { crossYear: true, officialRestAndWork: true, ordinaryWeekendUnmarked: true, darkTheme: true, height };
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    console.log(result);
  } finally { await app.close(); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
