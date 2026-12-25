const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { checkCatalogLayout } = require('../fixtures/catalog-list-fixture.cjs');

async function verify() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright/catalog-pages', executable ? 'stage' : 'source');
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-catalog-'));
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  await fs.mkdir(output, { recursive: true });
  const app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'), args: executable ? [] : [root], env }, { credentials: true, mockHolidays: true });
  try {
    const page = await getMainFixturePage(app);
    const window = await app.browserWindow(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const nav = page.getByRole('navigation', { name: '全局导航' });
    const call = (op, payload) => page.evaluate(async ({ op, payload }) => {
      const response = await window.workday.call(op, payload);
      if (!response.ok) throw Error(response.error.message);
      return response.value;
    }, { op, payload });
    const source = await call('sources.save', { name: '本地验收模型', baseUrl: 'http://127.0.0.1:1/v1', models: [{ id: 'local', name: '本地模型', supportsTools: false }] });
    const schedules = ['今日待办', '今日回顾', '每周项目复盘', '整理会议纪要'];
    const prompt = '读取本周的工作记录，整理已完成的事项和需要跟进的问题。';
    await call('skills.save', { name: '设计评审', description: '整理评审材料与会议结论。', content: '仅供界面验证。' });
    await call('skills.save', { name: '简报', description: '生成摘要。', content: '仅供界面验证。' });
    for (const [index, name] of schedules.entries()) {
      const spec = index < 2 ? { kind: 'daily', time: index === 1 ? '18:00' : '08:00' } : { kind: 'weekly', weekday: index === 2 ? 5 : 1, time: '16:30' };
      const schedule = await call('schedules.save', { name, prompt, projectId: null, model: { sourceId: source.id, modelId: 'local' }, context: { date: null, taskIds: [], knowledgeRefs: [], skillRef: null, mcpRefs: [] }, spec: { ...spec, timezone: 'Asia/Shanghai' } });
      assert.equal(schedule.enabled, false);
    }
    const pages = [
      { title: '定时任务', slug: 'schedules', name: schedules[0], detailText: prompt },
    ];
    const measurements = [];
    const hoverFrame = async (item, name) => {
      await item.hover();
      assert.ok(await item.evaluate(el => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
      await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
      await page.mouse.move(0, 0);
    };
    for (const [theme, width, density] of [['mono', 1320, 'compact'], ['dark', 1320, 'standard'], ['mono', 660, 'compact']]) {
      await window.evaluate((w, width) => w.setSize(width, 820), width);
      await setFixtureTheme(page, theme, density);
      const prefix = theme + '-' + width;
      await nav.getByRole('button', { name: '工作流', exact: true }).click();
      const flows = page.locator('.harness-catalog-item');
      await flows.nth(1).waitFor();
      await hoverFrame(flows.nth(1), prefix + '-flows-hover');
      assert.ok(await page.locator('.harness-catalog').evaluate(el => {
        if (el.querySelector('[role=combobox],select')) return false;
        const [selected, next] = [...el.querySelectorAll('.harness-catalog-item')];
        const a = selected.getBoundingClientRect(), b = next.getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(el).getPropertyValue('--space-6'));
        const distance = innerWidth <= 760 ? b.left - a.right : b.top - a.bottom;
        return selected.classList.contains('selected') && Math.abs(a.top - el.getBoundingClientRect().top) <= 1 &&
          Math.abs(distance - gap) <= 1;
      }), 'Start with the first workflow and keep the same item gap in both layouts');
      await nav.getByRole('button', { name: '插件', exact: true }).click();
      await page.getByRole('tab', { name: 'Skill', exact: true }).click();
      measurements.push({ title: 'Skill', theme, width, density,
        layout: await checkCatalogLayout(page.getByRole('list', { name: 'Skill 列表' })) });
      const original = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: '查看 设计评审', exact: true }) });
      await hoverFrame(original, prefix + '-skills-hover');
      await original.getByRole('button', { name: '更多操作 设计评审', exact: true }).press('Enter');
      await page.getByRole('menuitem', { name: '查看 / 编辑', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      for (const { title, slug, name, detailText } of pages) {
        await nav.getByRole('button', { name: title, exact: true }).click();
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        await page.mouse.move(0, 0);
        const rows = page.locator('.page .plugin-list .plugin-list-item');
        const total = await rows.count();
        const surface = await page.locator('.workspace-surface').boundingBox();
        const list = total ? await page.locator('.page .plugin-list').boundingBox() : null;
        const clip = list ? { ...surface, height: Math.min(surface.height, Math.ceil(list.y + list.height - surface.y + 24)) } : surface;
        await page.screenshot({ path: path.join(output, prefix + '-' + slug + '.png'), clip, animations: 'disabled' });
        await hoverFrame(rows.first(), prefix + '-' + slug + '-hover');
        if (total !== 4) { errors.push(title + ' compact items: expected 4, got ' + total); continue; }
        const layout = await checkCatalogLayout(page.locator('.page .schedule-list'));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
        const labels = ['编辑绑定', '立即运行', '启用', '运行记录'];
        for (const item of await rows.all()) {
          const summary = item.getByRole('button', { name: /^查看 / });
          assert.match(await summary.innerText(), /已暂停/, 'Schedules show a state label beside the icon');
          const status = summary.getByRole('img', { name: '已暂停', exact: true });
          assert.ok(await status.isVisible(), 'The paused icon has an accessible name');
          for (const label of labels) {
            const action = item.getByRole('button', { name: label, exact: true });
            assert.ok(await action.isVisible(), label + ' is visible on the card before hover');
            assert.equal((await action.innerText()).trim(), '', label + ' has no visible text');
            assert.equal(await action.locator('svg').count(), 1, label + ' shows one icon');
            assert.ok(await action.evaluate(button => {
              const rect = button.getBoundingClientRect();
              const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
              return button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && button.contains(hit);
            }), label + ' is unobscured');
          }
          assert.equal(await item.getByRole('button', { name: /^更多操作/ }).count(), 0);
        }
        const row = rows.filter({ has: page.getByRole('button', { name: '查看 ' + name, exact: true }) });
        await row.getByRole('button', { name: '查看 ' + name, exact: true }).hover();
        const summaryHint = page.getByRole('tooltip').filter({ hasText: '已暂停' });
        await summaryHint.waitFor();
        await page.mouse.move(0, 0);
        await summaryHint.waitFor({ state: 'hidden' });
        for (const label of labels) {
          const action = row.getByRole('button', { name: label, exact: true });
          const hint = page.getByRole('tooltip', { name: label, exact: true });
          await action.hover();
          await hint.waitFor();
          await page.mouse.move(0, 0);
          await hint.waitFor({ state: 'hidden' });
        }
        await row.getByRole('button', { name: '查看 ' + name, exact: true }).focus();
        for (const label of labels) {
          await page.keyboard.press('Tab');
          const action = row.getByRole('button', { name: label, exact: true });
          assert.ok(await action.evaluate(button => button === document.activeElement), label + ' receives keyboard focus');
          await page.getByRole('tooltip', { name: label, exact: true }).waitFor();
        }
        await row.getByRole('button', { name: '运行记录', exact: true }).press('Enter');
        const history = page.getByRole('dialog', { name: name + ' · 运行记录', exact: true });
        await history.waitFor();
        await page.keyboard.press('Escape');
        await history.waitFor({ state: 'hidden' });
        await row.getByRole('button', { name: '查看 ' + name, exact: true }).press('Enter');
        const detail = page.locator('.page .plugin-detail-page');
        await detail.getByRole('heading', { name, exact: true }).waitFor();
        await detail.getByText(detailText, { exact: false }).last().waitFor();
        if (title === '定时任务') assert.equal(await detail.getByText('下次执行', { exact: true }).count(), 0);
        assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await page.locator('.workspace-surface').screenshot({ path: path.join(output, prefix + '-' + slug + '-detail.png'), animations: 'disabled' });
        await detail.getByRole('button', { name: '返回' + title, exact: true }).click();
        await rows.first().waitFor();
        measurements.push({ title, theme, width, density, layout });
      }
    }
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(measurements, null, 2));
    console.log(JSON.stringify(measurements));
  } finally {
    await app.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
