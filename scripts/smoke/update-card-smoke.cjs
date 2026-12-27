const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const exe = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright/update-card', exe ? 'packaged' : 'source');
  await fs.mkdir(output, {recursive:true});
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-update-card-')));
  const env = {...process.env, WORKDAY_DATA_DIR:data, WORKDAY_CODEX_CLI:'/nonexistent/workday-update-card'};
  delete env.ELECTRON_RUN_AS_NODE;
  let app, page;
  const errors = [], layouts = [];
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath:exe || require('electron'), args:exe ? [] : [root], env, timeout:30000
    }, {mockHolidays:true, credentials:true});
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(10000);
    page.on('pageerror',e => errors.push(e.message));
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')), data);
    assert.equal(await page.evaluate(() => typeof window.workday.updates?.install), 'function');
    // Keep the native bridge, but replace the updater before any user interaction.
    // The smoke never contacts a remote release or installs a package.
    await app.evaluate(({ipcMain}) => {
      ipcMain.removeHandler('workday:update');
      const fixture = globalThis.__card = {
        state:{currentVersion:'0.2.0', status:'idle'}, actions:[], checks:0,
        entryResult:{currentVersion:'0.2.0',status:'available',version:'0.2.1'}
      };
      ipcMain.handle('workday:update', (event,action) => {
        fixture.actions.push(action);
        if (action === 'check-on-entry') {
          fixture.state = fixture.entryResult;
          event.sender.send('workday:update-state',fixture.state);
        } else if (action === 'check') {
          if (fixture.hold) return new Promise(resolve => { fixture.finish = resolve; });
          if (!fixture.state.version) fixture.state = ++fixture.checks === 1
            ? {currentVersion:'0.2.0',status:'error',error:'未连接到网络'}
            : {currentVersion:'0.2.0',status:'current'};
        } else if (action === 'install') {
          fixture.state = {...fixture.state, status:'downloading', packageType:'delta', progress:43};
        } else if (action !== 'state') throw Error('Unsupported fixture command');
        return fixture.state;
      });
    });
    const win = await app.browserWindow(page);
    const push = state => win.evaluate((w,next) => {
      globalThis.__card.state = next;
      w.webContents.send('workday:update-state',next);
    }, state);
    const ready = () => page.getByRole('navigation',{name:'全局导航'}).waitFor();
    const button = name => page.getByRole('button',{name,exact:true});
    const card = page.getByRole('region',{name:'WorkDay 更新'});
    const hidden = () => card.waitFor({state:'hidden'});
    const snapshot = async label => {
      await page.mouse.move(0,0);
      await card.waitFor();
      await card.evaluate(el=>Promise.all(el.getAnimations().map(anim=>anim.finished)));
      const layout = await card.evaluate(el => {
        const box=el.getBoundingClientRect();
        const visible=[...el.querySelectorAll('button')].every(button => {
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        return {width:innerWidth,height:innerHeight,cardWidth:box.width,cardHeight:box.height,
          right:innerWidth-box.right,bottom:innerHeight-box.bottom,
          fits:box.left>=0 && box.right<=innerWidth && box.top>0 && box.bottom<=innerHeight && el.scrollWidth<=el.clientWidth,
          headerFits:document.querySelector('.titlebar').scrollWidth<=innerWidth, visible};
      });
      assert.ok(layout.right>=8 && layout.right<=40 && layout.bottom>=8 && layout.bottom<=40 && layout.fits && layout.visible && layout.headerFits, JSON.stringify(layout));
      layouts.push({label,...layout});
      await page.screenshot({path:path.join(output,label+'.png'), animations:'disabled', scale:'css'});
      await card.screenshot({path:path.join(output,label+'-card.png'), animations:'disabled'});
    };
    await win.evaluate(w=>w.setSize(1320,820));
    await page.reload();
    await ready();
    await hidden();
    assert.equal(await page.locator('.titlebar .update-trigger, .titlebar .update-card, .titlebar button.wordmark').count(),0);
    const menuCheck=()=>app.evaluate(({Menu})=>{
      const action=Menu.getApplicationMenu().getMenuItemById('workday-check-updates');
      if(!action)throw Error('Missing macOS check for updates');
      action.click();
    });
    await button('设置').click();
    const settingsCheck=page.getByRole('group',{name:'更新应用'}).getByRole('button',{name:'检查更新'});
    const indicator=settingsCheck.getByText('!',{exact:true});
    const header=page.locator('.settings-topbar');
    const captureHeader=async label=>{
      await page.mouse.move(0,0);
      assert.doesNotMatch(await header.innerText(),/WorkDay|\d+\.\d+\.\d+/);
      assert.equal(await card.count(),0,'checking on entry stays silent');
      const box=await settingsCheck.boundingBox();
      const guide=await button('使用指南').boundingBox();
      assert.ok(box.x+box.width<=await page.evaluate(()=>innerWidth));
      assert.equal(box.y,guide.y);
      assert.equal(box.height,guide.height);
      await header.screenshot({path:path.join(output,label+'.png'), animations:'disabled'});
      return box;
    };
    await indicator.waitFor();
    assert.equal(await settingsCheck.getAttribute('aria-description'),'有新版本可用');
    const oldBox=await captureHeader('settings-available');
    await page.getByRole('tab',{name:'模型',exact:true}).click();
    await page.getByRole('tab',{name:'系统',exact:true}).click();
    assert.deepEqual(await app.evaluate(()=>globalThis.__card.actions.filter(a=>a!=='state')),['check-on-entry']);
    await settingsCheck.focus();
    await page.keyboard.press('Enter');
    await card.getByText('发现新版本').waitFor();
    await button('稍后').click();
    await hidden();
    assert.ok(await indicator.isVisible());
    await button('Home').click();
    await app.evaluate(()=>{globalThis.__card.entryResult={currentVersion:'0.2.0',status:'current'};});
    await button('设置').click();
    await settingsCheck.waitFor();
    await indicator.waitFor({state:'hidden'});
    assert.equal(await settingsCheck.getAttribute('aria-description'),null);
    assert.deepEqual(await captureHeader('settings-current'),oldBox,'checking does not shift the header');
    await settingsCheck.click();
    await card.getByText('未连接到网络').waitFor();
    await button('重新检查').click();
    await card.getByText('已是最新版本').waitFor();
    await button('收起').click();
    await hidden();
    await menuCheck();
    await card.getByText('已是最新版本').waitFor();
    await button('关闭更新提示').click();
    await hidden();
    await app.evaluate(()=>{globalThis.__card.hold=true;});
    await menuCheck();
    await card.getByText('正在检查更新').waitFor();
    await button('收起').click();
    await hidden();
    await app.evaluate(()=>{
      const fixture=globalThis.__card;
      fixture.hold=false;
      fixture.finish({status:'available',currentVersion:'0.1.0',version:'0.2.0'});
    });
    await button('Home').click();
    const available = {status:'available', currentVersion:'0.2.4', version:'0.2.5',
      notes:await fs.readFile(path.join(root,'docs/releases/0.2.5.md'),'utf8')};
    const composer = page.getByRole('textbox',{name:'消息输入',exact:true});
    await composer.fill('测试草稿');
    assert.equal(await card.count(),0,'a dismissed manual check must stay closed when its result arrives');
    await push(available);
    await card.waitFor();
    assert.equal(await composer.evaluate(el=>el===document.activeElement), true);
    await snapshot('compact-wide');
    const highlights = card.getByRole('listitem');
    const notice = card.getByText(/自定义配色和背景图/);
    const checkSummary = async () => {
      assert.equal(await highlights.count(),3);
      assert.ok(await notice.isVisible());
      assert.ok(await highlights.evaluateAll(rows => rows.every(row =>
        row.offsetLeft===rows[0].offsetLeft && row.offsetHeight<=Math.ceil(parseFloat(getComputedStyle(row).lineHeight)))), 'one line per highlight');
      assert.ok(await card.evaluate(el => {
        const buttons = [...el.querySelectorAll('.update-actions button')];
        return buttons.every(button => button.offsetTop===buttons[0].offsetTop) && el.scrollHeight<=el.clientHeight;
      }), 'all actions on one row');
    };
    await checkSummary();
    await button('查看详情').focus();
    await page.keyboard.press('Enter');
    await button('收起详情').waitFor();
    assert.match(await card.innerText(),/按 Esc 取消/);
    assert.ok(await notice.isVisible());
    await snapshot('compact-expanded');
    assert.ok(await card.getByRole('list').evaluate(el => el.scrollHeight<=el.clientHeight),'release details fit at desktop height');
    await button('稍后').click();
    await hidden();
    await push(available);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await card.count(),0);
    await menuCheck();
    await button('查看详情').waitFor();
    await button('稍后').focus();
    await page.keyboard.press('Escape');
    await hidden();
    await menuCheck();
    await card.waitFor();
    await button('更新并重启 WorkDay').click();
    await card.getByText('43%').waitFor();
    assert.equal(await card.getByRole('progressbar').getAttribute('value'),'43');
    assert.equal(await button('更新并重启 WorkDay').count(),0);
    const updating = async () => {
      assert.equal(await card.locator('[role="status"] strong').innerText(), '正在更新');
      assert.doesNotMatch(await card.innerText(), /增量|完整包|下载|准备安装/);
    };
    await updating();
    await snapshot('downloading');
    for (const progress of [0, 100]) {
      await push({...available, status:'downloading', packageType:'full', progress});
      await card.getByText(progress + '%', {exact:true}).waitFor();
      await updating();
    }
    await push({...available,status:'error',error:'下载中断，请重试。'});
    await card.getByText('下载中断，请重试。').waitFor();
    await snapshot('retry');
    await button('重试更新').click();
    await card.getByRole('progressbar').waitFor();
    await push({...available,status:'installing'});
    await card.getByRole('progressbar').waitFor({state:'hidden'});
    await updating();
    assert.equal(await composer.inputValue(),'测试草稿');
    await button('收起').click();
    await hidden();
    const newer = {...available,version:'0.2.6',notes:'<img src=x>\n'+'测试长版本说明'.repeat(80)+'结尾'};
    await push(newer);
    await card.waitFor();
    assert.equal(await card.locator('img').count(),0);
    assert.match(await card.innerText(),/0\.2\.6/);
    await win.evaluate(w=>w.setSize(660,620));
    await page.waitForFunction(()=>innerWidth===660);
    await snapshot('compact-narrow');
    await button('查看详情').click();
    assert.match(await card.innerText(),/结尾/);
    assert.equal(await card.locator('img').count(),0);
    await snapshot('compact-narrow-expanded');
    await card.getByRole('list').evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(await card.getByRole('list').evaluate(el => el.scrollTop>0),'long notes scroll independently');
    await button('收起详情').click();
    assert.doesNotMatch(await card.innerText(),/结尾/);
    await push(available);
    for (const theme of ['mono', 'dark']) {
      await setFixtureTheme(page, theme, 'standard');
      await ready();
      await snapshot('standard-narrow-'+theme);
      await checkSummary();
      await button('查看详情').click();
      await snapshot('standard-expanded-'+theme);
      assert.ok(await card.getByRole('list').evaluate(el => el.scrollHeight<=el.clientHeight),'release details fit at narrow height');
    }
    await button('稍后').click();
    await app.evaluate(()=>{globalThis.__card.entryResult={currentVersion:'0.2.4',status:'error',error:'未连接到网络'};});
    await button('设置').click();
    await settingsCheck.waitFor();
    await indicator.waitFor({state:'hidden'});
    await hidden();
    await push({...available,version:'0.2.7'});
    await indicator.waitFor();
    await captureHeader('settings-available-dark-narrow');
    await push({currentVersion:'0.2.4',status:'downloading',version:'0.2.7',progress:43});
    await indicator.waitFor({state:'hidden'});
    await hidden();
    const actions = await app.evaluate(()=>globalThis.__card.actions);
    assert.deepEqual(actions.filter(x=>x!=='state'),['check-on-entry','check','check-on-entry',
      'check','check','check','check','check','check','install','install','check-on-entry']);
    assert.deepEqual(errors,[]);
    const result={isolated:true, simulatedIPC:true, actions, layouts, output};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } catch(error) {
    if(page) await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    if(app) await app.close();
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
