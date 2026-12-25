const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { storedDropdownValue } = require('../fixtures/model-picker-fixture.cjs');

async function run() {
  const root = path.resolve(__dirname, '../..');
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.join(root, 'output/playwright/workflow-navigation', executable ? path.basename(path.resolve(executable,'../../..')) : 'source');
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(path.join(root,'test-data'), { recursive: true });
  const data = await fs.mkdtemp(path.join(root,'test-data/navigation-'));
  const env = {...process.env, WORKDAY_DATA_DIR:data, WORKDAY_CODEX_CLI:'/nonexistent/workday-smoke'};
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchWithWeatherFixture(_electron,
    {executablePath:executable || require('electron'), args:executable ? [] : [root], env, timeout:35000},
    {mockHolidays:true, meetings:{status:'ready',meetings:[]}, credentials:true});
  let page;
  try {
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e=>errors.push(e.message));
    const win = await app.browserWindow(page);
    await win.evaluate(w=>{w.webContents.setBackgroundThrottling(false);w.setContentSize(1140,760);});
    const role = (r,name)=>page.getByRole(r,{name,exact:true});
    const btn = name=>role('button',name);
    const nav = name=>page.getByRole('navigation').getByRole('button',{name,exact:true}).click();
    const screenshot = async name=>{
      await page.waitForTimeout(200);
      await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',scale:'css'});
    };
    const call = async (op,input={})=>{
      const r = await page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);
      if (!r.ok) throw Error(op+' '+r.error.message);
      return r.value;
    };
    await btn('新增待办').waitFor();
    await app.evaluate(({ipcMain})=>{
      const invoke = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      globalThis.ops = [];
      ipcMain.handle('workday:call',(evt,op,p)=>{
        globalThis.ops.push(op);
        if (['chat.send','chat.retry','chat.continue','sources.test','sources.models','mcp.discover','mcp.call','schedules.run'].includes(op))
          throw Error('Unexpected external request');
        return invoke(evt,op,p);
      });
    });
    const today = await page.evaluate(()=>new Date().toLocaleDateString('sv-SE'));
    await call('tasks.save',{title:'核对明日排期',date:today,notes:'',projectId:null,completed:false});
    const check = role('checkbox','完成 核对明日排期');
    await check.waitFor();
    await page.waitForTimeout(350);
    await app.evaluate(()=>{globalThis.ops=[];});
    await check.click();
    await page.locator('.task-row.completed').waitFor();
    await page.waitForTimeout(450);
    const ops = await app.evaluate(()=>globalThis.ops);
    console.log('Checkbox IPC',ops);
    assert.equal(ops.filter(k=>k==='tasks.save').length,1);
    assert.equal(ops.filter(k=>k==='state.get').length,0);
    const directory=path.join(data,'project');
    await fs.mkdir(directory);
    const p = await call('projects.save',{name:'项目甲',directory,description:''});
    const c = await call('conversations.create',{title:'周报整理',projectId:p.id,date:null,model:null});
    await nav('项目');
    await btn('在项目甲中新建聊天').click();
    const picker = role('combobox','所属项目');
    await page.waitForTimeout(220);
    assert.equal(await storedDropdownValue(picker),p.id);
    const search = role('combobox','快速搜索');
    async function open(query) {
      await page.keyboard.press('Meta+k');
      await search.fill(query);
      await page.getByRole('option').filter({hasText:query}).first().waitFor();
      if(query==='项目甲') await screenshot('search');
      await search.press('Enter');
      await search.waitFor({state:'hidden'});
    }
    await open('核对明日排期');
    await page.locator('.task-row[data-quick-result]').waitFor();
    await open('项目甲');
    await btn('聊天操作 周报整理').click();
    await role('menuitem','归档').click();
    await btn('撤销归档').waitFor();
    await btn('查看归档').click();
    await btn('恢复 周报整理').waitFor();
    await screenshot('archive');
    await btn('恢复 周报整理').click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.equal((await call('state.get')).conversations.find(chat=>chat.id===c.id).archived,false);
    await nav('Home');
    await open('周报整理');
    await btn('聊天操作 周报整理').waitFor();
    console.log('Direct compose, task/project/chat search and archive recovery passed');
    const message=role('textbox','消息输入');
    await message.fill('新建资料《迭代要求》：核对完成标准');
    await message.press('Enter');
    await page.locator('.chat-feedback').filter({hasText:'迭代要求'}).waitFor();
    await nav('知识库');
    await page.getByRole('tab',{name:/^知识树\s*0$/,selected:true}).waitFor();
    const references=page.getByRole('tab',{name:/^我的资料\s*1$/});
    await references.click();
    assert.equal(await btn('新建资料').count(),0);
    assert.equal(await btn('导入文件').count(),0);
    const referenceMenu=role('navigation','项目资料');
    const referenceSearch=referenceMenu.getByRole('textbox',{name:'搜索资料'});
    const reader=role('article','迭代要求');
    await reader.getByRole('button',{name:'插入当前对话'}).waitFor();
    await reader.getByRole('button',{name:'编辑'}).click();
    await page.locator('[role=dialog] input[data-autofocus]:focus').waitFor();
    await role('textbox','资料正文').fill('评审完成标准');
    await btn('保存').click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    const doc=(await call('state.get')).knowledge.find(d=>d.name==='迭代要求');
    assert.ok(doc,'reference name retained after edit');
    assert.equal(doc.projectId,p.id);
    assert.equal(doc.content,'评审完成标准');
    await referenceSearch.fill('评审');
    await page.getByRole('tab',{name:/^知识树\s*0$/}).click();
    await referenceSearch.waitFor({state:'hidden'});
    await references.click();
    assert.equal(await referenceSearch.inputValue(),'评审');
    await reader.getByText('评审完成标准',{exact:true}).waitFor();
    await win.evaluate(w=>w.setContentSize(660,620));
    await screenshot('knowledge-small');
    assert.ok(await referenceMenu.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'reference directory overflow');
    assert.ok(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'reference reader overflow');
    await reader.getByRole('button',{name:'插入当前对话'}).click();
    await btn('移除上下文 迭代要求').waitFor();
    await screenshot('reference');
    assert.equal(await app.evaluate(()=>globalThis.ops.includes('chat.send')),false);
    await win.evaluate(w=>w.setContentSize(1140,760));
    const source=await call('sources.save',{name:'测试源',baseUrl:'https://fixture.invalid/v1',
      models:[{id:'synthetic',name:'模拟模型',supportsTools:false}]});
    const plan=await call('schedules.save',{name:'项目例会摘要',prompt:'仅测试',projectId:p.id,
      model:{sourceId:source.id,modelId:'synthetic'},enabled:true,
      context:{date:null,taskIds:[],knowledgeRefs:[],mcpRefs:[],skillRef:null},
      spec:{kind:'once',date:'2099-01-01',time:'08:30',timezone:'Asia/Shanghai'}});
    assert.ok(plan.enabled);
    await btn('项目操作 项目甲').click();
    await role('menuitem','归档项目').click();
    const dialog=page.getByRole('dialog');
    await dialog.waitFor();
    assert.match(await dialog.innerText(),/项目例会摘要/,'project archive lists the actual affected plans');
    await btn('确认').click();
    await btn('撤销归档').click();
    await btn('项目操作 项目甲').waitFor();
    const restored=await call('state.get');
    assert.equal(restored.projects.find(project=>project.id===p.id).archived,false);
    assert.equal(restored.schedules.find(s=>s.id===plan.id).enabled,false);
    console.log('Project archive names affected plans, undo keeps schedules paused');
    assert.deepEqual(errors,[]);
    console.log('Knowledge edit, project match, narrow layout and no-send citation passed');
  } catch (error) {
    if(page)await page.screenshot({path:path.join(output,'failure.png'),scale:'css'}).catch(()=>{});
    throw error;
  } finally { await app.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
