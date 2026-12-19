const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
const start=require('../fixtures/n8n-server.cjs');

function restrict(endpoint){
 const original=globalThis.fetch;
 globalThis.__blocked=[];
 globalThis.fetch=(url,init)=>{
  if(String(url)===endpoint)return original(url,init);
  globalThis.__blocked.push('external');
  throw Error('Blocked');
 };
 require('electron').shell.openExternal=async()=>{globalThis.__blocked.push('external');throw Error('Blocked')};
}
(async()=>{
 const root=path.resolve(__dirname,'../..');
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-n8n-')));
 const output=path.resolve(process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/n8n'));
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'missing')};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const peer=await start();
 let app,page;
 try{
  assert.deepEqual(await fs.readdir(data),[]);
  app=await launchWithWeatherFixture(_electron,{executablePath:require('electron'),args:[root],env,timeout:30000},
   {mockHolidays:true,credentials:true},'('+restrict.toString()+')('+JSON.stringify(peer.url)+')');
  page=await getMainFixturePage(app);page.setDefaultTimeout(5000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const marker='SYNTHETIC_UI_CANARY',privateLink='https://synthetic.invalid/mcp/server/'+marker+'/sse';
  let leaked=false;
  page.on('console',event=>{if(event.text().includes(marker))leaked=true});
  const win=await app.browserWindow(page),size=(x,y)=>win.evaluate((w,[width,height])=>w.setContentSize(width,height),[x,y]);
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=(op,input={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  const input=page.getByRole('textbox',{name:'消息输入',exact:true});
  const dialog=page.getByRole('dialog');
  async function shot(label){
   await dialog.waitFor();
   const sizes=await dialog.evaluate(el=>[el,...el.querySelectorAll('.modal-body,.modal-footer,.workflow-result')].map(e=>e.scrollWidth-e.clientWidth));
   assert.ok(sizes.every(n=>n<=1),JSON.stringify(sizes));
   await page.screenshot({path:path.join(output,label+'.png'),animations:'disabled',scale:'css'});
  }
  await size(1120,810);await setFixtureTheme(page,'mono','compact');
  await call('conversations.create',{title:'隔离验证',projectId:null,date:null,model:null});
  await button('项目').click();await button('隔离验证').click();
  const find=async()=>{
   await input.fill('查找工作流 n8n');await input.press('Enter');
   await button('n8n 实例').waitFor();
   await input.fill('PRIVATE DRAFT NEVER SEND');
   await button('n8n 实例').click();
  };
  await find();await dialog.getByText(/添加 n8n 连接/).first().waitFor();
  assert.equal(peer.calls.length,0);await shot('empty');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await button('插件').click();await page.getByRole('tab',{name:/^MCP/}).click();
  await button('添加 n8n 连接').click();
  const address=dialog.getByLabel('HTTP 服务地址',{exact:true});
  await address.waitFor();
  assert.equal(await address.getAttribute('type'),'password','Address must be masked even during entry');
  const prevented=await address.evaluate((el,value)=>{
   const clipboardData=new DataTransfer();clipboardData.setData('text/plain',value);
   return !el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  },privateLink);
  assert.ok(prevented);assert.equal(await address.inputValue(),'');
  await dialog.getByText(/地址不安全/).first().waitFor();
  await address.fill(privateLink);await address.blur();
  assert.equal(await address.inputValue(),'');
  assert.ok(!(await dialog.innerText()).includes(marker));
  assert.ok(!JSON.stringify(await call('state.get')).includes(marker));
  assert.equal((await call('state.get')).mcpServers.length,0);assert.equal(peer.calls.length,0);
  await shot('address-refused');
  await address.fill(peer.url);
  const token=dialog.getByLabel('认证密钥',{exact:true});
  await token.fill(privateLink);
  assert.equal(await token.inputValue(),'');
  await dialog.getByText(/地址不安全/).first().waitFor();
  await dialog.getByLabel('认证密钥',{exact:true}).fill('synthetic-only');
  await button('保存').click();await dialog.waitFor({state:'hidden'});
  const server=(await call('state.get')).mcpServers.find(m=>m.url===peer.url);
  assert.ok(server&&!server.enabled&&server.credentialConfigured);
  await button('查看 n8n').click();
  await button('预览并启用').click();
  assert.ok((await dialog.innerText()).includes(peer.url));
  await button('确认启用').click();await dialog.waitFor({state:'hidden'});
  const enabled=(await call('state.get')).mcpServers.find(m=>m.id===server.id);
  assert.ok(enabled.enabled);assert.equal(await button('连接 / 发现能力').count(),0);
  await button('项目').click();await button('隔离验证').click();await find();
  assert.equal(peer.calls.length,0);
  await page.context().setOffline(true);
  await dialog.getByText(/当前离线/).waitFor();assert.ok(await button('查询实例').isDisabled());
  assert.equal(peer.calls.length,0);
  await page.context().setOffline(false);
  const search=dialog.getByRole('textbox',{name:/实例搜索词/});
  await search.fill(privateLink);
  assert.equal(await search.inputValue(),'');
  assert.ok(!(await dialog.innerText()).includes(marker));
  await button('查询实例').click();await button('核对并绑定').first().waitFor();
  assert.match(await dialog.innerText(),/未开放/);
  await shot('catalog');
  await button('核对并绑定').first().click();
  const text=dialog.getByRole('textbox',{name:'本次远端输入'});
  await text.waitFor();assert.equal(await text.inputValue(),'');
  await text.fill('explicit synthetic input');
  await button('预览本次调用').click();await button('确认在 n8n 运行').waitFor();
  const review=await dialog.innerText();
  for(const part of [peer.url,'v1','Published chat','explicit synthetic input','发送数据','生产','flow1'])assert.ok(review.includes(part),part);
  assert.doesNotMatch(review,/PRIVATE|IGNORE|Synthetic secret|synthetic-only/);
  await shot('review');
  await button('返回修改').click();await text.waitFor();assert.equal(peer.runs().length,0);
  // The appearance fixture reloads the renderer. Restore the same chat and
  // verify only the pin survives; draft input is never restored from the service.
  await size(660,620);await setFixtureTheme(page,'dark','standard');
  await button('项目').click();await button('隔离验证').click();await find();
  await text.waitFor();assert.equal(await text.inputValue(),'');
  await text.fill('explicit synthetic input');
  await button('预览本次调用').click();await button('确认在 n8n 运行').waitFor();await shot('review-narrow');
  peer.patch={canExecute:false};
  await button('确认在 n8n 运行').click();await dialog.getByRole('alert').filter({hasText:/权限/}).waitFor();
  assert.equal(peer.runs().length,0);await shot('denied');peer.patch={};
  await button('预览本次调用').click();await button('确认在 n8n 运行').click();
  await dialog.getByText(/已启动/).first().waitFor();assert.equal(peer.runs().length,1);
  await button('查询执行状态').click();await dialog.getByText(/执行成功/).waitFor();await shot('status');
  await button('更换流程').click();await button('查询实例').click();await button('核对并替换').first().click();
  await text.waitFor();assert.equal(await text.inputValue(),'');
  await call('mcp.toggle',{id:server.id,expectedVersion:enabled.version,enabled:false});
  await dialog.getByText(/连接已暂停或变化/).waitFor();
  await text.fill('NOT SENT');assert.ok(await button('预览本次调用').isDisabled());
  await button('解除绑定').click();await button('查询实例').waitFor();
  await button('关闭').click();await dialog.waitFor({state:'hidden'});
  assert.equal(await input.inputValue(),'PRIVATE DRAFT NEVER SEND');
  assert.doesNotMatch(JSON.stringify(peer.calls),/PRIVATE/);assert.equal(peer.runs().length,1);
  assert.deepEqual(peer.errors,[]);assert.deepEqual(errors,[]);
  assert.equal(leaked,false);assert.ok(!JSON.stringify(peer.calls).includes(marker));
  await input.fill(privateLink);
  assert.ok(!(await input.inputValue()).includes(marker));
  assert.ok(!(await page.locator('body').innerText()).includes(marker));
  console.log('PASS synthetic private link rejected, masked address, paste, chat, search, UI and renderer console, zero transmission');
  assert.deepEqual(await app.evaluate(()=>[globalThis.__blocked,globalThis.__credentialFixture.credentialCalls]),[[],0]);
  assert.equal((await call('state.get')).mcpServers[0].enabled,false);
  console.log('PASS synthetic loopback only, configuration, enable, offline, explicit discovery, preview, cancel, revoked permission, one production start, status, replacement, paused service, release, no draft leakage, compact/light and narrow/dark');
 }catch(error){
  if(page)await page.screenshot({path:path.join(output,'failure.png'),scale:'css'}).catch(()=>{});
  throw error;
 }finally{
  try{if(app)await app.close()}finally{await peer.close();await fs.rm(data,{recursive:true,force:true})}
 }
})().catch(error=>{console.error(error);process.exitCode=1});
