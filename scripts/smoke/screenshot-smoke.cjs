const { chooseTheme, writeFixtureAppearance, waitForAppearance, assertBackground } = require('../fixtures/appearance-fixture.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

// No real display pixels, permission prompt, file chooser or clipboard access.
function fixture({desktopCapturer,screen,nativeImage,systemPreferences,clipboard,dialog,app,shell}){
 const log=globalThis.shotTest={reads:0,scroll:0,permissions:'granted',writes:[],saves:0};
 const mock=(obj,key,value)=>Object.defineProperty(obj,key,{value,configurable:true});
 mock(systemPreferences,'getMediaAccessStatus',()=>log.permissions);
 mock(shell,'openExternal',async url=>{log.settings=url;});
 mock(desktopCapturer,'getSources',async()=>{
   if(log.unavailable)return [];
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

async function assertShotIcons(panel){
 await panel.evaluate(root=>{
  const icons=[...root.querySelectorAll('svg')];
  if(!icons.length)throw Error('Missing screenshot controls in '+root.className);
  for(const icon of icons){
   const style=getComputedStyle(icon),rect=icon.getBoundingClientRect(),box=icon.getBBox();
   const parent=icon.parentElement.getBoundingClientRect();
   if(!icon.matches('.icon[aria-hidden="true"]')||icon.getAttribute('viewBox')!=='0 0 24 24'||
      style.strokeLinecap!=='round'||style.strokeLinejoin!=='round'||parseFloat(style.strokeWidth)!==1.75||
      style.stroke!==style.color||style.fill!=='none')throw Error('Inconsistent screenshot icon '+icon.outerHTML);
   if(!rect.width||!rect.height||!(box.width||box.height)||rect.left<parent.left||rect.right>parent.right||
      rect.top<parent.top||rect.bottom>parent.bottom)throw Error('Empty or clipped screenshot icon '+icon.outerHTML);
  }
  if(root.getAttribute('role')!=='toolbar')return;
  const buttons=[...root.querySelectorAll(':scope > button')];
  if(buttons.length!==12||icons.length!==buttons.length)throw Error('Expected 12 toolbar actions');
  const bounds=root.getBoundingClientRect();
  let right=bounds.left;
  for(const button of buttons){
   const rect=button.getBoundingClientRect();
   if(!button.getAttribute('aria-label')?.trim()||!button.dataset.tip?.trim()||
      button.querySelectorAll('svg').length!==1||rect.left<right||rect.right>bounds.right||
      rect.top<bounds.top||rect.bottom>bounds.bottom)throw Error('Unlabelled or overlapping action '+button.outerHTML);
   right=rect.right;
  }
 });
}

const settleHover=target=>target.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));

async function checkToolHover(button, screenshot){
 const action=await button.getAttribute('data-action');
 const selected=await button.getAttribute('aria-pressed')==='true';
 // The native pointer can move back over the window after capturing a frame.
 for(let i=0;i<3;i++){
  await button.hover();
  await settleHover(button);
  if(await button.evaluate(el=>el.matches(':hover')))break;
 }
 const background=await button.isDisabled()?'transparent':selected?'var(--surface-selected)':
   action==='copy'?'var(--accent-hover)':'var(--button-hover)';
 await assertBackground(button,background);
 const paint=await button.evaluate(el=>{
  if(!el.matches(':hover'))throw Error(el.dataset.action+' did not receive hover');
  const style=getComputedStyle(el);
  return [style.backgroundClip,style.borderLeftColor,style.borderRightColor];
 });
 if(screenshot){
  await settleHover(button);
  await button.page().screenshot({path:screenshot,scale:'css',clip:await button.locator('..').boundingBox()});
 }
 assert.deepEqual(paint,['padding-box','rgba(0, 0, 0, 0)','rgba(0, 0, 0, 0)'],action+' hover must not paint the side gutters');
}

async function toolSpacing(shot){
 const root=shot.getByRole('toolbar',{name:'截图工具栏'});
 await assertShotIcons(root);
 return root.evaluate(el=>{
  const buttons=[...el.querySelectorAll(':scope > button')];
  const boxes=buttons.map(b=>b.getBoundingClientRect());
  const widths=boxes.filter((_,index)=>buttons[index].dataset.action!=='scroll').map(b=>b.width);
  if(buttons.some(b=>getComputedStyle(b).backgroundClip!=='padding-box'))
   throw Error('Adjacent tool backgrounds must leave room between controls');
  if(Math.min(...widths)<32||Math.max(...widths)!==Math.min(...widths)||boxes.some(b=>b.height<32))
   throw Error('Inconsistent screenshot action targets');
  const steps=boxes.slice(1,6).map((b,i)=>b.left-boxes[i].left);
  if(steps.some(step=>step!==steps[0]))throw Error('Inconsistent tool spacing');
  const gaps=[...el.querySelectorAll(':scope > i')].flatMap(rule=>{
   const r=rule.getBoundingClientRect();
   return [r.left-rule.previousElementSibling.getBoundingClientRect().right,rule.nextElementSibling.getBoundingClientRect().left-r.right];
  });
  if(Math.min(...gaps)<=0||Math.max(...gaps)!==Math.min(...gaps))throw Error('Unbalanced group spacing');
  return {step:steps[0],groupGap:gaps[0],height:el.offsetHeight,width:el.offsetWidth};
 });
}

async function checkPermissionGuide(guide){
 await guide.evaluate(el=>{
  const rect=selector=>el.querySelector(selector).getBoundingClientRect();
  const demo=rect('.shot-permission-demo'),mark=rect('.shot-app-mark');
  const plus=rect('.shot-permission-symbol .lucide-plus'),minus=rect('.shot-permission-symbol .lucide-minus');
  const middle=box=>box.top+box.height/2;
  const copy=rect('.shot-permission-copy');
  if([mark,plus,minus,copy].some(box=>Math.abs(middle(box)-middle(demo))>0.5))
   throw Error('Permission illustration and instructions do not share a center line');
  if(plus.width!==minus.width||plus.height!==minus.height||minus.left-plus.right<2||
     plus.left-mark.right<6||Math.abs((mark.left-demo.left)-(demo.right-minus.right))>0.5)
   throw Error('Permission illustration has unbalanced icon sizes or spacing');
  const lines=[...el.querySelector('.shot-permission-copy').children].map(node=>node.getBoundingClientRect());
  if(Math.abs(middle(rect('.shot-permission-close .icon'))-middle(lines[0]))>0.5)
   throw Error('Close icon is not centered on the first instruction');
  if(lines.length!==3||lines.some(line=>line.left!==copy.left)||
     Math.abs((lines[1].top-lines[0].bottom)-(lines[2].top-lines[1].bottom))>0.5)
   throw Error('Permission instructions and restart hint are not aligned');
 });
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
  // Keep seasonal greetings from intercepting the fixture's clicks and shortcuts.
  await page.evaluate(()=>{
    const today=new Date().toLocaleDateString('sv-SE');
    localStorage.setItem('workday.holiday.seen.'+today,'1');
    document.querySelector('dialog.holiday-greeting[open]')?.close();
  });
  await btn('设置').click();
  await page.getByRole('tab',{name:'通用',exact:true}).click();
  await chooseTheme(page,'system');
  await btn('Home').click();
  const log=()=>app.evaluate(()=>globalThis.shotTest);
  const open=async name=>{
   if(name.startsWith('Alt+')){
    await page.keyboard.press(name);
   }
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
  const entry=page.getByRole('menuitem',{name:'截图',exact:true});
  await entry.waitFor();
  assert.equal(await page.getByRole('menuitem',{name:'滚动截图'}).count(),0);
  const menu=page.locator('.shot-menu');
  await menu.screenshot({path:path.join(output,'menu-tools.png'),scale:'css',animations:'disabled'});
  await assertShotIcons(menu);
  await page.screenshot({path:path.join(output,'menu.png'),scale:'css'});
  await page.keyboard.press('Escape');
  // Use only the isolated test window as an example desktop. Never read a real display.
  await entry.waitFor({state:'hidden'});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const demo=await win.evaluate(async w=>(await w.webContents.capturePage()).toDataURL());
  await app.evaluate((_,demo)=>{globalThis.shotTest.sample=demo;},demo);
  await open('截图');
  assert.equal(await shot.evaluate(()=>typeof window.workday),'undefined');
  await drag();
  const toolbar=shot.getByRole('toolbar',{name:'截图工具栏'});
  await toolbar.waitFor();
  await shot.mouse.move(30,20);
  for (const colorScheme of ['dark','light']) {
    await shot.emulateMedia({colorScheme});
    await waitForAppearance(shot, 'system', 'compact');
    await assertBackground(toolbar, 'var(--surface)');
    await assertShotIcons(toolbar);
    await toolbar.screenshot({path:path.join(output,'toolbar-'+colorScheme+'.png'),scale:'css',animations:'disabled'});
    for(const button of await toolbar.locator(':scope > button').all()){
     const action=await button.getAttribute('data-action');
     await checkToolHover(button,action==='rect'?path.join(output,'hover-'+colorScheme+'.png'):undefined);
    }
    await shot.mouse.move(30,20);
  }
  console.log('PASS all 12 screenshot tools fit and keep clear hover gutters in light and dark themes');
  assert.equal(await shot.locator('.shot-handle').count(),8);
  assert.equal(await shot.locator('.shot-preview').count(),0);
  const draw=async(x,y,x2,y2)=>{
    await shot.mouse.move(x,y);
    // Drain the native hover update after capturing the toolbar before taking pointer capture.
    await settleHover(shot);
    await shot.mouse.down();await shot.mouse.move(x2,y2,{steps:5});await shot.mouse.up();
  };
  await draw(528,400,640,452);
  await shot.waitForFunction(()=>document.querySelector('.shot-size')?.textContent==='592 × 372');
  await draw(100,120,120,165);
  assert.equal(await shot.locator('.shot-size').textContent(),'592 × 372');
  await shot.waitForFunction(()=>document.querySelector('.shot-outline')?.getBoundingClientRect().x===68);
  const compact=await toolSpacing(shot);
  const box=await toolbar.boundingBox();
  assert.ok(box.y>497 && box.x>=0 && box.x+box.width<=662);
  await btn('矩形',shot).click();await draw(98,154,319,258);
  await btn('箭头',shot).click();await draw(430,290,323,252);
  await shot.mouse.move(30,20);
  assert.equal(await btn('箭头',shot).getAttribute('aria-pressed'),'true');
  const palette=shot.getByRole('group',{name:'标注样式'});
  await palette.waitFor();
  await checkToolHover(btn('箭头',shot),path.join(output,'hover-selected.png'));
  await checkToolHover(btn('撤销',shot));
  await shot.mouse.move(30,20);
  const ink=await palette.boundingBox();
  const active=await btn('箭头',shot).boundingBox(),medium=await btn('中',shot).boundingBox();
  assert(Math.abs(active.x+active.width/2-medium.x-medium.width/2)<=1,'Stroke selector must align with the active tool');
  assert(ink.x>=box.x-1&&ink.x+ink.width<=box.x+box.width+1,'Palette stays inside toolbar width');
  const top=Math.min(box.y,ink.y),bottom=Math.max(box.y+box.height,ink.y+ink.height);
  await shot.screenshot({path:path.join(output,'toolbar-selected.png'),scale:'css',animations:'disabled',
   clip:{x:box.x-6,y:top-6,width:box.width+12,height:bottom-top+12}});
  await shot.screenshot({path:path.join(output,'inline.png'),scale:'css'});
  await btn('文字',shot).click();await shot.mouse.click(350,294);
  await shot.getByRole('textbox',{name:'截图文字'}).fill('确认时间');
  await shot.keyboard.press('Enter');
  await btn('马赛克',shot).click();await draw(122,328,305,389);
  await btn('撤销',shot).click();
  await checkToolHover(btn('重做',shot));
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
  await writeFixtureAppearance(page,'system','standard');
  await open('Alt+a');await waitForAppearance(shot,'system','standard');await drag(true);
  const standard=await toolSpacing(shot);
  console.log('Toolbar layout',JSON.stringify({compact,standard}));
  assert(standard.step>compact.step&&standard.height>compact.height&&standard.width<=644);
  await shot.getByRole('toolbar',{name:'截图工具栏'}).screenshot({path:path.join(output,'toolbar-standard.png'),scale:'css'});
  await shot.mouse.move(30,20);
  await checkToolHover(btn('滚动截图',shot),path.join(output,'hover-standard.png'));
  await btn('马赛克',shot).click();
  const mosaic=await btn('马赛克',shot).boundingBox(),stroke=await btn('中',shot).boundingBox();
  assert(Math.abs(mosaic.x+mosaic.width/2-stroke.x-stroke.width/2)<=1,'Mosaic controls must align without swatches');
  await btn('马赛克',shot).click();
  await btn('滚动截图',shot).click();
  await shot.getByText(/320 px/).first().waitFor();
  const overlay=()=>app.evaluate(({BaseWindow,ImageView})=>{
   const w=BaseWindow.getAllWindows().find(w=>w.getTitle()==='WorkDay 滚动选区');
   if(!w)return null;
   return {visible:w.isVisible(),focused:w.isFocused(),thumb:w.contentView.children.find(v=>v instanceof ImageView)?.getBounds()};
  });
  assert(await btn('完成',shot).isDisabled(),'A single frame is not a scrolling screenshot');
  const start=await overlay();
  assert(start?.visible&&!start.focused&&start.thumb?.height);
  let previewed=false;
  shot.on('console',msg=>{if(msg.text()==='unexpected scroll preview')previewed=true;});
  await shot.evaluate(()=>window.workdayShot.subscribe(s=>{if(s.phase==='preview')console.log('unexpected scroll preview');}));
  for(const n of [100,200,300]){
    await app.evaluate((_,n)=>{globalThis.shotTest.scroll=n;},n);
    await shot.getByText(new RegExp((320+n)+' px')).first().waitFor();
  }
  assert.equal((await log()).writes.length,0);
  assert((await overlay()).thumb.height>start.thumb.height);
  await assertShotIcons(shot.locator('.shot-tracking'));
  await shot.screenshot({path:path.join(output,'tracking.png'),scale:'css'});
  await press('完成');
  assert.equal(previewed,false);
  assert.equal(await overlay(),null);
  assert.deepEqual((await log()).writes,[{width:480,height:620}]);
  console.log('PASS visible mask, growing thumbnail and one direct 480x620 copy on Done');
  await open('截图');await drag(true);
  await btn('滚动截图',shot).click();await shot.getByText(/320 px/).first().waitFor();
  await press('取消');await page.waitForTimeout(450);const count=(await log()).reads;
  assert.equal(await overlay(),null);
  await page.waitForTimeout(600);assert.equal((await log()).reads,count);
  await page.keyboard.press('Alt+q');await page.waitForTimeout(300);
  assert.equal((await log()).reads,count);
  assert.equal((await log()).writes.length,1);
  await open('Alt+a');await drag();await btn('复制',shot).waitFor();
  await shot.mouse.dblclick(230,210);
  for(let i=0;i<40&&!shot.isClosed();i++)await page.waitForTimeout(50);
  assert.ok(shot.isClosed());
  assert.deepEqual((await log()).writes.at(-1),{width:480,height:320});
  console.log('PASS Option+A, inline scroll, ignored Option+Q and double click copy');
  let finalReads=(await log()).reads;
  if(process.platform==='darwin'){
    await app.evaluate(()=>{globalThis.shotTest.unavailable=true;});
    await open('截图');
    await btn('重试截图',shot).waitFor();
    assert.equal(await btn('去开启',shot).count(),0);
    await shot.locator('.shot-error').screenshot({path:path.join(output,'screen-retry.png'),scale:'css'});
    await app.evaluate(()=>{globalThis.shotTest.unavailable=false;});
    const retried=app.waitForEvent('window',{timeout:8000});
    await press('重试截图');
    shot=await retried;
    await drag();
    assert.equal((await log()).settings,undefined);
    await press('取消');
    console.log('PASS failed frame with permission retries directly without opening Settings');
    finalReads=(await log()).reads;
    for(const density of ['compact','standard']){
      await writeFixtureAppearance(page,'system',density);
      await app.evaluate(()=>{globalThis.shotTest.permissions='denied';});
      await open('截图');await btn('去开启',shot).waitFor();
      await waitForAppearance(shot,'system',density);
      assert.equal(await btn('重新授权',shot).count(),0);
      assert.doesNotMatch(await shot.locator('.shot-error').innerText(),/清理|移除/);
      // Render the installed-only repair path in the isolated window. Never
      // invoke the macOS reset action or change a real privacy decision here.
      const panel=await app.browserWindow(shot);
      const renderState=state=>panel.evaluate((w,value)=>w.webContents.send('workday:shot:state',value),state);
      const original=await shot.evaluate(()=>window.workdayShot.view());
      await renderState({...original,canReset:true});
      const help=btn('已开启，仍无法截图？',shot);
      await help.waitFor();
      await shot.locator('.shot-error .modal-footer').evaluate(footer=>{
        const buttons=[...footer.querySelectorAll('button')].map(el=>el.getBoundingClientRect());
        const box=footer.getBoundingClientRect();
        if(buttons.length!==3||buttons.some((b,i)=>b.left<box.left||b.right>box.right||
           b.top<box.top||b.bottom>box.bottom||(i>0&&b.left<buttons[i-1].right)))
          throw Error('Clipped or overlapping permission actions');
      });
      await shot.locator('.shot-error').screenshot({path:path.join(output,'permission-repair-'+density+'.png'),scale:'css'});
      await renderState(original);
      await help.waitFor({state:'hidden'});
      if(density==='standard')await shot.locator('.shot-error').screenshot({path:path.join(output,'screen-permission.png'),scale:'css'});
      await btn('去开启',shot).click();
      const guide=shot.getByLabel('录屏权限引导',{exact:true});
      await guide.waitFor();
      assert.match(await guide.innerText(),/打开 WorkDay 右侧的开关/);
      await shot.screenshot({path:path.join(output,'permission-enable-'+density+'.png'),scale:'css'});
      const initialGuide=await shot.evaluate(()=>window.workdayShot.view());
      await renderState({...initialGuide,step:'add',canReset:false,canDrag:true,canRestart:true});
      await guide.getByText(/验证身份/).waitFor();
      await guide.locator('.shot-demo-toggle').waitFor();
      await shot.screenshot({path:path.join(output,'permission-after-reset-'+density+'.png'),scale:'css'});
      await btn('找不到 WorkDay？',shot).click();
      await guide.getByText('把左侧图标拖进列表').waitFor();
      await btn('已在列表中',shot).click();
      await guide.getByText(/验证身份/).waitFor();
      await renderState(initialGuide);
      await btn('已开启，仍无法截图？',shot).click();
      await guide.getByText(/选中 WorkDay/).waitFor();
      assert.match(await guide.innerText(),/「−」.*「＋」/s);
      assert.equal((await log()).settings,'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      for(const colorScheme of ['dark','light']){
        await shot.emulateMedia({colorScheme});
        await waitForAppearance(shot,'system',density);
        await checkPermissionGuide(guide);
        const suffix=density==='standard'&&colorScheme==='light'?'':'-'+density+'-'+colorScheme;
        await shot.screenshot({path:path.join(output,'permission-guide'+suffix+'.png'),scale:'css'});
      }
      await app.evaluate(()=>{globalThis.shotTest.permissions='granted';});
      await btn('继续截图',shot).waitFor();
      assert.equal(await btn('已开启，仍无法截图？',shot).count(),0);
      await press('关闭录屏权限引导');
      assert.equal((await log()).reads,finalReads);
    }
    await app.evaluate(()=>{globalThis.shotTest.permissions='denied';});
    console.log('PASS permission icons, spacing and automatic status refresh at both densities and themes');
  }
  console.log('PASS cancel stops sampling, permission denied has a settings path');
  await open('window');const size=await preview();assert.ok(size.width>=1100&&size.height>=700);
  await assertShotIcons(shot.locator('.shot-preview'));
  await shot.locator('.shot-preview footer').screenshot({path:path.join(output,'preview-tools.png'),scale:'css'});
  await press('取消');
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
