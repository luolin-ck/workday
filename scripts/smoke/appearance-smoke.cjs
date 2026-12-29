const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { chooseTheme, waitForAppearance } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright', executable ? 'appearance-packaged' : 'appearance-source');
  await fs.mkdir(output, { recursive: true });
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-appearance-'));
  const env = { ...process.env, WORKDAY_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  let app, page;
  const settings = async () => {
    await page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: '设置' }).click();
    await page.getByRole('tab', { name: '通用', exact: true }).click();
    await page.locator('.appearance-settings[aria-busy="false"]').waitFor();
  };
  const launch = async () => {
    app = await launchWithWeatherFixture(_electron, {
      executablePath: executable || require('electron'), args: executable ? [] : [root], env, timeout: 30000
    }, { mockHolidays: true, credentials: true });
    page = await getMainFixturePage(app);
    const win = await app.browserWindow(page);
    await win.evaluate(w => { w.webContents.setBackgroundThrottling(false); w.showInactive(); });
    page.on('pageerror', error => errors.push(error.message));
    await settings();
  };
  // Palette values alone cannot detect a component hover rule overriding the label.
  const checkSubtle = async name => {
    const button = label => page.getByRole('button', { name: label, exact: true });
    const checkHover = async (label, expanded = false) => {
      const control = button(label);
      if (expanded) {
        await control.click();
        await page.mouse.move(1, 1);
        assert.equal(await control.getAttribute('aria-expanded'), 'true');
      } else {
        await control.hover();
      }
      const colors = await control.evaluate(el => {
        for (const animation of el.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
        const theme = getComputedStyle(document.documentElement);
        // Normalize CSS colors (including color-mix) before comparing them.
        const ctx = document.createElement('canvas').getContext('2d');
        const color = value => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = value;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data].join(',');
        };
        return {
          hovered: el.matches(':hover'),
          actual: [color(getComputedStyle(el).backgroundColor), color(getComputedStyle(el.querySelector('.mantine-Button-label')).color)],
          expected: [color(theme.getPropertyValue('--button-hover')), color(theme.getPropertyValue('--text'))]
        };
      });
      console.log(name, label, colors);
      assert.equal(colors.hovered, !expanded, name + ' hover target ' + label);
      if (label === '今天') await page.screenshot({
        path: path.join(output, name + '-today-hover.png'), scale: 'css',
        clip: await page.locator('.calendar .section-heading').boundingBox()
      });
      assert.deepEqual(colors.actual, colors.expected, name + ' ' + label + ' hover must use the active palette');
      if (expanded) await control.click();
    };
    await page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: 'Home', exact: true }).click();
    await checkHover('今天');
    if (await page.evaluate(() => innerWidth <= 970)) {
      await checkHover('月历');
      await checkHover('月历', true);
    }
    await settings();
    await checkHover('使用指南');
  };
  const checkSubmit = async name => {
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    await page.getByRole('button', { name: '添加模型源', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '添加模型源', exact: true });
    const save = dialog.getByRole('button', { name: '保存', exact: true });
    await save.waitFor();
    await page.mouse.move(1, 1);
    for (const state of ['rest', 'focus', 'hover', 'pressed']) {
      if (state === 'focus') await save.focus();
      if (state === 'hover') {
        await save.hover();
        const file = path.join(output, name + '-submit.png');
        await dialog.screenshot({ path: file, animations: 'disabled' });
        // Sample empty padding past the border and 1px inset shadow, away from controls.
        const edges = await app.evaluate(({ nativeImage }, file) => {
          const image = nativeImage.createFromPath(file);
          const { width, height } = image.getSize();
          const bitmap = image.toBitmap();
          return [8, height - 9].map(y => {
            const offset = 4 * (y * width + Math.floor(width / 2));
            return [...bitmap.subarray(offset, offset + 3)].reverse();
          });
        }, file);
        const base = await dialog.evaluate(el => getComputedStyle(el).getPropertyValue('--modal-background').trim());
        const highlight = base.match(/[\da-f]{2}/gi).map(hex => parseInt(hex, 16) * .95 + 255 * .05);
        console.log(name, 'modal top and bottom RGB', edges);
        for (const rgb of edges) {
          assert.equal(rgb.length, 3);
          // Allow for dithering and the small distance from the gradient's starting edge.
          assert.ok(rgb.every((channel, i) => Math.abs(channel - highlight[i]) <= 4),
            name + ' modal edges should fade from a 5% white highlight');
        }
      }
      // Capturing the dialog can move the pointer off the submit button.
      if (state === 'hover' || state === 'pressed') await save.hover();
      if (state === 'pressed') await page.mouse.down();
      const pseudo = { rest: ':not(:hover)', focus: ':focus', hover: ':hover', pressed: ':active' };
      assert.ok(await save.evaluate((el, selector) => el.matches(selector), pseudo[state]), name + '/' + state);
      const colors = await save.evaluate(el => {
        const label = el.querySelector('.mantine-Button-label');
        return [getComputedStyle(label).color, getComputedStyle(el).backgroundColor];
      });
      const [low, high] = colors.map(css => {
        const [r, g, b] = css.match(/\d+/g).map(n => Number(n) / 255)
          .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      }).sort((a, b) => a - b);
      const ratio = (high + .05) / (low + .05);
      console.log(name, state, ...colors, ratio.toFixed(2));
      assert.ok(ratio >= 4.5, 'Submit label contrast below 4.5 in ' + name + '/' + state);
    }
    // Release outside the form without saving a model source.
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '通用', exact: true }).click();
  };
  const current = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('workday-appearance', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('appearance');
      const get = tx.objectStore('appearance').get('current');
      tx.oncomplete = () => { db.close(); resolve(get.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  const verify = async (theme, density) => {
    await waitForAppearance(page, theme, density);
    assert.deepEqual(await current(), { schemaVersion: 2, theme, density });
    const active = page.locator('.theme-setting button[aria-pressed=true]');
    assert.equal(await active.getAttribute('data-theme-option'), theme);
  };
  try {
    await launch();
    await verify('mono', 'compact');
    // Simulate a pre-IndexedDB installation. Only the legacy key should be cleared.
    await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('workday-appearance', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('appearance', 'readwrite');
        tx.objectStore('appearance').delete('current');
        tx.onabort = () => { db.close(); reject(tx.error); };
        tx.oncomplete = () => {
          db.close();
          localStorage.setItem('workday.appearance', JSON.stringify({ theme: 'forest', background: 'data:image/png;base64,AA==' }));
          localStorage.setItem('fixture.unrelated', 'preserve');
          resolve();
        };
      };
    }));
    await page.reload();
    await settings();
    await verify('mono', 'compact');
    assert.equal(await page.evaluate(() => localStorage.getItem('workday.appearance')), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('fixture.unrelated')), 'preserve');
    await checkSubtle('mono');
    await checkSubmit('mono');
    const panel = page.locator('.appearance-settings');
    assert.equal(await panel.locator('select, details, input').count(), 0);
    const themes = panel.getByRole('group', { name: '主题', exact: true });
    const densities = panel.getByRole('group', { name: '界面密度', exact: true });
    assert.deepEqual(await themes.getByRole('button').allTextContents(), ['', '', '']);
    for (const name of ['浅色', '深色', '跟随系统']) {
      await themes.getByRole('button', { name, exact: true }).hover();
      await page.getByRole('tooltip', { name, exact: true }).waitFor();
    }
    await page.mouse.move(0, 0);
    assert.deepEqual(await densities.getByRole('button').allTextContents(), ['紧凑', '标准']);
    const previews = await panel.locator('.theme-preview').evaluateAll(nodes => nodes.map(node => {
      const { width, height } = node.getBoundingClientRect();
      return [width, height, node.children.length, getComputedStyle(node.lastElementChild).clipPath !== 'none'];
    }));
    assert.deepEqual(previews, [[44, 28, 1, false], [44, 28, 1, false], [44, 28, 2, true]]);
    await themes.getByRole('button', { name: '浅色' }).focus();
    await page.keyboard.press('Tab');
    const dark = themes.getByRole('button', { name: '深色' });
    assert.ok(await dark.evaluate(el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) > 0));
    await page.getByRole('tooltip', { name: '深色', exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await verify('dark', 'compact');
    await checkSubtle('dark');
    await checkSubmit('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await verify('dark', 'compact');
    await densities.getByRole('button', { name: '标准' }).click();
    await chooseTheme(page, 'system');
    const win = await app.browserWindow(page);
    await win.evaluate(w => w.setContentSize(660, 620));
    await page.waitForFunction(() => innerWidth === 660);
    for (const colorScheme of ['light', 'dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      await verify('system', 'standard');
      assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), colorScheme);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
      await panel.screenshot({ path: path.join(output, colorScheme + '-660.png'), animations: 'disabled' });
      await checkSubtle('system-' + colorScheme);
      await checkSubmit('system-' + colorScheme);
    }
    await app.close();
    app = null;
    await launch();
    await verify('system', 'standard');

    // Abort after the request succeeds. The UI must wait for the transaction to commit.
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        if (this.name === 'appearance') {
          IDBObjectStore.prototype.put = put;
          request.addEventListener('success', () => this.transaction.abort(), { once: true });
          this.transaction.addEventListener('abort', () => { globalThis.fixtureAborted = true; });
        }
        return request;
      };
    });
    await page.getByRole('group', { name: '主题' }).getByRole('button', { name: '浅色' }).click();
    await page.waitForFunction(() => globalThis.fixtureAborted);
    await page.locator('.appearance-settings[aria-busy="false"]').waitFor();
    await verify('system', 'standard');
    await chooseTheme(page, 'mono');
    await verify('mono', 'standard');
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, previews, errors }, null, 2));
    console.log('Verified keyboard selection, previews, live system changes, restart, and transaction abort.');
  } finally {
    if (app) await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
