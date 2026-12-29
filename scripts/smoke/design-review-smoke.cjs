const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { checkCatalogLayout } = require('../fixtures/catalog-list-fixture.cjs');

const zone = 'Asia/Shanghai';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date());
const day = n => today.slice(0, 8) + String(n).padStart(2, '0');
const meeting = (date, title, start, end) => ({
  id: date + start, title, start: date + 'T' + start + ':00+08:00', end: date + 'T' + end + ':00+08:00',
  allDay: false, startDate: null, endDate: null
});
const meetings = [
  meeting(today, '产品设计周会', '10:00', '10:30'),
  meeting(today, '移动端原型走查', '14:00', '15:00'),
  ...[2, 5, 9, 14, 16, 19, 23, 28].filter(n => day(n) !== today)
    .map(n => meeting(day(n), '项目进度同步', '11:00', '11:30'))
];

async function seed(page, data) {
  const call = (op, payload) => page.evaluate(async ([operation, input]) => {
    const result = await window.workday.call(operation, input);
    if (!result.ok) throw Error(operation + ' ' + result.error.message);
    return result.value;
  }, [op, payload]);
  await page.evaluate(timezone => localStorage.setItem('workday.weather', JSON.stringify({
    mode: 'manual', location: { name: '杭州', region: '浙江省', country: '中国', latitude: 30.29, longitude: 120.16, timezone }
  })), zone);

  const ids = ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini'];
  const source = await call('sources.save', { name: '团队模型', baseUrl: 'https://gateway.example.com/v1',
    models: ids.map(id => ({id, name:id, supportsTools:false})) });
  await call('sources.chatModels', {id:source.id, expectedVersion:source.version, chatModelIds:ids.slice(0, 2)});
  const model = { sourceId: source.id, modelId: ids[0] };
  await call('settings.defaultModel', { model });
  for (const [title, priority, completed] of [
    ['确认首页交互稿', 'P0', false], ['整理用户访谈记录', 'P1', false],
    ['更新组件使用说明', 'P2', false], ['同步本周设计排期', 'P2', true]
  ]) {
    await call('tasks.save', { title, notes: '', projectId: null, date: today, priority, completed,
      completedDate: completed ? today : null });
  }
  for (const n of [1, 3, 4, 7, 8, 10, 11, 14, 15, 16, 18, 21, 22, 24, 25, 28]) {
    if (day(n) === today) continue;
    const date = day(n), completed = date < today;
    for (const title of ['梳理体验反馈', '复核内容', '设计验收'].slice(0, 1 + n % 3)) {
      await call('tasks.save', { title, date, notes: '', projectId: null, completed, completedDate: completed ? date : null,
        priority: n % 7 === 0 ? 'P1' : 'P2' });
    }
  }
  for (const [name, titles] of [
    ['品牌手册', ['新版配色与插图风格', '品牌素材清单']],
    ['用户研究', ['访谈记录归纳', '整理可用性测试问题']],
    ['移动端改版', ['消息列表的空状态', '首页信息层级', '首版上线前走查清单']],
    [null, ['整理本周会议纪要', '准备下周工作计划']]
  ]) {
    let projectId = null;
    if (name) {
      const directory = path.join(data, name);
      await fs.mkdir(directory);
      projectId = (await call('projects.save', {name, description:'', directory})).id;
    }
    for (const title of titles) await call('conversations.create', {title, projectId, date:null, model});
  }
  const context = { date:null, taskIds:[], knowledgeRefs:[], skillRef:null, mcpRefs:[] };
  for (const [name, time, weekday] of [['整理今日会议纪要', '17:30'], ['准备每周设计简报', '09:00', 1], ['汇总用户反馈', '16:00', 5]]) {
    const spec = { timezone:zone, time, ...(weekday ? {kind:'weekly',weekday} : {kind:'daily'}) };
    const saved = await call('schedules.save', { name, projectId:null, spec, model, context, enabled:false, prompt:name });
    assert.equal(saved.enabled, false);
  }
  for (const [name, category] of [['品牌视觉指南', '设计'], ['用户访谈提纲', '研究'], ['组件验收清单', '设计']]) {
    await call('knowledge.save', {name, category, content:name + ' · 团队共享文档', projectId:null});
  }
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executablePath = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/design-review', executablePath ? 'stage' : 'source'));
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-design-')));
  const env = {...process.env, WORKDAY_DATA_DIR:data, CODEX_HOME:path.join(data,'codex'), WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
  delete env.ELECTRON_RUN_AS_NODE;
  await fs.mkdir(output, {recursive:true});
  const errors = [], screens = [];
  let app;
  try {
    app = await launchWithWeatherFixture(_electron, {executablePath:executablePath || require('electron'), args:executablePath ? [] : [root], env},
      {mockHolidays:true, credentials:true, meetings:{status:'ready',meetings}, forecastQueue:[{minBase:7,code:2}]});
    const page = await getMainFixturePage(app);
    const win = await app.browserWindow(page);
    await win.evaluate(w => { w.webContents.setBackgroundThrottling(false); w.showInactive(); });
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.route(/^https?:/, route => { errors.push('Unexpected external request'); return route.abort(); });
    await app.evaluate(({ipcMain}) => {
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, payload) => {
        if (['chat.send','chat.retry','sources.test','sources.models','schedules.run','schedules.toggle'].includes(op))
          throw Error('Disabled in visual review: ' + op);
        return original(event, op, payload);
      });
    });
    const nav = page.getByRole('navigation', { name:'全局导航' });
    const button = (scope, name) => scope.getByRole('button', {name, exact:true});
    const go = name => button(nav, name).click();
    const resize = async (width, height) => {
      await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
      await page.waitForFunction(width => innerWidth === width, width);
    };
    const pages = { Home:'home', 项目:'projects', 定时任务:'schedules', 知识库:'knowledge', 插件:'plugins', 工作流:'chat-flows', 设置:'settings' };
    const action = {
      Home: '今天', 项目: '创建项目', 定时任务: '创建计划',
      插件: '新增 Skill', 设置: '添加模型源'
    };
    async function capture(file) {
      await page.mouse.move(1,1);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      await page.screenshot({path:path.join(output,file), scale:'css', animations:'disabled'});
      const layout = await page.evaluate(() => ({
        width:innerWidth, height:innerHeight,
        overflow:[document.documentElement,...document.querySelectorAll('.app-shell,.workspace,.workspace-surface,.workspace-content,.page')]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
      }));
      console.log(file, JSON.stringify(layout));
      screens.push({file,...layout});
      assert.deepEqual(layout.overflow, [], file);
    }
    async function review(prefix, names) {
      const narrow = prefix.endsWith('narrow');
      await button(nav, narrow ? '展开侧栏' : '收起侧栏').waitFor();
      await page.locator('.app-shell').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      const labels = await nav.locator('button:not([aria-expanded])').evaluateAll(nodes => nodes.map(n => n.innerText.trim()));
      assert.deepEqual(labels, narrow ? namesOfNav.map(()=>'') : namesOfNav, 'Navigation should show labels only with room');
      let firstHeading;
      for (const name of names) {
        await go(name);
        if (name === 'Home') await page.locator('.meeting-title').filter({hasText:'产品设计周会'}).waitFor();
        if (name === '项目') {
          await page.locator('.project-sidebar').waitFor();
          const footer = page.locator('.workspace.projects .composer-input > .composer-footer');
          await footer.locator('.project-picker').waitFor();
          assert.equal(await footer.locator('.composer-picker').count(), 2);
          assert.equal(await footer.locator('.model-picker').count(), 1);
          assert.equal(await page.locator('.composer-meta').count(), 0);
        }
        if (name === '设置') {
          const tabs = page.getByRole('tablist', {name:'设置分类'}).getByRole('tab');
          assert.deepEqual(await tabs.allTextContents(), ['通用','模型','功能与权限','数据与连接']);
          assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
          await page.locator('.system-settings .appearance-settings').waitFor();
          assert.equal(await page.locator('.default-models,.system-computer-use,.system-meeting-pack').count(), 0);
        }
        if (!['Home','项目'].includes(name)) {
          const heading = page.getByRole('heading',{name,level:1,exact:true});
          await heading.waitFor();
          const {x, y} = await heading.boundingBox();
          firstHeading ??= {x, y};
          assert.ok(Math.abs(x - firstHeading.x) < 1 && Math.abs(y - firstHeading.y) < 1, name + ' header alignment');
        }
        if (name === '工作流') {
          const catalog = page.getByRole('complementary', {name:'对话流程目录', exact:true});
          await catalog.locator('.harness-catalog-item').first().click({trial:true});
          assert.equal(await page.getByRole('group',{name:'工作流视图'}).count(), 0);
          for (const retired of ['生图工作流', '画布', '导入 API', '保存工作流']) {
            assert.equal(await button(page, retired).count(), 0, retired);
          }
          assert.ok(await page.locator('.harness-canvas').evaluate(node => {
            const style = getComputedStyle(node);
            return style.backgroundImage.includes('radial-gradient') && style.backgroundSize === '16px 16px' && style.borderTopWidth === '1px';
          }));
        }
        await capture(prefix + '-' + pages[name] + '.png');
        if (name === 'Home') {
          const month = page.locator('.month-grid');
          assert.equal(await month.locator('.day').count(), narrow ? 0 : 42);
          assert.equal(await page.locator('.week-strip .week-day').count(), narrow ? 7 : 0);
          const composer = page.locator('.composer[data-collapsed=true]');
          assert.equal((await composer.boundingBox()).height, 40);
          assert.equal(await composer.locator('.composer-meta:visible,.composer-footer .composer-picker:visible,.send:visible').count(), 0);
          // Electron can restore native hover after a screenshot or window resize.
          await page.mouse.move(1,1);
          assert.ok(await page.locator('.task-actions [data-reveal]').evaluateAll(nodes =>
            nodes.length > 0 && nodes.every(node => getComputedStyle(node).opacity === '0')));
          if (!narrow) {
            const centerY = selector => page.locator(selector).evaluate(el => {
              const rect = el.getBoundingClientRect();
              return rect.top + rect.height / 2;
            });
            assert.ok(Math.abs(await centerY('.calendar h1') - await centerY('.day-panel .activity-entry')) <= 2,
              'The month heading and the featured activity align vertically');
          }
          assert.equal(await page.locator('.task-project-picker .lucide-folder').count(), 4, 'Unassigned items use the project icon');
          const layout = await page.locator('.day-panel').evaluate(panel => {
            const rect = selector => panel.querySelector(selector).getBoundingClientRect();
            const center = selector => {
              const box = rect(selector);
              return box.left + box.width / 2;
            };
            const input = panel.querySelector('.day-items .task-title input');
            const style = getComputedStyle(input);
            const heading = '.day-items .day-group-heading';
            return {
              checkbox: center(heading + ' > .icon') - center('.day-items .task-row .mantine-Checkbox-root'),
              activity: rect(heading + ' > .icon').left - rect('.activity-title').left,
              add: center(heading + ' > .icon') - center('.task-add .icon'),
              title: rect(heading + ' > span').left - input.getBoundingClientRect().left
                - parseFloat(style.paddingLeft) - parseFloat(style.borderLeftWidth),
              count: rect(heading + ' .day-group-count').right - rect('.day-items .task-actions').right,
              weatherGap: rect('svg.weather-art[data-weather-art]').left - rect('.weather-copy').right
            };
          });
          const { weatherGap, ...offsets } = layout;
          for (const [key, dx] of Object.entries(offsets)) {
            assert.ok(Math.abs(dx) <= 1, `${prefix} agenda ${key} misaligned by ${dx}px`);
          }
          assert.ok(weatherGap >= 0, 'Weather text must stay clear of the illustration');
          await page.locator('.day-panel .day-heading').screenshot({
            path: path.join(output, prefix + '-banner.png'), animations: 'disabled'
          });
          const toggle = button(page, '月历');
          assert.equal(await toggle.isVisible(), narrow);
          if (narrow) {
            const selection = page.locator('.week-day[aria-pressed=true]');
            const date = async () => (await selection.getAttribute('aria-label')).slice(0,10);
            const selected = await date();
            assert.equal(selected, today);
            assert.equal(await selection.locator('.week-dot').count(), 1);
            assert.ok(await page.locator('.workspace-content').evaluate(host => {
              const area = host.getBoundingClientRect();
              return ['.week-strip','.day-panel','.task-list','.composer'].every(selector => {
                const box = host.querySelector(selector).getBoundingClientRect();
                return box.height > 0 && box.top >= area.top && box.bottom <= area.bottom + 1;
              });
            }), 'The week, agenda, and composer fit without scrolling');
            const draft = page.getByRole('textbox',{name:'消息输入',exact:true});
            await draft.fill('日程切换保留的草稿');
            await button(page,'下周').click();
            assert.equal(Date.parse(await date()) - Date.parse(selected), 7 * 86400000);
            await button(page,'上周').click();
            assert.equal(await date(), selected);
            await toggle.press('Enter');
            await month.waitFor();
            assert.equal(await month.locator('.day').count(), 42);
            assert.equal((await month.locator('.selected').getAttribute('aria-label')).slice(0,10), selected);
            await toggle.press('Enter');
            await selection.waitFor();
            assert.equal(await date(), selected);
            assert.equal(await draft.inputValue(),'日程切换保留的草稿');
            assert.ok(await toggle.evaluate(n => n === document.activeElement));
            await draft.fill('');
            await draft.blur();
            await composer.waitFor();
          }
        }
        if (name === '定时任务') {
          const rows = page.getByRole('list', {name:'定时任务列表'}).getByRole('listitem');
          assert.equal(await rows.count(),3);
          assert.equal(await rows.getByText('已暂停', {exact:true}).count(), 3);
          await checkCatalogLayout(page.locator('.schedule-list'));
        }
        if (name === '知识库') {
          const library = page.getByRole('tablist', {name:'知识库分类'});
          assert.equal(await library.getByRole('tab').count(), 2);
          await library.getByRole('tab', {name:/^知识树\s*0$/,selected:true}).waitFor();
          await page.getByRole('tabpanel').locator('.empty-compact svg.empty-art[data-empty-art="knowledge"]').waitFor();
          await page.getByRole('textbox',{name:'搜索资料'}).waitFor({state:'hidden'});
          await library.getByRole('tab', {name:/^我的资料\s*3$/}).click();
          await page.getByRole('textbox',{name:'搜索资料'}).click({trial:true});
          for (const label of ['新建资料','导入文件']) assert.equal(await button(page,label).count(),0);
          await capture(prefix + '-references.png');
        }
        if (name === '设置') {
          await page.getByRole('tab', {name:'功能与权限',exact:true}).click();
          await page.locator('.feature-settings .system-meeting-pack').waitFor();
          await capture(prefix + '-features.png');
          await page.getByRole('tab', {name:'模型',exact:true}).click();
          await page.locator('.source-detail .default-models').waitFor();
          await capture(prefix + '-defaults.png');
          await page.locator('.source-select').first().click();
          await page.locator('.model-card').first().waitFor();
          await capture(prefix + '-models.png');
          const y = selector => page.locator(selector).evaluate(node => node.getBoundingClientRect().top);
          assert.ok(await y('.source-heading') < await y('.source-test') && await y('.source-test') < await y('.source-activity'));
          assert.equal(await page.locator('.default-models').count(), 0);
        }
        if (name !== '工作流' && name !== '知识库') await button(page, action[name]).click({trial:true});
        if (name === 'Home') await button(page, '新增待办').click({trial:true});
        if (name === 'Home' || name === '项目') {
          await page.getByRole('textbox', {name:'消息输入',exact:true}).click({trial:true});
          if (name === 'Home' && prefix.endsWith('narrow')) await capture(prefix + '-agenda.png');
        }
      }
    }
    const namesOfNav = ['首页','项目','定时任务','知识库','插件','工作流','设置'];
    await nav.waitFor();
    await seed(page, data);
    await resize(1320, 780);
    await setFixtureTheme(page, 'mono');
    await review('mono', Object.keys(pages));
    await resize(660, 620);
    await review('narrow', Object.keys(pages));
    await resize(1320, 780);
    await setFixtureTheme(page, 'system');
    await review('system', ['Home','项目','知识库','工作流','设置']);
    await setFixtureTheme(page, 'dark');
    await go('设置');
    await page.getByRole('tab', {name:'通用',exact:true}).click();
    await button(page,'标准').click();
    await page.locator('.appearance-settings[aria-busy="false"]').getByRole('button', {name:'标准',exact:true,pressed:true}).waitFor();
    assert.equal(await page.locator('.workspace-surface').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(24, 25, 28)');
    await review('dark', ['Home','项目','知识库','工作流','设置']);
    await resize(660, 620);
    await review('dark-narrow', ['Home','项目','知识库','工作流','设置']);
    assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(output,'result.json'), JSON.stringify({screens,errors}, null, 2));
  } finally {
    try { if (app) await app.close(); }
    finally { await fs.rm(data, {recursive:true,force:true}); }
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
