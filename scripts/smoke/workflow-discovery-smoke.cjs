const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');

function prepare(root){
 const log=globalThis.__workflowLog={blocked:[],lookups:[],sent:[],links:[]};
 const deny=name=>()=>{log.blocked.push(name);throw Error('Blocked '+name);};
 globalThis.fetch=deny('fetch');
 for(const protocol of ['node:http','node:https'])for(const method of ['get','request'])require(protocol)[method]=deny('network');
 require('electron').shell.openExternal=async url=>{log.links.push(url);};
 const Service=require(root+'/dist/main/service.js').AppService,call=Service.prototype.call;
 Service.prototype.call=async function(op,p){
  if(op==='harness.discover')log.lookups.push(Object.keys(p).sort());
  if(op==='chat.send'){
   const {AppError}=require(root+'/dist/main/validation.js');
   if(!/^[a-f0-9]{64}$/.test(p.discoveryRouteHash))return deny('missing pin')();
   log.sent.push({harness:p.harness,text:p.text});
   if(!globalThis.__runSynthetic)throw new AppError('FIXTURE','测试已截获发送');
   globalThis.__runSynthetic=false;
   this.runChat=async turn=>{
    // Mirror tests/fixtures/codex-turn.ts for the built-in read-only bootstrap.
    if(turn.tools.length===1&&turn.tools[0].name==='workday_skill_read'){
     const skillId=turn.tools[0].parameters?.properties?.skillId?.enum?.[0];
     if(!skillId)return deny('unknown bootstrap')();
     const call={id:require('node:crypto').randomUUID(),name:'workday_skill_read',arguments:JSON.stringify({skillId,path:'SKILL.md'})};
     return {text:'',calls:[call],nativeOutput:[{type:'function_call',call_id:call.id,name:call.name,arguments:call.arguments}]};
    }
    const text='工作流已完成合成测试';
    await turn.onDelta?.(text);
    return {text,calls:[],nativeOutput:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]};
   };
  }
  if(/^(chat\.(enqueue|retry|continue)|sources\.(test|models)|schedules\.run|plugins\.install|skills\.externalConfirm)$/.test(op))return deny(op)();
  return call.call(this,op,p);
 };
}
(async()=>{
 const root=path.resolve(__dirname,'../..'),data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-flow-')));
 const output=path.resolve(process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/workflow-discovery'));
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'missing')};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 let app,page;
 try{
  assert.deepEqual(await fs.readdir(data),[]);
  app=await launchWithWeatherFixture(_electron,{executablePath:require('electron'),args:[root],env,timeout:30000},
   {mockHolidays:true,credentials:true},'('+prepare.toString()+')('+JSON.stringify(root)+')');
  page=await getMainFixturePage(app);page.setDefaultTimeout(5000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const log=()=>app.evaluate(()=>globalThis.__workflowLog);
  const win=await app.browserWindow(page),size=(x,y)=>win.evaluate((w,[width,height])=>w.setContentSize(width,height),[x,y]);
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=(op,input={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  const panel=page.getByRole('region',{name:'工作流发现'});
  const input=page.getByRole('textbox',{name:'消息输入',exact:true});
  const submit=async text=>{await input.fill(text);assert.ok(await button('发送消息').isEnabled(),text);await input.press('Enter');};
  const shot=async name=>{
   const rows=await panel.locator('.workflow-result').evaluateAll(list=>list.map(row=>[row.firstElementChild.getBoundingClientRect().left,row.lastElementChild.getBoundingClientRect().right,row.scrollWidth-row.clientWidth]));
   assert.ok(rows.length&&rows.every(([left,right,overflow])=>Math.abs(left-rows[0][0])<=1&&Math.abs(right-rows[0][1])<=1&&overflow<=1),JSON.stringify(rows));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
   assert.ok(await button('发送消息').evaluate(b=>{const r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.bottom-3)?.closest('button')===b;}),'send control clipped');
   await page.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
  };
  await size(1250,860);await setFixtureTheme(page,'mono','compact');
  await page.context().setOffline(true);
  await submit('查找工作流');
  await panel.getByText(/请先选择对话模型/).first().waitFor();
  assert.ok(await panel.getByRole('button',{name:'加载',exact:true}).first().isDisabled());
  assert.equal(await panel.getByRole('button',{name:'当前离线'}).count(),2);
  await shot('offline');
  await page.context().setOffline(false);
  await panel.getByRole('button',{name:'查看原站'}).first().waitFor();
  await button('关闭结果').click();
  const s=await call('sources.save',{name:'合成模型源',baseUrl:'https://model.invalid/v1',models:[{id:'local',name:'合成模型',supportsTools:true}]});
  await call('settings.defaultModel',{model:{sourceId:s.id,modelId:'local'}});
  // The catalog only exposes the latest graph. Use the built-in fixtures for both revisions.
  const [standard]=require(path.join(root,'dist/main/cowork/harness-validator.js')).builtinHarnesses();
  async function publish(name,prior){
   const d=await call('harness.saveDraft',{name,description:'合成',graph:standard.versions[prior?1:0].graph,...(prior?{id:prior.id,expectedVersion:prior.version}:{})});
   await call('harness.validate',{id:d.id});await call('harness.tryRun',{id:d.id});
   return call('harness.publish',{id:d.id,expectedVersion:d.version});
  }
  const notes=await publish('会议纪要');
  await setFixtureTheme(page,'dark','standard');await size(740,740);
  const task='请整理会议纪要：合成会议材料 PRIVATE';
  await submit(task);await button('撤销加载').waitFor();
  assert.equal(await input.inputValue(),task);
  assert.match(await panel.innerText(),/会议纪要/);
  assert.match(await panel.innerText(),new RegExp(notes.versions[0].hash.slice(0,10)));
  assert.deepEqual((await log()).sent,[]);await shot('task');
  await button('撤销加载').click();
  await submit('加载工作流 标准执行');await button('撤销加载').waitFor();
  await submit('加载工作流 会议纪要');await button('替换').waitFor();
  assert.match(await panel.innerText(),/保留/);
  await button('替换').click();await panel.getByText(/已加载.*会议纪要/).waitFor();
  await button('撤销加载').click();
  await input.click();
  const picker=page.getByRole('combobox',{name:'选择工作流'});
  assert.match(await picker.inputValue(),/标准执行/);
  await submit('查找工作流');
  await button('刷新结果').click();await panel.getByText(/AI agent chat/).waitFor();
  await button('关闭结果').click();await input.click();
  await picker.click();await page.getByRole('option',{name:'普通聊天'}).click();
  await submit('加载工作流 会议纪要');await button('替换').waitFor();
  await button('关闭结果').click();
  await publish('会议纪要');
  await submit(task);await panel.getByText(/选择/).first().waitFor();
  assert.equal(await panel.locator('.workflow-result').count(),2);
  assert.equal(await button('撤销加载').count(),0);
  await shot('ambiguous');
  await button('关闭结果').click();
  await submit('查找工作流 聊天');await panel.getByText(/AI agent chat/).waitFor();
  assert.equal(await panel.getByRole('button',{name:'查看原站'}).count(),2);
  assert.equal(await panel.getByRole('button',{name:/加载|替换/}).count(),0);
  assert.match(await panel.innerText(),/未兼容/);
  assert.deepEqual((await log()).links,[]);
  await shot('external');
  await panel.getByRole('button',{name:'查看原站'}).first().click();
  await button('关闭结果').click();
  await submit('查找工作流 '+notes.id);await button('替换').click();await button('撤销加载').waitFor();
  const updated=await publish('会议纪要',notes);
  await picker.and(page.locator('[value="会议纪要 · v2"]')).waitFor();
  await submit('合成任务');await page.getByRole('alert').filter({hasText:'测试已截获发送'}).waitFor();
  const snapshot=await log();
  assert.deepEqual(snapshot.sent,[{text:'合成任务',harness:{id:notes.id,version:2,hash:updated.versions[0].hash}}]);
  await call('harness.archive',{id:notes.id,expectedVersion:updated.version,archived:true});
  await submit('合成任务');await page.getByRole('alert').filter({hasText:/版本/}).waitFor();
  assert.deepEqual((await log()).sent,snapshot.sent);
  assert.deepEqual(snapshot.links,['https://n8n.io/workflows/1954-ai-agent-chat/']);
  assert.ok(snapshot.lookups.every(keys=>keys.every(k=>['conversationId','projectId','model','ref'].includes(k))));
  await button('撤销加载').click();
  await call('knowledge.setAutoMemory',{enabled:false});
  const weekly=await publish('周报');
  await call('conversations.create',{projectId:null,title:'合成新对话',date:null,model:{sourceId:s.id,modelId:'local'}});
  await size(1250,860);
  await button('项目').click();await button('合成新对话').click();
  await submit('请生成周报：合成任务材料');await panel.getByText(/已加载.*周报/).waitFor();
  assert.deepEqual((await log()).sent,snapshot.sent);
  await app.evaluate(()=>{globalThis.__runSynthetic=true;});
  await button('发送消息').click();
  await page.getByText('工作流已完成合成测试',{exact:true}).first().waitFor();
  const chat=(await call('state.get')).conversations.find(c=>c.title==='合成新对话');
  const expected={id:weekly.id,version:1,hash:weekly.versions[0].hash};
  assert.deepEqual(chat.harness,expected);
  await page.waitForFunction(async conversationId=>{
   const result=await window.workday.call('work.list',{conversationId});
   return result.ok&&['completed','failed','stopped'].includes(result.value[0]?.status);
  },chat.id);
  const [work]=await call('work.list',{conversationId:chat.id});
  assert.deepEqual(work.harness.ref,expected);
  assert.equal(work.goal,'请生成周报：合成任务材料');
  assert.equal(work.status,'completed');
  console.log('Explicit second submit reached native chat.send and completed a pinned work session with a synthetic model adapter.');
  assert.deepEqual((await log()).blocked,[]);assert.deepEqual(errors,[]);
  console.log('OK. Offline, dependencies, natural task, exact pin, undo, protected choices, duplicate, external-only, version change and archive. Browser opening and initial send intercepted. Both themes, aligned rows. No network.');
 }catch(error){if(page)await page.screenshot({path:path.join(output,'failure.png'),scale:'css'});throw error;}
 finally{if(app)await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
