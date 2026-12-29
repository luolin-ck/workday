const { chooseTheme } = require('../fixtures/appearance-fixture.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { getMainFixturePage, launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..'), kind = process.env.WORKDAY_ELECTRON_EXECUTABLE ? 'packaged' : 'source';
  const data = path.join(root, 'test-data', 'weather-' + kind), output = path.join(root, 'output', 'playwright', 'weather-' + kind);
  await fs.rm(data, { recursive: true, force: true }); await fs.mkdir(data, { recursive: true }); await fs.mkdir(output, { recursive: true });
  await fs.rm(path.join(output, 'result.json'), { force: true });
  await fs.rm(path.join(output, 'failure.png'), { force: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const add = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  const checks = [], errors = [], illustrations = []; let app, page, versions, executable;
  async function launch(fixture = {}) {
    app = await launchWithWeatherFixture(_electron, { executablePath: process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron'), args: kind === 'packaged' ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, ...fixture });
    page = await getMainFixturePage(app); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('navigation', { name: '全局导航' }).waitFor();
  }
  async function ready(city, date = today, temperature) {
    await page.locator(`.weather-block[data-weather-date="${date}"][data-weather-state="ready"]`).waitFor();
    assert.deepEqual(await page.locator('.weather-city').allTextContents(), city ? [city] : []);
    if (!city) {
      const copy = page.locator('.weather-copy');
      assert.doesNotMatch(await copy.textContent(), /出口城市|自动定位/);
      assert.doesNotMatch(await copy.getAttribute('aria-label'), /出口城市|上海市|自动定位/);
    }
    if (temperature) assert.equal(await page.locator('.weather-temperature').textContent(), temperature);
  }
  async function control(value) { await app.evaluate((_, value) => Object.assign(globalThis.__weatherFixture, value), value); }
  async function settings() { await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('tab', { name: '通用', exact: true }).click(); await page.getByRole('search', { name: '天气城市搜索' }).waitFor(); }
  async function search(name) { await page.getByRole('textbox', { name: '天气城市', exact: true }).fill(name); await page.getByRole('button', { name: '搜索天气城市', exact: true }).click(); }
  async function select(name, region) { await search(name); await page.getByRole('button', { name: `使用天气城市 ${name} · ${region} · 中国`, exact: true }).click(); await page.locator('.weather-current').filter({ hasText: name }).waitFor(); }
  async function home() { await page.getByRole('button', { name: 'Home', exact: true }).click(); }
  // Seed fixture data through the existing service, then reload the renderer to display it.
  // This is test setup, not a weather refresh control in the UI.
  async function seedForecast(controlValue) {
    await settings(); await control({ forecastQueue: [controlValue] });
    await page.evaluate(async date => {
      const preference = JSON.parse(localStorage.getItem('workday.weather'));
      const result = await window.workday.call('weather.query', { date, location: preference?.mode === 'manual' ? preference.location : null, refresh: true });
      if (!result.ok) throw Error(result.error.message);
    }, today);
    await page.reload(); await home();
  }
  async function wait(ms) { await new Promise(resolve => setTimeout(resolve, ms)); }
  async function noArtwork() { assert.equal(await page.locator('.weather-art').count(), 0); }
  async function noWeather() {
    await page.locator('.day-panel .weather-block').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.day-panel .weather-city,.day-panel .weather-condition,.day-panel .weather-temperature,.day-panel .weather-message').count(), 0);
    await noArtwork();
  }
  async function todayUnavailable() {
    await page.locator('.day-panel .day-heading').waitFor();
    const result = await page.evaluate(date => {
      const preference = JSON.parse(localStorage.getItem('workday.weather'));
      return window.workday.call('weather.query', { date, location: preference?.mode === 'manual' ? preference.location : null });
    }, today);
    assert.ok(!result.ok || result.value.status === 'unavailable');
    await noWeather();
  }
  async function artwork(expected) {
    const picture = page.locator(`.weather-block > svg.weather-art[data-weather-art="${expected}"]`);
    await picture.waitFor();
    const art = await picture.evaluate(svg => {
      const bounds = svg.getBoundingClientRect(), drawing = svg.getBBox(), style = getComputedStyle(svg);
      const copy = svg.parentElement.querySelector('.weather-copy').getBoundingClientRect();
      return {
        shapes: svg.innerHTML,
        visible: drawing.width > 0 && drawing.height > 0 && style.opacity === '1',
        size: [bounds.width, bounds.height],
        inline: style.position === 'static' && bounds.left > copy.right && Math.abs(bounds.top - copy.top) <= 1,
        decorative: svg.getAttribute('aria-hidden') === 'true' && svg.getAttribute('focusable') === 'false' && style.pointerEvents === 'none',
      };
    });
    assert.equal(art.visible, true, `${expected} artwork must have visible geometry`);
    assert.deepEqual(art.size, [28, 28]);
    assert.equal(art.inline, true, 'weather art must appear right of the first text line');
    assert.equal(art.decorative, true, 'the weather label supplies accessible text');
    return art.shapes;
  }
  async function checkMotion(kind) {
    const copy = page.locator('.weather-copy'), icon = page.locator('.weather-art');
    await page.mouse.move(0, 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const before = await copy.boundingBox();
    const loops = () => icon.evaluate(async svg => {
      const animations = svg.getAnimations({ subtree: true });
      await Promise.all(animations.map(animation => animation.ready));
      return animations.filter(a => a.effect.target !== svg && a.playState === 'running' &&
        a.effect.getTiming().iterations === Infinity).map(a => [a.animationName, a.startTime]);
    });
    const playing = await loops();
    assert.ok(playing.length, kind + ' should loop before hover or focus');
    await copy.hover();
    assert.deepEqual(await loops(), playing, kind + ' should continue on hover');
    await page.mouse.move(0, 0);
    await copy.focus();
    assert.deepEqual(await loops(), playing, kind + ' should continue on keyboard focus');
    assert.deepEqual(await copy.boundingBox(), before, kind + ' keeps the forecast still');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await icon.evaluate(svg => svg.getAnimations({ subtree: true }).length), 0);
    await copy.blur();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal((await loops()).length, playing.length, kind + ' should resume when motion is enabled again');
  }
  try {
    await launch(); versions = await app.evaluate(() => ({ ...process.versions })); executable = await app.evaluate(() => process.execPath);
    await ready(null, today, '16–25℃'); assert.equal(await page.locator('.weather-condition').textContent(), '阴');
    await artwork('overcast');
    await page.locator('.day-panel .day-heading').screenshot({ path: path.join(output, 'automatic-compact.png'), animations: 'disabled' });
    assert.ok(await app.evaluate(() => globalThis.__weatherFixture.ipCalls >= 1));
    assert.equal(await page.locator('.day-panel progress,.day-panel .progress-label').count(), 0);
    assert.equal(await page.locator('.day-panel').getByRole('button', { name: '新增待办', exact: true }).count(), 1);
    assert.equal(await page.locator('.calendar').getByRole('button', { name: '新增待办', exact: true }).count(), 0);
    assert.doesNotMatch(await page.locator('.day-panel').textContent(), /已完成\d+\/\d+/);
    assert.equal(await page.getByRole('button', { name: '新增待办', exact: true }).count(), 1);
    assert.equal(await page.locator('.weather-block button').count(), 0);
    checks.push('inferred location is hidden, selected-date Celsius range is visible; weather action buttons, counts and progress absent; one inline-create action remains below the task list');

    await page.locator(`.day[aria-label^="${add(1)}"]`).click(); await ready(null, add(1), '17–26℃');
    await page.locator(`.day[aria-label^="${today}"]`).click(); await ready(null, today, '16–25℃');
    checks.push('calendar selection displays weather for the selected date');

    await settings(); await select('北京', '北京市'); await home(); await ready('北京', today, '2–11℃');
    checks.push('General settings weather selection changes the displayed city');
    await settings(); await control({ searchDelays: { '旧城': 650 } }); await search('旧城'); await search('杭州');
    await page.getByRole('button', { name: '使用天气城市 杭州 · 浙江省 · 中国', exact: true }).waitFor(); await wait(750);
    assert.equal(await page.locator('.weather-candidate').count(), 2); assert.equal(await page.getByRole('button', { name: /使用天气城市 旧城/ }).count(), 0);
    await page.getByRole('button', { name: '使用天气城市 杭州 · 浙江省 · 中国', exact: true }).click(); await page.locator('.weather-current').filter({ hasText: '杭州' }).waitFor();
    checks.push('new city search wins delayed older search, with region/country candidates');

    const oldPreference = await page.evaluate(() => localStorage.getItem('workday.weather'));
    await page.evaluate(() => { globalThis.__originalWeatherWrite = Storage.prototype.setItem; Storage.prototype.setItem = function(key, value) { if (key === 'workday.weather') throw new Error('quota'); return globalThis.__originalWeatherWrite.call(this, key, value); }; });
    await search('北京'); await page.getByRole('button', { name: '使用天气城市 北京 · 北京市 · 中国', exact: true }).click();
    const reportedFailure=()=>app.evaluate(()=>globalThis.__feedbackNotifications.calls.some(message=>message.startsWith('操作失败')));
    for(let i=0;i<80&&!await reportedFailure();i++)await wait(50);
    assert.ok(await reportedFailure(),'Storage failure should emit system feedback');
    assert.equal(await page.evaluate(() => localStorage.getItem('workday.weather')), oldPreference); assert.match(await page.locator('.weather-current').textContent(), /杭州/);
    await page.evaluate(() => { Storage.prototype.setItem = globalThis.__originalWeatherWrite; delete globalThis.__originalWeatherWrite; });
    await home(); await ready('杭州', today, '16–25℃'); await app.close(); app = null; await launch(); await ready('杭州', today, '16–25℃');
    assert.equal(await app.evaluate(() => globalThis.__weatherFixture.ipCalls), 0);
    checks.push('quota failure preserves old displayed/stored city; actual Electron restart persists manual city without IP request');

    await app.close(); app = null; await launch({ forecastQueue: [{ delay: 1000 }] });
    await noWeather();
    await ready('杭州', today, '16–25℃');
    // Keep the failure active across startup reads from the day panel and menu bar.
    await app.close(); app = null; await launch({ forecastQueue: Array.from({ length: 8 }, () => ({ error: true })) });
    await todayUnavailable();
    await control({ forecastQueue: [] });
    await page.reload(); await ready('杭州', today, '16–25℃');
    await seedForecast({ nullOffset: 0 }); await todayUnavailable();
    await seedForecast({ code: 4 }); await ready('杭州', today, '16–25℃'); assert.equal(await page.locator('.weather-condition').textContent(), '未知天气');
    await noArtwork();
    await seedForecast({ code: 51, minBase: 3 }); await ready('杭州', today, '3–12℃');
    const banner = page.locator('.day-panel .day-heading');
    assert.equal(await banner.locator('.weather-condition').innerText(), '小毛毛雨');
    assert.ok(await banner.evaluate(el => {
      const weather = el.querySelector('.weather-block');
      return el.querySelector('.activity-scene').getBoundingClientRect().right < weather.getBoundingClientRect().left &&
        [...weather.querySelectorAll('.weather-copy > *')].every(item => item.scrollWidth <= item.clientWidth + 1);
    }), 'The city, detailed weather and temperature must stay readable beside the game');
    await page.mouse.move(1, 1);
    await banner.screenshot({ path: path.join(output, 'banner-drizzle.png'), animations: 'disabled' });
    await seedForecast({ code: 97 }); await ready('杭州', today, '16–25℃'); assert.equal(await page.locator('.weather-condition').textContent(), '强雷暴');
    await artwork('thunderstorm');
    await page.getByRole('button', { name: '上个月', exact: true }).click(); await page.locator('.month-grid .day:not(.outside)').first().click();
    await noWeather();
    await page.getByRole('button', { name: '今天', exact: true }).click(); await ready('杭州', today, '16–25℃');
    checks.push('loading, failed, null and out-of-range forecasts leave the day-panel corner empty; valid data returns after reload; unknown conditions hide artwork and WMO 97 shows thunderstorm');

    await settings(); await page.getByRole('button', { name: '恢复 IP 自动定位', exact: true }).click(); await home(); await ready(null, today, '16–25℃');
    await app.close(); app = null; await launch({ ipFail: true });
    await todayUnavailable();
    await settings(); await select('北京', '北京市'); await home(); await ready('北京', today, '2–11℃');
    await control({ ipFail: false }); await settings(); await page.getByRole('button', { name: '恢复 IP 自动定位', exact: true }).click(); await home(); await ready(null, today, '16–25℃');
    checks.push('failed startup IP location can use global settings for manual fallback and restore automatic location');

    await page.getByRole('button', { name: '新增待办', exact: true }).click();
    const draft = page.getByRole('textbox', { name: '新增待办内容', exact: true });
    await draft.fill('天气回归待办');
    assert.equal(await page.getByRole('dialog').count(), 0);
    await draft.press('Enter');
    await page.waitForFunction(() => document.querySelector('.task-new-row input[aria-label="新增待办内容"]')?.value === '');
    await draft.press('Escape'); await draft.waitFor({ state: 'detached' });
    await page.getByRole('checkbox', { name: '完成 天气回归待办', exact: true }).click(); await page.waitForFunction(() => document.querySelector('input[aria-label="完成 天气回归待办"]').checked);
    await page.getByRole('checkbox', { name: '完成 天气回归待办', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('input[aria-label="完成 天气回归待办"]').checked);
    await page.getByRole('button', { name: '编辑与改期 天气回归待办', exact: true }).focus(); await page.keyboard.press('Enter'); const dialog = page.getByRole('dialog', { name: '编辑待办' });
    await dialog.getByLabel('内容', { exact: true }).fill('编辑天气待办'); await dialog.getByRole('button', { name: '保存', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '删除 编辑天气待办', exact: true }).focus(); await page.keyboard.press('Enter');
    await page.getByRole('checkbox', { name: '完成 编辑天气待办', exact: true }).waitFor({ state: 'detached' });
    await page.locator('.day-panel').getByRole('button', { name: '撤销删除', exact: true }).waitFor();
    await page.getByRole('button',{name:'关闭事项提示',exact:true}).click();
    await page.locator('.day-panel .agenda-receipt').waitFor({state:'detached'});
    assert.doesNotMatch(await page.locator('.day-panel').textContent(), /待办已更新/);
    checks.push('retained task create, complete, reopen, edit and delete controls; undo receipt can be dismissed');

    // The same artwork dimensions apply in compact (above) and standard density.
    await settings();
    await page.getByRole('group',{name:'界面密度'}).getByRole('button',{name:'标准',exact:true}).click();
    await page.getByRole('button',{name:'标准',exact:true,pressed:true}).waitFor();
    await home();await ready(null,today);
    const mainWindow=await app.browserWindow(page);
    await mainWindow.evaluate(window=>window.setSize(1500,980));
    await page.waitForFunction(() => innerWidth === 1500);
    const drawings = new Set();
    for (const [code, illustration] of [[0, 'clear'], [2, 'partly-cloudy'], [3, 'overcast'], [45, 'fog'], [53, 'drizzle'], [63, 'rain'], [73, 'snow'], [67, 'sleet'], [95, 'thunderstorm']]) {
      await seedForecast({ code }); await ready(null, today, '16–25℃');
      drawings.add(await artwork(illustration));
      const screenshot = `art-${illustration}.png`;
      await page.locator('.day-panel').screenshot({ path: path.join(output, screenshot), animations: 'disabled' });
      await checkMotion(illustration);
      illustrations.push({ code, illustration, screenshot });
    }
    assert.equal(drawings.size, 9, 'each weather family must have its own illustration');
    checks.push('all nine weather families loop without input, keep playing through hover and focus, keep text still and respect reduced motion');
    await seedForecast({ code: 3, minBase: -16.9 }); await ready(null, today, '-16.9–-7.9℃');
    await artwork('overcast');

    for (const theme of ['mono', 'system', 'dark']) {
      await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('tab', { name: '通用', exact: true }).click(); await chooseTheme(page, theme);
      await home(); await ready(null);
      for (const width of [1500, 760, 660]) {
        await mainWindow.evaluate((window,width)=>window.setSize(width,980),width);
        await page.waitForFunction(width => innerWidth === width, width); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        const placement = await page.locator('.day-panel .day-heading').evaluate(el => {
          const trigger = el.querySelector('.activity-entry').getBoundingClientRect();
          const weather = el.querySelector('.weather-block').getBoundingClientRect();
          const panel = el.getBoundingClientRect();
          const agenda = el.closest('.day-panel').getBoundingClientRect();
          return trigger.left >= agenda.left && trigger.right < weather.left && weather.right <= panel.right + 1 &&
            weather.width > 45 && Math.abs(trigger.top + trigger.height / 2 - weather.top - weather.height / 2) <= 1;
        });
        assert.ok(placement, 'The featured activity and weather fit side by side and align vertically');
        await artwork('overcast');
        await page.locator('.weather-block').scrollIntoViewIfNeeded();
        const textPlacement = await page.locator('.weather-block').evaluate(el => {
          const image = el.querySelector('svg.weather-art').getBoundingClientRect(), block = el.getBoundingClientRect();
          const text = [...el.querySelectorAll('.weather-city,.weather-condition,.weather-temperature')];
          return {
            complete: text.length === 2 && text.every(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().height > 0),
            contained: image.right <= block.right + 1 && image.bottom <= block.bottom + 1 && block.height <= 56,
            unobstructed: text.every(node => { const rect = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)); }),
          };
        });
        assert.deepEqual(textPlacement, { complete: true, contained: true, unobstructed: true }, `${theme}/${width} condition and negative decimal temperature must remain complete next to the artwork`);
        await page.mouse.move(0, 0); await page.screenshot({ path: path.join(output, `${theme}-${width}.png`), fullPage: true, animations: 'disabled' });
        await page.locator('.day-panel').screenshot({ path: path.join(output, `art-theme-${theme}-${width}.png`), animations: 'disabled' });
        await seedForecast({ code: 0, minBase: -16.9 }); await ready(null, today, '-16.9–-7.9℃'); await artwork('clear');
        await page.locator('.day-panel').screenshot({ path: path.join(output, `art-theme-${theme}-${width}-clear.png`), animations: 'disabled' });
        await seedForecast({ code: 3, minBase: -16.9 }); await ready(null, today, '-16.9–-7.9℃');
      }
    }
    const titlebar = await page.locator('.titlebar').evaluate(el => ({ height: el.getBoundingClientRect().height, label: el.querySelector('.wordmark').innerText.trim() }));
    assert.equal(titlebar.height, 44); assert.equal(titlebar.label,'WorkDay');
    assert.deepEqual(await mainWindow.evaluate(window=>({ min: window.getMinimumSize()[0], traffic: window.getWindowButtonPosition() })), { min: 660, traffic: { x: 12, y: 15 } });
    checks.push('three appearance modes at 1500/760/660 pixels, weather art beside unobstructed text, no horizontal overflow, compact titlebar and native traffic lights');
    assert.deepEqual(errors, []);
    const fixture = await app.evaluate(() => ({ installedBeforeEntry: globalThis.__weatherFixture.installedBeforeEntry, ipCalls: globalThis.__weatherFixture.ipCalls, forecastCalls: globalThis.__weatherFixture.forecastCalls, searchCalls: globalThis.__weatherFixture.searchCalls }));
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, checks, illustrations, kind, versions, executable, realElectron: true, provider: 'explicit test fixtures installed before main entry; not actual network', fixture, dataDirectory: data, personalData: false, titlebar }, null, 2));
    console.log(JSON.stringify({ passed: true, kind, checks, output }, null, 2));
  } catch (error) { if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); throw error; }
  finally { if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
