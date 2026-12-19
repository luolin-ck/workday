// Run against the local build. Opt into the public download with WORKDAY_SKILL_LIVE=1
// or replay an official codeload tar.gz via WORKDAY_SKILL_ARCHIVE=/path/to/skills.tar.gz.
// WORKDAY_SKILL_PREVIEW=1 opens a separate, empty profile for manual testing.
// WORKDAY_SKILL_PREVIEW=check verifies that entry point without showing the window.
// WORKDAY_DISCOVERY_ONLY=1 checks browsing and offline fallback without installing anything.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../../fixtures/electron-fixture-launch.cjs');

// Runs inside the child before the application loads. Keep the window out of
// the foreground, avoid a second tray, and restrict traffic to the public source.
function installSourceFixture(entry, electron, menubar, readFile, archive) {
  const { app, net, shell, BrowserWindow } = electron;
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  // browser-window-created can run before the constructor's implicit show.
  // Start hidden instead of hiding a window that might already be visible.
  const hidden = new Proxy(BrowserWindow, {
    construct(Target, [options]) {
      return new Target({ ...options, show: false, focusable: false });
    },
  });
  const originalRequire = entry.require.bind(entry);
  entry.require = id => id === 'electron'
    ? Object.create(electron, { BrowserWindow: { value: hidden } })
    : originalRequire(id);
  menubar.createMenubar = () => undefined;
  app.on('browser-window-created', (_, window) => {
    window.show = () => {};
    window.focus = () => {};
    window.webContents.setBackgroundThrottling(false);
  });
  const state = globalThis.__externalSkills = { offline: false, requests: 0, blocked: [], refreshes: [] };
  const fetch = net.fetch.bind(net);
  net.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? input.href;
    if (url !== 'https://codeload.github.com/huggingface/skills/tar.gz/refs/heads/main' ||
        init?.credentials !== 'omit' || init?.redirect !== 'error' || (init.method ?? 'GET') !== 'GET') {
      state.blocked.push('net.fetch');
      throw new Error('Unexpected external request');
    }
    state.requests++;
    if (state.offline) throw new Error('Simulated offline');
    if (archive) return new Response(await readFile(archive), { headers: { 'content-type': 'application/gzip' } });
    return fetch(input, init);
  };
  shell.openExternal = async url => {
    if (url === 'https://github.com/huggingface/skills') state.sourceLink = url;
    else state.blocked.push('openExternal');
  };
}

const featured = [
  { name: 'Memory', kind: 'mcp', digest: '47adb9fea724dc09b9612204260aa5a27a82854d23850fd6e6ed86dc86f2f924' },
  { name: 'Expo', kind: 'plugin', digest: 'a6e33e1afc271f069d7b24c92384a068dc7e778faf4f3e7ce8d9bf23cca59824' },
  { name: 'Filesystem', kind: 'mcp', digest: 'd31ec758aa07956785380ce3ee7f9f3da5ecf59cbec56f9792b1d6c078e63be6' },
  { name: 'Temporal', kind: 'plugin', digest: '2669f52a67af435d5776fb8c4682dfdf463a003aa3bcf851f9f8845eccc1e962' },
];
const attributionByKind = {
  mcp: { repo: 'modelcontextprotocol/servers', revision: '27190e142ff46b7795382ebdb54bff916d751726' },
  plugin: { repo: 'openai/plugins', revision: '9eb71b6f05d57134d5f7ec35875f9e6bf0338eb4' }
};
const typeNames = { skill: 'Skill', mcp: 'MCP', plugin: 'Plugin' };

