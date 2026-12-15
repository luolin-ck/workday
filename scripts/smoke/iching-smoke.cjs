const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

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
      const entry = button('摇一卦');
      const heading = page.locator('.day-panel .day-heading');
      await entry.waitFor();
      assert.ok(await heading.evaluate(el => {
        const bounds = selector => el.querySelector(selector).getBoundingClientRect();
        const trigger = bounds('.yi-trigger'), cup = bounds('.yi-cup'), weather = bounds('.weather-block');
        const items = document.querySelector('.day-items .day-group-heading > .icon').getBoundingClientRect();
        return !el.querySelector('h2') && Math.abs(cup.left + cup.width / 2 - items.left - items.width / 2) <= 1 &&
          cup.width <= bounds('.weather-art').width && trigger.width >= 32 && trigger.height >= 32 &&
          trigger.right < weather.left && weather.width > 45 &&
          Math.abs(weather.top + weather.height / 2 - trigger.top - trigger.height / 2) <= 1;
      }));
      await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
      await page.mouse.move(1, 1);
      await heading.screenshot({ path: path.join(output, theme + '-entry.png'), animations: 'disabled' });
      const cup = entry.locator('.yi-cup');
      assert.equal(await entry.innerText(), '');
      if (theme === 'mono') await entry.focus();
      else await entry.hover();
      await page.locator('.yi-trigger:is(:hover,:focus-visible)').waitFor();
      const moving = await cup.evaluate(el => el.getAnimations({ subtree: true }).map(a => a.animationName).sort());
      assert.deepEqual(moving, theme === 'dark' ? [] : ['yi-draw', 'yi-shake'], 'Respect reduced motion on hover');
      if (theme === 'mono') {
        const lift = await cup.evaluate(async el => {
          const top = () => el.querySelector('.yi-lucky-stick').getBoundingClientRect().top;
          const motions = el.getAnimations({ subtree: true });
          motions.forEach(a => a.pause());
          await Promise.all(motions.map(a => a.ready));
          motions.forEach(a => a.currentTime = 0);
          const start = top();
          motions.forEach(a => a.currentTime = 475);
          return start - top();
        });
        assert.ok(lift >= 3, 'The selected stick should rise above the bundle');
        const { x, y, width, height } = await heading.boundingBox();
        await page.screenshot({ path: path.join(output, 'mono-entry-motion.png'), clip: { x: x - 14, y: y - 10, width: width + 26, height: height + 20 } });
        await cup.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.play()));
      }
      const hint = page.getByRole('tooltip').filter({ hasText: '摇一挂' });
      await hint.waitFor();
      assert.equal(await hint.innerText(), '摇一挂');
      const box = await entry.boundingBox();
      assert.ok((await hint.boundingBox()).x >= box.x + box.width, 'Leave room above the cup for the rising stick');
      if (theme === 'mono') {
        await page.screenshot({ path: path.join(output, 'cup-tooltip.png'), clip: { x: box.x - 12, y: box.y - 14, width: 134, height: 60 }, animations: 'disabled' });
      }
      if (theme === 'mono') await entry.press('Enter');
      else await entry.click();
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
          await page.locator('.yi-trigger:focus').waitFor();
          assert.equal(await button('继续摇').innerText(), '');
          await button('继续摇').press('Enter');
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
      assert.equal(await button('乾卦').innerText(), '');
      await heading.screenshot({ path: path.join(output, theme + '-entry-result.png'), animations: 'disabled' });
      await button('乾卦').click();
      await button('再来一卦').click();
      await button('摇铜钱').click();
      await settled.waitFor();
      await button('一键成卦').click();
      await button('再来一卦').waitFor();
      assert.match(await game.innerText(), /既济卦[\s\S]*第 1、2、3、4、5、6 爻变[\s\S]*未济卦/);
      await capture(theme + '-all-moving');
      await page.mouse.click(40, 60);
      await game.waitFor({ state: 'detached' });
      await page.locator('.yi-trigger:focus').waitFor();
      await page.locator('.calendar :is(.week-day,.day):not(:has(.day-number.today))').first().click();
      await button('摇一卦').waitFor();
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
