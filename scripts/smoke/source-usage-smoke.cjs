const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { createMockServer } = require('../fixtures/mock-model.cjs');
async function main() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright/source-activity', executable ? 'stage' : 'source');
  await fs.mkdir(output, {recursive:true});
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-usage-'));
  const errors = [];
  const { server } = createMockServer({onError:e=>errors.push(String(e)),respond:()=>({
    text:'本地用量验收完成',delay:5,usage:{input_tokens:1200,output_tokens:34,total_tokens:1234}
  })});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let app;
  try {
    const env = {...process.env,WORKDAY_DATA_DIR:data}; delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron, {executablePath:executable || require('electron'),args:executable?[]:[root],env,timeout:30000}, {mockHolidays:true,credentials:true});
    await app.firstWindow();
    let page;
    for (let i=0;i<100 && !page;i++) {
      for (const candidate of app.windows()) if (await candidate.evaluate(()=>!!window.workday?.call).catch(()=>false)) page=candidate;
      if (!page) await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(page,'找到 WorkDay 主窗口');
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
    const call = async (op,input)=>{
      const r=await page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);
      assert.ok(r.ok,JSON.stringify(r.error));return r.value;
    };
    const button = name=>page.getByRole('button',{name,exact:true});
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    assert.equal(await button('剩余额度').count(),0,'全局导航应移除剩余额度入口');
    const models=[{id:'fixture',name:'fixture',supportsTools:false}];
    await call('sources.save',{name:'未使用的源',baseUrl:'https://unused.invalid/v1',models});
    const s=await call('sources.save',{name:'演示模型源',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',models});
    const model={sourceId:s.id,modelId:'fixture'};
    await call('settings.defaultModel',{model});
    const chat=await call('conversations.create',{title:'用量检查',projectId:null,date:null,model});
    await button('项目').click();await button(chat.title).click();
    await page.getByRole('textbox',{name:'消息输入',exact:true}).fill('本地用量检查');
    await button('发送消息').click();
    await page.getByText('本地用量验收完成',{exact:true}).first().waitFor();
    // The built-in skill loader reports 14 tokens before the 1,234-token reply.
    await page.waitForFunction(async()=>{const r=await window.workday.call('sources.usage',{});return r.ok && r.value.some(s=>s.days.some(d=>d.total===1248))});
    await button('设置').click();
    await page.getByRole('tab',{name:'模型',exact:true}).click();
    await page.locator('.source-select').filter({hasText:'演示模型源'}).click();
    await page.getByText('Token 活动',{exact:true}).first().waitFor();
    await page.getByText('http://127.0.0.1:'+server.address().port+'/v1',{exact:true}).first().waitFor();
    for(const name of ['每周','累计总量','每天'])await button(name).click();
    const grid=page.getByRole('slider',{name:'每天 Token 用量'});
    await grid.press('End');
    assert.match(await grid.getAttribute('aria-valuetext'),/1,248 Token/);
    await page.screenshot({path:path.join(output,'activity.png')});
    assert.deepEqual(errors,[]);
    console.log('通过导航入口移除、模型源切换、Token 统计和三种活动视图');
  } finally {if(app)await app.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
