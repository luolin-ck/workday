const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {getMainFixturePage,launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');
const {readPreview}=require('../fixtures/chat-artifact-preview.cjs');

function installFixture(root){
  const {net}=require('electron');
  const Service=require(root+'/dist/main/service.js').AppService;
  globalThis.__policyCrypto=require('node:crypto');
  const call=Service.prototype.call;
  const guard=globalThis.__policyGuard={blocked:[],mutations:0,globalWrites:0};
  const block=kind=>{guard.blocked.push(kind);throw Error('External action blocked in isolated fixture: '+kind);};
  net.fetch=()=>block('network');globalThis.fetch=()=>block('network');
  Service.prototype.call=async function(operation,input){
    globalThis.__policyService=this;
    if(['chat.send','chat.retry','work.start','sources.models','sources.test','mcp.call','schedules.run','drafts.apply'].includes(operation))return block(operation);
    if(operation==='settings.executionPolicy')guard.mutations++;
    if(operation==='settings.setExecutionDefaults')guard.globalWrites++;
    return call.call(this,operation,input);
  };
}
async function until(check,name){
  const deadline=Date.now()+12000;
  while(Date.now()<deadline){const result=await check();if(result)return result;await sleep(60);}
  throw Error('Timed out: '+name);
}
async function main(){
  const root=path.resolve(__dirname,'../..');
  const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-policy-smoke-')));
  const project=path.join(data,'synthetic-project');await fs.mkdir(project);
  const old='本周安排：周二复核',next='本周安排：周三复核 <草案>';
  const filename='周会记录.md';await fs.writeFile(path.join(project,filename),old);
  const stage=process.env.WORKDAY_STAGE_APP,kind=stage?'stage':'source';
  const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/execution-policy',kind);
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,WORKDAY_DATA_DIR:data};
  for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
  const executable=stage?path.join(stage,'Contents/MacOS/Electron'):require('electron');
  const appRoot=stage?path.join(stage,'Contents/Resources/app'):root;
  const result={kind,executable,passed:false,checks:[],errors:[]};
  let app,page;
  try{
    app=await launchWithWeatherFixture(_electron,{executablePath:executable,args:stage?[]:[root],env,timeout:30000},
      {mockHolidays:true,credentials:true},'('+installFixture.toString()+')('+JSON.stringify(appRoot)+')');
    page=await getMainFixturePage(app);page.setDefaultTimeout(10000);
    page.on('pageerror',e=>result.errors.push(e.message));
    const call=async(op,input={})=>{
      const reply=await page.evaluate(({op,input})=>window.workday.call(op,input),{op,input});
      assert.equal(reply.ok,true,JSON.stringify(reply));return reply.value;
    };
    const state=await call('state.get');assert.equal(await fs.realpath(state.dataDirectory),data);
    const openSettings=()=>page.getByRole('button',{name:'设置',exact:true}).click();
    const defaults=page.getByRole('group',{name:'默认执行策略',exact:true});
    const labels=['精简工具说明','按需发现 MCP 工具','向模型反馈每轮用量','折叠工作记忆与分页读取'];
    await openSettings();await page.getByText('还没有模型源',{exact:true}).waitFor();
    const systemTab=page.getByRole('tab',{name:'系统',exact:true});
    assert.equal(await systemTab.count(),1,'Settings should expose a single System tab');
    assert.equal(await defaults.count(),0,'Execution policy belongs only on the System tab');
    for(const name of ['主题','天气'])assert.equal(await page.getByRole('tab',{name,exact:true}).count(),0);
    await systemTab.click();
    await defaults.waitFor();
    assert.doesNotMatch(await defaults.textContent(), /预算|调用上限|总时限/);
    const system=page.getByRole('tabpanel',{name:'系统',exact:true});
    const theme=system.getByRole('combobox',{name:'主题',exact:true});
    await theme.selectOption('blue');
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='blue');
    const city=system.getByRole('textbox',{name:'天气城市',exact:true});
    await city.fill('北京');await city.press('Enter');
    await system.getByRole('button',{name:'使用天气城市 北京 · 北京市 · 中国',exact:true}).click();
    await page.locator('.tagline-readout[aria-label*="北京今日"]').waitFor();
    await page.reload();await openSettings();await systemTab.click();
    await until(async()=>await theme.inputValue()==='blue','persisted theme');
    assert.match(await system.locator('.weather-current').innerText(),/北京/);
    await system.getByRole('button',{name:'恢复 IP 自动定位',exact:true}).click();
    await until(async()=>await system.locator('.weather-current').innerText()==='自动定位','restore automatic weather');
    await theme.selectOption('mono');await page.waitForFunction(()=>document.documentElement.dataset.theme==='mono');
    result.checks.push('System tab combines the theme selector, saved weather city and execution policies; choices persist after reload');
    const keys=['compactCatalog','discovery','feedback','memory'];
    const check=(group,i)=>group.getByRole('checkbox',{name:labels[i],exact:true});
    const states=group=>Promise.all(labels.map((_,i)=>check(group,i).isChecked()));
    const flags=policy=>keys.map(key=>policy[key]);
    const rules=()=>call('settings.executionPolicies');
    const defaultsRead=()=>call('settings.executionDefaults');
    const allOn=keys.map(()=>true), allOff=keys.map(()=>false);
    const expectStates=async(group,expected,name)=>until(async()=>(await states(group)).every((flag,i)=>flag===expected[i]),name);
    const toggle=async(group,i,keyboard=false)=>{
      const box=check(group,i),previous=await box.isChecked();
      if(keyboard){await box.focus();await box.press('Space');}else await box.click();
      await until(async()=>(await box.isChecked())!==previous&&await box.isEnabled(),'toggle '+labels[i]);
    };
    await defaults.waitFor();
    assert.equal(await defaults.getByRole('checkbox').count(),4,'Global defaults must be configurable before adding any source');
    const initial=flags(await defaultsRead());assert.deepEqual(await states(defaults),initial);
    let globalWrites=0;
    const expected=[...initial];
    for(let i=0;i<labels.length;i++){
      await toggle(defaults,i,i===0);globalWrites++;
      expected[i]=!expected[i];
      assert.deepEqual(flags(await defaultsRead()),expected);
    }
    for(let i=0;i<labels.length;i++)if(!await check(defaults,i).isChecked()){
      await toggle(defaults,i);globalWrites++;
    }
    assert.deepEqual(flags(await defaultsRead()), allOn);
    assert.equal((await rules()).length,0);
    result.checks.push('All four global defaults can be changed without any model source, including by keyboard');
    const source=await call('sources.save',{name:'合成策略验证',baseUrl:'https://example.invalid/v1',models:[
      {id:'policy-a',name:'合成模型 A',supportsTools:true},{id:'policy-b',name:'合成模型 B',supportsTools:true}]});
    const p=await call('projects.save',{name:'草案验证项目',description:'',directory:project});
    const conversation=await call('conversations.create',{model:{sourceId:source.id,modelId:'policy-a'},projectId:p.id,date:null});
    await app.evaluate(async({BrowserWindow},{cid,pid,old,next,filename})=>{
      const {randomUUID,createHash}=globalThis.__policyCrypto;
      const service=globalThis.__policyService,store=service.store,now=new Date().toISOString();
      const user=randomUUID(),assistant=randomUUID(),rid=randomUUID(),did=randomUUID();
      const hash=text=>createHash('sha256').update(text).digest('hex');
      await store.transaction(()=>{
        const c=store.get('conversations',cid);
        store.put('conversations',{...c,title:'合成草案对话',version:c.version+1});
        store.put('messages',{id:user,conversationId:cid,requestId:rid,role:'user',content:'准备周会修改草案',status:'complete',createdAt:now});
        store.put('messages',{id:assistant,conversationId:cid,requestId:rid,replyToMessageId:user,role:'assistant',content:'已整理周会修改草案。',status:'complete',createdAt:now});
        store.put('drafts',{id:did,version:1,createdAt:now,updatedAt:now,kind:'file',conversationId:cid,messageId:assistant,projectId:pid,requestId:rid,
          file:{path:filename,before:old,after:next,beforeHash:hash(old),afterHash:hash(next)},binding:null,status:'pending'});
      });
      for(const win of BrowserWindow.getAllWindows())win.webContents.send('workday:event',{type:'stateChanged'});
    },{cid:conversation.id,pid:p.id,old,next,filename});
    const win=await app.browserWindow(page);
    const resize=async(w,h)=>win.evaluate((window,[w,h])=>{window.setSize(w,h);window.webContents.setBackgroundThrottling(false);window.showInactive();},[w,h]);
    await resize(1440,900);
    const summary=page.getByText('模型执行策略',{exact:true});
    const scoped=page.getByRole('group',{name:'模型执行策略',exact:true});
    const openPolicy=async()=>{
      await openSettings();await systemTab.click();await defaults.waitFor();
      if(!await scoped.isVisible())await summary.click();
      await scoped.getByLabel('工作范围').waitFor();
    };
    await openPolicy();
    assert.doesNotMatch(await scoped.textContent(), /预算|调用上限|总时限/);
    await expectStates(defaults,allOn,'saved global switches');
    await scoped.getByText('继承全局默认',{exact:true}).waitFor();
    await expectStates(scoped,allOn,'new model inherits all global switches');
    await systemTab.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'system-settings.png'),animations:'disabled'});
    for(let i=0;i<labels.length;i++)await toggle(scoped,i,i===0);
    const saved=await rules();
    assert.equal(saved.length,1);assert.deepEqual(saved[0].model,{sourceId:source.id,modelId:'policy-a'});
    assert.equal(saved[0].scope,'project');assert.deepEqual(flags(saved[0].policy),allOff);
    assert.deepEqual(flags(await defaultsRead()),allOn);
    await scoped.getByText('已自定义',{exact:true}).waitFor();
    result.checks.push('Explicit all-off is saved for the selected model and project scope only');

    await scoped.getByLabel('工作范围').selectOption('personal');
    await scoped.getByText('继承全局默认',{exact:true}).waitFor();
    await expectStates(scoped,allOn,'personal scope inherits');
    await toggle(defaults,0);globalWrites++;
    const mixed=[false,true,true,true];
    await expectStates(scoped,mixed,'inherited scope reflects the changed global default');
    await scoped.getByLabel('工作范围').selectOption('schedule');
    await expectStates(scoped,mixed,'schedule scope inherits');
    await scoped.getByLabel('工作范围').selectOption('project');
    await expectStates(scoped,allOff,'custom scope independent of global change');
    await scoped.getByLabel('聊天模型').selectOption('policy-b');
    await expectStates(scoped,mixed,'second model inherits');
    await page.getByRole('button',{name:'项目',exact:true}).click();await openPolicy();
    await expectStates(defaults,mixed,'global defaults after reopening');
    await expectStates(scoped,allOff,'custom scope after reopening');
    await call('sources.save',{name:'备用策略源',baseUrl:'https://other.example.invalid/v1',
      models:[{id:'policy-a',name:'同名模型',supportsTools:true}]});
    const selectSource=async name=>{
      await scoped.getByRole('combobox',{name:'模型源',exact:true}).selectOption({label:name});
    };
    await selectSource('备用策略源');
    await expectStates(scoped,mixed,'same model ID on another source inherits global defaults');
    await selectSource('合成策略验证');
    await expectStates(scoped,allOff,'original source keeps its override');

    await resize(660,620);
    for(const field of [theme,city,scoped.getByLabel('模型源',{exact:true}),scoped.getByLabel('聊天模型',{exact:true}),scoped.getByLabel('工作范围',{exact:true})]){
      await field.scrollIntoViewIfNeeded();
      const rect=await field.boundingBox();assert.ok(rect&&rect.x>=0&&rect.x+rect.width<=661);
    }
    for(const group of [defaults,scoped])for(const label of labels){
      const box=group.getByRole('checkbox',{name:label});await box.scrollIntoViewIfNeeded();
      const rect=await box.boundingBox();assert.ok(rect&&rect.x>=0&&rect.x+rect.width<=661);
    }
    await page.screenshot({path:path.join(output,'policy-narrow.png')});
    const reset=scoped.getByRole('button',{name:'恢复继承',exact:true});await reset.focus();await reset.press('Enter');
    await until(async()=>(await rules()).length===0,'remove override');
    await scoped.getByText('继承全局默认',{exact:true}).waitFor();
    await expectStates(scoped,mixed,'reset restores global defaults');
    result.checks.push('Source, model and scope inheritance, isolation, reopening, narrow settings and keyboard reset');
    await resize(1440,900);await page.getByRole('button',{name:'项目',exact:true}).click();
    const chat=page.getByRole('button',{name:'合成草案对话',exact:true});
    if(!await chat.isVisible())await page.getByRole('button',{name:'草案验证项目',exact:true}).click();
    await chat.click();
    const heading=page.getByRole('button',{name:'文件修改 · '+filename,exact:true});
    await heading.waitFor();await heading.focus();await heading.press('Enter');
    const preview=await readPreview(app,page,filename+' · 修改.html',{heading:filename});
    const actual=await app.evaluate(async({webContents},id)=>webContents.fromId(id).executeJavaScript(
      '({text: [...document.querySelectorAll("pre")].map(p=>p.textContent), buttons: document.querySelectorAll("button,input,textarea,[contenteditable=true]").length})'),preview.id);
    assert.deepEqual(actual,{text:[old,next],buttons:0});
    assert.equal(await fs.readFile(path.join(project,filename),'utf8'),old);
    const card=page.getByLabel('文件修改提案');
    assert.equal(await card.getByRole('button',{name:'预览',exact:true}).count(),0);
    assert.equal(await card.getByRole('button',{name:'预览文件',exact:true}).count(),0);
    await page.screenshot({path:path.join(output,'draft-window.png')});
    // The owner renderer's screenshot omits the native child view. Capture the
    // guest surface separately so the evidence includes the actual diff.
    const diffPng=await app.evaluate(async({webContents},id)=>(await webContents.fromId(id).capturePage()).toPNG().toString('base64'),preview.id);
    await fs.writeFile(path.join(output,'draft-preview.png'),Buffer.from(diffPng,'base64'));
    result.checks.push('Opening the visible draft title by keyboard previews the escaped before/after in the isolated native pane; the project file is unchanged');
    result.guard=await app.evaluate(()=>globalThis.__policyGuard);assert.equal(result.guard.mutations,5);assert.equal(result.guard.globalWrites,globalWrites);
    assert.deepEqual(result.guard.blocked,[]);assert.deepEqual(result.errors,[]);result.passed=true;
  }finally{
    if(page&&!result.passed){await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});await fs.writeFile(path.join(output,'failure.txt'),await page.locator('body').innerText().catch(()=>''));}
    await app?.close();await fs.rm(data,{recursive:true,force:true});
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
