const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {createRequire} = require('node:module');
const {_electron} = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {createMockServer} = require('../fixtures/mock-model.cjs');
const {getMainFixturePage, launchWithWeatherFixture} = require('../fixtures/electron-fixture-launch.cjs');

async function main() {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
  const fromBuild = createRequire(path.join(root, 'package.json'));
  const {Store} = fromBuild('./dist/main/storage/store');
  const {Credentials} = fromBuild('./dist/main/storage/credentials');
  const {AppService} = fromBuild('./dist/main/service');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-drafts-smoke-'));
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/restored-drafts');
  const mock = createMockServer({respond:()=>({text:'合成回复已完成'})});
  let app;
  try {
    await fs.mkdir(output, {recursive:true});
    await new Promise((resolve,reject)=>mock.server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const store = await Store.open(path.join(profile, 'workday.sqlite'));
    const credentials = new Credentials(path.join(profile, 'credentials.json'), {isEncryptionAvailable:()=>false});
    await credentials.init();
    const file = path.join(profile, 'backup.json');
    const service = new AppService(store, credentials, {openBackup:async()=>file}, profile, undefined, {globalSkillRoot:null,globalHarnessRoot:null});
    let chat, source, restored;
    try {
      await service.call('knowledge.setAutoMemory',{enabled:false});
      source = await service.call('sources.save',{name:'合成模型',protocol:'responses',baseUrl:'http://127.0.0.1:'+mock.server.address().port+'/v1',models:[{id:'fixture',name:'fixture',supportsTools:true}]});
      const model = {sourceId:source.id,modelId:'fixture'};
      await service.call('settings.defaultModel',{model});
      chat = await service.call('conversations.create',{title:'恢复草稿验收',projectId:null,date:null,model});
      const queuedMessages = ['第一条文字','第二条文字'].map(text=>({id:randomUUID(),workId:randomUUID(),text}));
      await store.transaction(()=>store.put('conversations',{...chat,queuedMessages}));
      await fs.writeFile(file,JSON.stringify(await service.backup()));
      const {token} = await service.call('data.validate',{});
      restored = (await service.call('data.restoreCopy',{token})).path;
    } finally {await service.dispose();store.close();}

    const env = {...process.env,WORKDAY_DATA_DIR:restored,WORKDAY_CODEX_CLI:path.join(profile,'no-cli')};
    delete env.ELECTRON_RUN_AS_NODE;
    app = await launchWithWeatherFixture(_electron,{executablePath:fromBuild('electron'),args:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
    const page = await getMainFixturePage(app);
    page.setDefaultTimeout(8000);
    const call = (op,p)=>page.evaluate(async([op,p])=>{
      const reply=await window.workday.call(op,p);if(!reply.ok)throw Error(reply.error.message);return reply.value;
    },[op,p]);
    const button = name=>page.getByRole('button',{name,exact:true});
    await button('项目').click();await button(chat.title).click();
    const panel=page.getByRole('region',{name:'恢复的草稿'});
    await panel.getByText('第一条文字',{exact:true}).waitFor();
    assert.equal(await button('发送草稿：第一条文字').isDisabled(),true);
    assert.equal(mock.requests.length,0);
    await button('编辑草稿：第一条文字').click();
    await page.getByRole('textbox',{name:'草稿文字'}).fill('合成修改后的文字');
    await button('保存').click();
    await panel.getByText('合成修改后的文字',{exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'restored-drafts.png')});
    const mainWindow=await app.browserWindow(page);
    await mainWindow.evaluate(window=>window.setSize(660,620));
    await page.waitForFunction(()=>innerWidth===660);
    for(const density of ['紧凑','标准']){
      await button('设置').click();
      await page.getByRole('tab',{name:'系统',exact:true}).click();
      const control=page.getByRole('group',{name:'界面密度',exact:true});
      await control.getByRole('button',{name:density,exact:true}).click();
      await control.getByRole('button',{name:density,exact:true,pressed:true}).waitFor();
      await button('项目').click();
      await panel.waitFor();
      const aligned=await panel.locator('li').evaluateAll(rows=>{
        const edges=rows.map(row=>[...row.children].map(child=>child.getBoundingClientRect().left));
        return edges.length===2&&edges[0].every((x,i)=>Math.abs(x-edges[1][i])<1)
          &&rows.every(row=>row.scrollWidth<=row.clientWidth+1);
      });
      assert(aligned,'草稿文字和操作列应齐边，窄窗内容不横向溢出');
    }
    await button('删除草稿：第二条文字').click();
    await panel.getByText('第二条文字',{exact:true}).waitFor({state:'detached'});
    const restoredSource=(await call('state.get',{})).sources.find(item=>item.id===source.id);
    await call('sources.toggle',{id:source.id,expectedVersion:restoredSource.version,enabled:true});
    await button('发送草稿：合成修改后的文字').click();
    await panel.waitFor({state:'detached'});
    await page.getByText('合成回复已完成',{exact:true}).first().waitFor();
    const history=await call('conversations.history',{id:chat.id});
    assert.deepEqual(history.filter(m=>m.role==='user').map(m=>m.content),['合成修改后的文字']);
    console.log('PASS: restored draft visible while offline, edited, deleted, and explicitly sent once.');
  } finally {
    try {if(app)await app.close();} finally {
      mock.server.closeAllConnections();
      if(mock.server.listening)await new Promise(resolve=>mock.server.close(resolve));
      await fs.rm(profile,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
