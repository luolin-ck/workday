const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

async function checkLoop(scene) {
  const frames = await scene.evaluate(el => {
    const birds = [...el.querySelectorAll('.yi-bird path')];
    const animations = el.getAnimations({ subtree: true });
    const lap = animations.find(a => a.animationName === 'yi-flight').effect.getTiming().duration;
    return [0, lap / 16, lap / 8, lap].map(time => {
      for (const animation of animations) animation.currentTime = time;
      return birds.map(path => {
        const { e, f } = path.getScreenCTM();
        return [e, f, path.getPointAtLength(0).y];
      });
    });
  });
  const [start, beat, passing, end] = frames;
  assert.equal(start.length, 3);
  start.forEach(([x, y, tip], i) => {
    assert.ok(Math.hypot(x - passing[i][0], y - passing[i][1]) > 5, 'Each bird travels across the scene');
    assert.ok([beat, passing].some(frame => Math.abs(tip - frame[i][2]) > .1), 'Each bird flexes its wings');
    assert.ok(start[i].every((value, j) => Math.abs(value - end[i][j]) < .05), 'Position and wings meet at the seam');
  });
}

async function main() {
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-iching-')));
  const output = path.resolve('output/playwright/iching');
  await fs.mkdir(output, { recursive: true });
  const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: path.join(data, 'no-cli') };
  delete env.ELECTRON_RUN_AS_NODE;
  let app, page;
  try {
    app = await launchWithWeatherFixture(_electron, { executablePath: require('electron'), args: [path.resolve('.')], env },
      { mockHolidays: true, credentials: true, meetings: { status: 'ready', meetings: [] } });
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data);
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(6000);
    const win = await app.browserWindow(page);
    await win.evaluate(w => w.webContents.setBackgroundThrottling(false));
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const game = page.locator('.yi-game');
    const capture = async name => {
      const box = await game.boundingBox();
      const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport[0] && box.y + box.height <= viewport[1]);
      const size = await game.evaluate(el => [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight]);
      assert.ok(size[0] <= size[1] && size[2] <= size[3], JSON.stringify(size));
      await page.mouse.move(1, 1);
      await page.screenshot({path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css'});
    };

    for (const [theme, density, width, height] of [['mono','compact',1400,850], ['dark','standard',1060,750], ['system','compact',660,620]]) {
      await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
      await setFixtureTheme(page, theme, density);
      await page.locator('.weather-block[data-weather-state="ready"]').waitFor();
      const entry = button('周易一卦 掷铜钱');
      const heading = page.locator('.day-panel .day-heading');
      await entry.waitFor();
      assert.ok(await heading.evaluate(el => {
        const bounds = selector => el.querySelector(selector).getBoundingClientRect();
        const trigger = bounds('.activity-entry'), scene = bounds('.activity-scene'), weather = bounds('.weather-block');
        const copy = bounds('.activity-copy');
        return !el.querySelector('h2') && copy.right < scene.left && scene.width >= 70 &&
          scene.right < weather.left && trigger.height >= 44 && trigger.height <= 68 &&
          el.scrollWidth <= el.clientWidth + 1 && copy.height <= trigger.height &&
          Math.abs(weather.top + weather.height / 2 - trigger.top - trigger.height / 2) <= 1;
      }), 'The drawing, activity and weather should fit in one row');
      await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
      await page.mouse.move(1, 1);
      await heading.screenshot({ path: path.join(output, theme + '-entry.png'), animations: 'disabled' });
      await heading.locator('.weather-copy').click();
      assert.equal(await game.count(), 0, 'Weather has its own interaction');
      const scene = heading.locator('.activity-scene');
      const flight = () => scene.evaluate(el => el.getAnimations({ subtree: true })
        .filter(a => a.effect.getTiming().iterations === Infinity && a.playState === 'running')
        .map(a => [a.animationName, a.startTime]));
      const before = await flight();
      assert.equal(before.filter(([name]) => name === 'yi-flight').length, theme === 'dark' ? 0 : 3,
        'Each bird must fly before hover or keyboard focus unless reduced motion is enabled');
      if (theme === 'dark') assert.deepEqual(before, []);
      if (theme === 'mono') await page.keyboard.press('Shift+Tab');
      else await entry.hover();
      await page.locator('.activity-entry:is(:hover,:focus-visible)').waitFor();
      assert.deepEqual(await flight(), before, 'Hover and focus should not restart the flight');
      const moving = await scene.evaluate(el => el.getAnimations({ subtree: true })
        .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.animationName));
      assert.deepEqual(moving, theme === 'dark' ? [] : ['yi-rise'], 'Only the sun rises on hover or focus');
      const hint = page.getByRole('tooltip').filter({ hasText: '摇一挂' });
      await hint.waitFor();
      assert.equal(await hint.innerText(), '摇一挂');
      const box = await entry.boundingBox();
      assert.ok((await hint.boundingBox()).y >= box.y + box.height, 'The tooltip should leave the artwork clear');
      if (theme === 'mono') await entry.press('Enter');
      else await scene.click();
      await game.waitFor();
      const toss = button('摇铜钱');
      const settled = page.locator('.yi-coins[aria-disabled="false"]');
      assert.equal(await toss.locator('.yi-coin').count(), 3, 'All three coins should be part of the toss button');
      assert.ok(await game.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const coins = el.querySelector('.yi-coins').getBoundingClientRect();
        return rect.width === innerWidth && rect.height === innerHeight &&
          Math.abs(coins.left + coins.width / 2 - innerWidth / 2) < 2 &&
          !el.closest('.mantine-Popover-dropdown') && getComputedStyle(el).boxShadow === 'none';
      }), 'The game should sit directly on a viewport-sized overlay');
      await page.locator('.yi-coins:focus').waitFor();
      const initial = await toss.boundingBox();
      await button('玩法').click();
      assert.match(await game.innerText(), /字面算 2/);
      assert.ok(Math.abs(initial.y - (await toss.boundingBox()).y) < 1, 'Showing rules should not move the dial');
      await capture(theme + '-rules');
      await button('收起玩法').click();
      assert.ok(await toss.evaluate(el => el === document.activeElement), 'Return to tossing after reading the rules');
      await capture(theme + '-start');
      // Reproduce 既济 → 需, a static 乾, then a result with all six lines moving.
      await page.evaluate(() => {
        const values = [1, 0, 2, 3, 4, 5, 1, 1, 1, 1, 1, 1, 7, 0, 7, 0, 7, 0];
        const random = crypto.getRandomValues.bind(crypto);
        crypto.getRandomValues = array => {
          if (values.length && array instanceof Uint8Array && array.length === 1) {
            array[0] = values.shift();
            return array;
          }
          return random(array);
        };
      });
      for (let i = 1; i <= 6; i++) {
        if (i === 1) {
          await toss.locator('.yi-coin').first().click();
          if (theme !== 'dark') {
            assert.equal(await toss.getAttribute('aria-disabled'), 'true');
            await page.keyboard.press('Enter'); // Ignore a second throw before the coins land.
          }
        }
        else await page.keyboard.press('Enter');
        if (i < 6) {
          await settled.waitFor();
          assert.ok((await game.innerText()).includes(i + ' / 6'));
          assert.equal(await game.locator('.yi-arc').getAttribute('stroke-dashoffset'), String(6 - i));
        }
        if (i === 2) {
          await capture(theme + '-casting');
          await page.keyboard.press('Escape');
          await game.waitFor({ state: 'detached' });
          await page.locator('.activity-entry:focus').waitFor();
          await button('周易一卦 继续摇 2/6').press('Enter');
          await page.locator('.yi-coins:focus').waitFor();
          assert.match(await game.innerText(), /2 \/ 6/);
        }
      }
      await button('再来一卦').waitFor();
      assert.match(await game.innerText(), /既济卦[\s\S]*第 2 爻变[\s\S]*需卦/);
      await capture(theme + '-result');
      await button('再来一卦').click();
      await button('一键成卦').click();
      await button('再来一卦').waitFor();
      assert.match(await game.innerText(), /乾卦[\s\S]*六爻皆静/);
      await capture(theme + '-static');
      await button('关闭周易一卦').click();
      await game.waitFor({ state: 'detached' });
      await button('周易一卦 查看乾卦').waitFor();
      await heading.screenshot({ path: path.join(output, theme + '-entry-result.png'), animations: 'disabled' });
      await button('周易一卦 查看乾卦').click();
      await button('再来一卦').click();
      await button('摇铜钱').click();
      await settled.waitFor();
      await button('一键成卦').click();
      await button('再来一卦').waitFor();
      assert.match(await game.innerText(), /既济卦[\s\S]*第 1、2、3、4、5、6 爻变[\s\S]*未济卦/);
      await capture(theme + '-all-moving');
      await page.mouse.click(40, 60);
      await game.waitFor({ state: 'detached' });
      await page.locator('.activity-entry:focus').waitFor();
      const returning = await flight();
      await page.locator('.calendar :is(.week-day,.day):not(:has(.day-number.today))').first().click();
      await entry.waitFor();
      assert.deepEqual(await flight(), returning, 'Selecting a date resets the game without restarting the birds');
      if (theme === 'mono') await checkLoop(scene);
      console.log('Passed', theme, density, width, 'casting, focus, results, reset, date and weather layout');
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    if (page) await page.screenshot({path:path.join(output, 'failure.png'), scale:'css'}).catch(() => {});
    throw error;
  } finally {
    await app?.close();
    await fs.rm(data, {recursive:true, force:true});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
