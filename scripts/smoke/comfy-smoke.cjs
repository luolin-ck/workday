// End-to-end test with the local backend, isolated user data and model-free nodes only.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),net=require('node:net'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');
const {selectDropdown}=require('../fixtures/model-picker-fixture.cjs');
const {checkCatalogLayout}=require('../fixtures/catalog-list-fixture.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(read,timeout=15000){
 const end=Date.now()+timeout;
 while(Date.now()<end){const value=await read();if(value)return value;await wait(250);}
 throw Error('Timeout: '+String(read).slice(0,130));
}
function isolate(data,root){
 const Service=require(root+'/dist/main/service.js').AppService,original=Service.prototype.call;
 Service.prototype.call=async function(op,input){
  if(this.directory!==data)throw Error('Fixture data directory mismatch');
  globalThis.__comfyService=this;
  return original.call(this,op,input);
 };
 const cp=require('node:child_process'),spawn=cp.spawn;
 cp.spawn=function(command,args,options){
  if(args?.[0]==='main.py'){
   const child=spawn(command,[...args,'--base-directory',data+'/server'],options);
   globalThis.__comfyTestPid=child.pid;return child;
  }
  return spawn(command,args,options);
 };
}
(async()=>{
 const runtime=await fs.realpath(process.env.WORKDAY_COMFY_TEST_RUNTIME);
 const probe=net.createServer();
 await new Promise((resolve,reject)=>probe.once('error',reject).listen(8188,'127.0.0.1',resolve));
 await new Promise(resolve=>probe.close(resolve));
 const output=path.resolve('output/playwright/comfy'),data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-comfy-')));
 await fs.mkdir(output,{recursive:true});await fs.mkdir(path.join(data,'server'));
 await fs.symlink(runtime,path.join(data,'comfy-runtime'));
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-comfy-fixture'};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const executablePath=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const app=await launchWithWeatherFixture(_electron,{executablePath:executablePath||require('electron'),args:executablePath?[]:[path.resolve('.')],env,timeout:30000},{mockHolidays:true,credentials:true},'('+isolate.toString()+')('+JSON.stringify(data)+','+JSON.stringify(executablePath?path.resolve(path.dirname(executablePath),'../Resources/app'):path.resolve('.'))+')');
 let page;
 try{
  page=await until(async()=>{for(const w of app.windows())if(await w.evaluate(()=>!!window.workday).catch(()=>false))return w;});
  page.setDefaultTimeout(12000);
  const call=(op,input={})=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  const button=name=>page.getByRole('button',{name,exact:true}),nav=name=>page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name,exact:true});
  const pick=ref=>selectDropdown(page.getByRole('combobox',{name:'选择工作流',exact:true}),JSON.stringify([ref.id,ref.version,ref.hash]));
  const shot=name=>page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
  await nav('工作流').click();assert.equal(await nav('Harness').count(),0);
  await page.getByRole('heading',{name:'工作流',level:1,exact:true}).waitFor();
  await page.getByRole('button',{name:'对话流程',pressed:true,exact:true}).waitFor();
  await button('画布').click();
  console.log('Opening isolated canvas');
  await until(async()=>{
   const error=await page.locator('.comfy-loading [role=alert]').textContent({timeout:100}).catch(()=>null);
   if(error)throw Error(error);
   return button('保存工作流').isEnabled();
  },165000);
  const canvas=await until(()=>app.evaluate(async({webContents})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
   if(!wc||!globalThis.__comfyTestPid)return;
   return wc.executeJavaScript("window.comfyAPI?.app?.app?.graph && document.querySelector('canvas') ? {isolated:!window.workday && !window.require}:null");
  }),30000);
  assert.equal(canvas.isolated,true);
  await wait(3000);
  const snap=await app.evaluate(async({webContents,BrowserWindow})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
   const view=BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>v.webContents===wc);
   return {png:(await wc.capturePage()).toPNG().toString('base64'),bounds:view.getBounds(),visible:view.getVisible(),count:await wc.executeJavaScript('window.comfyAPI.app.app.graph._nodes.length')};
  });
  assert.ok(snap.visible&&snap.bounds.width>480&&snap.bounds.height>240);
  await fs.writeFile(path.join(output,'canvas.png'),Buffer.from(snap.png,'base64'));
  console.log('Isolated local canvas loaded',snap.bounds,snap.count,'nodes');
  const assertLocalCanvas=async()=>{
   const visible=await app.evaluate(async({webContents})=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
    return wc.executeJavaScript(`Array.from(document.querySelectorAll(
     '[data-testid="login-button"], [data-testid="current-user-button"], [data-testid="cloud-button"], [data-testid="cloud-upload-recovery-button"], [data-testid="partner-sign-in-to-run-button"]'
    )).filter(el=>el.checkVisibility({visibilityProperty:true})).map(el=>el.dataset.testid)`);
   });
   assert.deepEqual(visible,[],'Local ComfyUI must not offer cloud or account actions');
  };
  await assertLocalCanvas();
  {
   // The isolated session has no personal graph. Add known, model-free nodes.
   await app.evaluate(async({webContents})=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
    await wc.executeJavaScript("window.comfyAPI.app.app.loadApiJson({'1':{class_type:'EmptyImage',inputs:{width:128,height:64,batch_size:1,color:9918}},'2':{class_type:'SaveImage',inputs:{images:['1',0],filename_prefix:'LocalTest'}}},'LocalTest.json').then(()=>true)");
   });
   await button('保存工作流').click();
   await page.getByLabel('工作流名称').fill('画布快照');
   await button('保存').click();
   await button('查看 画布快照').waitFor();
   await page.getByRole('dialog').waitFor({state:'hidden'});
   console.log('Published canvas snapshot');
  }
  const graph={'1':{class_type:'EmptyImage',inputs:{width:96,height:64,batch_size:2,color:128}},
   '2':{class_type:'SaveImage',inputs:{images:['1',0],filename_prefix:'WorkDayTest'}}};
  await page.locator('.comfy-page input[type=file]').setInputFiles({name:'双图.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(graph))});
  await button('保存').click();await button('查看 双图').waitFor();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  const {rows}=await checkCatalogLayout(page.locator('.comfy-list .plugin-list'));
  assert.ok(rows.length>=3);
  const sample=page.locator('.comfy-list .plugin-list-item').last();
  assert.ok(await sample.evaluate(row=>row.classList.contains('catalog-sample')));
  assert.match(await sample.locator('.plugin-item-description').innerText(),/^示例 · /);
  assert.equal(await sample.locator('.plugin-item-summary-status').innerText(),'内置示例');
  await sample.locator('.plugin-item-more').press('Enter');
  await page.getByRole('menuitem',{name:/^在画布中打开 /}).waitFor();
  assert.equal(await page.getByRole('menuitem',{name:/^移除 /}).count(),0);
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({state:'hidden'});
  await shot('workflows');
  const state=await call('state.get'),demo=state.comfyWorkflows.find(f=>f.builtin),pair=state.comfyWorkflows.find(f=>f.name==='双图');
  assert.ok(demo&&pair&&!state.defaultModel);
  const historyCount=async()=>Object.keys(await (await fetch('http://127.0.0.1:8188/history')).json()).length;
  const before=await historyCount();
  await button('更多操作 双图').press('Enter');
  await page.getByRole('menuitem',{name:'移除 双图',exact:true}).waitFor();
  await page.getByRole('menuitem',{name:'在画布中打开 双图',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'在画布中打开',exact:true}).click();
  await until(async()=>{
   const dialog=page.getByRole('dialog');
   if(!await dialog.isVisible())return true;
   const error=await dialog.locator('.error,[role=alert]').first().textContent({timeout:100}).catch(()=>null);
   if(error)throw Error(error);
  },35000);
  await page.locator('.comfy-canvas').waitFor();
  await wait(400);
  const reopened=await app.evaluate(async({webContents})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
   return {image:(await wc.capturePage()).toPNG().toString('base64'),
    graph:await wc.executeJavaScript("window.comfyAPI.app.app.graphToPrompt().then(p=>p.output)")};
  });
  await fs.writeFile(path.join(output,'reopened.png'),Buffer.from(reopened.image,'base64'));
  await assertLocalCanvas();
  // The first-run template gallery has been closed by the workflow import.
  // Exercise the editor's own settings and a previously assigned sign-in shortcut.
  const localActions=await app.evaluate(async({webContents})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
   wc.focus();
   return wc.executeJavaScript(`(async()=>{
    const {command}=window.app.extensionManager;
    const settings='[data-testid="settings-dialog"]';
    const visible=selector=>Array.from(document.querySelectorAll(selector)).some(el=>el.checkVisibility({visibilityProperty:true}));
    const until=async predicate=>{
     const deadline=Date.now()+3000;
     while(!predicate()){
      if(Date.now()>deadline)throw Error('Editor action timeout: '+predicate);
      await new Promise(done=>setTimeout(done,50));
     }
    };
    void command.execute('Comfy.ShowSettingsDialog');
    await until(()=>visible(settings+' [data-nav-id="root/Comfy"]'));
    const accountVisible=visible(settings+' [data-nav-id="user"]');
    document.querySelector(settings+' button:has(i[class~="icon-[lucide--x]"])').click();
    await until(()=>!document.querySelector(settings));
    let returned=false;
    command.execute('Comfy.User.OpenSignInDialog').then(()=>{returned=true;});
    await until(()=>returned&&!document.querySelector('[data-dialog-key="global-signin"]'));
    return {accountVisible,canvasVisible:visible('canvas')};
   })()`);
  });
  assert.deepEqual(localActions,{accountVisible:false,canvasVisible:true});
  console.log('Local canvas, settings and sign-in command remain free of cloud or account prompts');
  assert.equal(Object.values(reopened.graph).find(n=>n.class_type==='EmptyImage').inputs.batch_size,2);
  assert.equal(await historyCount(),before,'Editing a workflow must not run it');
  await button('保存工作流').click();
  const name=page.getByLabel('工作流名称');assert.equal(await name.inputValue(),'双图');
  await name.fill('双图副本');await button('保存').click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await button('查看 双图副本').waitFor();
  console.log('Opened snapshot on live canvas, verified nodes, saved as a copy without executing it');
  await nav('Home').click();await page.locator('.new-chat textarea').focus();await pick(demo.ref);
  await page.getByRole('textbox',{name:'消息输入',exact:true}).fill('海蓝');
  await button('发送消息').click();
  await page.locator('img[alt*="source.png"]').first().waitFor({timeout:30000});
  await shot('chat');console.log('Chat PNG delivered without a model');
  await nav('定时任务').click();await button('创建计划').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('计划名称').fill('本机工作流');await pick(pair.ref);
  await dialog.locator('textarea').first().fill('两张色卡');
  await button('保存为暂停').click();
  await button('立即运行').click();
  const run=await until(async()=>{const r=(await call('state.get')).runs[0];return r&&r.status!=='running'?r:null;},30000);
  assert.equal(run.status,'success',run.error||run.status);
  await button('运行记录').click();await button('打开结果聊天').click();
  await page.locator('img[alt*="comfy-2.png"]').first().waitFor();
  await shot('schedule');
  console.log('Manual schedule result opened, two PNG files delivered');
  const end=await call('state.get');
  assert.equal(end.workSessions.length,0);assert.equal(end.schedules[0].enabled,false);
  assert.deepEqual(end.schedules[0].harness,pair.ref);
  await app.evaluate(async()=>{
   const service=globalThis.__comfyService;
   const [s]=(await service.call('state.get',{})).schedules;
   const enabled=await service.call('schedules.toggle',{id:s.id,expectedVersion:s.version,enabled:true});
   await service.tick(false,enabled.nextRunAt);
  });
  const auto=await until(async()=>{const r=(await call('state.get')).runs.find(r=>r.triggerType==='auto');return r&&r.status!=='running'?r:null;});
  assert.equal(auto.status,'success',auto.error||auto.status);
  assert.notEqual(auto.conversationId,run.conversationId);
  console.log('Automatic schedule tick executed on local ComfyUI at synthetic deadline');
  console.log('PASS');
 }catch(error){
  if(page){await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-540));}
  throw error;
 }finally{await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
