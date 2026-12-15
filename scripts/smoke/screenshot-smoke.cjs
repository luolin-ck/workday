const { chooseTheme, waitForAppearance, assertBackground } = require('../fixtures/appearance-fixture.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

// No real display pixels, permission prompt, file chooser or clipboard access.
function fixture({desktopCapturer,screen,nativeImage,systemPreferences,clipboard,dialog,app}){
 const log=globalThis.shotTest={reads:0,scroll:0,permissions:'granted',writes:[],saves:0};
 const mock=(obj,key,value)=>Object.defineProperty(obj,key,{value,configurable:true});
 mock(systemPreferences,'getMediaAccessStatus',()=>log.permissions);
 mock(desktopCapturer,'getSources',async()=>{
   const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
   const {width,height}=display.size;
   if(log.sample){
    const snapshot=nativeImage.createFromDataURL(log.sample).resize({width,height,quality:'best'});
    log.reads++;
    return [{display_id:String(display.id),thumbnail:snapshot}];
   }
   const bitmap=Buffer.alloc(width*height*4);
   for(let y=0;y<height;y++){
    const k=y+log.scroll;
    const color=Buffer.from([k*129%251,Math.floor(k/3)%251,(k*k)%251,255]);
    bitmap.fill(color,y*width*4,(y+1)*width*4);
   }
   log.reads++;
   return [{display_id:String(display.id),thumbnail:nativeImage.createFromBitmap(bitmap,{width,height})}];
 });
 mock(clipboard,'write',async items=>{
   const blob=await items[0].getType('image/png');
   log.writes.push(nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).getSize());
 });
 mock(dialog,'showSaveDialog',async()=>({canceled:log.saves++===0,filePath:app.getPath('userData')+'/sample.png'}));
}
async function run(){
 const root=path.resolve(__dirname,'../..'),exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const output=path.join(root,'output/playwright/screenshots',exe?path.basename(path.resolve(exe,'../../..')):'source');
 await fs.mkdir(output,{recursive:true});await fs.mkdir(path.join(root,'test-data'),{recursive:true});
 const data=await fs.mkdtemp(path.join(root,'test-data/screenshots-'));
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-screenshot-test'};
 delete env.ELECTRON_RUN_AS_NODE;
 const server=http.createServer((_req,res)=>{
  res.setHeader('Content-Type','text/html');
  res.end('<body style="margin:0"><div style="height:1200px;background:#117799"></div><div style="height:1200px;background:#cc3311"></div></body>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let app,page,shot;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},
    {mockHolidays:true,credentials:true},'('+fixture.toString()+')(require("electron"))');
  page=await getMainFixturePage(app);page.setDefaultTimeout(6500);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const win=await app.browserWindow(page);
  await win.evaluate(w=>{w.show();w.webContents.setBackgroundThrottling(false);w.setContentSize(1140,760);});
  const btn=(name,p=page)=>p.getByRole('button',{name,exact:true});
  await btn('新增待办').waitFor();
  await btn('设置').click();
  await page.getByRole('tab',{name:'系统',exact:true}).click();
  await chooseTheme(page,'system');
  await btn('Home').click();
  const log=()=>app.evaluate(()=>globalThis.shotTest);
  const open=async name=>{
   if(name.startsWith('Meta'))await page.keyboard.press(name);
   else if(name==='window'||name==='page'){
    assert.equal(await page.evaluate(kind=>window.workday.screenshot({kind}),name),undefined);
   }
   else{
    await btn('WorkDay 菜单').click();
    await page.getByRole('menuitem',{name,exact:true}).click();
   }
   for(let i=0;i<100;i++){
    for(const p of app.windows())if(await p.evaluate(()=>!!window.workdayShot).catch(()=>false)){
     shot=p;p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message));return;
    }
    await page.waitForTimeout(65);
   }
   throw Error('missing screenshot window for '+name);
  };
  const press=async name=>{const close=shot.waitForEvent('close');await btn(name,shot).click();await close;};
  const drag=async(reverse=false)=>{
    await shot.locator('.shot-select').waitFor();
    // The selector is mounted while the new native window is still hidden.
    await shot.waitForFunction(()=>document.visibilityState==='visible'&&document.hasFocus());
    await shot.waitForTimeout(180);
    const [start,end]=reverse?[[528,400],[48,80]]:[[48,80],[528,400]];
    await shot.mouse.move(...start);await shot.mouse.down();await shot.mouse.move(...end,{steps:6});await shot.mouse.up();
  };
  const preview=async()=>{
    const image=shot.getByRole('img',{name:'截图预览'});
    await image.waitFor();
    return image.evaluate(async img=>{await img.decode();return {width:img.naturalWidth,height:img.naturalHeight};});
  };
  await btn('WorkDay 菜单').click();
  await page.getByRole('menuitem',{name:'滚动截图'}).waitFor();
  await page.screenshot({path:path.join(output,'menu.png'),scale:'css'});
  await page.keyboard.press('Escape');
  // Use only the isolated test window as an example desktop. Never read a real display.
  await page.getByRole('menuitem',{name:'滚动截图'}).waitFor({state:'hidden'});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const demo=await win.evaluate(async w=>(await w.webContents.capturePage()).toDataURL());
  await app.evaluate((_,demo)=>{globalThis.shotTest.sample=demo;},demo);
  await open('区域截图');
  assert.equal(await shot.evaluate(()=>typeof window.workday),'undefined');
  await drag();
  const toolbar=shot.getByRole('toolbar',{name:'截图工具栏'});
  await toolbar.waitFor();
  for (const colorScheme of ['dark','light']) {
    await shot.emulateMedia({colorScheme});
    await waitForAppearance(shot, 'system', 'compact');
    await assertBackground(toolbar, 'var(--surface)');
  }
  assert.equal(await shot.locator('.shot-handle').count(),8);
  assert.equal(await shot.locator('.shot-preview').count(),0);
  const draw=async(x,y,x2,y2)=>{
    await shot.mouse.move(x,y);await shot.mouse.down();await shot.mouse.move(x2,y2,{steps:5});await shot.mouse.up();
  };
  await draw(528,400,640,452);
  await shot.waitForFunction(()=>document.querySelector('.shot-size')?.textContent==='592 × 372');
  await draw(100,120,120,165);
  assert.equal(await shot.locator('.shot-size').textContent(),'592 × 372');
  await shot.waitForFunction(()=>document.querySelector('.shot-outline')?.getBoundingClientRect().x===68);
  const box=await toolbar.boundingBox();
  assert.ok(box.y>497 && box.x>=0 && box.x+box.width<=662);
  await btn('矩形',shot).click();await draw(98,154,319,258);
  await btn('箭头',shot).click();await draw(430,290,323,252);
  await shot.mouse.move(30,20);
  await shot.screenshot({path:path.join(output,'inline.png'),scale:'css'});
  await btn('文字',shot).click();await shot.mouse.click(350,294);
  await shot.getByRole('textbox',{name:'截图文字'}).fill('确认时间');
  await shot.keyboard.press('Enter');
  await btn('马赛克',shot).click();await draw(122,328,305,389);
  await btn('撤销',shot).click();
  await shot.keyboard.press('Meta+Shift+z');
  await shot.keyboard.press('Meta+s');await toolbar.waitFor();
  await shot.waitForFunction(()=>!document.querySelector('button[aria-label="保存 PNG"]').disabled);
  assert.equal((await log()).writes.length,0);
  await press('保存 PNG');
  const png=await fs.readFile(path.join(data,'sample.png'));
  assert.equal(png.readUInt32BE(16),592);assert.equal(png.readUInt32BE(20),372);
  const red=await app.evaluate(({nativeImage,app})=>{
    const im=nativeImage.createFromPath(app.getPath('userData')+'/sample.png');
    const bytes=im.crop({x:50,y:28,width:100,height:3}).toBitmap();
    let n=0;for(let i=0;i<bytes.length;i+=4)if(bytes[i+2]>190&&bytes[i+1]<135)n++;
    return n;
  });
  assert.ok(red>=75,'annotation must be present in the PNG');
  await fs.writeFile(path.join(output,'export.png'),png);
  assert.equal((await log()).reads,1);
  console.log('PASS frozen frame, resize, move, markup, undo, cancelled save and exported pixels');
  await app.evaluate(()=>{delete globalThis.shotTest.sample;});
  await open('Meta+Shift+a');await drag(true);
  await btn('滚动截图',shot).click();
  await shot.getByText(/320 px/).first().waitFor();
  for(const n of [100,200,300]){
    await app.evaluate((_,n)=>{globalThis.shotTest.scroll=n;},n);
    await shot.getByText(new RegExp((320+n)+' px')).first().waitFor();
  }
  await btn('完成',shot).click();
  assert.deepEqual(await preview(),{width:480,height:620});
  await shot.screenshot({path:path.join(output,'stitched.png'),scale:'css'});
  await press('复制');
  assert.deepEqual((await log()).writes,[{width:480,height:620}]);
  console.log('PASS actual overlay + synthetic downward scroll, 480x620, copy only on request');
  await open('滚动截图');await drag(true);await shot.getByText(/320 px/).first().waitFor();
  await press('取消');await page.waitForTimeout(450);const count=(await log()).reads;
  await page.waitForTimeout(600);assert.equal((await log()).reads,count);
  await open('Meta+Shift+l');await drag();
  await shot.getByText(/320 px/).first().waitFor();await press('取消');
  await open('Meta+Shift+a');await drag();await btn('复制',shot).waitFor();
  await shot.mouse.dblclick(230,210);
  for(let i=0;i<40&&!shot.isClosed();i++)await page.waitForTimeout(50);
  assert.ok(shot.isClosed());
  assert.deepEqual((await log()).writes.at(-1),{width:480,height:320});
  const finalReads=(await log()).reads;
  console.log('PASS Command+Shift+A, inline scroll, Command+Shift+L and double click copy');
  if(process.platform==='darwin'){
    await app.evaluate(()=>{globalThis.shotTest.permissions='denied';});
    await open('区域截图');await btn('打开系统设置',shot).waitFor();await press('取消');
    assert.equal((await log()).reads,finalReads);
  }
  console.log('PASS cancel stops sampling, permission denied has a settings path');
  await open('window');const size=await preview();assert.ok(size.width>=1100&&size.height>=700);await press('取消');
  const scope=await page.evaluate(()=>({projectId:null,conversationId:null,draftKey:crypto.randomUUID()}));
  const browser=async command=>{
   const r=await page.evaluate(([scope,c])=>window.workday.browser(scope,c),[scope,command]);
   if(!r.ok)throw Error(r.error.message);return r.value;
  };
  await browser({type:'state'});
  const {activeId:id}=await browser({type:'open',target:{kind:'link',url:'http://127.0.0.1:'+server.address().port+'/'}});
  await browser({type:'bounds',id,x:60,y:140,width:520,height:420});
  for(let i=0;i<60;i++){
   const tab=(await browser({type:'state'})).tabs.find(t=>t.id===id);
   if(tab&&!tab.loading&&!tab.error)break;
   await page.waitForTimeout(100);
  }
  await page.waitForTimeout(450);
  await open('page');
  const web=await preview();assert.ok(web.height>=2400&&web.height/web.width>4);
  const colors=await shot.locator('img[alt="截图预览"]').evaluate(img=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    return [10,img.naturalHeight-10].map(y=>{ctx.drawImage(img,10,y,1,1,0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];});
  });
  // macOS display profile conversion during the CDP -> PNG -> canvas round trip
  // can change a channel by 1-2. Both ends must still match the fixture bands.
  const expected=[[17,119,153,255],[204,51,17,255]];
  colors.forEach((row,i)=>row.forEach((value,c)=>assert.ok(Math.abs(value-expected[i][c])<=(c===3?0:3),JSON.stringify(colors))));
  await btn('全图',shot).click();
  const image=shot.getByRole('img',{name:'截图预览'});
  const fitted=await image.boundingBox();assert.ok(fitted.height<=670);
  await btn('放大',shot).click();assert.ok((await image.boundingBox()).width>fitted.width);
  await press('取消');assert.equal((await log()).reads,finalReads);
  assert.deepEqual(errors,[]);
  console.log('PASS window and full document without desktop permission, first and last colors:',web,colors);
 }catch(e){
  if(shot&&!shot.isClosed()){
    console.log('shot status',await shot.locator('body').innerText().catch(()=>''));
    await shot.screenshot({path:path.join(output,'failure.png'),scale:'css'}).catch(()=>{});
  }
  throw e;
 }finally{await app?.close();server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
