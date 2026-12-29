const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme, chooseTheme, assertBackground } = require('../fixtures/appearance-fixture.cjs');

const root = path.resolve(__dirname, '../..');
const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
const kind = executable ? 'stage' : 'source';
const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright', 'workspace-spacing-' + kind));
const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, label + ': ' + a + ' vs ' + b);

// Read layout from the live renderer, including both sides of each possible seam.
function measure() {
  const find = selector => document.querySelector(selector);
  const rect = element => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const surface = find('.workspace-surface'), host = find('.workspace');
  const sidebar = find('.project-sidebar'), box = rect(surface), work = rect(host);
  const style = getComputedStyle(surface);
  const paint = (element, pseudo) => {
    const s = getComputedStyle(element, pseudo);
    return { color: s.backgroundColor, image: s.backgroundImage, shadow: s.boxShadow, blur: s.backdropFilter,
      radius: s.borderRadius, edges: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(parseFloat) };
  };
  const shell = find('.app-shell');
  const section = find('.nav-items [data-section-start]');
  const textRect = node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return rect(range);
  };
  const wordmark = find('.wordmark');
  const brandText = [...wordmark.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim() === 'WorkDay');
  const active = find('.navigation [aria-current="page"]');
  const toggle = find('.navigation button[aria-expanded]');
  const collapsed = toggle.getAttribute('aria-expanded') === 'false';
  const titlebar = {
    logo:rect(find('.wordmark-logo')), text:textRect(brandText),
    logoGap:parseFloat(style.getPropertyValue('--space-6')),
    trigger:rect(find('.title-menu')), label:wordmark.innerText.trim(),
    summary:textRect(find('.today-summary')), summaryText:find('.today-summary').innerText,
    collapsed, toggle:rect(toggle), settings:rect(find('.settings-nav')),
    iconCenters:Array.from(document.querySelectorAll('.navigation button:not([aria-expanded]) .icon'), icon => {
      const bounds = rect(icon);
      return (bounds.left + bounds.right) / 2;
    }),
    labels:collapsed ? [] : Array.from(document.querySelectorAll('.navigation button > span'), label => textRect(label).left),
    activeInset:rect(active.querySelector('.icon')).left - rect(active).left,
    activeRightPadding:parseFloat(getComputedStyle(active).paddingRight),
    sectionGap:rect(section).top - rect(section.previousElementSibling).bottom,
    expectedGap:parseFloat(style.getPropertyValue('--space-16'))
  };
  const handle = sidebar?.querySelector('.project-sidebar-resizer');
  const line = handle && getComputedStyle(handle, '::after');
  const parts = Object.fromEntries(['.navigation', '.titlebar', '.project-sidebar', '.project-page', '.calendar', '.primary-area', '.conversation-column', '.daily-wrapper', '.day-panel', '.chat', '.page'].flatMap(selector => {
    const node = find(selector);
    return node?.getBoundingClientRect().height ? [[selector, { ...paint(node), rect: rect(node) }]] : [];
  }));
  return {
    box, work, titlebar, gutters: [box.top-work.top, work.right-box.right, work.bottom-box.bottom, box.left-work.left],
    gutterToken: parseFloat(style.getPropertyValue('--space-workspaceGutter')),
    card: paint(surface), clip: [style.overflowX, style.overflowY], parts,
    shell: [paint(shell), paint(shell, '::before'), paint(shell, '::after')],
    standalone: !['.navigation','.titlebar'].some(s => surface.contains(find(s))),
    contained: [...host.querySelectorAll('.page,.calendar,.day-panel,.chat,.project-sidebar')].every(n => surface.contains(n)),
    seam: handle && { inCard: ['.project-new-chat','.projects-section','.projectless-section','.conversation-column'].every(s => surface.contains(find(s))),
      handle: rect(handle), handlePaint: paint(handle), width: parseFloat(line.width), height: parseFloat(line.height),
      color: line.backgroundColor, content: line.content, resting: !handle.matches(':hover,:focus-visible'),
      before: getComputedStyle(handle, '::before').content, seamPaint: paint(handle, '::after') },
    overflow: document.documentElement.scrollWidth > innerWidth + 1 || surface.scrollWidth > surface.clientWidth + 1,
    theme: document.documentElement.dataset.theme,
    selectedShadow: getComputedStyle(active).boxShadow
  };
}

