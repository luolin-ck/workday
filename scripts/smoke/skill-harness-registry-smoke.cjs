const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');
const { openConversationFlows } = require('./workflow-navigation.cjs');
const {selectDropdown}=require('../fixtures/model-picker-fixture.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');

function prepare(root){
 const guard=globalThis.__registrySmoke={child:0,network:0,model:0};
 const deny=kind=>()=>{guard[kind]++;throw Error('Registry smoke blocked '+kind);};
 const cp=require('node:child_process');for(const method of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[method]=deny('child');require('node:module').syncBuiltinESMExports();
 globalThis.fetch=deny('network');for(const protocol of ['node:http','node:https'])for(const method of ['request','get'])require(protocol)[method]=deny('network');
 const Service=require(root+'/dist/main/service.js').AppService,call=Service.prototype.call;
 Service.prototype.call=async function(op,input){if(/^(chat\.(send|retry|continue)|work\.start|sources\.(models|test)|schedules\.run)$/.test(op))return deny('model')();const result=await call.call(this,op,input);if(op==='harness.list'&&input?.projectId&&input.projectId===guard.slowScope){guard.slowScope=null;await new Promise(resolve=>{guard.release=resolve;});}return result;};
}

(async()=>{
 const root=path.resolve(__dirname,'../..'),data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-registry-ui-'))),projectRoot=path.join(data,'project'),output=path.join(root,'output/playwright/skill-harness-registry');await fs.mkdir(output,{recursive:true});
 const pack=path.join(projectRoot,'.agents/harnesses/review-flow'),skill=path.join(projectRoot,'.agents/skills/explicit-guide');await fs.mkdir(pack,{recursive:true});await fs.mkdir(skill,{recursive:true});
 await fs.writeFile(path.join(pack,'HARNESS.md'),'---\nname: 项目评审流程\ndescription: 项目文件中的执行模板\n---\n');
 const {builtinHarnesses}=require(path.join(root,'dist/main/cowork/harness-validator.js'));
 const graph=structuredClone(builtinHarnesses()[0].versions.at(-1).graph);
 await fs.writeFile(path.join(pack,'harness.json'),JSON.stringify(graph));
 await fs.writeFile(path.join(skill,'SKILL.md'),'---\nname: explicit-guide\ndescription: 由用户明确选用的项目工作流\nmetadata:\n  tier: L1\n  policy-reason: Explicit user invocation\n---\nDo the requested work.\n');
 const env={...process.env,WORKDAY_DATA_DIR:data};for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const result={passed:false,checks:[]};let app,page;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:require('electron'),args:[root],env,timeout:30000},{mockHolidays:true,credentials:true},'('+prepare.toString()+')('+JSON.stringify(root)+')');
  for(let n=0;n<100&&!page;n++){for(const candidate of app.windows())if(await candidate.evaluate(()=>!!window.workday&&!window.workdayMenubar).catch(()=>false)){page=candidate;break;}if(!page)await new Promise(r=>setTimeout(r,50));}
  assert.ok(page);page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.getByRole('button',{name:'Home',exact:true}).waitFor();
  const call=async(op,input)=>page.evaluate(async({op,input})=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(JSON.stringify(r));return r.value;},{op,input});
  const project=await call('projects.save',{name:'Registry UI 项目',description:'隔离验收数据',directory:projectRoot});
  const source=await call('sources.save',{name:'UI model fixture',baseUrl:'https://model.invalid/v1',models:[{id:'fixture',name:'fixture',supportsTools:false}]});
  const projects=page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true});
  const composer=page.locator('.composer-footer');
  const projectPicker=composer.getByRole('combobox',{name:'所属项目'});
  const picker=composer.getByRole('combobox',{name:'选择工作流',exact:true});
  const catalog=page.getByRole('complementary',{name:'对话流程目录'});
  const projectFlow=catalog.getByRole('button',{name:/项目评审流程/});
  const openProjectDraft=async()=>{
   await projects.click();
   await page.getByRole('button',{name:'在'+project.name+'中新建聊天',exact:true}).click();
   // Finish the composer's own harness.list before delaying the viewer request.
   await picker.click();await page.getByRole('option',{name:/项目评审流程/}).waitFor();await page.keyboard.press('Escape');
  };
  const openGlobalFlows=async()=>{
   await projects.click();await selectDropdown(projectPicker,'');
   await openConversationFlows(page);
   await page.getByRole('heading',{name:'标准执行',exact:true}).waitFor();
   assert.equal(await projectFlow.count(),0);
  };
  const detail=page.locator('.harness-detail');
  const checkVersion=async label=>{
   const version=detail.locator('.harness-title').getByText(label,{exact:true});
   await version.waitFor();
   assert.equal(await detail.getByRole('combobox').count(),0,'Workflow versions must not be switchable');
   const title=await detail.locator('h2').boundingBox(),box=await version.boundingBox();
   assert.ok(title&&box&&box.x>=title.x+title.width&&Math.abs(box.y+box.height/2-title.y-title.height/2)<=2,'Keep the version beside the flow title');
  };
  await openProjectDraft();
  await openConversationFlows(page);
  assert.equal(await catalog.getByRole('combobox').count(),0);
  await projectFlow.click();
  await page.getByRole('heading',{name:'项目评审流程',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'编辑为草稿',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'停用',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'保存草稿',exact:true}).count(),0);assert.ok(await catalog.getByText(/项目文件/).count());assert.equal(await page.getByText(/v\d{10,}/).count(),0);
  for(const name of ['新建 Harness','复制新建','设为默认','发布版本','校验结构','结构试运行'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),0,'Viewer must not offer '+name);
  const checkInspector=async()=>{
   const details=page.locator('.harness-detail');
   assert.doesNotMatch(await details.textContent(),/工作预算|模型调用上限|工具调用上限|单节点往返上限|总时限/);
   assert.equal(await details.locator('.harness-properties :is(input,textarea,select)').count(),0,'Node properties must be static text');
  };
  await checkInspector();
  await checkVersion('当前文件版本');
  await page.screenshot({path:path.join(output,'project-harness.png')});result.checks.push('Project Harness auto discovery, source and static read-only viewer');
  await openGlobalFlows();
  await checkVersion('已发布 v2');
  await detail.getByRole('button',{name:'规划 节点 流程规划',exact:true}).waitFor();
  await openProjectDraft();
  await app.evaluate((_,scope)=>{globalThis.__registrySmoke.slowScope=scope;},project.id);
  await openConversationFlows(page);
  for(let i=0;i<100&&!await app.evaluate(()=>!!globalThis.__registrySmoke.release);i++)await new Promise(r=>setTimeout(r,20));
  assert.ok(await app.evaluate(()=>!!globalThis.__registrySmoke.release));
  assert.ok(await catalog.getByRole('status').isVisible(),'The delayed request must belong to the workflow viewer');
  await openGlobalFlows();
  await app.evaluate(()=>{globalThis.__registrySmoke.release();delete globalThis.__registrySmoke.release;});await page.waitForTimeout(100);
  assert.equal(await projectFlow.count(),0);result.checks.push('Late project catalog response cannot expose a previous scope');
  const publish=async input=>{const draft=await call('harness.saveDraft',input);await call('harness.validate',{id:draft.id});await call('harness.tryRun',{id:draft.id});return call('harness.publish',{id:draft.id,expectedVersion:draft.version});};
  let custom=await publish({name:'对话创建的流程',description:'隔离宿主配置变更',graph});
  await catalog.getByRole('button',{name:/对话创建的流程/}).click();await page.getByRole('heading',{name:'对话创建的流程',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'single-version.png')});
  await checkVersion('已发布 v1');
  graph.nodes.find(node=>node.type==='agent').label='更新后的作者';custom=await publish({id:custom.id,expectedVersion:custom.version,name:custom.name,description:custom.description,graph});
  await page.getByRole('button',{name:'Agent 节点 更新后的作者',exact:true}).waitFor();
  await checkVersion('已发布 v2');
  assert.equal(await detail.getByText('已发布 v1',{exact:true}).count(),0);
  assert.equal(await detail.getByRole('button',{name:'Agent 节点 作者',exact:true}).count(),0);
  await page.screenshot({path:path.join(output,'latest-version.png')});
  result.checks.push('Built-in and custom workflows show only the latest published graph and a static title label');

  await projects.click();await selectDropdown(projectPicker,project.id);await picker.click();await page.getByRole('option',{name:/项目评审流程/}).waitFor();await page.keyboard.press('Escape');
  await picker.click();await page.getByRole('option',{name:/对话创建的流程 · v2/}).waitFor();await page.keyboard.press('Escape');
  custom=await call('harness.archive',{id:custom.id,expectedVersion:custom.version,archived:true});await page.waitForTimeout(100);await picker.click();assert.equal(await page.getByRole('option',{name:/对话创建的流程/}).count(),0);await page.keyboard.press('Escape');
  custom=await call('harness.archive',{id:custom.id,expectedVersion:custom.version,archived:false});await picker.click();await page.getByRole('option',{name:/对话创建的流程 · v2/}).waitFor();await page.keyboard.press('Escape');result.checks.push('Composer Harness picker refreshes after create, archive and restore');
  await page.getByRole('button',{name:'添加上下文',exact:true}).click();await page.getByRole('menuitem',{name:'Skill',exact:true}).click();const modal=page.getByRole('dialog');await modal.getByRole('button',{name:/explicit-guide/}).click();await page.locator('.context-chip').filter({hasText:'explicit-guide'}).waitFor();await page.screenshot({path:path.join(output,'project-composer.png')});result.checks.push('Shared-width composer selects scoped Harness and explicitly invokes a discovered L1 Skill');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'模型',exact:true}).click();
  await page.locator('.source-select').filter({hasText:source.name}).click();
  await page.getByRole('button',{name:'编辑配置',exact:true}).click();const policy=page.getByLabel('模型 1 工具调用',{exact:true});assert.equal(await policy.inputValue(),'auto');await policy.selectOption('disabled');await page.getByRole('button',{name:'保存',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});const state=await call('state.get',{});assert.equal(state.sources.find(s=>s.id===source.id).models[0].toolPolicy,'disabled');await page.screenshot({path:path.join(output,'model-policy.png')});result.checks.push('Model source auto/disabled policy is visible and saves');
  const window=await app.browserWindow(page);
  const resize=async(width,height)=>{
   await window.evaluate((window,{width,height})=>{window.setMinimumSize(640,540);window.setContentSize(width,height);},{width,height});
   await page.waitForFunction(width=>innerWidth===width,width);
   const size={...await page.evaluate(()=>({width:innerWidth,height:innerHeight,scale:devicePixelRatio})),content:await window.evaluate(window=>window.getContentSize())};
   assert.equal(size.width,width);assert.deepEqual(size.content,[size.width,size.height]);return size;
  };
  result.normalViewport=await resize(1380,780);
  for(const theme of ['mono','dark']){
   await setFixtureTheme(page,theme);
   await openConversationFlows(page);await page.getByRole('button',{name:/对抗评审 内置模板/}).click();
   await page.getByRole('complementary',{name:'节点详情'}).getByText('第 2 轮',{exact:true}).waitFor();
   await checkInspector();
   await page.screenshot({path:path.join(output,'viewer-'+theme+'.png')});
  }
  result.narrowViewport=await resize(720,780);
  await checkVersion('已发布 v3');
  assert.ok(await page.locator('.harness-properties').isVisible());
  assert.equal(await catalog.getByRole('combobox').count(),0);
  const catalogBox=await catalog.boundingBox(),firstBox=await catalog.locator('.harness-catalog-item').first().boundingBox();
  assert.ok(Math.abs(catalogBox.y-firstBox.y)<=1,'Narrow catalog starts directly with workflows');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Narrow view must not overflow the window');
  await page.screenshot({path:path.join(output,'viewer-narrow.png')});
  await page.locator('.harness-properties').scrollIntoViewIfNeeded();await checkInspector();await page.screenshot({path:path.join(output,'viewer-narrow-details.png')});result.checks.push('Light and dark themes plus 720px window show only the static node inspector, with no execution limits');
  assert.deepEqual(errors,[]);result.guard=await app.evaluate(()=>({child:globalThis.__registrySmoke.child,network:globalThis.__registrySmoke.network,model:globalThis.__registrySmoke.model,credential:globalThis.__credentialFixture.credentialCalls,isolated:globalThis.__registryFixture.globalRootsDisabled}));assert.deepEqual(result.guard,{child:0,network:0,model:0,credential:0,isolated:true});result.passed=true;
 }catch(error){result.error=error.stack;if(page){result.snapshot=await page.locator('body').ariaSnapshot().catch(()=>null);await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});}throw error;}
 finally{if(app)await app.close();await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2)+'\n');await fs.rm(data,{recursive:true,force:true});}
 console.log(JSON.stringify({passed:result.passed,checks:result.checks,output}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
