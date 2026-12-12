const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const Module=require('node:module');
const playwright=process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright';
const core=path.join(path.dirname(Module.createRequire(require.resolve(playwright)).resolve('playwright-core')),'lib/coreBundle.js');
const load=Module._extensions['.js'];let _electron;
// Match the existing menu-bar smoke's real native visibility behavior.
Module._extensions['.js']=(module,file)=>{
 if(file!==core)return load(module,file);
 const source=require('node:fs').readFileSync(file,'utf8'),focus='this._client.send("Emulation.setFocusEmulationEnabled", { enabled: true })';
 assert.equal(source.split(focus).length,2);
 module._compile(source.replace(focus,'this._client.send("Emulation.setFocusEmulationEnabled", { enabled: false })'),file);
};
try{({_electron}=require(playwright));}finally{Module._extensions['.js']=load;}
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');

async function main(){
 const root=path.resolve(__dirname,'../..'),kind=process.env.WORKDAY_ELECTRON_EXECUTABLE?'stage':'source';
 const output=path.join(root,'output/playwright/menubar-quickadd-'+kind+'-v2');
 const data=await fs.mkdtemp(path.join(root,'test-data/menubar-brand-'+kind+'-'));
 await fs.mkdir(output,{recursive:true});
 const paths=[...(await fs.readFile(path.join(root,'assets/branding/workday-logo.svg'),'utf8')).matchAll(/<path d="([^"]+)"/g)].map(x=>x[1]);
 const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
 const checks=[],limitations=[],errors=[],marks=[];let app,page,popup,mainWindow,popupWindow;
 async function mark(target,selector,label){
  const icon=target.locator(selector);await icon.waitFor();
  const shape=await icon.evaluate(svg=>{const css=getComputedStyle(svg),box=svg.getBoundingClientRect();return {tag:svg.tagName,rects:svg.querySelectorAll('rect').length,paths:[...svg.querySelectorAll('path')].map(p=>p.getAttribute('d')),viewBox:svg.getAttribute('viewBox'),stroke:svg.getAttribute('stroke'),fill:css.fill,color:css.color,filter:css.filter,blend:css.mixBlendMode,background:css.backgroundColor,hidden:svg.getAttribute('aria-hidden'),width:box.width,height:box.height};});
  assert.equal(shape.tag,'svg');assert.equal(shape.rects,0);assert.deepEqual(shape.paths,paths);assert.equal(shape.viewBox,'0 0 1024 1024');assert.equal(shape.stroke,'currentColor');assert.equal(shape.fill,'none');assert.equal(shape.filter,'none');assert.equal(shape.blend,'normal');assert.equal(shape.background,'rgba(0, 0, 0, 0)');assert.equal(shape.hidden,'true');assert.ok(shape.width>0&&shape.width===shape.height);marks.push({label,...shape});
 }
 async function show(){await popupWindow.evaluate(w=>{w.show();w.focus();w.webContents.send('workday:menubar:invalidate');});}
 async function theme(name,custom){
  await page.evaluate(({name,custom})=>new Promise((resolve,reject)=>{const r=indexedDB.open('workday-appearance',1);r.onsuccess=()=>{const db=r.result,tx=db.transaction('appearance','readwrite');tx.objectStore('appearance').put({schemaVersion:1,theme:name,custom,background:null},'current');tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};r.onerror=()=>reject(r.error);}),{name,custom});
  await page.reload();await page.getByRole('navigation',{name:'全局导航'}).waitFor();await page.waitForFunction(name=>document.documentElement.dataset.theme===name,name);
  await popup.reload();await show();await popup.waitForFunction(name=>document.documentElement.dataset.theme===name,name);
 }
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:process.env.WORKDAY_ELECTRON_EXECUTABLE||require('electron'),args:kind==='stage'?[]:[root],env,timeout:30000},{mockHolidays:true,meetings:{status:'ready',meetings:[]}});
  for(let i=0;i<100&&app.windows().length<2;i++)await new Promise(r=>setTimeout(r,50));
  for(const candidate of app.windows()){if(await candidate.evaluate(()=>!!window.workdayMenubar))popup=candidate;else page=candidate;}
  assert.ok(page&&popup);mainWindow=await app.browserWindow(page);popupWindow=await app.browserWindow(popup);
  for(const p of [page,popup])p.on('pageerror',e=>errors.push(e.message));
  await page.getByRole('navigation',{name:'全局导航'}).waitFor();
  for(const [name,custom,label] of [['mono',{},'light'],['custom',{canvas:'#101820',surface:'#18222d',text:'#f4f7fa',muted:'#b5c3cf',border:'#435361',accent:'#b2dfdb',card:'#23313e'},'dark']]){
   await theme(name,custom);await mark(page,'.wordmark-logo',label+' titlebar');await mark(popup,'.menubar-brand-mark',label+' menubar');
   await page.locator('.titlebar').screenshot({path:path.join(output,label+'-titlebar.png')});await popup.screenshot({path:path.join(output,label+'-menubar.png')});
   await app.evaluate(({app})=>{const req=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),Service=req('./dist/main/service.js').AppService;globalThis.__brandOriginal=Service.prototype.call;Service.prototype.call=async function(op,payload){if(op==='state.get')await new Promise(resolve=>{globalThis.__brandRelease=resolve;});return globalThis.__brandOriginal.call(this,op,payload);};});
   await page.reload();await page.waitForFunction(name=>document.documentElement.dataset.theme===name,name);await mark(page,'.startup .brand-mark',label+' startup');await page.locator('.startup').screenshot({path:path.join(output,label+'-startup.png')});
   await app.evaluate(({app})=>{const req=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');req('./dist/main/service.js').AppService.prototype.call=globalThis.__brandOriginal;globalThis.__brandRelease();});
   await page.getByRole('navigation',{name:'全局导航'}).waitFor();checks.push(label+' titlebar, menu and startup preserve brand paths and use transparent currentColor');
  }
  assert.notEqual(marks.find(m=>m.label==='light titlebar').color,marks.find(m=>m.label==='dark titlebar').color);
  assert.notEqual(marks.find(m=>m.label==='light menubar').color,marks.find(m=>m.label==='dark menubar').color);
  await show();await popup.getByRole('button',{name:'新增事项',exact:true}).click();await popup.getByRole('textbox',{name:'事项标题',exact:true}).waitFor();
  assert.equal(await popup.getByRole('textbox',{name:'事项标题',exact:true}).evaluate(el=>el===document.activeElement),true);checks.push('footer plus still expands and focuses quick entry');
  await popup.getByRole('button',{name:'打开 WorkDay',exact:true}).click();
  assert.equal(await popupWindow.evaluate(w=>w.isVisible()),false);assert.equal(await mainWindow.evaluate(w=>w.isVisible()),true);checks.push('transparent brand retains accessible open action and restores main');
  await show();await mainWindow.evaluate(w=>w.focus());
  if(await mainWindow.evaluate(w=>w.isFocused())){for(let i=0;i<20&&await popupWindow.evaluate(w=>w.isVisible());i++)await new Promise(r=>setTimeout(r,50));assert.equal(await popupWindow.evaluate(w=>w.isVisible()),false);checks.push('native outside focus dismisses popup');}
  else limitations.push('OS did not focus main window; native outside-focus dismissal remains unverified.');
  assert.deepEqual(errors,[]);await app.close();app=null;
  const result={kind,data,checks,limitations,errors,marks};await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({kind,checks,limitations,output},null,2));
 }catch(error){await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({checks,limitations,errors,error:String(error)},null,2));throw error;}finally{if(app)await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
