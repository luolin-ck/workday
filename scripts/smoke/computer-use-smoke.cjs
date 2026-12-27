// Isolated WorkDay + local Responses fixture + a real, signed AppKit app.
// Only the interactive macOS picker is substituted. The Swift window checks,
// model protocol, consent UI, worker, AX action and subsequent readback are real.
const assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createInterface}=require('node:readline');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const root=path.resolve(__dirname,'../..');
const executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
const output=path.join(root,'output/playwright/computer-use',executable?'stage':'source');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const context={date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]};
const checks=[];
const check=msg=>{checks.push(msg);console.log(msg);};

async function main(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cua-integration-'));
  const bundle=path.join(dir,'Page Sample.app');
  const sampleExe=path.join(bundle,'Contents/MacOS/sample');
  const plist=path.join(bundle,'Contents/Info.plist');
  const lease=path.join(dir,'lease');
  let app,sample,page,phase='first',step=0;
  const faults=[],pages=[];
  const tool=action=>({tool:{name:'workday_desktop',args:action}});
  const mock=createMockServer({onError:e=>faults.push(e.message),respond:({body})=>{
    const tools=body.tools?.map(t=>t.name)??[];
    const found=tools.includes('workday_desktop');
    const input=JSON.stringify(body.input);
    console.log('mock',phase,step,'desktop',found,'bytes',input.length);
    if(phase==='disabled'){
      assert.equal(found,false);
      assert(!input.includes('样本第'));
      return {text:'disabled-ok'};
    }
    if(step===0)assert(found,'interactive conversation must offer desktop control');
    if(phase==='stop'){step++;return tool({action:'observe'});}
    if(phase==='image'){
      if(!step++)return tool({action:'screenshot'});
      assert(input.includes('data:image/png;base64,'));
      return {text:'image-ok'};
    }
    switch(step++){
      case 0:return tool({action:'observe'});
      case 1:{
        assert(input.includes('样本第 1 页'),'expected initial accessibility data');
        const ref=input.replaceAll('\\','').match(/"ref":"([\w-]+)"/)?.[1];
        assert(ref,'missing transient element ref');
        return tool({action:'click',ref});
      }
      case 2:
        assert(input.includes('changed'),'missing action receipt');
        assert(!input.includes('样本第 1 页'),'old AX observation carried forward');
        return tool({action:'observe'});
      case 3:
        assert(input.includes('样本第 2 页'),'second observation did not see the new page');
        return {text:'computer-use-verified'};
      default:throw Error('unexpected additional model call');
    }
  }});
  try {
    await fs.mkdir(output,{recursive:true});
    await fs.rm(path.join(output,'result.json'),{force:true});
    await fs.rm(path.join(output,'failure.png'),{force:true});
    await fs.mkdir(path.dirname(sampleExe),{recursive:true});
    await fs.writeFile(plist,JSON.stringify({CFBundleIdentifier:'org.test.pagesample',CFBundleExecutable:'sample',
      CFBundleName:'Page Sample',CFBundlePackageType:'APPL',CFBundleVersion:'1'}));
    execFileSync('/usr/bin/plutil',['-convert','xml1',plist]);
    execFileSync('/usr/bin/swiftc',['scripts/fixtures/desktop-window.swift','-o',sampleExe]);
    execFileSync('/usr/bin/codesign',['-s','-',bundle]);
    execFileSync('/usr/bin/swiftc',['native/desktop-window.swift','scripts/fixtures/desktop-lease.swift','-o',lease]);
    sample=spawn(sampleExe);
    const lines=createInterface({input:sample.stdout});
    lines.on('line',s=>pages.push(JSON.parse(s).page));
    const [first]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
    const target=JSON.parse(first);
    assert.equal(target.pid,sample.pid);
    mock.server.listen(0,'127.0.0.1');
    await once(mock.server,'listening');
    const base='http://127.0.0.1:'+mock.server.address().port;
    const env={...process.env,WORKDAY_DATA_DIR:path.join(dir,'isolated')};delete env.ELECTRON_RUN_AS_NODE;
    function bindSample(lease,pid,windowId) {
      const cp=require('node:child_process'),old=cp.spawn;
      globalThis.restoreSystemPicker=()=>{cp.spawn=old;};
      cp.spawn=function(file,args,...rest){
        if(require('node:path').basename(file)==='desktop-window')return old(lease,[String(pid),String(windowId)],...rest);
        return old(file,args,...rest);
      };
    }
    const inject='('+bindSample.toString()+')('+JSON.stringify(lease)+','+target.pid+','+target.windowId+')';
    app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true},inject);
    page=await getMainFixturePage(app);
    page.setDefaultTimeout(8500);
    page.on('pageerror',error=>faults.push(error.message));
    const call=async(op,payload={})=>{
      const r=await page.evaluate(([op,payload])=>window.workday.call(op,payload),[op,payload]);
      assert(r.ok,op+' '+r.error?.message);
      return r.value;
    };
    const button=name=>page.getByRole('button',{name,exact:true});
    const frame=async name=>{await page.waitForTimeout(240);await page.screenshot({path:path.join(output,name+'.png')});};
    const go=async(name,screenshot)=>{
      const b=page.getByRole('dialog').getByRole('button',{name,exact:true});
      await b.waitFor();
      if(screenshot){
        await b.hover();
        await frame(screenshot);
        await page.getByRole('dialog').screenshot({path:path.join(output,screenshot+'-dialog.png'),animations:'disabled'});
      }
      await b.click();
    };
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    const source=await call('sources.save',{name:'本地模拟',baseUrl:base+'/v1',models:[{id:'plain',name:'模拟模型',supportsTools:true}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['plain']});
    const model={sourceId:source.id,modelId:'plain'};
    await call('settings.defaultModel',{model});
    const convo=await call('conversations.create',{title:'应用测试',projectId:null,date:null,model});
    const send=async name=>{
      phase=name;step=0;
      return call('chat.send',{conversationId:convo.id,text:'请查看指定的应用窗口 '+name,model,context});
    };
    async function complete(id,answer){
      for(let i=0;i<130;i++){
        if(faults.length)throw Error(faults.join('; '));
        const history=await call('conversations.history',{id:convo.id});
        if(history.some(m=>m.requestId===id&&m.role==='assistant'&&m.status==='complete')){
          const text=JSON.stringify(history);
          assert(text.includes(answer));
          assert(!text.includes('样本第')&&!text.includes('data:image/png;base64,'),'observation persisted in conversation');
          return;
        }
        await pause(80);
      }
      throw Error('missing simulated reply '+answer);
    }
    assert.equal((await call('state.get')).computerUseEnabled,true);
    const firstTurn=await send('first');
    await go('选择窗口','choose');
    await go('本轮允许','read');
    await go('点击一次','click');
    await complete(firstTurn.requestId,'computer-use-verified');
    assert.deepEqual(pages,[1,2]);
    check('Real AppKit page advanced exactly once using the private worker and fresh AX readback');
    const imageTurn=await send('image');
    await go('选择窗口');
    await go('分享这张图','share');
    await complete(imageTurn.requestId,'image-ok');
    check('Real single-window image went to the local mock only after confirmation');
    await send('stop');
    await go('选择窗口');
    await page.getByRole('dialog').getByText('本轮允许',{exact:true}).waitFor();
    await call('settings.computerUse',{enabled:false});
    await page.getByRole('dialog').waitFor({state:'hidden'});
    await call('settings.computerUse',{enabled:true});
    await pause(350);
    assert.deepEqual(pages,[1,2]);
    assert.equal(step,1);
    await call('settings.computerUse',{enabled:false});
    check('Switching off canceled an outstanding authorization and re-enabling did not replay it');
    for(let i=0;i<100&&(await call('state.get')).conversations.find(c=>c.id===convo.id).activeRequestId;i++)await pause(60);
    const disabled=await send('disabled');
    await complete(disabled.requestId,'disabled-ok');
    check('Desktop tool is absent when disabled, and previous observations are absent');
    const win=await app.browserWindow(page);
    await win.evaluate(w=>w.setSize(660,620));
    await page.getByLabel('消息输入',{exact:true}).focus();
    await button('添加上下文').click();
    await page.getByRole('menuitem',{name:'引用应用窗口',exact:true}).click();
    const img=page.getByAltText('待分享的窗口画面');
    await img.waitFor();
    await pause(300);
    const box=await img.boundingBox();
    assert(box && box.width>=150);
    await page.mouse.move(box.x+box.width*.2,box.y+box.height*.22);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.8,box.y+box.height*.65);
    await page.mouse.up();
    await go('添加到消息','crop');
    await button('移除附件 应用窗口.png').waitFor();
    await frame('attachment');
    assert.equal(mock.requests.filter(r=>JSON.stringify(r.body.input).includes('data:image/png;base64,')).length,1);
    check('Manual single-window crop becomes a draft attachment while AI control is disabled');
    if(process.env.WORKDAY_PICKER_CANCEL_SMOKE==='1'){
      await app.evaluate(()=>globalThis.restoreSystemPicker());
      await button('移除附件 应用窗口.png').click();
      await button('移除附件 应用窗口.png').waitFor({state:'hidden'});
      await page.getByLabel('消息输入',{exact:true}).focus();
      await button('添加上下文').click();
      await page.getByRole('menuitem',{name:'引用应用窗口',exact:true}).click();
      const stop=button('停止操作');
      await stop.waitFor();
      const pid=app.process().pid;
      const hasHelper=()=>execFileSync('/bin/ps',['-axo','ppid=,command='],{encoding:'utf8'})
        .split('\n').some(row=>row.trim().startsWith(pid+' ') && row.trim().endsWith('/native/desktop-window'));
      await pause(1200);
      assert(hasHelper(),'expected the genuine macOS picker process');
      await stop.click({timeout:2000});
      await stop.waitFor({state:'hidden'});
      await pause(350);
      assert(!hasHelper(),'picker still running after cancel');
      assert.equal(await button('移除附件 应用窗口.png').count(),0);
      check('Canceled the actual macOS picker helper from the WorkDay stop button without selecting any window');
    }
    assert.deepEqual(faults,[]);
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,checks,pages,realModels:false,systemPicker:'fixture',driver:'0.87.0'},null,2));
  }catch(error){
    if(page){
      await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
      console.error((await page.locator('body').innerText({timeout:800}).catch(()=>'')).slice(-500));
    }
    console.error(faults);
    throw error;
  }finally{
    if(app)await app.close().catch(()=>{});
    sample?.stdin.end();
    mock.server.closeAllConnections();mock.server.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
