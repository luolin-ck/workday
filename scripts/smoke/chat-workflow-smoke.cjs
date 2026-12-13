const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {selectDropdown,storedDropdownValue}=require('../fixtures/model-picker-fixture.cjs');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {workdayContext}=require('../fixtures/mock-responses.cjs');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test,label){
  const deadline=Date.now()+12000;
  while(Date.now()<deadline){if(await test())return;await sleep(40);}
  throw Error('Timed out waiting for '+label);
}
async function main(){
  const root=path.resolve(__dirname,'../..');
  const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-chat-workflow-')));
  const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output','playwright','chat-workflow-'+(process.env.WORKDAY_ELECTRON_EXECUTABLE?'stage':'source'));
  await fs.mkdir(output,{recursive:true});
  const file=path.join(data,'参考.txt');
  await fs.writeFile(file,'SYNTHETIC_ATTACHMENT');
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
  const executablePath=env.WORKDAY_ELECTRON_EXECUTABLE||require('electron');
  let app,page,actions=[];
  const errors=[],requests=[];
  const {server}=createMockServer({respond:({body})=>{
    if(!body.tools?.length)return {text:'[]'};
    requests.push(body);
    return {text:'请核对以下计划。\n```workday-actions\n'+JSON.stringify(actions)+'\n```'};
  }});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const base='http://127.0.0.1:'+server.address().port;
  try{
    app=await launchWithWeatherFixture(_electron,{executablePath,args:env.WORKDAY_ELECTRON_EXECUTABLE?[]:[root],env,timeout:35000},
      {mockHolidays:true,meetings:{status:'ready',meetings:[]},credentials:true});
    page=await getMainFixturePage(app);page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
    await page.route(/^https?:\/\//,route=>route.abort());
    await app.evaluate(({app,ipcMain,dialog,net},{data,base,file})=>{
      if(app.getPath('userData')!==data)throw Error('Data directory mismatch');
      const fixture=globalThis.chatWorkflow={sendCount:0,verified:[]};
      const original=ipcMain._invokeHandlers.get('workday:call');
      ipcMain._invokeHandlers.set('workday:call',async(event,op,p)=>{
        if(['chat.retry','chat.continue','sources.test','sources.models','mcp.discover','mcp.call','schedules.run','skills.approveRun','grants.save'].includes(op))throw Error('External action blocked');
        if(op==='chat.send'&&p.text==='仅检查初始范围'){
          fixture.initialContext=p.context;
          return {ok:false,error:{code:'FIXTURE',message:'已拦截初始范围检查'}};
        }
        if(op==='chat.send')fixture.sendCount++;
        if(op==='context.conversations'){
          if(p.id)fixture.verified.push(p.id);
          if(p.query==='慢速查找')await new Promise(resolve=>setTimeout(resolve,950));
          if(p.query==='失败查找')return {ok:false,error:{code:'FIXTURE',message:'synthetic'}};
        }
        return original(event,op,p);
      });
      dialog.showOpenDialog=async options=>{
        if(options.title!=='添加聊天附件')throw Error('Unexpected dialog');
        return {canceled:false,filePaths:[file]};
      };
      const fetch=net.fetch.bind(net);
      net.fetch=(url,init)=>{
        const target=new URL(typeof url==='string'?url:url.url??url.href);
        if(target.origin!==base&&!['ipwho.is','geocoding-api.open-meteo.com','api.open-meteo.com','sousuo.www.gov.cn'].includes(target.hostname))throw Error('Expected only localhost provider');
        return fetch(url,init);
      };
    },{data,base,file});
    const win=await app.browserWindow(page);
    await win.evaluate(w=>{w.webContents.setBackgroundThrottling(false);w.setContentSize(1150,820);w.showInactive();});
    const role=(kind,name)=>page.getByRole(kind,{name,exact:true}),button=name=>role('button',name);
    const input=role('textbox','消息输入'),picker=page.locator('.composer-footer').getByRole('combobox',{name:'所属项目',exact:true});
    const nav=name=>role('navigation','全局导航').getByRole('button',{name,exact:true}).click();
    const call=async(op,payload={})=>{
      const result=await page.evaluate(([op,payload])=>window.workday.call(op,payload),[op,payload]);
      if(!result.ok)throw Error(op+' '+result.error.message);return result.value;
    };
    const frame=async name=>{await sleep(200);await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});};
    const start=async project=>{
      await button('在'+project.name+'中新建聊天').click();
      await until(async()=>await storedDropdownValue(picker)===project.id,'project switch');
    };
    await input.waitFor();
    await call('knowledge.setAutoMemory',{enabled:false});
    const source=await call('sources.save',{name:'本地验证',baseUrl:base+'/v1',models:[{id:'workday-mock',name:'合成模型',supportsTools:true}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['workday-mock']});
    await call('settings.defaultModel',{model:{sourceId:source.id,modelId:'workday-mock'}});
    const projects=[];
    for(const name of ['甲项目','乙项目']){
      const directory=path.join(data,name);await fs.mkdir(directory);
      projects.push(await call('projects.save',{name,directory,description:''}));
    }
    const [a,b]=projects;
    const today=await page.evaluate(()=>new Date().toLocaleDateString('sv-SE'));
    const makeTask=(title,projectId)=>call('tasks.save',{title,date:today,notes:'',projectId,completed:false});
    const task=await makeTask('核对活动安排',a.id);
    await makeTask('隐藏同项目事项',a.id);
    await makeTask('隐藏其他项目事项',b.id);
    await input.focus();
    await button('总结全天').waitFor();
    await until(async()=>/当天全部 3 项待办。未引用待办/.test(await page.locator('.composer-meta .composer-calendar').getAttribute('aria-label')),'unshared daily count');
    await input.fill('仅检查初始范围');await button('发送消息').click();
    await page.getByRole('alert').filter({hasText:'已拦截初始范围检查'}).waitFor();
    const initial=await app.evaluate(()=>globalThis.chatWorkflow.initialContext);
    assert.equal(initial.calendarTasks,false);assert.deepEqual(initial.taskIds,[]);assert.equal(initial.date,today);
    assert.equal(requests.length,0);
    await button('关闭错误提示').click();await input.fill('');
    await button('总结全天').click();await button('取消全天').click();
    await button('总结全天').waitFor();
    console.log('PASS Home default sends only the selected date, day summary explicitly enabled and cancelled');
    await nav('项目');
    await start(a);
    await button('添加上下文').click();await role('menuitem','上传附件').click();
    const attachment=button('移除附件 参考.txt');
    await attachment.waitFor();
    await start(b);await selectDropdown(picker,a.id);await attachment.waitFor();
    await input.fill('甲的原稿');await start(b);await selectDropdown(picker,a.id);
    await until(async()=>await input.inputValue()==='甲的原稿','target draft');
    await start(b);await input.fill('乙的原稿');await selectDropdown(picker,a.id);
    await button('打开原稿').click();await attachment.waitFor();
    await start(b);await until(async()=>await input.inputValue()==='乙的原稿','source draft');
    await selectDropdown(picker,a.id);await button('另存为新草稿').click();
    await button('其他草稿 · 1').waitFor();
    assert.equal(await input.inputValue(),'乙的原稿');assert.equal(await attachment.count(),0);
    await button('其他草稿 · 1').click();await button('打开草稿').click();await attachment.waitFor();
    assert.equal(await input.inputValue(),'甲的原稿');
    assert.equal((await call('state.get')).conversations.length,0);
    await frame('draft');console.log('PASS drafts: blank, attachment-only, collision, copy, owner restoration, no empty chats');
    await start(b);
    for(const [query,status] of [['慢速查找','正在搜索对话'],['空白查找','没有匹配的上下文'],['失败查找','对话暂时无法加载']]){
      await input.fill('@'+query);
      await page.locator('.composer-suggestions [role=status]').filter({hasText:status}).waitFor();
      await input.press('Enter');await input.press('Enter');await input.press('Meta+Enter');
      await input.evaluate(field=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true})));
      assert.equal(await input.inputValue(),'@'+query);await input.press('Escape');
    }
    assert.equal(await app.evaluate(()=>globalThis.chatWorkflow.sendCount),0);
    console.log('PASS @ delayed / empty / failed, repeated Enter, IME, no sends');
    await start(a);
    await button('添加上下文').click();await role('menuitem','选择待办').click();
    const dialog=role('dialog','选择待办');
    await dialog.getByRole('checkbox',{name:/隐藏同项目事项/}).check();
    assert.equal(await dialog.getByRole('checkbox',{name:/隐藏其他项目事项/}).count(),0);
    await dialog.locator('.modal-footer').getByRole('button',{name:'完成',exact:true}).click();
    await button('移除上下文 隐藏同项目事项').waitFor();
    console.log('PASS ordinary conversation: task picker scoped to project');
    await nav('Home');
    const handoff=button('交给 AI 核对活动安排');
    await role('checkbox','完成 核对活动安排').locator('xpath=ancestor::*[contains(@class,"task-row")][1]').hover();
    await handoff.click();await button('移除上下文 核对活动安排').waitFor();
    assert.equal(await storedDropdownValue(picker),a.id);
    assert.equal(await app.evaluate(()=>globalThis.chatWorkflow.sendCount),0);
    await frame('home-task');
    actions=[
      {type:'reschedule',taskId:task.id,expectedVersion:task.version,date:'2099-03-14'},
      {type:'create',title:'第二项',date:'2099-03-14',projectId:a.id},
      {type:'create',title:'排除项',date:'2099-03-15',projectId:a.id}
    ];
    await input.fill('模拟改期和新增');await button('发送消息').click();
    await button('应用到月历').waitFor();
    assert.equal(requests.length,1);
    const sent=workdayContext(requests[0]);
    assert.match(sent,/核对活动安排/);
    assert.doesNotMatch(sent,/Calendar tasks for|隐藏同项目事项|隐藏其他项目事项/);
    const chat=(await call('state.get')).conversations[0];
    assert.equal(chat.context.calendarTasks,false);assert.deepEqual(chat.context.taskIds,[task.id]);
    console.log('PASS Home handoff: mock model saw only the selected task');
    await button('编辑待办 核对活动安排').click();
    const editor=role('dialog','编辑待办草案');
    await editor.getByLabel('待办名称',{exact:true}).fill('复核活动安排');
    await editor.getByLabel('计划日期',{exact:true}).fill('2099-03-17');
    await editor.getByLabel('优先级',{exact:true}).selectOption('P1');
    await editor.getByRole('button',{name:'保存修改',exact:true}).click();
    await button('编辑待办 复核活动安排').waitFor();
    await role('checkbox','纳入草案 排除项').uncheck();
    assert.equal((await call('state.get')).tasks.find(t=>t.id===task.id).date,today);
    await frame('pending');
    await button('应用到月历').click();await button('撤销本次应用').waitFor();
    const tasks=(await call('state.get')).tasks.filter(t=>!t.deletedAt);
    assert.equal(tasks.find(t=>t.id===task.id).date,'2099-03-17');
    assert.equal(tasks.find(t=>t.id===task.id).priority,'P1');
    assert.ok(tasks.some(t=>t.title==='第二项'));assert.ok(!tasks.some(t=>t.title==='排除项'));
    await button('查看待办 复核活动安排').click();
    await role('checkbox','完成 复核活动安排').waitFor();
    await nav('项目');await button('撤销本次应用').click();
    await page.getByText('已撤销',{exact:true}).waitFor();
    const after=(await call('state.get')).tasks.filter(t=>!t.deletedAt);
    assert.equal(after.find(t=>t.id===task.id).date,today);
    assert.equal(after.find(t=>t.id===task.id).title,'核对活动安排');assert.ok(!after.some(t=>t.title==='第二项'));
    console.log('PASS draft edit, exclusion, application, calendar navigation, undo');
    await start(b);await input.fill('@'+chat.title);
    await role('listbox','上下文建议').getByRole('option').filter({hasText:chat.title}).waitFor();
    await input.press('Enter');await button('移除上下文 '+chat.title).waitFor();
    assert.deepEqual(await app.evaluate(()=>globalThis.chatWorkflow.verified),[chat.id]);
    assert.equal(await app.evaluate(()=>globalThis.chatWorkflow.sendCount),1);
    assert.deepEqual(errors,[]);
    console.log('PASS exact-ID reference verification, one intentional local request');
  }catch(error){await page?.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}
  finally{await app?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
