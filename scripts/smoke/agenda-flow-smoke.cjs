// Run after npm run build. An explicit executable tests a staged bundle.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { getMainFixturePage, launchWithWeatherFixture } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { Store } = require('../../dist/main/storage/store.js');

async function seed(folder) {
  const store = await Store.open(path.join(folder, 'workday.sqlite'));
  const at = new Date(Date.now() - 5000).toISOString();
  const entity = () => ({ id: randomUUID(), createdAt: at, updatedAt: at, version: 1 });
  const model = { sourceId: randomUUID(), modelId: 'fixture' };
  const context = { date: null, taskIds: [], knowledgeRefs: [], mcpRefs: [], skillRef: null };
  const conversation = { ...entity(), engine: 'workday', title: '合成结果聊天', projectId: null, model: null, context, archived: false, activeRequestId: null };
  try {
    await store.transaction(() => {
      store.put('conversations', conversation);
      for (const [name, status, error] of [['历史成功','success',null], ['历史失败','failed','合成失败原因'], ['历史错过','missed','休眠期间已错过']]) {
        const id = randomUUID();
        store.put('schedules', { ...entity(), id, name, model, prompt:'无实际执行', projectId:null, context, enabled:false, status:'paused', pauseReason:'仅展示', sourceVersion:1, nextRunAt:null, nextSlot:null, spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'} });
        store.put('runs', { id: randomUUID(), scheduleId:id, model, status, error, scheduledFor:at, startedAt:at, endedAt:at, triggerId:null, triggerType:'auto', conversationId:status === 'success' ? conversation.id : null });
      }
      store.put('mcpServers', { ...entity(), name:'合成只读服务', transport:'http', url:'https://fixture.invalid/mcp', command:'', args:[], enabled:true, configVersion:1, ownerPluginId:null, credentialConfigured:false, discoveredAt:at, resources:[], prompts:[], tools:[{name:'look_up',description:'仅检查授权',inputSchema:{type:'object',properties:{},additionalProperties:false}}] });
    });
  } finally { store.close(); }
}
async function main() {
  const root = path.resolve(__dirname,'../..'), executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root,'output/playwright', executable ? 'agenda-stage' : 'agenda-source');
  await fs.mkdir(output,{recursive:true});
  await fs.mkdir(path.join(root,'test-data'),{recursive:true});
  const data = await fs.mkdtemp(path.join(root,'test-data','agenda-'));
  await seed(data);
  const env = {...process.env,WORKDAY_DATA_DIR:data};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchWithWeatherFixture(_electron,{executablePath:executable || require('electron'),args:executable ? [] : [root],env,timeout:35000},{mockHolidays:true,meetings:{status:'ready',meetings:[]},credentials:true});
  let page;
  try {
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const win = await app.browserWindow(page);
    const resize = async (width,height) => {
      await win.evaluate((w,[width,height])=>{w.webContents.setBackgroundThrottling(false);w.setContentSize(width,height);},[width,height]);
      await page.waitForFunction(width => innerWidth === width, width);
    };
    const shot = name => page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
    const by = (role,name,within=page) => within.getByRole(role,{name,exact:true});
    const button = (name,within) => by('button',name,within);
    const nav = name => button(name,page.getByRole('navigation')).click();
    const call = (op,input={}) => page.evaluate(async ([op,input])=>{
      const response = await window.workday.call(op,input);
      if (!response.ok) throw new Error(op + ': ' + response.error.message);
      return response.value;
    },[op,input]);
    const state = () => call('state.get');
    await resize(1220,820);
    await button('打开结果 历史成功').waitFor();
    await page.getByText('合成失败原因',{exact:true}).waitFor();
    await button('补跑 历史错过').click();
    await button('取消',by('dialog','补跑定时任务')).click();
    await by('dialog','补跑定时任务').waitFor({state:'hidden'});
    await button('打开结果 历史成功').click();
    await page.locator('.conversation-open[aria-current="page"][aria-label="合成结果聊天"]').waitFor();
    await nav('Home');
    console.log('PASS result chat, failure reason, catch-up confirmation and cancel');

    await button('新增待办').click();
    const input = by('textbox','新增待办内容');
    for (let index=1;index<=5;index++) {
      await input.fill('合成录入'+index);
      await input.press('Enter');
      await by('checkbox','完成 合成录入'+index).waitFor();
      await page.waitForFunction(()=> {
        const el = document.querySelector('input[aria-label="新增待办内容"]');
        return el === document.activeElement && el?.value === '' && !el.readOnly;
      });
    }
    await input.press('Escape');
    await input.waitFor({state:'hidden'});
    const tasks = (await state()).tasks;
    assert.equal(tasks.length,5);
    const task = tasks.find(t=>t.title==='合成录入3');
    const row = page.locator('.task-row[data-task-id="'+task.id+'"]');
    async function checkActions(expectedHeight) {
      await page.mouse.move(0,0);
      await row.scrollIntoViewIfNeeded();
      const title = row.locator('.task-title input');
      const idle = await title.boundingBox();
      await row.hover();
      assert.deepEqual(await title.boundingBox(),idle,'Hover preserves the title width and position');
      const bounds = await row.evaluate(el=>{
        const rect = el.getBoundingClientRect();
        const buttons = [...el.querySelectorAll('.task-actions .task-tools button')];
        return {height:rect.height, labels:buttons.map(button=>button.getAttribute('aria-label')),
          inside:buttons.every(button=>{
            const r=button.getBoundingClientRect();
            return r.top>=rect.top && r.bottom<=rect.bottom && r.width===24 && r.height===24 &&
              button.contains(document.elementFromPoint(r.left+12,r.top+12));
          })};
      });
      assert.deepEqual(bounds.labels,['交给 AI','修改截止日期','编辑与改期','删除'].map(action=>action+' '+task.title));
      assert.equal(bounds.height,expectedHeight);
      assert.ok(bounds.inside);
    }
    await checkActions(34);
    await button('删除 '+task.title,row).click();
    await row.waitFor({state:'hidden'});
    await button('撤销删除').click();
    await row.hover();
    await button('修改截止日期 '+task.title,row).click();
    const editor = by('dialog','修改截止日期');
    const deadline = editor.getByLabel('截止日期',{exact:true});
    const readTask = async ()=>(await state()).tasks.find(t=>t.id===task.id);
    const next = '2099-05-02';
    assert.equal(await deadline.inputValue(),'');
    assert.equal((await editor.locator('.modal-body').innerText()).trim(),'');
    assert.equal(await button('清除截止日期',editor).count(),0);
    assert.ok(await button('保存',editor).isDisabled());
    await deadline.fill(next);
    assert.equal((await readTask()).dueDate,null);
    await button('保存',editor).click();
    await editor.waitFor({state:'hidden'});
    await row.locator('.task-deadline').waitFor();
    const changed = await readTask();
    assert.equal(changed.date,task.date);
    assert.equal(changed.dueDate,next);
    await row.hover();
    await button('修改截止日期 '+task.title,row).click();
    assert.equal(await deadline.inputValue(),next);
    const clearDeadline = button('清除截止日期',editor.locator('.modal-footer'));
    assert.equal(await clearDeadline.getAttribute('type'),'button');
    assert.ok(await button('保存',editor).isDisabled());
    await clearDeadline.click();
    await editor.waitFor({state:'hidden'});
    await row.locator('.task-deadline').waitFor({state:'detached'});
    const cleared = await readTask();
    assert.equal(cleared.date,task.date);
    assert.equal(cleared.dueDate,null);
    assert.equal(cleared.version,changed.version+1);
    await button('撤销修改').click();
    await row.locator('.task-deadline').waitFor();
    const restored = await readTask();
    assert.equal(restored.date,task.date);
    assert.equal(restored.dueDate,next);
    await row.hover();
    await shot('compact');
    console.log('PASS five consecutive items, Escape, delete/restore, preview/deadline/clear/undo');

    const source=await call('sources.save',{name:'合成测试模型',baseUrl:'https://fixture.invalid/v1',models:[{id:'fixture',name:'合成模型',supportsTools:false}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['fixture']});
    await call('settings.defaultModel',{model:{sourceId:source.id,modelId:'fixture'}});
    await nav('定时任务');
    await button('创建计划').click();
    const title=by('textbox','计划名称'), prompt=by('textbox','提示词');
    const expanded=async()=>page.locator('summary').filter({hasText:'绑定上下文'}).click();
    await title.fill('测试周报');
    await expanded();
    await button('保存为暂停草稿并授权').click();
    await page.getByText('请填写计划名称和提示词。',{exact:true}).waitFor();
    await prompt.fill('仅验证编辑流程');
    await page.getByLabel('执行频率',{exact:true}).selectOption('once');
    await page.getByLabel('日期',{exact:true}).fill('2099-05-01');
    await page.getByLabel('当地执行时间',{exact:true}).fill('08:15');
    await page.getByLabel('IANA 时区',{exact:true}).fill('Asia/Shanghai');
    await button('保存为暂停草稿并授权').click();
    const manager=by('dialog','管理 MCP 授权 · 测试周报');
    await manager.waitFor();
    const saved=(await state()).schedules.find(s=>s.name==='测试周报');
    assert.equal(saved.enabled,false);
    await button('查看 合成只读服务',manager).click();
    await button('授权只读范围',manager).click();
    const grant=by('dialog','授权只读能力');
    await grant.getByText('定时计划 · 测试周报',{exact:true}).waitFor();
    await grant.getByText('工具 · look_up',{exact:true}).waitFor();
    assert.equal(await grant.getByRole('checkbox').count(),0);
    await button('授权',grant).click();
    await grant.waitFor({state:'hidden'});
    const granted=(await state()).grants.find(g=>g.scopeId===saved.id && g.scopeType==='schedule' && g.capabilityName==='look_up');
    assert.equal(granted.readOnly,true);
    assert.deepEqual(granted.allowedSchema,{type:'object',properties:{},additionalProperties:false});
    await button('编辑范围',manager).waitFor();
    await button('撤销',manager).waitFor();
    await button('关闭',manager).click();
    await manager.waitFor({state:'hidden'});
    assert.equal(await title.inputValue(),'测试周报');
    assert.equal(await prompt.inputValue(),'仅验证编辑流程');
    assert.equal(await page.getByLabel('当地执行时间',{exact:true}).inputValue(),'08:15');
    assert.equal(await page.getByLabel('IANA 时区',{exact:true}).inputValue(),'Asia/Shanghai');
    await shot('editing');
    await button('检查并启用').click();
    await title.waitFor({state:'hidden'});
    const current = async () => (await state()).schedules.find(s=>s.id===saved.id);
    const active = await current();
    assert.ok(active.enabled && active.nextRunAt);
    await page.locator('.agenda-receipt').filter({hasText:'下次执行'}).waitFor();
    const card=page.getByRole('listitem').filter({has:button('查看 测试周报')});
    await button('编辑绑定',card).click();
    await title.fill('改名后周报');
    await expanded();
    await button('管理 MCP 授权').click();
    await button('关闭',manager).click();
    await manager.waitFor({state:'hidden'});
    assert.equal(await title.inputValue(),'改名后周报');
    await button('保存',by('dialog','编辑定时任务')).click();
    await title.waitFor({state:'hidden'});
    const renamed=await current();
    assert.equal(renamed.name,'改名后周报');
    assert.equal(renamed.nextRunAt,active.nextRunAt);
    assert.equal(renamed.enabled,true);
    await button('编辑绑定',page.getByRole('listitem').filter({has:button('查看 改名后周报')})).click();
    await prompt.fill('变更绑定且暂停');
    await button('保存为暂停').click();
    await title.waitFor({state:'hidden'});
    assert.equal((await current()).enabled,false);
    await page.locator('.agenda-receipt').filter({hasText:'已暂停'}).waitFor();
    console.log('PASS invalid form stays open, scoped MCP grant, return with input, enable, rename and pause');

    await setFixtureTheme(page,'dark');
    await nav('设置');
    await by('tab','系统').click();
    const density = by('group','界面密度');
    await button('标准',density).click();
    await density.getByRole('button',{name:'标准',exact:true,pressed:true,disabled:false}).waitFor();
    await nav('Home');
    await resize(660,620);
    await button('打开结果 历史成功').scrollIntoViewIfNeeded();
    await shot('standard-narrow');
    assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('.workspace'),document.querySelector('.task-list')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    await checkActions(40);
    await button('修改截止日期 '+task.title,row).click({trial:true});
    await shot('standard-narrow-row');
    assert.deepEqual(errors,[]);
    console.log('PASS compact and standard, 660 x 620, no renderer errors');
  } catch (error) {
    if (page) await page.screenshot({path:path.join(output,'failure.png'),animations:'disabled'}).catch(()=>{});
    throw error;
  } finally {await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
