// Run against an isolated build. No real account, model, page or desktop access.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { checkCatalogLayout } = require('../fixtures/catalog-list-fixture.cjs');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const executablePath = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root,'output/playwright/project-assistant',executablePath ? 'stage' : 'source');
  await fs.mkdir(output,{recursive:true});
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-brief-')));
  const env = {...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:path.join(data,'codex'),WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  const errors=[];
  try {
    app = await launchWithWeatherFixture(_electron,{executablePath:executablePath || require('electron'),args:executablePath?[]:[root],env},
      {mockHolidays:true,credentials:true,meetings:{status:'ready',meetings:[]},forecastQueue:[{minBase:7,code:2}]});
    const page=await getMainFixturePage(app);
    const win=await app.browserWindow(page);
    await win.evaluate(w=>{w.webContents.setBackgroundThrottling(false);w.showInactive();});
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route(/^https?:/,route=>{errors.push('Unexpected network request');return route.abort();});
    const call=(op,arg)=>page.evaluate(async ([name,input])=>{
      const r=await window.workday.call(name,input);
      if(!r.ok)throw new Error(name+' '+r.error.message);
      return r.value;
    },[op,arg]);
    const id='demo-model';
    const source=await call('sources.save',{name:'模拟模型',baseUrl:'https://fixture.invalid/v1',models:[{id,name:id,supportsTools:false}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:[id]});
    const model={sourceId:source.id,modelId:id};
    await call('settings.defaultModel',{model});
    const directory=path.join(data,'demo');
    await fs.mkdir(directory);
    const project=await call('projects.save',{name:'研发测试',description:'',directory});
    const date=new Intl.DateTimeFormat('sv-SE').format(new Date());
    await call('tasks.save',{projectId:project.id,date,notes:'不可导出',title:'核对发布清单',priority:'P0',completed:false});
    await call('schedules.save',{name:'整理会议',model,projectId:null,prompt:'整理会议',enabled:false,
      context:{date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]},spec:{kind:'daily',time:'10:00',timezone:'Asia/Shanghai'}});
    const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
    const nav=page.getByRole('navigation',{name:'全局导航'});
    const click=name=>button(name).click();
    const dialog=page.getByRole('dialog');
    const shot=async file=>{
      await page.mouse.move(2,2);
      await page.screenshot({path:path.join(output,file+'.png'),scale:'css',animations:'disabled'});
      const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.workspace,.workspace-content,.page,.plugin-detail-page,.plugin-detail-header,.modal-body,[role=dialog]')]
        .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2).map(el=>el.className));
      assert.deepEqual(overflow,[],file);
      console.log(file,'OK');
    };
    let first=true;
    for(const [theme,density,width,height] of [['mono','compact',1260,820],['dark','standard',660,640],['mono','compact',660,640],['dark','standard',1260,820]]){
      await win.evaluate((w,s)=>w.setContentSize(...s),[width,height]);
      await setFixtureTheme(page,theme,density);
      await button('定时任务',nav).click();
      const name=[theme,density,width].join('-');
      if(first){
        await click('新建项目助理');
        await button('保存并试运行',dialog).waitFor();
        await shot('create');
        await button('保存并试运行',dialog).click();
        await button('查看晨报').waitFor();
        await click('启用');
        await button('暂停').waitFor();
        await click('暂停');
        await button('启用').waitFor();
        await click('返回定时任务');
        first=false;
      }
      await button('查看 项目晨报').waitFor();
      await shot(name+'-list');
      await checkCatalogLayout(page.locator('.schedule-list'));
      await click('查看 项目晨报');
      await button('查看晨报').waitFor();
      await shot(name+'-detail');
      await click('群消息草稿');
      const draft=dialog.locator('textarea');
      assert.match(await draft.inputValue(),/核对发布清单/);
      assert.doesNotMatch(await draft.inputValue(),/不可导出/);
      assert.equal(await button('确认发送一次',dialog).count(),0);
      await button('保存草稿',dialog).click();
      await button('复制正文',dialog).waitFor();
      await shot(name+'-draft');
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
    }
    await click('查看晨报');
    await page.getByText('优先查看',{exact:true}).first().waitFor();
    await shot('result');
    assert.deepEqual(errors,[]);
    console.log('isolated trial, activation, pause, draft and report OK');
  } finally {
    if(app)await app.close();
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
