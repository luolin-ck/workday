// Exercise the installed renderer, IPC and scheduler against a synthetic loopback model.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {_electron} = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {createMockServer} = require('../fixtures/mock-model.cjs');
const {launchWithWeatherFixture, getMainFixturePage} = require('../fixtures/electron-fixture-launch.cjs');

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const exe = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/chat-interaction');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'workday-chat-interaction-'));
  await fs.mkdir(output, {recursive:true});
  const errors = [], stages = [];
  const guidance='改用简洁清单\n保留每项的完成时间';
  let app, page, originalClosed = false, site;
  const login = http.createServer((req, res) => {
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end(req.url.split('?')[0] === '/signin' ? '<h1>合成登录</h1><input type="password" value="SECRET_FIXTURE_FIELD"><a href="/document">完成模拟登录</a>' : '<h1>合成文档</h1><p>LOGIN_SHARED_FIXTURE</p>');
  });
  const mock = createMockServer({onError:e => errors.push(e.message),respond:({body,user,res}) => {
    const wire = JSON.stringify(body.input);
    assert(!wire.includes('SECRET_FIXTURE_FIELD'));
    const question = (id, text) => {
      assert(body.tools.some(t => t.name === 'workday_ask_user'));
      return {tool:{id,name:'workday_ask_user',args:{question:text,options:['按时间','按优先级'],allowText:true}}};
    };
    const stage = stages.length;
    stages.push(stage);
    switch (stage) {
      case 0:
        assert.match(user,/整理合成任务/); res.once('close',()=>{originalClosed=true;});
        return {text:'已开始整理',hold:true};
      case 1:
        assert.equal(wire.split('改用简洁清单').length-1,1);
        assert.match(wire,/保留每项的完成时间/);
        assert.doesNotMatch(wire,/第一条后续|第二条后续|撤回的后续/);
        return question('approach','合成任务按什么顺序展示？');
      case 2:
        assert.match(wire,/按优先级/); return {text:'已按优先级整理。'};
      case 3:
        assert.match(user,/第一条后续/); return question('detail','第一条后续有什么额外要求？');
      case 4:
        assert.match(wire,/最多三项/); return {text:'第一条后续已处理。'};
      case 5:
        assert.match(user,/第二条后续/); return {text:'第二条后续已处理。'};
      case 6:
        assert(user.includes(site+'/signin')); return {tool:{id:'read-login',name:'workday_read_link',args:{url:site+'/signin'}}};
      case 7:
        assert(wire.includes('LOGIN_SHARED_FIXTURE')); return {text:'已读取登录后的合成文档。'};
      case 8:
        assert.match(user,/稍后停止/);return {text:'等待停止指令',hold:true};
      case 9:
        assert.match(user,/手动发送后续/);return {text:'已处理手动发送的队首。'};
      case 10:
        return {tool:{id:'skip-login',name:'workday_read_link',args:{url:site+'/signin?case=skip'}}};
      case 11: {
        const result=body.input.findLast(i=>i.type==='function_call_output'&&i.call_id==='skip-login');
        assert(result);assert.match(JSON.stringify(result.output),/skipped/);
        assert(!JSON.stringify(result.output).includes('LOGIN_SHARED_FIXTURE'));return {text:'已跳过本次网页登录。'};
      }
      default: throw Error('Unexpected model request at '+stage);
    }
  }});
  async function until(fn, label) {
    for (let i=0;i<250;i++) {
      assert.deepEqual(errors,[]);
      if (await fn()) return;
      await delay(100);
    }
    throw Error('Timed out: '+label);
  }
  try {
    site=await listen(login);
    const base=await listen(mock.server);
    const env={...process.env,HOME:profile,CODEX_HOME:profile,WORKDAY_DATA_DIR:profile,WORKDAY_CODEX_CLI:path.join(profile,'no-cli')};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchWithWeatherFixture(_electron,{executablePath:exe || require('electron'),args:exe?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
    page=await getMainFixturePage(app); page.setDefaultTimeout(7500);
    page.on('pageerror',e=>errors.push(e.message));
    const call=(op,p={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,p]);
    await call('knowledge.setAutoMemory',{enabled:false});
    const source=await call('sources.save',{name:'合成模型',protocol:'responses',baseUrl:base+'/v1',models:[{id:'fixture',name:'fixture',supportsTools:true}]});
    const model={sourceId:source.id,modelId:'fixture'};
    await call('settings.defaultModel',{model});
    const chat=await call('conversations.create',{title:'任务沟通验收',projectId:null,date:null,model});
    const button=(name)=>page.getByRole('button',{name,exact:true});
    const field=page.getByRole('textbox',{name:'消息输入',exact:true});
    await button('项目').click(); await button(chat.title).click();
    await field.fill('整理合成任务'); await button('发送消息').click();
    await page.getByText('已开始整理',{exact:true}).waitFor();
    await field.fill('测试换行'); await button('排队发送').waitFor();
    const footer=page.locator('.composer-footer');
    assert.equal(await footer.getByRole('button',{name:'立即引导',exact:true}).count(),0,'Steering belongs on each queued row');
    assert.equal(await button('排队发送').innerText(),'','Queue action should be icon-only');
    assert.equal(await footer.getByRole('button',{name:'暂停生成',exact:true}).count(),0);
    assert.equal(await footer.getByRole('button',{name:'停止',exact:true}).count(),0);
    await field.press('Alt+Enter'); assert.equal(await field.inputValue(),'测试换行\n');
    await field.dispatchEvent('keydown',{key:'Enter',isComposing:true});
    assert.equal(await field.inputValue(),'测试换行\n');
    assert.equal(await page.getByRole('region',{name:'待发送消息'}).count(),0);
    await field.fill('第一条后续');
    await field.press('Enter');
    const queue=page.getByRole('region',{name:'待发送消息'});
    await queue.getByText('第一条后续',{exact:true}).waitFor();
    await field.fill(guidance); await field.press('Enter');
    const steer=queue.getByRole('button',{name:/^引导：改用简洁清单/});
    await steer.waitFor();
    assert.equal((await steer.innerText()).trim(),'引导');
    await field.fill('撤回的后续'); await button('排队发送').click();
    await field.fill('第二条后续'); await button('排队发送').click();
    await until(async()=>await queue.locator('li').count()===4,'fourth message queued');
    await queue.getByRole('button',{name:'撤回：撤回的后续',exact:true}).click();
    await until(async()=>await queue.locator('li').count()===3,'withdraw queue item');
    assert.deepEqual(await queue.locator('li .queued-text').allTextContents(),['第一条后续',guidance,'第二条后续']);
    assert.equal(stages.length,1);
    const before=(await call('state.get')).conversations.find(c=>c.id===chat.id);
    const target=before.queuedMessages[1];
    await page.screenshot({path:path.join(output,'queue.png'),scale:'css'});
    const win=await app.browserWindow(page);
    const originalSize=await win.evaluate(w=>w.getContentSize());
    await win.evaluate(w=>w.setContentSize(660,620));
    await page.waitForFunction(()=>innerWidth===660&&innerHeight===620);
    const layout=await queue.evaluate(region=>{
      const rows=Array.from(region.querySelectorAll('li'),row=>{
        const text=row.querySelector('.queued-text').getBoundingClientRect();
        const buttons=Array.from(row.querySelectorAll('button'),el=>el.getBoundingClientRect());
        return {left:text.left,right:buttons.at(-1).right,steer:buttons[0].left,overlap:text.right>buttons[0].left+1};
      });
      return {rows,overflow:region.scrollWidth>region.clientWidth+1 || document.documentElement.scrollWidth>innerWidth+1};
    });
    assert.equal(layout.overflow,false);
    assert.ok(layout.rows.every(row=>!row.overlap&&['left','right','steer'].every(key=>Math.abs(row[key]-layout.rows[0][key])<1)));
    await field.fill('保留这条尚未发送的草稿');
    await page.screenshot({path:path.join(output,'queue-narrow.png'),scale:'css'});
    await steer.click();
    const card=page.getByRole('group',{name:'工作问询'});
    await card.getByText('合成任务按什么顺序展示？').waitFor();
    assert(originalClosed);
    assert.equal(await field.inputValue(),'保留这条尚未发送的草稿');
    const guided=page.locator('.message.user.work-guidance .message-content');
    await guided.waitFor();
    assert.deepEqual(await guided.allTextContents(),[guidance]);
    assert.deepEqual(await queue.locator('li .queued-text').allTextContents(),['第一条后续','第二条后续']);
    assert.equal(await queue.getByRole('button',{name:/^引导：/}).count(),0);
    const [work]=await call('work.list',{conversationId:chat.id});
    assert.equal(work.id,target.workId);
    assert.deepEqual(work.inbox.map(item=>[item.id,item.text]),[[target.id,guidance]]);
    await win.evaluate((w,size)=>w.setContentSize(...size),originalSize);
    await page.screenshot({path:path.join(output,'guidance.png'),scale:'css'});
    await field.fill('问询期间的独立消息');await field.press('Meta+Enter');
    assert.equal(await field.inputValue(),'问询期间的独立消息');assert.equal(await queue.locator('li').count(),2);
    await field.press('Enter');await queue.getByText('问询期间的独立消息',{exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'question.png'),scale:'css'});
    await page.reload();await button('项目').click();await button(chat.title).click();
    await card.getByText('合成任务按什么顺序展示？').waitFor();
    await guided.waitFor();
    assert.deepEqual(await guided.allTextContents(),[guidance]);
    assert.equal(await queue.getByRole('button',{name:/^引导：/}).count(),0);
    assert.deepEqual(await queue.locator('li .queued-text').allTextContents(),['第一条后续','第二条后续','问询期间的独立消息']);
    await queue.getByRole('button',{name:'撤回：问询期间的独立消息'}).click();
    await until(async()=>await queue.locator('li').count()===2,'withdraw during question');
    assert.equal(await button('继续生成').count(),0);
    await card.getByRole('button',{name:'按优先级',exact:true}).click();
    await card.getByText('第一条后续有什么额外要求？').waitFor();
    await card.getByRole('textbox',{name:'自填回答'}).fill('最多三项');
    await card.getByRole('button',{name:'提交回答'}).click();
    await page.getByText('第二条后续已处理。',{exact:true}).waitFor();
    const history=await call('conversations.history',{id:chat.id});
    assert.deepEqual(history.filter(m=>m.role==='user').map(m=>m.content),['整理合成任务','第一条后续','第二条后续']);
    assert.deepEqual(await guided.allTextContents(),[guidance]);
    assert.equal((await call('work.list',{conversationId:chat.id})).length,3,'Steering must not create a fourth turn');
    assert.equal(await queue.count(),0);
    await app.evaluate(({dialog})=>{
      globalThis.fixtureLoginPrompts=[];
      dialog.showMessageBox=async(...args)=>{globalThis.fixtureLoginPrompts.push(args.at(-1).message);return {response:0,checkboxChecked:false};};
    });
    await field.fill('读取合成文档 '+site+'/signin'); await button('发送消息').click();
    const loginCard=page.getByRole('group',{name:'网页登录'});
    await loginCard.getByRole('button',{name:'已登录，重新读取',exact:true}).waitFor({timeout:30000});
    const loginReply=page.locator('article.assistant').filter({has:loginCard});
    await loginReply.getByText('等待网页登录',{exact:true}).waitFor();
    assert.equal(await loginReply.getByText(/读取网页文字失败/).count(),0);
    await page.screenshot({path:path.join(output,'login.png')});
    const windowId=await (await app.browserWindow(page)).evaluate(win=>win.id);
    assert.deepEqual(await app.evaluate(()=>globalThis.fixtureLoginPrompts),[]);
    const loginId=await app.evaluate(async({BrowserWindow},{windowId,site})=>{
      const guest=BrowserWindow.fromId(windowId).contentView.children.find(view=>view.getVisible()&&view.webContents?.getURL()===site+'/signin');
      if(!guest)throw Error('Missing visible login tab');
      await guest.webContents.executeJavaScript('document.querySelector("a").click()');
      return guest.webContents.id;
    },{windowId,site});
    await until(()=>app.evaluate(({webContents},{loginId,site})=>{
      const guest=webContents.fromId(loginId);
      return guest?.getURL()===site+'/document'&&!guest.isLoadingMainFrame();
    },{loginId,site}),'login finished in original tab');
    assert.equal(stages.length,7,'the model must wait for the user to resume after login');
    await loginCard.getByRole('button',{name:'已登录，重新读取',exact:true}).click();
    await page.getByText('已读取登录后的合成文档。',{exact:true}).waitFor();
    assert.equal(await page.getByText('等待网页登录',{exact:true}).count(),0);
    assert.equal(await page.getByText('已读取网页文字',{exact:true}).count(),1);
    assert.deepEqual(await app.evaluate(()=>globalThis.fixtureLoginPrompts),[]);
    await field.fill('稍后停止这项合成工作');await button('发送消息').click();
    await page.getByText('等待停止指令',{exact:true}).waitFor();
    await field.fill('手动发送后续');await field.press('Enter');
    await queue.getByText('手动发送后续',{exact:true}).waitFor();
    await button('停止').click();await button('发送队首').waitFor();assert.equal(stages.length,9);
    await button('发送队首').click();await page.getByText('已处理手动发送的队首。',{exact:true}).waitFor();
    await field.fill('跳过这个登录页面 '+site+'/signin?case=skip');await button('发送消息').click();
    await loginCard.getByRole('button',{name:'跳过此页',exact:true}).click({timeout:30000});
    await page.getByText('已跳过本次网页登录。',{exact:true}).waitFor();
    await page.getByText('已跳过网页读取',{exact:true}).waitFor();
    assert.equal(await page.getByText('等待网页登录',{exact:true}).count(),0);
    const prompts=await app.evaluate(()=>globalThis.fixtureLoginPrompts);
    assert.deepEqual(prompts,[]);
    assert.deepEqual(errors,[]);assert.equal(stages.length,12);
    console.log(JSON.stringify({passed:true,isolated:true,modelCalls:stages.length,steerInterrupted:true,queuedSteering:true,guidanceAfterReload:true,queueFIFO:true,withdrawn:true,queueDuringQuestion:true,questionChoice:true,customAnswer:true,loginResumed:true,loginSkipped:true,loginPermissions:prompts.length,reloaded:true,ime:true,manualHead:true,output}));
  } catch(error) {
    if(page) await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    await app?.close();
    for(const server of [mock.server,login]) {server.closeAllConnections();await new Promise(ok=>server.close(ok));}
    await fs.rm(profile,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
