// Only --install downloads the runtime. Never execute graphs or model jobs here.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),net=require('node:net');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
const delay=require('node:timers/promises').setTimeout;

async function main(){
 const install=process.argv[2]==='--install';
 const probe=net.createServer();
 await new Promise((resolve,reject)=>probe.once('error',reject).listen(8188,'127.0.0.1',resolve));
 await new Promise(resolve=>probe.close(resolve));
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'WorkDay Comfy setup ')));
 const output=path.resolve('output/playwright/comfy-setup');
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const start=()=>launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[path.resolve('.')],env,timeout:30000},
  {mockHolidays:true,credentials:true,meetings:{status:'ready',meetings:[]}});
 let app;
 try{
  for(const round of install?['install','restart']:['preview']){
   app=await start();
   assert.equal(await app.evaluate(({app})=>app.getPath('userData')),data);
   const page=await getMainFixturePage(app);
   page.setDefaultTimeout(10000);
   const win=await app.browserWindow(page);
   const button=name=>page.getByRole('button',{name,exact:true});
   const open=async()=>{
    await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'工作流',exact:true}).click();
    await button('画布').click();
   };
   if(round==='preview'){
    await app.evaluate(({net})=>{net.fetch=async()=>new Response('invalid');});
    for(const [theme,density,width,height] of [['mono','compact',1280,820],['dark','standard',660,620]]){
     await win.evaluate((w,[x,y])=>w.setContentSize(x,y),[width,height]);
     await setFixtureTheme(page,theme,density);
     await open();
     await button('安装并启动').waitFor();
     assert.ok(await button('保存工作流').isDisabled());
     assert.ok(await page.locator('.comfy-page').evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight));
     await page.screenshot({path:path.join(output,theme+'.png'),scale:'css',animations:'disabled'});
     await button('安装并启动').click();
     await button('重试安装').waitFor();
     assert.match(await page.locator('.comfy-loading [role=alert]').innerText(),/校验/);
     await button('重新连接').click();
     await button('安装并启动').waitFor();
     console.log('Setup and integrity error recovery',theme,density,width);
    }
    return;
   }
   await open();
   if(round==='install')await button('安装并启动').click();
   const limit=Date.now()+(round==='install'?3600000:180000);
   while(Date.now()<limit){
    const error=await page.locator('.comfy-loading [role=alert]').first().textContent({timeout:100}).catch(()=>null);
    if(error)throw Error(error);
    if(await button('保存工作流').isEnabled())break;
    await delay(500);
   }
   assert.ok(await button('保存工作流').isEnabled());
   assert.ok((await fs.lstat(path.join(data,'comfy-runtime'))).isSymbolicLink());
   const canvas=await app.evaluate(async({webContents,BrowserWindow})=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
    if(!wc)return false;
    const view=BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>v.webContents===wc);
    if(!view)return false;
    return wc.executeJavaScript(`(async()=>{
     for(let i=0;i<150;i++){
      const editor=window.comfyAPI?.app?.app;
      if(editor?.graph&&editor.extensionManager?.workflow?.tabsRestored&&!editor.extensionManager.spinner&&document.querySelector('canvas'))return !window.workday&&!window.require;
      await new Promise(resolve=>setTimeout(resolve,200));
     }
     return false;
    })()`);
   });
   assert.ok(canvas);
   await delay(2500);
   const snapshot=await app.evaluate(async({webContents,BrowserWindow})=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1:8188/'));
    if(await wc.executeJavaScript(`!!document.querySelector('[data-dialog-key="global-workflow-template-selector"]')`))throw Error('Template gallery obscures the canvas');
    if(await wc.executeJavaScript(`/全部下载|Download All/i.test(document.body.innerText)`))throw Error('Starter still asks for model downloads');
    const types=await wc.executeJavaScript(`window.comfyAPI.app.app.graph._nodes.map(node=>node.type).sort()`);
    if(types.join(',')!=='EmptyImage,SaveImage')throw Error('Expected the model-free starter, got '+types.join(','));
    const view=BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>v.webContents===wc);
    return view?.getVisible()&&view.getBounds().width>300?(await wc.capturePage()).resize({width:1100}).toPNG().toString('base64'):null;
   });
   assert.ok(snapshot);
   await fs.writeFile(path.join(output,round+'.png'),Buffer.from(snapshot,'base64'));
   console.log('Visible isolated ComfyUI editor',round);
   await button('生图工作流').click();
   if(round==='install'){
    await button('画布').click();
    await page.locator('.comfy-canvas').waitFor({timeout:35000});
    await button('保存工作流').click();
    await page.getByLabel('工作流名称').fill('本机编辑副本');
    await button('保存').click();
   }
   await button('查看 本机编辑副本').waitFor();
   console.log('Saved workflow copy available',round);
   await app.close();app=undefined;
  }
 }finally{
  await app?.close();
  await fs.rm(data,{recursive:true,force:true});
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
