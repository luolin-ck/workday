// Exercise WorkDay's own local encryption through real shutdown and relaunch.
// Block and count every sync and async safeStorage call, including on quit.
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(read){
 const deadline=Date.now()+12000;
 for(;;){
  if(await read())return;
  if(Date.now()>=deadline)throw Error('Timed out waiting for '+String(read));
  await wait(60);
 }
}
(async()=>{
 const root=path.resolve(__dirname,'../..');
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-composer-recovery-')));
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-composer-fixture'};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const executablePath=env.WORKDAY_ELECTRON_EXECUTABLE||require('electron');
 const directory=path.join(data,'composer-private');
 const file=path.join(directory,'drafts-v2.bin');
 const legacy=path.join(directory,'drafts.bin'),legacyBytes=randomBytes(64);
 const audit=()=>path.join(data,`storage-guard-${cycle}.json`);
 const output=path.join(root,'output/playwright/composer-persistence',env.WORKDAY_ELECTRON_EXECUTABLE?'stage':'source');
 await fs.mkdir(output,{recursive:true});
 let app,page,cycle=0;const errors=[];
 const start=async()=>{
  console.log('Launching isolated WorkDay',++cycle);
  app=await launchWithWeatherFixture(_electron,{executablePath,args:env.WORKDAY_ELECTRON_EXECUTABLE?[]:[root],env,timeout:35000},
   {credentials:true,mockHolidays:true},
   `require('electron').app.once('quit',()=>require('node:fs').writeFileSync(${JSON.stringify(audit())},JSON.stringify(globalThis.__credentialFixture.methods)))`);
  const child=app.process();
  console.log('Launched fixture PID',child.pid);
  child.on('exit',(code,signal)=>console.log('Fixture exit',child.pid,code,signal));
  // launchWithWeatherFixture returns before WorkDay finishes recovery. Wait
  // for the main window so the guard wraps an existing handler on every boot.
  page=await getMainFixturePage(app);
  assert.ok(await app.evaluate(({app,ipcMain},data)=>{
   if(app.getPath('userData')!==data||!globalThis.__credentialFixture?.installedBeforeEntry)return false;
   const call=ipcMain._invokeHandlers.get('workday:call');
   if(typeof call!=='function')return false;
   ipcMain._invokeHandlers.set('workday:call',(event,op,input)=>{
    if(/^(?:chat\.(send|sendQueued|retry|continue)|work\.start|sources\.(models|test)|schedules\.run)$/.test(op))throw Error('Blocked '+op);
    return call(event,op,input);
   });
   return true;
  },data));
  page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
  page.on('crash',()=>errors.push('Renderer process crashed'));
  page.on('close',()=>console.log('Fixture window closed',child.pid));
  await input().waitFor();
  assert.deepEqual(await app.evaluate(()=>globalThis.__credentialFixture.methods),[],'Startup must not call safeStorage');
  console.log('Composer ready',cycle);
 };
 const stop=async()=>{
  console.log('Closing fixture',cycle);
  const child=app.process();
  await app.close();
  await until(()=>child.exitCode!==null||child.signalCode!==null);
  assert.equal(child.exitCode,0,'Fixture exited unexpectedly');
  app=null;
  assert.deepEqual(JSON.parse(await fs.readFile(audit(),'utf8')),[],'Autosave and quit must not call safeStorage');
  assert.deepEqual(await fs.readFile(legacy),legacyBytes);
  console.log('PASS no safeStorage access through quit, legacy ciphertext preserved',cycle);
 };
 const button=name=>page.getByRole('button',{name,exact:true});
 const input=()=>page.getByRole('textbox',{name:'消息输入',exact:true});
 const openConversation=async()=>{
  await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
  await button('独立草稿测试').click();
  await page.locator('.conversation-open[aria-current=page]').waitFor();
 };
 const recover=async(expected)=>{
  const controls=page.locator('.composer-meta, .composer-input > .composer-draft-controls');
  await controls.getByRole('button',{name:'恢复草稿 · 1',exact:true}).click();
  await button('打开草稿').click();
  await until(async()=>await input().inputValue()===expected);
  await page.getByRole('dialog').waitFor({state:'hidden'});
 };
 try{
  await fs.mkdir(directory,{mode:0o700});
  await fs.writeFile(legacy,legacyBytes,{mode:0o600});
  await fs.writeFile(path.join(data,'credentials.json'),JSON.stringify({'source:old':randomBytes(32).toString('base64')}),{mode:0o600});
  await start();
  const configured=await page.evaluate(async secret=>{
   const response=await window.workday.call('sources.save',{name:'本机密钥测试',baseUrl:'https://fixture.invalid/v1',models:[{id:'fixture',name:'Fixture',supportsTools:false}],secret});
   return response.ok&&response.value.credentialConfigured;
  },randomBytes(24).toString('hex'));
  assert.equal(configured,true);
  const result=await page.evaluate(()=>window.workday.call('conversations.create',{title:'独立草稿测试',projectId:null,date:null,model:null}));
  assert.equal(result.ok,true);
  await input().fill('首页合成草稿');
  await openConversation();assert.equal(await input().inputValue(),'');
  await input().fill('聊天合成草稿');
  await stop();
  const sealed=await fs.readFile(file);
  assert.ok(sealed.length>0);
  assert.equal((await fs.stat(file)).mode&0o777,0o600);
  for(const sample of ['首页合成草稿','聊天合成草稿'])assert.equal(sealed.includes(sample),false);
  console.log('PASS shutdown flush and isolated ciphertext');
  await start();
  await input().focus();
  await page.locator('.composer-meta').getByRole('button',{name:'恢复草稿 · 1',exact:true}).waitFor();
  assert.equal(await input().inputValue(),'');
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(660,620));
  await input().fill('第二份文字');
  await recover('首页合成草稿');
  await button('其他草稿 · 1').click();
  await button('打开草稿').click();
  await until(async()=>await input().inputValue()==='第二份文字');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await page.screenshot({path:path.join(output,'narrow.png'),animations:'disabled'});
  await input().fill('');
  await openConversation();await recover('聊天合成草稿');
  await input().fill('');
  await stop();
  console.log('PASS explicit recovery, conversation isolation, 660px collision and switch');
  await start();
  await input().focus();
  await button('恢复草稿 · 1').click();await button('删除').click();await button('确认删除').click();
  await button('恢复草稿 · 1').waitFor({state:'hidden'});
  await openConversation();
  assert.equal(await input().inputValue(),'');
  assert.equal(await button('恢复草稿 · 1').count(),0);
  assert.equal(await page.evaluate(async()=>{
   const state=await window.workday.call('state.get',{});
   return state.ok&&state.value.sources.some(source=>source.name==='本机密钥测试'&&source.credentialConfigured);
  }),true);
  await button('设置').click();
  await page.getByRole('tab',{name:'模型',exact:true}).click();
  const notice=page.locator('.credential-import');
  await notice.waitFor();
  const message=await notice.innerText();
  assert.match(message,/钥匙串/);
  assert.match(message,/重新填写/);
  for(const width of [1280,660]){
   const current=await app.browserWindow(page);
   await current.evaluate((w,width)=>w.setContentSize(width,720),width);
   await until(async()=>page.evaluate(size=>innerWidth===size,width));
   await button('导入已有密钥').waitFor();
   assert.equal(await notice.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
   await page.screenshot({path:path.join(output,'legacy-'+width+'.png'),animations:'disabled'});
  }
  console.log('PASS local provider key survived restarts, old credentials remain opt-in');
  await stop();
  await assert.rejects(fs.access(file),{code:'ENOENT'});
  assert.deepEqual(errors,[]);
  console.log('PASS cleared and discarded drafts stay removed');
 }catch(error){
  if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  throw error;
 }finally{if(app)await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