async function main() {
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-surface-')));
  const checks = [], layouts = {}, frames = [], errors = [];
  let app, page, mainWindow;
  const check = message => { checks.push(message); console.log(message); };
  const nav = name => page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name, exact: true }).click();
  const button = name => page.getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const call = async (op, input) => {
    const r = await page.evaluate(({ op, input }) => window.workday.call(op, input), { op, input });
    assert.equal(r.ok, true, JSON.stringify(r)); return r.value;
  };
  const size = async (w, h) => {
    // macOS may constrain tall windows to the available display height.
    const viewport = await mainWindow.evaluate((win, size) => {
      win.setContentSize(...size);
      return win.getContentSize();
    }, [w, h]);
    console.log('Window requested', [w, h], 'content', viewport);
    assert.equal(viewport[0], w);
    assert.ok(viewport[1] >= 620 && viewport[1] <= h);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, viewport);
    await button(w <= 1160 ? '展开侧栏' : '收起侧栏').waitFor();
  };
  const frame = async name => {
    await page.mouse.move(1, 1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    frames.push(name + '.png');
  };
  const capture = async name => {
    await page.mouse.move(1, 1);
    await page.locator('.app-shell').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await page.locator('.project-sidebar-resizer').evaluateAll(async handles => {
      for (const handle of handles) {
        handle.blur();
        getComputedStyle(handle, '::after').backgroundColor;
        await Promise.all(handle.getAnimations({subtree:true}).map(animation => animation.finished));
      }
    });
    const m = layouts[name] = await page.evaluate(measure);
    assert.equal(m.shell.filter(layer => /blur\([1-9]/.test(layer.blur)).length, 1, name + ' one shared glass layer');
    assert.deepEqual(m.card.edges, [1,1,1,1], name + ' shared panel border');
    assert.equal(m.card.color, m.theme === 'dark' ? 'rgb(24, 25, 28)' : 'rgb(255, 255, 255)');
    assert.equal(m.card.shadow.includes('inset'), m.theme === 'dark', name + ' inset highlight only in dark mode');
    assert.equal(m.selectedShadow, 'none', name + ' flat navigation selection');
    const {trigger,logo,text,collapsed,iconCenters,labels,activeInset,activeRightPadding,sectionGap,expectedGap} = m.titlebar;
    const bar = m.parts['.titlebar'].rect;
    near(bar.bottom,44,name + ' titlebar height');
    near(m.box.top,bar.bottom,name + ' content starts at the titlebar edge');
    assert.equal(m.titlebar.label,'WorkDay');
    const {summary,summaryText} = m.titlebar;
    assert.equal(summaryText,'今日还有 4 项待办，慢慢来');
    near(trigger.left,80,name + ' left title clear of window controls');
    assert.ok(summary.left >= trigger.right && summary.right < bar.right, name + ' task summary beside the title menu');
    for (const part of [trigger,logo,text,summary]) near((part.top+part.bottom)/2,bar.bottom/2,name + ' vertically centered title');
    if (process.platform === 'darwin') {
      const lights = await mainWindow.evaluate(win=>win.getWindowButtonPosition());
      near(lights.y+7,bar.bottom/2,name + ' macOS window buttons');
    }
    assert.ok(logo.right < text.left && text.right > text.left, name + ' logo precedes WorkDay');
    near(text.left - logo.right,m.titlebar.logoGap,name + ' wordmark spacing');
    assert.equal(logo.right - logo.left,28,name + ' logo width');
    assert.equal(logo.bottom - logo.top,28,name + ' logo height');
    near(sectionGap,expectedGap,name + ' navigation section gap');
    assert.equal(iconCenters.length,7);
    const {toggle, settings} = m.titlebar;
    if (collapsed) {
      iconCenters.forEach(x => near(x, m.box.left / 2, name + ' centered navigation icon'));
      near((toggle.left + toggle.right) / 2, m.box.left / 2, name + ' centered expand button');
      assert.ok(toggle.bottom <= settings.top, name + ' expand above settings');
    } else {
      near((toggle.top + toggle.bottom) / 2, (settings.top + settings.bottom) / 2, name + ' collapse aligned with settings');
      assert.ok(toggle.left >= settings.right, name + ' collapse right of settings');
      assert.equal(labels.length,7);
      near(Math.max(...iconCenters),Math.min(...iconCenters),name + ' aligned navigation icons');
      near(Math.max(...labels),Math.min(...labels),name + ' aligned navigation labels');
      assert.ok(activeInset >= 8 && activeInset <= 16,name + ' active navigation inset: ' + activeInset);
      near(activeInset,activeRightPadding,name + ' symmetric navigation padding');
    }
    await assertBackground(page.locator('.navigation [aria-current="page"]'), 'var(--nav-selected)');
    assert.ok(m.standalone && m.contained && !m.overflow, name + ': main contents sit inside the card and chrome outside, without horizontal overflow');
    assert.ok(m.gutterToken > 0);
    m.gutters.forEach((value, i) => near(value, i === 0 ? 0 : m.gutterToken, name + ' gutter ' + i));
    assert.ok(parseFloat(m.card.radius) > 0 && m.clip.every(v => ['clip','hidden','auto'].includes(v)), name + ': rounded clipped card');
    if (m.seam) {
      const seam = m.seam, left = m.parts['.project-sidebar'].rect, right = m.parts['.conversation-column'];
      assert.ok(seam.inCard && seam.resting, name + ' project controls and chat share one card at rest');
      near(left.left, m.box.left + m.card.edges[3], 'Sidebar at inner left edge');
      near(right.rect.right, m.box.right - m.card.edges[1], 'Chat at inner right edge');
      near(left.right, right.rect.left, 'Sidebar meets chat');
      near(seam.handle.top, m.box.top + m.card.edges[0], 'Divider starts at inner top edge');
      near(seam.handle.bottom, m.box.bottom - m.card.edges[2], 'Divider ends at inner bottom edge');
      near((seam.handle.left + seam.handle.right) / 2, left.right, 'Handle centered on seam');
      near(seam.height, seam.handle.bottom - seam.handle.top, 'Painted line covers handle height');
      assert.ok(seam.handle.right - seam.handle.left > seam.width, 'Drag target is wider than its painted line');
      assert.equal(seam.width, 1, 'Single 1px divider');
      assert.equal(seam.content, '""'); assert.equal(seam.before, 'none');
      await assertBackground(page.locator('.project-sidebar-resizer'), 'var(--border-subtle)', '::after');
      assert.notEqual(seam.color, 'rgba(0, 0, 0, 0)');
      assert.equal(seam.handlePaint.color, 'rgba(0, 0, 0, 0)');
      for (const paint of [seam.handlePaint, seam.seamPaint]) {
        assert.deepEqual(paint.edges, [0,0,0,0]); assert.equal(paint.shadow, 'none');
      }
      assert.equal(right.edges[3], 0, 'Chat does not add a second left border');
    }
    for (const selector of ['.titlebar','.navigation','.project-sidebar','.project-page']) {
      const chrome = m.parts[selector];
      if (!chrome) continue;
      assert.deepEqual(chrome.edges, [0,0,0,0], name + ' seamless ' + selector);
      assert.equal(chrome.image, 'none', selector + ' transparent chrome');
      assert.equal(chrome.color, 'rgba(0, 0, 0, 0)', selector + ' transparent chrome');
      assert.equal(chrome.shadow, 'none', selector + ' has no dividing shadow');
      assert.equal(chrome.blur, 'none', selector + ' uses the common glass layer');
    }
    for (const selector of ['.calendar', '.day-panel', '.page', '.chat']) {
      const inner = m.parts[selector];
      if (!inner) continue;
      assert.equal(parseFloat(inner.radius), 0, name + ' flat inner section ' + selector);
      assert.equal(inner.shadow, 'none', name + ' no inner card shadow ' + selector);
      assert.equal(inner.image, 'none', name + ' no inner card gradient ' + selector);
    }
    await frame(name);
    if (name === 'mono-home' || name === 'dark-home') {
      await page.screenshot({ path:path.join(output, name + '-title.png'), clip:{x:0,y:0,width:540,height:78} });
    }
    return m;
  };
  const scrollToEnd = async (last, name) => {
    const before = await page.evaluate(measure);
    const owner = await last.evaluateHandle(el => {
      for (let p=el.parentElement; p; p=p.parentElement)
        if (['auto','scroll'].includes(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1) return p;
    });
    assert.ok(owner.asElement(), name + ' contains a real scrollable region');
    await owner.evaluate(el => { el.scrollTop = 0; });
    await last.scrollIntoViewIfNeeded();
    const pos = await owner.evaluate(el => el.scrollTop);
    const final = await last.boundingBox();
    assert.ok(pos > 0 && final.y >= before.box.top-1 && final.y + final.height <= before.box.bottom+1, name + ' last control reachable inside the card');
    assert.deepEqual((await page.evaluate(measure)).box, before.box, name + ' card frame is fixed');
    await owner.dispose();
  };
  try {
    await fs.mkdir(output, { recursive: true });
    const env = { ...process.env, WORKDAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'), args: executable ? [] : [root], env, timeout: 30000 }, { mockHolidays: true, credentials: true });
    page = await getMainFixturePage(app);
    mainWindow = await app.browserWindow(page);
    await mainWindow.evaluate(win => { win.webContents.setBackgroundThrottling(false); win.showInactive(); });
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:\/\//, route => { errors.push('unexpected renderer network'); return route.abort(); });
    const runtime = await app.evaluate(({ app, ipcMain }, expected) => {
      if (app.getPath('userData') !== expected) throw Error('Data isolation mismatch');
      const original = ipcMain._invokeHandlers.get('workday:call');
      globalThis.__surfaceFixture = { blocked: [], histories: {} };
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call', (event, op, input) => {
        if (op === 'conversations.history' && Object.hasOwn(globalThis.__surfaceFixture.histories, input.id))
          return { ok: true, value: globalThis.__surfaceFixture.histories[input.id] };
        if (['chat.send','chat.retry','chat.continue','sources.models','sources.test','schedules.run','mcp.discover','mcp.call','mcp.readResource','git.connect','git.repositories','git.import','projects.download','skills.approveRun'].includes(op)) {
          globalThis.__surfaceFixture.blocked.push(op); throw Error('External operation disabled');
        }
        return original(event, op, input);
      });
      return { executable: process.execPath, app: app.getAppPath(), isolated: true };
    }, data);
    if (executable) {
      const appRoot = path.resolve(path.dirname(executable), '../Resources/app');
      assert.equal(runtime.executable, path.resolve(executable)); assert.equal(runtime.app, appRoot);
      assert.equal(fileURLToPath(page.url()), path.join(appRoot, 'dist/renderer/index.html'));
    }
    await setFixtureTheme(page, 'mono');
    await size(1500, 800);
    const titlebar = page.locator('.titlebar');
    assert.ok((await titlebar.innerText()).includes('今日剩余待办 0 项，留一点时间给自己'), 'Empty day retains the title description');
    if (process.platform === 'darwin') {
      // DOM rectangles use CSS pixels, but the native button origin is in Mac points.
      const width = await mainWindow.evaluate(win => win.getContentSize()[0]);
      for (const zoom of [1.1, 0.9, 1.25, 1]) {
        await mainWindow.evaluate((win, factor) => win.webContents.setZoomFactor(factor), zoom);
        await page.waitForFunction(expected => Math.abs(innerWidth - expected) <= 1, width / zoom);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const lights = await mainWindow.evaluate(win => win.getWindowButtonPosition());
        const {trigger, logo, text, summary} = (await page.evaluate(measure)).titlebar;
        for (const [label, rect] of Object.entries({trigger, logo, text, summary})) {
          near((rect.top + rect.bottom) / 2 * zoom, lights.y + 7, label + ' and native controls at ' + zoom);
        }
      }
      console.log('Title menu, logo, wordmark and summary align with macOS controls at 110%, 90%, 125% and 100%.');
    }
    const [date, tomorrow] = await page.evaluate(() => {
      const now = new Date(), format = new Intl.DateTimeFormat('sv-SE');
      return [format.format(now), format.format(now.setDate(now.getDate()+1))];
    });
    const removed = await call('tasks.save', { title:'已移除事项', date, notes:'', completed:false, projectId:null });
    await call('tasks.delete', { id:removed.id, expectedVersion:removed.version });
    await call('tasks.save', { title:'明日事项', date:tomorrow, notes:'', completed:false, projectId:null });
    for (const title of ['核对版本说明', '整理验收记录', '更新设计稿', '确认交付时间'])
      await call('tasks.save', { title, date, notes:'', dueDate:null, priority:'P2', completed:false, projectId:null });
    const four = titlebar.getByText('今日还有 4 项待办，慢慢来', { exact:true });
    await four.waitFor();
    const task = page.getByRole('checkbox',{name:'完成 核对版本说明'});
    await task.click();
    await titlebar.getByText('今日还有 3 项待办，慢慢来', { exact:true }).waitFor();
    await task.click();
    await four.waitFor();
    await page.locator('.month-grid .day[aria-pressed=false]').first().click();
    assert.ok(await four.isVisible(), 'Selecting a different day keeps today’s count');
    await button('今天').click();
    check('Today’s summary follows edits and stays on today when selecting another day.');
    assert.equal(await page.locator('.workspace-surface').count(), 1, 'Home should contain one shared main surface for calendar and schedule');
    const surface = await page.locator('.workspace-surface').elementHandle();
    const source = await call('sources.save', { name:'工作区示例', baseUrl:'http://127.0.0.1:1/v1', models:[{id:'offline',name:'离线模型',supportsTools:false}] });
    await call('sources.chatModels',{id:source.id, expectedVersion:source.version, chatModelIds:['offline']});
    const model = {sourceId:source.id, modelId:'offline'};
    const directory=path.join(data,'release-notes'); await fs.mkdir(directory);
    const projectFixture=await call('projects.save',{name:'版本验收',description:'用于隔离界面验证',directory});
    for (const name of ['工作区规范','验收手册']) {
      const schedule=await call('schedules.save',{name:name+'复核',prompt:'合成验收数据',projectId:projectFixture.id,model,
        context:{date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]},spec:{kind:'weekly',weekday:1,time:'09:00',timezone:'Asia/Shanghai'}});
      assert.equal(schedule.enabled,false,'Fixture schedules remain paused');
    }
    await call('skills.save',{name:'布局复核',description:'核对窗口、目录和表单的可见边界。',content:'# 工作区验收'});
    const chat = await call('conversations.create', { title:'本周交付记录', projectId:projectFixture.id, date:null, model });
    for (let i = 1; i <= 28; i++)
      await call('conversations.create', { title:'独立滚动记录 ' + i, projectId:null, date:null, model:null });
    const history = Array.from({length:24}, (_, i) => ({id:randomUUID(),conversationId:chat.id,requestId:randomUUID(),role:i % 2 ? 'assistant':'user',content: i % 2 ? '已核对首页、目录和设置中的布局。交互验收记录保存在本次迭代中。':'请核对第 ' + (i+1) + ' 项验收记录。',status:'complete',createdAt:new Date().toISOString()}));
    await app.evaluate((_, {id,history}) => { globalThis.__surfaceFixture.histories[id]=history; }, {id:chat.id,history});

    for (const [label, slug] of [['Home','home'],['项目','projects'],['定时任务','schedules'],['知识库','knowledge'],['插件','plugins'],['工作流','workflows'],['设置','settings']]) {
      await nav(label);
      if (label === '工作流') await page.getByRole('complementary',{name:'对话流程目录',exact:true}).waitFor();
      if (label === '知识库') {
        await page.getByRole('tab',{name:/^知识树\s*0$/,selected:true}).waitFor();
        await page.getByRole('tab',{name:/^我的资料\s*0$/,selected:false}).waitFor();
      }
      if (label === '项目') {
        const group = button(projectFixture.name);
        if (await group.getAttribute('aria-expanded') === 'true') await group.click();
        assert.equal(await group.getAttribute('aria-expanded'),'false');
        await group.click();
        await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
        await page.getByRole('log',{name:'对话记录'}).locator('article').last().waitFor();
      }
      assert.ok(await surface.evaluate(el => el === document.querySelector('.workspace-surface')), label + ' retains the mounted surface');
      const m = await capture('mono-' + slug);
      assert.deepEqual(m.card, layouts['mono-home'].card, label + ' same card paint');
      if (label === '定时任务') {
        const rows=page.locator('.plugin-list .plugin-list-item');
        assert.equal(await rows.count(),2,label + ' shows both fixture entries');
        assert.ok(await rows.evaluateAll(items=>items.every(el=>{
          const style=getComputedStyle(el);
          return style.boxShadow==='none'&&el.querySelector('.plugin-item-main')&&el.querySelectorAll('.plugin-item-actions button').length===4;
        })),label + ' keeps all four schedule actions inline');
      }
    }
    check('Seven real navigation entries retain the same main card, gutters, material, chrome and clipping.');
    await tab('模型').click();
    await button('添加模型源').click();
    const dialog = page.getByRole('dialog');
    assert.ok(await dialog.getByRole('radio',{name:'OpenAI 官方 API',exact:true}).isChecked());
    assert.equal(await dialog.getByLabel('API Key',{exact:true}).getAttribute('type'),'password');
    await frame('settings-official-form');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await tab('通用').click(); await capture('settings-appearance');
    await nav('收起侧栏');
    assert.ok((await capture('settings-icons')).titlebar.collapsed);
    await page.locator('.settings-nav').hover();
    await page.getByRole('tooltip', { name:'设置', exact:true }).waitFor();
    await nav('展开侧栏');
    assert.equal((await capture('settings-expanded')).titlebar.collapsed, false);
    await page.getByRole('tab', { name:'通用', selected:true }).waitFor();

    await nav('Home');
    for (const [w,h] of [[1500,800],[1100,800],[660,620]]) {
      await size(w,h);
      await page.locator(w <= 970 ? '.week-strip' : '.month-grid').waitFor();
      const m = await capture('home-' + w);
      const [cal,right,daily,chat] = ['.calendar','.conversation-column','.daily-wrapper','.chat'].map(s=>m.parts[s].rect);
      const wide = w > 970;
      near(wide ? right.left-cal.right : right.top-cal.bottom, 0, 'Home modules meet');
      near(chat.top-daily.bottom, 0, 'Day and composer meet');
      const composerSeam = m.parts['.day-panel'].edges[2] + m.parts['.daily-wrapper'].edges[2] + m.parts['.chat'].edges[0];
      assert.equal(composerSeam, 1, 'One horizontal line between schedule and composer');
      const lines = ['.calendar','.primary-area','.conversation-column'].reduce((n, s) => n + m.parts[s].edges[s === '.conversation-column' ? wide ? 3 : 0 : wide ? 1 : 2], 0);
      near(lines,1,'Home seam'); assert.ok(lines >= 1 && lines <= 1.25, 'One dividing line');
      if (!wide) {
        assert.equal(await page.locator('.week-strip .week-day').count(),7);
        assert.ok(cal.top >= m.box.top && daily.bottom > daily.top && chat.bottom <= m.box.bottom + 1, 'Full narrow Home fits in the card');
        assert.ok(await page.locator('.workspace.home .workspace-content').evaluate(host =>
          host.scrollTop === 0 && host.scrollHeight <= host.clientHeight + 1), 'No outer scroll before editing');
        const composer = page.locator('.composer[data-collapsed=true]');
        near((await composer.boundingBox()).height,40,'Collapsed Home composer');
        await frame('home-660-composer');
      }
    }
    check('1500, 1100 and minimum 660×620 Home share one card, with one seam that follows the layout; the week strip, day and composer fit the first screen.');

    await nav('项目');
    await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
    const handle=page.getByRole('separator',{name:'调整项目侧栏宽度'});
    await handle.press('End');
    const project=await capture('project-660');
    const minChat=await handle.evaluate(el=>parseFloat(getComputedStyle(el).getPropertyValue('--size-projectChatMin')));
    assert.ok(project.parts['.conversation-column'].rect.right-project.parts['.conversation-column'].rect.left >= minChat-1, 'Project preserves the theme chat minimum width');
    await size(1100,800); await handle.dblclick();
    const start=Number(await handle.getAttribute('aria-valuenow'));
    const hit=await handle.boundingBox(); await page.mouse.move(hit.x+hit.width/2,hit.y+60); await page.mouse.down();
    await page.mouse.move(hit.x+hit.width/2+48,hit.y+60,{steps:4}); await page.mouse.up();
    assert.ok(Number(await handle.getAttribute('aria-valuenow')) >= start+40, 'Pointer resizes the real sidebar');
    await handle.press('ArrowLeft'); assert.ok(Number(await handle.getAttribute('aria-valuenow')) < start+48);
    await handle.dblclick(); near(Number(await handle.getAttribute('aria-valuenow')),start,'Double-click resets sidebar');
    const messages=page.getByRole('log',{name:'对话记录'});
    const tree=page.locator('.project-tree');
    const lastScroll = await messages.evaluate(el => el.scrollTop);
    const treeBox = await tree.boundingBox();
    await page.mouse.move(treeBox.x+treeBox.width/2, treeBox.y+treeBox.height/2); await page.mouse.wheel(0,4000);
    await page.waitForFunction(() => document.querySelector('.project-tree').scrollTop > 0);
    near((await page.locator('.project-shortcuts').boundingBox()).y,(await page.locator('.browser-chat > .browser-header').boundingBox()).y,'Headers stay level when the project tree scrolls');
    assert.equal(await messages.evaluate(el => el.scrollTop),lastScroll,'Scrolling the project tree leaves history stationary');
    await tree.evaluate(el => { el.scrollTop=0; });
    const log=await messages.boundingBox();
    await page.mouse.move(log.x+log.width/2, log.y+log.height/2); await page.mouse.wheel(0,-4000);
    await button('滚动到底部').waitFor(); await button('滚动到底部').click();
    await page.waitForFunction(()=>{ const m=document.querySelector('.messages');return m.scrollHeight-m.clientHeight-m.scrollTop<3; });
    assert.equal(await tree.evaluate(el=>el.scrollTop),0,'Scrolling history leaves the tree stationary');
    const draft=page.getByRole('textbox',{name:'消息输入'}); await draft.fill('待整理的本地草稿');
    await nav('知识库'); await nav('项目');
    await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
    assert.equal(await draft.inputValue(),'待整理的本地草稿');
    check('Project sidebar responds to pointer, keyboard and reset; narrow history scrolls independently and the conversation draft survives navigation.');

    await nav('设置'); await tab('通用').click();
    await chooseTheme(page, 'system');
    await nav('Home'); await capture('system-home');
    await nav('项目'); await capture('system-projects');
    await nav('设置'); await tab('通用').click();
    await chooseTheme(page, 'dark');
    await size(660,620); await button('标准').scrollIntoViewIfNeeded(); await capture('dark-settings-660');
    await size(1500,800); await nav('Home');
    const dark=await capture('dark-home');
    assert.notDeepEqual(dark.card,layouts['mono-home'].card);
    await nav('项目'); await capture('dark-projects');
    await setFixtureTheme(page, 'dark', 'standard');
    await capture('dark-standard-home');
    await size(1160,800); await capture('dark-standard-collapsed');
    check('Official model dialog, settings tabs and all three appearance modes work in the same shell.');
    await page.clock.setFixedTime(new Date(tomorrow + 'T09:00:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await titlebar.getByText('今日还有 1 项待办，慢慢来', { exact:true }).waitFor();
    check('On focus after a date change the title reads the new day from the same task snapshot.');
    const isolation=await app.evaluate(()=>({blocked:globalThis.__surfaceFixture.blocked,native:globalThis.__credentialFixture.nativeCalls,credentials:globalThis.__credentialFixture.credentialCalls}));
    assert.deepEqual(isolation,{blocked:[],native:0,credentials:0}); assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,kind,runtime,checks,frames,layouts,isolation,errors},null,2));
    console.log(JSON.stringify({passed:true,kind,output}));
  } catch(error) {
    if(page && !page.isClosed()) await frame('failure').catch(()=>{});
    await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({error:String(error),stack:error.stack,checks,frames,layouts,errors},null,2));
    throw error;
  } finally {
    if(app) await app.close();
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
