const { chooseTheme, waitForAppearance } = require('../fixtures/appearance-fixture.cjs');
// Real Electron, isolated history. Colored glyphs make off-screen text and accidental chrome measurable.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

async function previewWindow(app){
  const deadline=Date.now()+20000;
  while(Date.now()<deadline){
    for(const win of app.windows()){
      if(await win.evaluate(()=>!!window.workdayShot).catch(()=>false))return win;
    }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error('截图预览窗口没有打开');
}

async function inspectPreview(img){
  await img.decode();
  const canvas=document.createElement('canvas');
  const width=canvas.width=img.naturalWidth,height=canvas.height=img.naturalHeight;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(img,0,0);
  let first=0,last=0,privatePixels=0;
  // Read strips so this check does not require another full RGBA copy.
  for(let y=0;y<height;y+=256){
    const pixels=ctx.getImageData(0,y,width,Math.min(height-y,256)).data;
    for(let i=0;i<pixels.length;i+=4){
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      if(r>210&&g<45&&b>210)privatePixels++;
      if(y<height*.1&&r>180&&g<80&&b<80)first++;
      if(y+256>height*.9&&g>130&&r<80&&b<80)last++;
    }
  }
  return {width,height,first,last,privatePixels,corner:[...ctx.getImageData(0,0,1,1).data]};
}

async function main(){
  const root=path.resolve(__dirname,'../..'),executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-shot-chat-')));
  const output=path.join(root,'output','playwright','screenshot-chat',executable?'packaged':'source');
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
  let app;
  const errors=[],checks=[];
  try{
    // The title menu no longer loads the chat exporter. Exercise it only in this isolated fixture.
    const {build}=await import('vite');
    const bundle=await build({root,configFile:false,publicDir:false,logLevel:'error',build:{
      write:false,lib:{entry:path.join(root,'src/renderer/screenshots/chat.ts'),name:'chatFixture',formats:['iife']},
      rolldownOptions:{output:{codeSplitting:false}},
    }});
    const capture=[bundle].flat()[0].output.find(chunk=>chunk.isEntry).code;
    app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:35000},
      {mockHolidays:true,credentials:true,meetings:{status:'ready',meetings:[]}});
    const page=await getMainFixturePage(app),mainWindow=await app.browserWindow(page);
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route(/^https?:\/\//,route=>{errors.push('Unexpected renderer network');return route.abort();});
    const nav=name=>page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name,exact:true});
    const button=name=>page.getByRole('button',{name,exact:true});
    await nav('Home').waitFor();
    await mainWindow.evaluate(win=>{win.setContentSize(1280,840);win.webContents.setBackgroundThrottling(false);win.showInactive();});
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),data);
    const result=await page.evaluate(()=>window.workday.call('conversations.create',{
      title:'仅在侧栏显示的合成标题',projectId:null,date:null,model:null,
    }));
    assert.ok(result.ok,result.error?.message);
    const chat=result.value;
    const messages=Array.from({length:20},(_,i)=>{
      const user={id:randomUUID(),conversationId:chat.id,requestId:randomUUID(),createdAt:new Date(i*2000).toISOString(),
        role:'user',status:'complete',content:i?'第 '+(i+1)+' 轮问题':'合成测试开头文字 FIRST MESSAGE'};
      return [user,{...user,id:randomUUID(),replyToMessageId:user.id,role:'assistant',createdAt:new Date(i*2000+1000).toISOString(),
        content:i===19?'合成测试结尾文字 LAST MESSAGE':'**第 '+(i+1)+' 轮回复**\n\n- 一条合成的工作记录\n- 已核对本轮内容'}];
    }).flat();
    await app.evaluate(({ipcMain},{id,messages})=>{
      const original=ipcMain._invokeHandlers.get('workday:call');
      globalThis.__shotChatCalls=0;
      ipcMain._invokeHandlers.set('workday:call',(event,op,input)=>{
        if(op==='conversations.history'&&input.id===id)return {ok:true,value:messages};
        if(['chat.send','chat.retry','chat.continue','schedules.run','sources.test','sources.models'].includes(op)){
          globalThis.__shotChatCalls++;
          throw Error('No model operations in the screenshot fixture');
        }
        return original(event,op,input);
      });
    },{id:chat.id,messages});
    await page.addStyleTag({content:`
      .messages-content > article:first-of-type .message-content { color:rgb(233,23,23)!important }
      .messages-content > article:last-of-type .message-content, .messages-content > article:last-of-type .message-content * { color:rgb(15,171,24)!important }
      .composer,.composer textarea,.conversation-list,.chat-scroll-bottom,.chat-jump,.message-actions { background-color:#ff00ff!important }
    `});
    const draft='合成未发送草稿 PRIVATE DRAFT';
    for(const dark of [false,true]){
      if(dark){
        await nav('设置').click();
        await page.getByRole('tab',{name:'系统',exact:true}).click();
        await button('标准').click();
        await chooseTheme(page, 'dark');
        await mainWindow.evaluate(win=>win.setContentSize(660,620));
        await page.waitForFunction(()=>innerWidth===660);
      }
      await nav('项目').click();
      await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
      const log=page.getByRole('log',{name:'对话记录'}),input=page.getByRole('textbox',{name:'消息输入',exact:true});
      await log.locator('article.message').nth(messages.length-1).waitFor({state:'attached'});
      await input.fill(draft);
      await log.evaluate(async el=>{
        await document.fonts.ready;
        el.scrollTop=(el.scrollHeight-el.clientHeight)/2;
      });
      await button('滚动到底部').waitFor();
      // Flush the scroll event caused by positioning the fixture itself.
      await log.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(null)))));
      const dimensions=await log.evaluate(el=>{
        const content=el.querySelector('.messages-content'),rect=content.getBoundingClientRect();
        window.__shotChatScrolls=[];
        el.addEventListener('scroll',()=>window.__shotChatScrolls.push(el.scrollTop));
        return {top:el.scrollTop,viewport:el.clientHeight,width:Math.ceil(rect.width),height:Math.max(Math.ceil(rect.height),content.scrollHeight)};
      });
      assert.ok(dimensions.top>dimensions.viewport&&dimensions.height>dimensions.viewport*3);
      assert.equal(await page.evaluate(`(async()=>{${capture}
        return window.workday.screenshot({kind:'chat',png:await chatFixture.captureChat()});
      })()`),undefined);
      const preview=await previewWindow(app);
      preview.on('pageerror',error=>errors.push(error.message));
      const image=preview.locator('img[alt="截图预览"]');
      await image.waitFor({timeout:20000});
      await waitForAppearance(preview, dark ? 'dark' : 'mono', dark ? 'standard' : 'compact');
      const stats=await image.evaluate(inspectPreview);
      const ratio=stats.width/(dimensions.width+32);
      assert.ok(ratio===1||ratio===2,JSON.stringify({stats,dimensions}));
      assert.equal(stats.height,(dimensions.height+32)*ratio);
      assert.deepEqual(stats.corner,dark?[24,25,28,255]:[255,255,255,255]);
      assert.ok(stats.first>30&&stats.last>30,'Both offscreen message glyphs must appear in the PNG: '+JSON.stringify(stats));
      assert.equal(stats.privatePixels,0,'Compose area, sidebar, floating buttons and action rows must be excluded');
      const label=dark?'dark-standard-660':'mono-compact-1280';
      const source=await image.getAttribute('src');
      if(source?.startsWith('data:image/png;base64,'))await fs.writeFile(path.join(output,label+'.png'),Buffer.from(source.split(',')[1],'base64'));
      await preview.screenshot({path:path.join(output,label+'-preview.png')});
      await preview.getByRole('button',{name:'取消',exact:true}).click();
      assert.equal(await log.evaluate(el=>el.scrollTop),dimensions.top);
      assert.deepEqual(await page.evaluate(()=>window.__shotChatScrolls),[]);
      assert.equal(await input.inputValue(),draft);
      checks.push({label,dimensions,stats});
      console.log('PASS',label,JSON.stringify({dimensions,stats}));
    }
    assert.deepEqual(errors,[]);
    assert.equal(await app.evaluate(()=>globalThis.__shotChatCalls),0);
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,modelCalls:0,personalData:false},null,2));
  }finally{
    if(app)await app.close();
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