// Source rows have a status indicator but no trailing action menu.
async function checkRows(list, columns) {
  const rows = await list.getByRole('listitem').evaluateAll(items => items.map(item => {
    const row = item.getBoundingClientRect();
    const box = selector => item.querySelector(selector).getBoundingClientRect();
    const title = box('.plugin-item-title'), description = box('.plugin-item-description');
    const status = box('[role=img]');
    const glyph = item.querySelector('.component-badge svg'), icon = glyph.getBoundingClientRect();
    return {
      x: row.x, y: row.y, height: row.height, title: title.left, description: description.left, status: status.left,
      kind: item.querySelector('.component-badge').dataset.kind,
      name: item.querySelector('.plugin-item-title').textContent,
      hint: item.querySelector('.plugin-item-main').getAttribute('aria-description')?.split(' · ')[0],
      inlineType: !!item.querySelector('.component-type'),
      fits: row.left >= 0 && row.right <= innerWidth + 1 && item.scrollWidth <= item.clientWidth + 1 &&
        icon.right < title.left && icon.width > 0 && glyph.checkVisibility({ visibilityProperty: true }) &&
        description.right <= status.left + 1 && status.right <= row.right + 1 &&
        Math.abs(row.y + row.height / 2 - status.y - status.height / 2) <= 1
    };
  }));
  assert.ok(rows.length >= columns * 2, 'Need adjacent rows for alignment checks');
  if (columns === 2) assert.ok(rows[1].x > rows[0].status);
  const groups = await list.locator('[data-market-kind]').evaluateAll(nodes => nodes.map(node => {
    const heading = node.querySelector('h2'), group = node.querySelector('[role=list]');
    const first = group.querySelector('.plugin-item-icon').getBoundingClientRect();
    const title = heading.getBoundingClientRect();
    return {kind:node.dataset.marketKind, count:group.children.length, label:heading.textContent,
      aligned: Math.abs(title.x + parseFloat(getComputedStyle(heading).paddingLeft) - first.x)<1,
      labelled:heading.id === group.getAttribute('aria-labelledby'), start:title.y, end:group.getBoundingClientRect().bottom,
      fit:node.scrollWidth<=node.clientWidth+1 && first.y>=title.bottom};
  }));
  assert.deepEqual(groups.map(group=>group.kind), rows.length === featured.length ? ['mcp','plugin'] : ['skill','mcp','plugin']);
  for (const [i, group] of groups.entries()) {
    assert.ok(group.count && group.aligned && group.labelled && group.fit, JSON.stringify(group));
    assert.equal(group.label, typeNames[group.kind] + ' ' + group.count);
    if (i) assert.ok(group.start>groups[i-1].end);
  }
  const expected = groups.flatMap(group => Array(group.count).fill(group.kind));
  for (const [i, row] of rows.entries()) {
    assert.ok(row.fits, JSON.stringify(row));
    assert.equal(row.kind, expected[i]);
    assert.equal(row.hint, typeNames[row.kind]);
    if (row.kind !== 'skill') assert.ok(featured.some(item => item.kind === row.kind && item.name === row.name));
    assert.equal(row.inlineType, false);
    assert.equal(row.title, row.description);
    assert.equal(row.height, rows[0].height);
    const offset = i - expected.indexOf(row.kind);
    assert.equal(row.y, rows[i - offset % columns].y);
    if (offset >= columns) assert.ok(row.y > rows[i - columns].y + row.height);
    for (const key of ['x', 'title', 'status']) assert.equal(row[key], rows[offset % columns][key], key);
  }
  return { columns, groups, count: rows.length, adjacent: rows.slice(0, columns * 2) };
}

