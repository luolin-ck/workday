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
  const env = {...process.env, WORKDAY_DATA_DIR:data};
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
        state:{currentVersion:'0.2.0', status:'idle'}, actions:[], checks:0
      };
      ipcMain.handle('workday:update', (_event,action) => {
        fixture.actions.push(action);
        if (action === 'check') {
          if (fixture.hold) return new Promise(resolve => { fixture.finish = resolve; });
          if (!fixture.state.version) fixture.state = ++fixture.checks === 1
            ? {currentVersion:'0.2.0',status:'error',error:'未连接到网络'}
            : {currentVersion:'0.2.0',status:'current'};
        } else if (action === 'install') {
          fixture.state = {...fixture.state, status:'downloading', progress:43};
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
      await page.screenshot({path:path.join(output,label+'.png'), animations:'disabled'});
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
    const available = {status:'available', currentVersion:'0.2.0', version:'0.2.1',
      notes:'更新提示移至窗口右下角。\n可从设置或 WorkDay 菜单检查更新。\n优化了慢速网络下的更新包下载。'};
    const composer = page.getByRole('textbox',{name:'消息输入',exact:true});
    await composer.fill('测试草稿');
    assert.equal(await card.count(),0,'a dismissed manual check must stay closed when its result arrives');
    await push(available);
    await card.waitFor();
    assert.equal(await composer.evaluate(el=>el===document.activeElement), true);
    await snapshot('compact-wide');
    await button('稍后').click();
    await hidden();
    await push(available);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await card.count(),0);
    await menuCheck();
    await button('稍后').focus();
    await page.keyboard.press('Escape');
    await hidden();
    await menuCheck();
    await card.waitFor();
    await button('立即更新').click();
    await card.getByText('43%').waitFor();
    assert.equal(await card.getByRole('progressbar').getAttribute('value'),'43');
    assert.equal(await button('立即更新').count(),0);
    await push({...available,status:'error',error:'下载中断，请重试。'});
    await card.getByText('下载中断，请重试。').waitFor();
    await button('重试更新').click();
    await card.getByRole('progressbar').waitFor();
    await push({...available,status:'installing'});
    await card.getByText('正在安装更新').waitFor();
    assert.equal(await composer.inputValue(),'测试草稿');
    await button('收起').click();
    await hidden();
    const newer = {...available,version:'0.2.2',notes:'<img src=x>\n'+'测试长版本说明'.repeat(80)};
    await push(newer);
    await card.waitFor();
    assert.equal(await card.locator('img').count(),0);
    assert.match(await card.innerText(),/0\.2\.2/);
    await win.evaluate(w=>w.setSize(660,620));
    await page.waitForFunction(()=>innerWidth===660);
    await snapshot('compact-narrow');
    for (const [theme, custom] of [['blue',{}],['custom',{canvas:'#101820',surface:'#18222d',text:'#f4f7fa',muted:'#b5c3cf',border:'#435361',accent:'#b2dfdb',card:'#23313e'}]]) {
      await page.evaluate(({theme,custom})=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('workday-appearance',1);
        request.onsuccess=()=>{
          const db=request.result,tx=db.transaction('appearance','readwrite');
          tx.objectStore('appearance').put({schemaVersion:1,theme,density:'standard',custom,background:null},'current');
          tx.oncomplete=()=>{db.close();resolve();};
          tx.onabort=()=>reject(tx.error);
        };
        request.onerror=()=>reject(request.error);
      }),{theme,custom});
      await page.reload();
      await ready();
      await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
      await snapshot('standard-narrow-'+theme);
    }
    const actions = await app.evaluate(()=>globalThis.__card.actions);
    assert.deepEqual(actions.filter(x=>x!=='state'),['check','check','check','check','check','check','install','install']);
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
