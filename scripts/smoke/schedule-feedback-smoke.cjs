// Exercise the real service, scheduler and renderer with a gated synthetic workflow.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
function prepare(root){
 globalThis.__localModel=require(root+'/dist/shared/comfy.js').COMFY_MODEL;
 const {ComfyRuntime}=require(root+'/dist/main/comfy/runtime.js');
 const {AppError}=require(root+'/dist/main/validation.js');
 ComfyRuntime.prototype.execute=async()=>new Promise((resolve,reject)=>{
  globalThis.__finishRun=fail=>fail?reject(new AppError('COMFY','测试服务已离线')):resolve({text:'完成',images:[]});
 });
}
(async()=>{
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const root=exe?path.resolve(path.dirname(exe),'../Resources/app'):path.resolve('.');
 const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-schedule-feedback-'));
 const output=path.resolve('output/playwright/schedule-feedback');
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/schedule-test'};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},
  {mockHolidays:true,credentials:true},'('+prepare.toString()+')('+JSON.stringify(root)+')');
 let page;
 try{
  page=await getMainFixturePage(app);page.setDefaultTimeout(6000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=(op,p={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,p]);
  const flow=(await call('state.get')).comfyWorkflows.find(f=>f.builtin);
  const model=await app.evaluate(()=>globalThis.__localModel);
  await call('schedules.save',{name:'每周图像检查',prompt:'测试',projectId:null,harness:flow.ref,model,
   context:{date:null,taskIds:[],knowledgeRefs:[],mcpRefs:[],skillRef:null},spec:{kind:'daily',time:'09:15',timezone:'America/Los_Angeles'}});
  const win=await app.browserWindow(page);
  for(const [theme,width,failed] of [['mono',1450,false],['blue',660,true]]){
   await setFixtureTheme(page,theme);await win.evaluate((w,width)=>w.setContentSize(width,680),width);
   await button('定时任务').click();await button('立即运行').click();
   await button('执行中…').first().waitFor();
   await button('运行记录').click();
   const first=page.locator('.run-log').first();
   await first.getByText('执行中',{exact:true}).waitFor();
   await app.evaluate((_,fail)=>globalThis.__finishRun(fail),failed);
   await first.getByText(failed?'失败':'成功',{exact:true}).waitFor();
   assert.ok((await page.getByRole('dialog').innerText()).includes('America/Los_Angeles'));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
   await page.screenshot({path:path.join(output,theme+'-logs.png')});
   await button('关闭对话框').click();
   await page.getByRole('dialog').waitFor({state:'hidden'});
   const receipt=page.locator('.agenda-receipt');
   assert.match(await receipt.innerText(),failed?/测试服务已离线/:/成功/);
   await receipt.getByRole('button',{name:'查看结果'}).waitFor();
   await page.screenshot({path:path.join(output,theme+'-receipt.png')});
   console.log(theme,width,'live history and receipt',failed?'error':'success');
  }
 }catch(error){if(page)await page.screenshot({path:path.join(output,'failure.png')});throw error;}
 finally{await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
