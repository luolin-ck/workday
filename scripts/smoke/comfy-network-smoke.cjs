// Real WorkDay settings and persistence. Both the local canvas and cloud launch
// are stubbed before startup, so no ComfyUI installation or account is needed.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

function isolate(root,data){
 const {ComfyRuntime}=require(root+'/dist/main/comfy/runtime.js');
 const {WorkflowCanvas}=require(root+'/dist/main/comfy/canvas.js');
 const {AppService}=require(root+'/dist/main/service.js');
 const {AppError}=require(root+'/dist/main/validation.js');
 const events=globalThis.__comfyNetwork={connect:0,canvas:0,cloud:0,blocked:[]};
 ComfyRuntime.prototype.connect=async function(){events.connect++;};
 WorkflowCanvas.prototype.open=async function(){events.canvas++;};
 const block=async()=>{events.blocked.push('network');throw Error('Network disabled for this fixture');};
 globalThis.fetch=block;
 require('electron').net.fetch=block;
 require('electron').shell.openExternal=block;
 const call=AppService.prototype.call;
 AppService.prototype.call=async function(op,input){
  if(this.directory!==data)throw Error('Unexpected data directory');
  if(op==='comfy.openCloud'){
   events.cloud++;
   throw new AppError('COMFY','模拟云端连接失败');
  }
  if(/^(chat\.|work\.start|comfy\.load|sources\.(test|models)|schedules\.(toggle|run))/.test(op)){
   events.blocked.push(op);throw Error('Forbidden fixture operation');
  }
  return call.call(this,op,input);
 };
}

async function main(){
 const root=path.resolve(__dirname,'../..'),exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const bundle=exe?path.resolve(path.dirname(exe),'../Resources/app'):root;
 const output=path.resolve(process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/comfy-network',exe?'stage':'source'));
 await fs.mkdir(output,{recursive:true});
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-comfy-network-')));
 const env={...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:path.join(data,'codex'),WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
 for(const name of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(name)||name==='ELECTRON_RUN_AS_NODE')delete env[name];
 const errors=[];
 let app,page;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},
   {mockHolidays:true,credentials:true},'('+isolate.toString()+')('+JSON.stringify(bundle)+','+JSON.stringify(data)+')');
  page=await getMainFixturePage(app);
  page.setDefaultTimeout(9000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route(/^https?:/,route=>{errors.push('Unexpected page request');return route.abort();});
  const win=await app.browserWindow(page);
  await win.evaluate(w=>{w.webContents.setBackgroundThrottling(false);w.setContentSize(660,620);w.showInactive();});
  await page.waitForFunction(()=>innerWidth===660);
  const nav=page.getByRole('navigation',{name:'全局导航'});
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const settings=button(page,'ComfyUI 网络设置'),cloud=button(page,'打开云端');
  const dialog=page.getByRole('dialog',{name:'ComfyUI 网络设置'});
  const port=dialog.getByRole('textbox',{name:'代理端口',exact:true});
  const choose=name=>dialog.getByText(name,{exact:true}).click();
  const events=()=>app.evaluate(()=>globalThis.__comfyNetwork);
  const read=()=>page.evaluate(async()=>{
   const state=await window.workday.call('state.get',{});
   if(!state.ok)throw Error('Cannot read isolated state');
   return state.value.comfyNetwork??{mode:'local'};
  });
  async function capture(file){
   await page.mouse.move(1,1);
   await page.evaluate(()=>document.fonts.ready.then(()=>true));
   await page.screenshot({path:path.join(output,file+'.png'),animations:'disabled',scale:'css'});
   const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.comfy-page,.comfy-toolbar,.comfy-actions,[role=dialog],.modal-body,.modal-footer')]
    .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName));
   assert.deepEqual(overflow,[],file+' should fit the narrow window');
  }
  async function expectMode(label,network){
   await settings.filter({hasText:label}).waitFor();
   assert.deepEqual(await read(),network);
   assert.equal(await cloud.count(),network.mode==='local'?0:1);
  }
  async function save(){
   await button(dialog,'保存').click();
   await dialog.waitFor({state:'hidden'});
  }
  async function enter(density){
   await button(nav,'设置').click();
   await page.getByRole('tab',{name:'系统',exact:true}).click();
   await button(page,density).click();
   await page.locator('.appearance-settings[aria-busy="false"]').getByRole('button',{name:density,exact:true,pressed:true}).waitFor();
   const before=await events();
   await button(nav,'工作流').click();
   await page.getByRole('complementary',{name:'对话流程目录'}).waitFor();
   assert.equal(await settings.count(),0);
   await button(page,'生图工作流').click();
   await page.locator('.comfy-list').waitFor();
   assert.deepEqual(await events(),before,'Browsing conversation and image workflows must not open the canvas');
   await button(page,'画布').click();
   await page.locator('.comfy-actions button:enabled').filter({hasText:'保存工作流'}).waitFor();
  }
  await enter('紧凑');
  await expectMode('仅本机',{mode:'local'});
  const initial=await events();
  assert.ok(initial.connect>0&&initial.canvas>0);
  await capture('compact-local');
  await settings.click();
  assert.ok(await dialog.getByRole('radio',{name:'仅本机',exact:true}).isChecked());
  await choose('本机 HTTP 代理');
  for(const [value,pattern] of [['65536',/65535/],['8188',/8188/]]){
   await port.fill(value);
   await button(dialog,'保存').click();
   await dialog.getByRole('alert').filter({hasText:pattern}).waitFor();
   assert.deepEqual(await read(),{mode:'local'});
  }
  await capture('compact-invalid');
  await button(dialog,'取消').click();
  await dialog.waitFor({state:'hidden'});
  await expectMode('仅本机',{mode:'local'});
  await settings.click();await choose('跟随系统');await save();
  await expectMode('系统网络',{mode:'system'});
  assert.deepEqual(await events(),initial,'Saving must not reopen the canvas or contact Comfy Cloud');
  console.log('PASS local default, port validation, cancel and system mode');
  await cloud.click();
  await dialog.getByRole('alert').filter({hasText:'模拟云端连接失败'}).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await expectMode('系统网络',{mode:'system'});
  await settings.click();await choose('本机 HTTP 代理');await port.fill('8877');
  await capture('compact-proxy');
  await save();
  await expectMode('本机代理',{mode:'proxy',port:8877});
  assert.deepEqual(await events(),{...initial,cloud:1});
  await capture('compact-enabled');
  console.log('PASS simulated cloud failure, independent proxy, no canvas reload');
  await page.reload();
  await enter('标准');
  await expectMode('本机代理',{mode:'proxy',port:8877});
  await capture('standard-enabled');
  await settings.click();
  assert.equal(await port.inputValue(),'8877');
  await capture('standard-proxy');
  await choose('仅本机');await save();
  await expectMode('仅本机',{mode:'local'});
  await capture('standard-local');
  await button(page,'生图工作流').click();
  await page.locator('.comfy-list').waitFor();
  await expectMode('仅本机',{mode:'local'});
  const final=await events();
  assert.equal(final.cloud,1);
  assert.deepEqual(final.blocked,[]);
  assert.deepEqual(errors,[]);
  assert.equal(await app.evaluate(()=>globalThis.__credentialFixture.credentialCalls),0);
  console.log('PASS persisted proxy after reload, standard density, return to local, no external calls',output);
 }catch(error){
  if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png'),animations:'disabled'}).catch(()=>{});
  throw error;
 }finally{
  try{if(app)await app.close();}
  finally{await fs.rm(data,{recursive:true,force:true});}
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