async function main() {
  const discoveryOnly = process.env.WORKDAY_DISCOVERY_ONLY === '1';
  const archive = process.env.WORKDAY_SKILL_ARCHIVE ? await fs.realpath(process.env.WORKDAY_SKILL_ARCHIVE) : null;
  assert.ok(Boolean(archive) !== (process.env.WORKDAY_SKILL_LIVE === '1'),
    'Set either WORKDAY_SKILL_ARCHIVE=/path/to/skills.tar.gz or WORKDAY_SKILL_LIVE=1');
  const root = path.resolve(__dirname, '../../..');
  const output = path.join(root, 'output/playwright/external-skills');
  const menubar = path.join(root, 'dist/main/calendar/menubar.js');
  const beforeEntry = '(' + installSourceFixture.toString() + ')(module, require("electron"), require(' +
    JSON.stringify(menubar) + '), require("node:fs/promises").readFile, ' + JSON.stringify(archive) + ')';
  const report = { source: archive ? 'archive' : 'live', frames: [], headers: [], layouts: [], errors: [] };
  await fs.mkdir(output, { recursive: true });
  const preview = process.env.WORKDAY_SKILL_PREVIEW;
  if (!preview) await fs.rm(path.join(output, 'result.json'), { force: true });
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-external-skills-')));
  let app;
  try {
    const env = { ...process.env, WORKDAY_DATA_DIR: data };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, {
      executablePath: require('electron'), args: [root], env, timeout: 30000
    }, { mockHolidays: true }, beforeEntry);
    const page = await getMainFixturePage(app);
    const win = await app.browserWindow(page);
    assert.equal(await win.evaluate(w => w.isVisible() || w.isFocused()), false);
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.route(/^https?:\/\//, route => { report.errors.push('Remote renderer request'); return route.abort(); });
    await app.evaluate(({ ipcMain }, discoveryOnly) => {
      const handler = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', async (event, op, input) => {
        if (['chat.send', 'chat.retry', 'skills.approveRun', 'mcp.call', 'schedules.run'].includes(op) ||
            (discoveryOnly && ['skills.externalConfirm', 'skills.import', 'skills.uninstall', 'components.start',
              'components.confirm', 'mcp.save', 'mcp.discover', 'mcp.toggle', 'plugins.install', 'plugins.uninstall'].includes(op))) {
          globalThis.__externalSkills.blocked.push(op);
          return { ok: false, error: { code: 'PERMISSION', message: '隔离预览中不可执行' } };
        }
        const result = await handler(event, op, input);
        if (op === 'skills.externalList' && input.refresh) {
          const { syncedAt, revision, items } = result.value ?? {};
          globalThis.__externalSkills.refreshes.push({ syncedAt, revision, count: items?.length });
        }
        return result;
      });
    }, discoveryOnly);
    const call = async (op, input = {}) => {
      const result = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
      assert.equal(result.ok, true, result.error?.message);
      return result.value;
    };
    const initial = await call('state.get');
    assert.equal(initial.dataDirectory, data);
    assert.deepEqual(initial.skills, []);
    const checkUnchanged = async () => {
      const current = await call('state.get');
      for (const key of ['skills', 'plugins', 'mcpServers', 'grants', 'drafts', 'conversations']) {
        assert.deepEqual(current[key], initial[key], 'Browsing should not change ' + key);
      }
    };
    const frame = async name => {
      await page.mouse.move(1, 1);
      await page.getByRole('tooltip').first().waitFor({ state: 'hidden' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const bytes = await page.screenshot({ animations: 'disabled' });
      assert.ok(bytes.length > 1000);
      await fs.writeFile(path.join(output, name + '.png'), bytes);
      report.frames.push(name + '.png');
    };
    const resize = async (width, height) => {
      await win.evaluate((w, [x, y]) => w.setSize(x, y), [width, height]);
      await page.waitForFunction(width => innerWidth === width, width);
    };
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
    const tab = name => page.getByRole('tab', { name, exact: true });
    const checkEntry = async selected => {
      await tab(selected).waitFor();
      assert.equal(await tab(selected).getAttribute('aria-selected'), 'true');
      assert.equal(await button('浏览来源').count(), 0);
      assert.equal(await button('Hugging Face 官方精选').count(), 0);
      const entry = button('插件市场');
      await entry.waitFor();
      assert.equal(await entry.count(), 1);
      assert.equal(await entry.locator('svg.lucide-star[aria-hidden=true]').count(), 1);
      const header = await entry.evaluate(el => {
        const row = el.closest('.section-heading');
        const title = row?.querySelector('h1');
        if (title?.textContent !== '插件') return null;
        const h = title.getBoundingClientRect(), b = el.getBoundingClientRect();
        return { width: innerWidth, titleRight: h.right, buttonLeft: b.left, buttonRight: b.right,
          centerOffset: Math.abs(h.y + h.height / 2 - b.y - b.height / 2) };
      });
      assert.ok(header && header.titleRight < header.buttonLeft && header.buttonRight <= header.width &&
        header.centerOffset <= 2, JSON.stringify(header));
      report.headers.push({ selected, ...header });
    };
    const source = page.getByRole('region', { name: '插件市场列表', exact: true });
    const search = page.getByRole('textbox', { name: '搜索插件市场', exact: true });
    const filter = page.getByRole('combobox', { name: '筛选类型', exact: true });
    const local = page.getByRole('list', { name: 'Skill 列表', exact: true });
    const failure = page.getByRole('status').filter({ hasText: 'Skill 列表刷新失败' });
    const name = 'huggingface-papers';
    const papers = button('查看 ' + name, source);
    const dialog = page.getByRole('dialog');
    const fixture = () => app.evaluate(() => globalThis.__externalSkills);
    const checkFeatured = async ({ name, kind, digest }) => {
      const { repo, revision } = attributionByKind[kind];
      const row = button('查看 ' + name, source);
      const glyph = '.component-badge[data-kind=' + kind + '] svg';
      const icon = await row.locator(glyph).innerHTML();
      const description = await row.locator('.plugin-item-description').textContent();
      assert.ok((await row.getAttribute('aria-description')).startsWith(typeNames[kind] + ' · '));
      assert.equal(await row.locator('.component-type').count(), 0);
      assert.equal(await row.getByRole('img', { name: '仅供查看' }).count(), 1);
      await row.hover();
      const tooltip = page.getByRole('tooltip').filter({ hasText: name });
      await tooltip.waitFor();
      const hint = await tooltip.innerText();
      assert.ok(hint.includes(typeNames[kind] + ' · ') && !hint.includes(repo));
      await page.mouse.move(1, 1);
      await tooltip.waitFor({ state: 'hidden' });
      await row.click();
      const heading = dialog.locator('.component-title');
      await heading.waitFor();
      assert.ok((await heading.innerText()).includes(name));
      assert.equal(await heading.locator('.component-type').innerText(), typeNames[kind]);
      assert.equal(await heading.locator(glyph).innerHTML(), icon);
      assert.equal(await dialog.getByRole('button', { name: /加入|安装|启用|连接|导入/ }).count(), 0);
      const attribution = dialog.locator('details').filter({ hasText: '许可与归属' });
      const summary = attribution.locator('summary').first();
      assert.match(await summary.innerText(), /^许可与归属 · .+/);
      assert.equal(await attribution.evaluate(el => el.open), false);
      assert.ok(!(await dialog.innerText()).includes(repo));
      const label = '01-' + name.toLowerCase();
      await frame(label + '-detail');
      await summary.click();
      const credits = await attribution.innerText();
      assert.ok(credits.includes(repo) && credits.includes(revision), credits);
      assert.match(credits, /MIT/);
      if (kind === 'mcp') assert.match(credits, /Apache[- ]2\.0/);
      await frame(label + '-credits');
      await attribution.locator('summary').last().click();
      assert.match(await attribution.innerText(), /Copyright/);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await summary.click();
      await button('查看原文', dialog).click();
      const raw = await dialog.locator('pre.skill-source').textContent();
      const manifest = JSON.parse(raw);
      assert.equal(createHash('sha256').update(raw).digest('hex'), digest, 'Expected the pinned upstream manifest');
      assert.equal(kind === 'mcp' ? manifest.title : manifest.interface.displayName, name);
      assert.equal(description, manifest.description, 'No Chinese description, use the original');
      assert.equal(await button('确认加入', dialog).count(), 0);
      await frame(label + '-original');
      await button('关闭', dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      await checkUnchanged();
      return { name, kind, repo, revision, digest };
    };
    const refresh = async (action, empty = false) => {
      const before = await fixture();
      await button(action).click();
      const deadline = Date.now() + 30000;
      let after;
      do {
        await new Promise(resolve => setTimeout(resolve, 80));
        after = await fixture();
      } while (after.refreshes.length === before.refreshes.length && Date.now() < deadline);
      assert.ok(after.requests > before.requests && after.refreshes.length > before.refreshes.length, JSON.stringify(after));
      const latest = after.refreshes.at(-1);
      await page.getByRole('heading', { level: 1, name: '插件市场', exact: true }).waitFor();
      assert.equal(await page.getByText('来源', { exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: /huggingface\/skills/ }).count(), 0);
      assert.equal(await tab('MCP').count(), 0);
      assert.equal(await button('Hugging Face 官方精选').count(), 0);
      await button('仅刷新 Skill 列表').click({ trial: true });
      assert.equal(await page.locator('.page time').count(), 0);
      assert.doesNotMatch(await page.locator('.page').innerText(), /最近同步|精选插件/);
      assert.equal(await source.getByRole('listitem').count(), latest.count + featured.length);
      for (const item of featured) await button('查看 ' + item.name, source).waitFor();
      if (empty) {
        assert.deepEqual(latest, { syncedAt: null, revision: null, count: 0 });
        assert.equal(await page.getByRole('alert').count(), 0);
        assert.equal(await dialog.count(), 0);
        return;
      }
      assert.ok(latest.count > 0 && Date.parse(latest.syncedAt) > 0, JSON.stringify(after));
      await papers.waitFor();
      return latest;
    };
    await resize(1320, 820);
    await button('插件', page.getByRole('navigation', { name: '全局导航' })).click();
    await checkEntry('Skill');
    assert.equal((await fixture()).requests, 0);
    if (preview) {
      // Keep manual trials local to this profile, including uninstall. No chat,
      // model setup, project access or other imports in this preview instance.
      await app.evaluate(({ ipcMain }) => {
        const allowed = new Set(['state.get', 'skills.catalog', 'skills.externalList', 'skills.externalPreview',
          'skills.externalConfirm', 'skills.externalOpen', 'skills.toggle', 'skills.uninstall']);
        const handler = ipcMain._invokeHandlers.get('workday:call');
        ipcMain.removeHandler('workday:call');
        ipcMain.handle('workday:call', (event, op, input) => allowed.has(op) ? handler(event, op, input) :
          { ok: false, error: { code: 'PERMISSION', message: '临时预览仅用于体验外部技能。' } });
      });
      await page.locator('.wordmark').evaluate(node => node.append(' · 插件市场临时预览'));
      await app.evaluate(({ app }) => {
        if (process.platform === 'darwin') app.setActivationPolicy('accessory');
      });
      await win.evaluate(w => {
        w.setTitle('WorkDay · 插件市场临时预览');
        w.setFocusable(true);
        w.center();
      });
      if (preview === 'check') {
        assert.equal(await win.evaluate(w => w.isVisible()), false);
        assert.match(await page.locator('.wordmark').innerText(), /临时预览/);
        await frame('08-preview');
        await refresh('插件市场');
        await papers.click();
        await button('确认加入', dialog).waitFor();
        await button('取消', dialog).click();
        await dialog.waitFor({ state: 'hidden' });
        await button('返回插件').click();
        await checkEntry('Skill');
        assert.deepEqual((await call('state.get')).skills, []);
        console.log('已验证独立预览入口、目录与取消，未显示窗口，未加入技能。');
        return;
      }
      const closed = new Promise(resolve => app.once('close', resolve));
      await win.evaluate(w => w.showInactive());
      console.log('已打开临时预览。点击插件标题右侧的“插件市场”开始体验。关闭此窗口后会清理临时数据。');
      await closed;
      app = null;
      return;
    }
    await frame('00-entry');
    await resize(660, 620);
    await checkEntry('Skill');
    await frame('00-entry-narrow');
    await app.evaluate(() => { globalThis.__externalSkills.offline = true; });
    for (const selected of ['MCP', 'Plugin']) {
      await tab(selected).click();
      await checkEntry(selected);
      await refresh('插件市场', true);
      if (selected === 'MCP') {
        report.layouts.push(await checkRows(source, 1));
        assert.equal(await failure.count(), 0);
        await frame('00-offline-no-cache');
        await refresh('仅刷新 Skill 列表', true);
        assert.match(await failure.innerText(), /请稍后重试/);
        await frame('00-no-cache-failure');
      }
      await search.fill(selected);
      for (const item of featured) {
        if (typeNames[item.kind] === selected) await button('查看 ' + item.name, source).waitFor();
      }
      assert.ok(await source.getByRole('listitem').count() < featured.length, 'Type search should narrow the results');
      await frame('00-search-' + selected.toLowerCase());
      await search.fill('');
      await checkUnchanged();
      await button('返回插件').click();
      await checkEntry(selected);
    }
    await resize(1320, 820);
    await app.evaluate(() => { globalThis.__externalSkills.offline = false; });
    const opened = await refresh('插件市场');
    report.layouts.push(await checkRows(source, 2));
    await frame('01-browse');
    await button('仅刷新 Skill 列表').hover();
    const refreshHint = page.getByRole('tooltip').filter({ hasText: '仅刷新 Skill 列表' });
    await refreshHint.waitFor();
    report.refreshHint = await refreshHint.innerText();
    assert.match(report.refreshHint, /不更新已加入的技能/);
    await page.mouse.move(1, 1);
    await refreshHint.waitFor({state:'hidden'});
    const requestsBeforeDetails = (await fixture()).requests;
    report.featured = [];
    for (const item of featured) report.featured.push(await checkFeatured(item));
    assert.equal((await fixture()).requests, requestsBeforeDetails, 'Static details do not initiate downloads');
    await papers.hover();
    const hint = page.getByRole('tooltip').filter({ hasText: name });
    await hint.waitFor();
    assert.match(await hint.innerText(), /Skill · /);
    assert.doesNotMatch(await hint.innerText(), /huggingface\/skills/);
    await page.mouse.move(1, 1);
    await hint.waitFor({ state: 'hidden' });
    await resize(660, 620);
    report.layouts.push(await checkRows(source, 1));
    await frame('02-narrow');
    await search.fill('server-memory');
    assert.deepEqual(await source.locator('h2').allTextContents(), ['MCP 1']);
    await frame('02-one-group');
    await search.fill('no-such-market-result');
    assert.equal(await source.locator('h2').count(), 0);
    assert.equal(await source.getByRole('listitem').count(), 0);
    await source.getByRole('status').filter({ hasText:'没有匹配的结果' }).waitFor();
    await frame('02-empty');
    await search.fill('');
    assert.equal(await source.locator('h2').count(),3);
    for (const kind of ['mcp', 'plugin']) {
      await filter.selectOption(kind);
      assert.equal(await source.locator('h2').count(),0);
      const expected = featured.filter(item => item.kind === kind).map(item => item.name);
      const titles = source.locator('.plugin-item-title');
      assert.deepEqual(await titles.allTextContents(), expected);
      await search.fill(expected[0].toLowerCase());
      assert.deepEqual(await titles.allTextContents(), expected.slice(0, 1));
      await frame('02-filter-' + kind);
      await search.fill('');
      assert.deepEqual(await titles.allTextContents(), expected);
    }
    await filter.selectOption('skill');
    assert.equal(await source.locator('.component-badge[data-kind=skill]').count(), opened.count);
    assert.equal(await source.getByRole('listitem').count(), opened.count);
    await filter.selectOption('all');
    assert.equal(await source.getByRole('listitem').count(), opened.count + featured.length);
    await checkUnchanged();
    await resize(1320, 820);
    const refreshed = await refresh('仅刷新 Skill 列表');
    assert.ok(Date.parse(refreshed.syncedAt) > Date.parse(opened.syncedAt), 'Manual refresh must update the snapshot');
    await search.fill('papers');
    await papers.waitFor();
    assert.ok(await source.getByRole('listitem').count() < refreshed.count);
    const glyph = await papers.locator('.component-badge[data-kind=skill] svg').innerHTML();
    assert.equal(await papers.locator('.component-type').count(), 0);
    await frame('03-search');
    await papers.click();
    await button('确认加入', dialog).waitFor();
    const heading = dialog.getByRole('heading', { name: new RegExp(name) });
    assert.equal(await heading.locator('.component-type').innerText(), 'Skill');
    assert.equal(await heading.locator('.component-badge[data-kind=skill] svg').innerHTML(), glyph);
    const attribution = dialog.locator('details').filter({ hasText: '许可与归属' });
    const summary = attribution.locator('summary');
    assert.match(await summary.innerText(), /Apache-2\.0/i);
    assert.equal(await attribution.evaluate(el => el.open), false);
    assert.doesNotMatch(await dialog.locator('.section-heading').innerText(), /huggingface\/skills|Hugging Face/);
    assert.match(await dialog.textContent(), /SKILL\.md/);
    assert.match(await dialog.textContent(), /默认停用/);
    await frame('04-detail');
    await summary.click();
    assert.ok((await attribution.innerText()).includes(refreshed.revision.slice(0, 8)));
    await button('查看归属 huggingface/skills', attribution).click();
    for (let retries = 0; retries < 50 && !(await fixture()).sourceLink; retries++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal((await fixture()).sourceLink, 'https://github.com/huggingface/skills');
    await summary.click();
    await button('查看原文', dialog).click();
    await button('查看说明', dialog).waitFor();
    assert.equal(await heading.locator('.component-type').innerText(), 'Skill');
    const original = await dialog.locator('pre.skill-source').textContent();
    assert.ok(original.includes(name));
    await frame('05-original');
    await button('取消', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual((await call('state.get')).skills, []);
    if (discoveryOnly) {
      await search.fill('');
      await app.evaluate(() => { globalThis.__externalSkills.offline = true; });
      assert.deepEqual(await refresh('仅刷新 Skill 列表'), refreshed);
      assert.match(await failure.innerText(), /已保留上次的结果/);
      assert.equal(await page.getByRole('alert').count(), 0);
      assert.equal(await dialog.count(), 0);
      await frame('07-cached');
      await app.evaluate(() => { globalThis.__externalSkills.offline = false; });
      const recovered = await refresh('仅刷新 Skill 列表');
      assert.notEqual(recovered.syncedAt, refreshed.syncedAt);
      assert.equal(await failure.count(), 0);
      report.retrySucceeded = true;
      await button('返回插件').click();
      // Cancelling keeps the tab from which browsing began. Only adding a Skill changes it.
      await checkEntry('Plugin');
      await checkUnchanged();
      report.discoveryOnly = true;
      report.offlineFallback = true;
      report.localRecordsUnchanged = true;
    } else {
      await papers.click();
      await button('确认加入', dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('status').filter({ hasText: '已加入 ' + name + '，默认停用。' }).waitFor();
      await checkEntry('Skill');
      await button('查看 ' + name, local).getByRole('img', { name: '已停用' }).waitFor();
      const { skills } = await call('state.get');
      assert.equal(skills.length, 1);
      const [added] = skills;
      assert.equal(added.name, name);
      assert.equal(added.enabled, false);
      assert.deepEqual(added.installation.origin, {
        repository: 'huggingface/skills', revision: refreshed.revision, license: 'Apache-2.0'
      });
      assert.ok(!(await call('skills.catalog')).skills.some(skill => skill.id === added.id));
      const entry = path.join(data, 'skills', added.id, 'SKILL.md');
      const bytes = await fs.readFile(entry);
      assert.equal(original, bytes.toString('utf8'), 'Original view matches the installed SKILL.md');
      report.added = { name, enabled: added.enabled, entryBytes: bytes.length };
      await frame('06-added');
      await button('查看 ' + name, local).click();
      const footer = dialog.locator('.skill-detail-footer');
      await footer.getByText('已安装', { exact: true }).waitFor();
      assert.doesNotMatch(await footer.innerText(), /huggingface\/skills|Hugging Face/);
      assert.equal(await dialog.locator('.component-badge[data-kind=skill] svg').innerHTML(), glyph);
      await button('Skill 更多操作', dialog).click();
      await page.getByRole('menuitem', { name: '查看原文' }).click();
      await footer.getByText('huggingface/skills · Apache-2.0 · ' + refreshed.revision.slice(0, 8), { exact: true }).waitFor();
      assert.ok(await button('立即试用', dialog).isDisabled());
      await button('关闭详情', dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      const reopened = await refresh('插件市场');
      await papers.getByRole('img', { name: '已加入' }).waitFor();
      await app.evaluate(() => { globalThis.__externalSkills.offline = true; });
      assert.deepEqual(await refresh('仅刷新 Skill 列表'), reopened);
      assert.match(await failure.innerText(), /已保留上次的结果/);
      assert.equal(await page.getByRole('alert').count(), 0);
      assert.equal(await dialog.count(), 0);
      assert.deepEqual((await call('state.get')).skills, skills);
      assert.deepEqual(await fs.readFile(entry), bytes);
      await frame('07-cached');
      await papers.click();
      await dialog.getByText('此技能已加入。').waitFor();
      assert.equal(await button('确认加入', dialog).count(), 0);
      await button('关闭', dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      await button('返回插件').click();
      await checkEntry('Skill');
      await button('更多操作 ' + name, local).click();
      await page.getByRole('menuitem', { name: '卸载 Skill' }).click();
      await button('卸载', dialog).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual((await call('state.get')).skills, []);
      await assert.rejects(fs.stat(entry), { code: 'ENOENT' });
      report.uninstalled = true;
    }
    assert.equal(await win.evaluate(w => w.isVisible() || w.isFocused()), false);
    report.hidden = true;
    report.fixture = await fixture();
    assert.deepEqual(report.fixture.blocked, []);
    assert.deepEqual(report.errors, []);
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  } finally {
    if (app) await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
