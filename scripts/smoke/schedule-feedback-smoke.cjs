// Exercise the real service, scheduler and renderer with a gated synthetic workflow.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
const {publishPickerWorkflow,selectDropdown}=require('../fixtures/model-picker-fixture.cjs');
function prepare(root){
 const blocked=()=>{throw Error('External requests are forbidden in the scheduler fixture');};
 globalThis.fetch=blocked;
 require('electron').net.fetch=blocked;
 for(const protocol of ['node:http','node:https'])for(const method of ['get','request'])require(protocol)[method]=blocked;
 const {AppError}=require(root+'/dist/main/validation.js');
 const {memoryInstructions}=require(root+'/dist/main/cowork/knowledge-memory.js');
 const adapter=require(root+'/dist/main/chat/model-adapter.js');
 globalThis.__scheduleTurns=0;
 adapter.runModelTurn=async input=>{
  if(input.instructions===memoryInstructions)return {text:'[]',calls:[],nativeOutput:[]};
  if(input.route.modelId!=='fixture')throw Error('Unexpected schedule model');
  // The native author must explicitly load its entry skill before replying.
  if(input.tools.length===1&&input.tools[0].name==='workday_skill_read'){
   const tool=input.tools[0],skillId=tool.parameters.properties.skillId.enum[0];
   const call={id:require('node:crypto').randomUUID(),name:tool.name,arguments:JSON.stringify({skillId,path:'SKILL.md'})};
   return {text:'',calls:[call],nativeOutput:[{type:'function_call',call_id:call.id,name:call.name,arguments:call.arguments}]};
  }
  globalThis.__scheduleTurns++;
  await new Promise((resolve,reject)=>{
   globalThis.__finishRun=fail=>{
    delete globalThis.__finishRun;
    if(fail)reject(new AppError('REMOTE','测试服务已离线'));
    else resolve();
   };
  });
  const text='合成检查已完成。';
  await input.onDelta?.(text);
  return {text,calls:[],nativeOutput:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]};
 };
 // Seed a historical binding directly in this process's temporary database. New saves reject it.
 const {AppService}=require(root+'/dist/main/service.js');
 const call=AppService.prototype.call;
 AppService.prototype.call=function(...args){
  globalThis.__scheduleService=this;
  return call.apply(this,args);
 };
}
(async()=>{
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const root=exe?path.resolve(path.dirname(exe),'../Resources/app'):path.resolve('.');
 const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-schedule-feedback-'));
 const output=path.resolve('output/playwright/schedule-feedback');
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/schedule-test'};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 const app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},
  {mockHolidays:true,credentials:true},'('+prepare.toString()+')('+JSON.stringify(root)+')');
 let page;
 try{
  page=await getMainFixturePage(app);page.setDefaultTimeout(6000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=(op,p={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,p]);
  const flow=await publishPickerWorkflow(call);
  const harness={id:flow.id,version:flow.versions[0].version,hash:flow.versions[0].hash};
  const source=await call('sources.save',{name:'合成模型源',baseUrl:'https://schedule.invalid/v1',models:[{id:'fixture',name:'合成模型',supportsTools:false}]});
  const model={sourceId:source.id,modelId:'fixture'};
  await call('settings.defaultModel',{model});
  const schedule=await call('schedules.save',{name:'每周工作检查',prompt:'请回复一条测试结果。',projectId:null,harness,model,enabled:false,
   context:{date:null,taskIds:[],knowledgeRefs:[],mcpRefs:[],skillRef:null},spec:{kind:'daily',time:'09:15',timezone:'America/Los_Angeles'}});
  const win=await app.browserWindow(page);
  for(const [theme,width,failed] of [['mono',1450,false],['dark',660,true]]){
   await setFixtureTheme(page,theme,failed?'standard':'compact');await win.evaluate((w,width)=>w.setContentSize(width,620),width);
   await button('定时任务').click();await button('立即运行').click();
   await button('执行中…').first().waitFor();
   await button('运行记录').click();
   const first=page.locator('.run-log').first();
   await first.getByText('执行中',{exact:true}).waitFor();
   await app.evaluate(async(_,fail)=>{
    for(let i=0;i<100&&!globalThis.__finishRun;i++)await new Promise(r=>setTimeout(r,25));
    globalThis.__finishRun(fail);
   },failed);
   await first.getByText(failed?'失败':'成功',{exact:true}).waitFor();
   assert.ok((await page.getByRole('dialog').innerText()).includes('America/Los_Angeles'));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
   await page.screenshot({path:path.join(output,theme+'-logs.png')});
   await button('关闭对话框').click();
   await page.getByRole('dialog').waitFor({state:'hidden'});
   const receipt=page.locator('.agenda-receipt');
   assert.match(await receipt.innerText(),failed?/测试服务已离线/:/成功/);
   await receipt.getByRole('button',{name:'查看结果'}).waitFor();
   await page.screenshot({path:path.join(output,theme+'-receipt.png')});
   console.log(theme,width,'live history and receipt',failed?'error':'success');
  }
  const legacy={...schedule,id:require('node:crypto').randomUUID(),name:'旧任务',prompt:'保留原有提示词',
   harness:{id:'9f769e41-48db-490f-bfc7-1bb01d914465',version:1,hash:'a'.repeat(64)},
   model:{sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'}};
  const record={id:require('node:crypto').randomUUID(),scheduleId:legacy.id,model:legacy.model,status:'success',error:null,
   triggerType:'auto',triggerId:null,conversationId:null,scheduledFor:schedule.createdAt,startedAt:schedule.createdAt,endedAt:schedule.createdAt};
  await app.evaluate(async(_,{legacy,record})=>{
   const service=globalThis.__scheduleService;
   await service.change(()=>{service.store.put('schedules',legacy);service.store.put('runs',record);});
  },{legacy,record});
  const row=page.getByRole('listitem').filter({has:button('查看 旧任务')});
  await row.getByText('工作流已停用',{exact:true}).waitFor();
  for(const label of ['立即运行','启用'])assert.ok(await row.getByRole('button',{name:label,exact:true}).isDisabled());
  await row.getByRole('button',{name:'运行记录'}).click();
  await page.locator('.run-log').getByText('成功',{exact:true}).waitFor();
  await button('关闭对话框').click();
  const modal=page.getByRole('dialog');
  await modal.waitFor({state:'hidden'});
  await button('查看 旧任务').click();
  await page.getByText(legacy.prompt,{exact:true}).waitFor();
  assert.ok(await button('立即运行').isDisabled());
  await button('更多操作 旧任务').click();
  const enable=page.getByRole('menuitem',{name:'启用',exact:true});
  await enable.waitFor();
  assert.ok(await enable.isDisabled()||await enable.getAttribute('data-disabled')!==null);
  await page.keyboard.press('Escape');
  await page.screenshot({path:path.join(output,'retired-details.png')});
  await button('编辑绑定').click();
  const modelPicker=modal.getByRole('combobox',{name:'选择模型与模型源'});
  const flowPicker=modal.getByRole('combobox',{name:'选择工作流'});
  await modelPicker.waitFor();
  assert.equal(await modelPicker.inputValue(),'');
  assert.equal(await flowPicker.inputValue(),'');
  assert.equal(await modal.locator('textarea').inputValue(),legacy.prompt);
  for(const label of ['保存为暂停','检查并启用'])assert.ok(await button(label).isDisabled());
  await page.screenshot({path:path.join(output,'retired-editor.png')});
  await selectDropdown(modelPicker,JSON.stringify([model.sourceId,model.modelId]));
  for(const label of ['保存为暂停','检查并启用'])assert.ok(await button(label).isDisabled());
  await selectDropdown(flowPicker,JSON.stringify([harness.id,harness.version,harness.hash]));
  await button('保存为暂停').click();
  await modal.waitFor({state:'hidden'});
  const rebound=(await call('state.get')).schedules.find(s=>s.id===legacy.id);
  assert.equal(rebound.enabled,false);
  assert.equal(rebound.prompt,legacy.prompt);
  assert.deepEqual(rebound.harness,harness);
  assert.deepEqual(rebound.model,model);
  assert.deepEqual(await call('schedules.runs',{id:legacy.id}),[record]);
  assert.equal(await app.evaluate(()=>globalThis.__scheduleTurns),2);
  // Scheduled runs used the same bindings in their result conversations.
  const chat=await call('conversations.create',{projectId:null,title:'历史任务对话',date:null,model});
  await app.evaluate(async(_,{chat,harness})=>{
   const service=globalThis.__scheduleService;
   await service.change(()=>service.store.put('conversations',{...chat,harness}));
  },{chat,harness:legacy.harness});
  await win.evaluate(w=>w.setContentSize(1450,820));
  await button('项目').click();
  await button(chat.title).click();
  const message=page.getByRole('textbox',{name:'消息输入',exact:true});
  await message.fill('测试输入');
  const notice=page.getByText(/原工作流已停用/);
  await notice.waitFor();
  assert.ok(await button('发送消息').isDisabled());
  await page.screenshot({path:path.join(output,'retired-chat.png'),scale:'css'});
  await selectDropdown(page.getByRole('combobox',{name:'选择工作流'}),'');
  await notice.waitFor({state:'hidden'});
  assert.ok(await button('发送消息').isEnabled());
  assert.equal(await message.inputValue(),'测试输入');
  assert.deepEqual((await call('state.get')).conversations.find(c=>c.id===chat.id).harness,legacy.harness);
  assert.equal(await app.evaluate(()=>globalThis.__scheduleTurns),2);
  console.log('Retired result chat requires reselection, preserves the draft and does not run or mutate on selection.');
  console.log('Retired schedule blocked, preserved history and prompt, required explicit model and workflow selection; saved paused.');
 }catch(error){if(page)await page.screenshot({path:path.join(output,'failure.png')});throw error;}
 finally{await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
