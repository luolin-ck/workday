const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme, chooseTheme } = require('../fixtures/appearance-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright/interface-density', executable ? 'stage' : 'source');
  await fs.mkdir(output, {recursive:true});
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-density-'));
  const env = {...process.env, WORKDAY_DATA_DIR:data};
  delete env.ELECTRON_RUN_AS_NODE;
  const errors = [];
  const measurements = {};
  let app, page;
  try {
    app = await launchWithWeatherFixture(_electron, {
      executablePath:executable || require('electron'), args:executable ? [] : [root], env, timeout:30000
    }, {mockHolidays:true});
    await app.firstWindow();
    for (let i=0; i<100 && !page; i++) {
      for (const candidate of app.windows()) if (await candidate.evaluate(()=>!!window.workday?.call).catch(()=>false)) page=candidate;
      if (!page) await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(page,'WorkDay 主窗口');
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    const win = await app.browserWindow(page);
    async function resize(width) {
      await win.evaluate((window, width)=>{
        window.webContents.setBackgroundThrottling(false);
        window.setSize(width,900);
        window.showInactive();
      }, width);
      await page.waitForFunction(width=>innerWidth===width,width);
    }
    const nav = page.getByRole('navigation',{name:'全局导航'});
    const go = name=>nav.getByRole('button',{name,exact:true}).click();
    const tab = name=>page.getByRole('tab',{name,exact:true}).click();
    const controls = page.getByRole('group',{name:'界面密度',exact:true});
    const mode = name=>controls.getByRole('button',{name,exact:true});
    async function settings() {
      await go('设置');
      await tab('通用');
      assert.equal(await controls.count(),1,'所有主题应提供界面密度切换');
    }
    async function selected(name) {
      await controls.getByRole('button',{name,exact:true,pressed:true,disabled:false}).waitFor();
    }
    async function capture(name) {
      await page.mouse.move(1,1);
      await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
      assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('.workspace')].every(
        e=>e.scrollWidth<=e.clientWidth+1)),name+' 有水平溢出');
    }
    const measure = selector=>page.locator(selector).first().evaluate(e=>{
      const {width,height}=e.getBoundingClientRect();
      return {width,height,font:parseFloat(getComputedStyle(e).fontSize)};
    });
    async function inspect(label) {
      await go('Home');
      await page.locator('.calendar').waitFor();
      const navButton=await measure('.navigation .nav-items button');
      const day=await measure('.calendar .day-number');
      const prompt=await measure('.composer[data-collapsed=true]');
      assert.equal(prompt.height,40,label+' 首页输入区收起高度');
      const narrow=await page.evaluate(()=>innerWidth<=970);
      assert.equal(await page.locator('.week-strip .week-day').count(),narrow?7:0);
      assert.equal(await page.locator('.month-grid .day').count(),narrow?0:42);
      assert.equal((await measure('.calendar .section-heading')).height,32);
      assert.equal((await measure('.day-group-heading')).font,12);
      await capture(label+'-home');
      await go('项目');
      await page.locator('.project-sidebar').waitFor();
      const sidebar=await measure('.project-sidebar');
      const composer=await measure('.composer-input textarea[aria-label="消息输入"]');
      await capture(label+'-project');
      await go('设置');
      await tab('模型');
      await page.locator('.source-select').filter({hasText:'演示模型源'}).click();
      await page.locator('.model-card').first().waitFor();
      const card=await measure('.model-card');
      await page.locator('.source-activity').getByText('近 53 周暂无用量记录',{exact:true}).waitFor();
      assert.equal(await page.locator('.activity-grid').count(),0);
      const activity=await measure('.source-activity');
      const heading=await measure('.settings-page h1');
      await capture(label+'-settings');
      const settingsButton=nav.getByRole('button',{name:'设置',exact:true});
      assert.ok(await settingsButton.evaluate(el=>{
        const r=el.getBoundingClientRect(),nav=el.closest('nav').getBoundingClientRect();
        return r.bottom<=nav.bottom+1 && nav.bottom-r.bottom<r.height;
      }),label+' 设置按钮应保持在导航底部');
      measurements[label]={navButton,day,prompt,sidebar,composer,card,activity,heading};
      console.log(label,JSON.stringify(measurements[label]));
    }
    await nav.waitFor();
    await resize(1360);
    await settings();
    await selected('紧凑');
    const saved=await page.evaluate(()=>window.workday.call('sources.save',{
      name:'演示模型源',baseUrl:'https://fixture.invalid/v1',
      models:Array.from({length:16},(_,i)=>({id:'model-'+(i+1),name:'model-'+(i+1),supportsTools:false}))
    }));
    assert.ok(saved.ok,'保存合成模型源');
    await inspect('compact');
    await settings();
    await mode('标准').click();
    await selected('标准');
    await page.reload();
    await settings();
    await selected('标准');
    await inspect('standard');
    const {compact,standard}=measurements;
    for (const [item,key] of [['navButton','height'],['day','height'],['sidebar','width'],
      ['card','height'],['activity','height'],['heading','font']]) {
      assert.ok(compact[item][key]<standard[item][key],item+' 在紧凑布局中应缩小');
    }
    await setFixtureTheme(page,'dark');
    await settings();
    await selected('紧凑');
    await resize(660);
    await inspect('narrow-dark');
    await settings();
    await chooseTheme(page,'system');
    await selected('紧凑');
    await capture('narrow-system');
    await mode('标准').click();
    await selected('标准');
    await mode('紧凑').click();
    await selected('紧凑');
    await page.reload();
    await settings();
    await selected('紧凑');
    await page.getByRole('group', { name: '主题', exact: true }).getByRole('button', {name:'跟随系统',exact:true,pressed:true}).waitFor();
    assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,measurements},null,2));
    console.log('通过首页、项目、设置、底部导航、窄窗、跟随系统和密度持久化检查');
  } catch(error) {
    if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    if(app)await app.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
