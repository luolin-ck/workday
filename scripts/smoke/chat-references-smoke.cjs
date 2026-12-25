// Exercise the renderer and IPC with local synthetic history and a stubbed native chooser.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
function prepare(root){
 const guard=globalThis.__referenceGuard={blocked:[],picks:0};
 const deny=name=>()=>{guard.blocked.push(name);throw Error('Forbidden in reference fixture: '+name);};
 globalThis.fetch=deny('network');
 for(const protocol of ['node:http','node:https'])for(const method of ['get','request'])require(protocol)[method]=deny('network');
 const Service=require(root+'/dist/main/service.js').AppService,call=Service.prototype.call;
 Service.prototype.call=function(op,input){
  if(/^(chat\.(send|enqueue|retry|continue)|schedules\.run|sources\.(test|models)|context\.attachments\.pick)$/.test(op))return deny(op)();
  if(op==='conversations.create'&&input.title==='答复验证'){
   const {randomUUID}=require('node:crypto');
   return call.call(this,op,input).then(async chat=>{
    const base={conversationId:chat.id,requestId:randomUUID(),status:'complete',createdAt:new Date().toISOString()};
    const user={...base,id:randomUUID(),role:'user',content:'请整理合成记录'};
    const answer={...base,id:randomUUID(),role:'assistant',content:'会议纪要 · 最终答复'};
    const receipt={...base,id:randomUUID(),role:'tool',toolCallId:randomUUID(),content:'不得写入的回执'};
    await this.store.transaction(()=>{for(const msg of [user,answer,receipt])this.store.put('messages',msg);});
    return chat;
   });
  }
  return call.call(this,op,input);
 };
 require('electron').dialog.showOpenDialog=async options=>{
  if(options.filters?.[0]?.extensions?.join(',')!=='md,txt')throw Error('Expected the native reference picker');
  const selected=globalThis.__pickedReference;
  delete globalThis.__pickedReference;guard.picks++;
  return {canceled:!selected,filePaths:selected?[selected]:[]};
 };
}

(async()=>{
 const root=path.resolve(__dirname,'../..'),data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-capture-')));
 const output=path.resolve(process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/chat-references'));
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'missing')};
 for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
 let app,page;
 try{
  assert.deepEqual(await fs.readdir(data),[]);
  console.log('Fresh empty fixture directory',path.basename(data));
  app=await launchWithWeatherFixture(_electron,{executablePath:require('electron'),args:[root],env,timeout:30000},
   {mockHolidays:true,credentials:true},'('+prepare.toString()+')('+JSON.stringify(root)+')');
  page=await getMainFixturePage(app);page.setDefaultTimeout(6000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const win=await app.browserWindow(page),size=(x,y)=>win.evaluate((w,[width,height])=>w.setContentSize(width,height),[x,y]);
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=(op,input={})=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  const docs=()=>page.evaluate(async()=> (await window.workday.call('state.get',{})).value.knowledge.map(({id,name,content,category,projectId,version})=>({id,name,length:content.length,category,projectId,version})));
  const shot=async name=>{
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
   await page.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
  };
  const input=page.getByRole('textbox',{name:'消息输入',exact:true});
  const send=async(text,notice)=>{
   await input.fill(text);
   assert.ok(await button('发送消息').isEnabled(),'local request unavailable without a model: '+text);
   await input.press('Enter');
   await page.locator('.chat-feedback').filter({hasText:notice}).waitFor();
  };
  const choose=async(name,body)=>{
   const file=path.join(data,name);await fs.writeFile(file,body);
   await app.evaluate((_,file)=>{globalThis.__pickedReference=file;},file);
  };
  await size(1320,860);await setFixtureTheme(page,'mono','compact');
  const legacy=await call('knowledge.save',{projectId:null,name:'保留的旧资料',content:'不应重写'});
  const dir=path.join(data,'project');await fs.mkdir(dir);
  const project=await call('projects.save',{name:'春季计划',directory:dir,description:''});
  const personal=await call('conversations.create',{projectId:null,title:'个人对话',date:null,model:null});
  const scoped=await call('conversations.create',{projectId:project.id,title:'项目对话',date:null,model:null});
  await send('新建资料《周会纪要》：下周三验收。','会议记录');
  assert.equal(await input.inputValue(),'');await shot('home');
  await button('项目').click();await button(personal.title).click();
  await send('新建资料','正文');
  assert.equal((await docs()).length,2);
  await send('创建资料「个人备忘」：ZXCV_731','未分类');
  assert.match(await page.locator('.chat-feedback').innerText(),/不在项目中/);
  await shot('personal');
  await input.fill('@未分类');
  const unclassified=page.getByRole('listbox',{name:'上下文建议'}).getByRole('option');
  await unclassified.filter({hasText:'个人备忘'}).waitFor();
  assert.equal(await unclassified.filter({hasText:'周会纪要'}).count(),0);
  await input.press('Escape');await input.fill('');
  await choose('附件.txt','发票号码 111\n价税合计 10');
  await send('导入资料','财务资料');
  await send('导入资料','已取消');
  assert.equal((await docs()).length,4);
  await choose('无效.txt',Buffer.from([255]));
  await input.fill('导入资料');await button('发送消息').click();
  await page.getByRole('alert').filter({hasText:'UTF-8'}).waitFor();
  assert.equal(await input.inputValue(),'导入资料');
  await shot('invalid');await input.fill('');
  await button(scoped.title).click();
  await send('帮我创建资料《迭代要求》：项目计划按周验收。','项目资料');
  await choose('接口文档.md','会'.repeat(349525)+'\n');
  await send('请导入文件到我的资料','技术文档');
  assert.match(await page.locator('.chat-feedback').innerText(),/春季计划/);
  const items=await docs();assert.equal(items.length,6);
  assert.equal(items.find(d=>d.name==='接口文档.md').length,349526);
  assert.ok(items.filter(d=>['迭代要求','接口文档.md'].includes(d.name)).every(d=>d.projectId===project.id));
  assert.ok(items.filter(d=>!['迭代要求','接口文档.md'].includes(d.name)).every(d=>d.projectId===null));
  await input.fill('@技术文档');
  const list=page.getByRole('listbox',{name:'上下文建议'});
  await list.getByRole('option').filter({hasText:'接口文档.md'}).waitFor();
  assert.equal(await list.getByRole('option').filter({hasText:'个人备忘'}).count(),0);
  await input.press('Escape');await input.fill('');
  const openReferences=async()=>{
   await button('知识库').click();
   await page.getByRole('tab',{name:/^知识树\s*0$/,selected:true}).waitFor();
   await page.getByRole('tab',{name:/^我的资料\s*6$/}).click();
  };
  await openReferences();
  const panel=page.getByRole('tabpanel');
  const directory=panel.getByRole('navigation',{name:'项目资料'});
  const entries=directory.locator('.knowledge-leaf');
  const entry=name=>entries.filter({hasText:name});
  const reader=panel.getByRole('article');
  const search=directory.getByRole('textbox',{name:'搜索资料'});
  await entry(legacy.name).waitFor();
  for(const label of ['新建资料','导入文件','直接添加'])assert.equal(await button(label).count(),0);
  assert.equal(await panel.getByRole('combobox').count(),0);
  assert.equal(await entries.count(),6);
  await entry('迭代要求').click();
  await reader.getByText('项目计划按周验收。',{exact:true}).waitFor();
  await shot('library');
  assert.equal(await search.inputValue(),'');
  const snapshot=async()=>require('node:crypto').createHash('sha256').update(JSON.stringify((await call('state.get')).knowledge)).digest('hex');
  const initialSnapshot=await snapshot();
  // Record only whether events match the fixed synthetic input sequence.
  await search.evaluate(el=>{
   const expected=['不会命中的合成关键词','未分类','ZXCV_731','个人笔记','春季计划','项目资料'];
   globalThis.__filterCheck={count:0,ok:true};
   el.addEventListener('input',()=>{
    const check=globalThis.__filterCheck;
    if(el.value!==expected[check.count++])check.ok=false;
   });
  });
  await search.fill('不会命中的合成关键词');
  await panel.getByText('没有匹配的资料',{exact:true}).waitFor();
  assert.equal(await entries.count(),0);
  await panel.getByRole('button',{name:'清除搜索'}).click();
  assert.equal(await search.inputValue(),'');
  assert.equal(await entries.count(),6);
  await search.fill('未分类');assert.equal(await entries.count(),2);
  await search.press('Escape');
  assert.equal(await search.inputValue(),'');
  assert.equal(await entries.count(),6);
  await search.fill('ZXCV_731');
  assert.equal(await entries.count(),1);
  assert.equal(await snapshot(),initialSnapshot);
  await reader.getByRole('heading',{name:'个人备忘'}).waitFor();
  await reader.getByRole('button',{name:'编辑'}).click();
  const editor=page.getByRole('dialog');
  await editor.getByRole('textbox',{name:'资料分类'}).fill('个人笔记');
  await shot('correct');
  await editor.getByRole('button',{name:'保存',exact:true}).click();await editor.waitFor({state:'hidden'});
  const editedSnapshot=await snapshot();
  assert.notEqual(editedSnapshot,initialSnapshot);
  assert.equal(await search.inputValue(),'ZXCV_731');
  await search.fill('个人笔记');assert.equal(await entries.count(),1);
  await search.fill(project.name);assert.equal(await entries.count(),2);
  await search.fill('项目资料');await entry('迭代要求').waitFor();
  assert.equal(await entries.count(),1);
  await reader.getByRole('heading',{name:'迭代要求'}).waitFor();
  assert.equal(await snapshot(),editedSnapshot);
  assert.deepEqual(await page.evaluate(()=>globalThis.__filterCheck),{count:6,ok:true});
  console.log('All six expected search inputs matched. No knowledge data or versions changed during searching.');
  await size(660,620);
  await shot('narrow');
  await reader.getByRole('button',{name:'插入当前对话'}).click();
  await button('移除上下文 迭代要求').waitFor();await shot('reference');
  assert.equal(await snapshot(),editedSnapshot);
  await setFixtureTheme(page,'dark','standard');
  await openReferences();await entry('个人备忘').waitFor();
  await shot('dark-narrow');
  assert.ok(await directory.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const state=await call('state.get');
  assert.deepEqual(state.knowledge.find(d=>d.id===legacy.id),legacy);
  assert.equal(state.knowledge.find(d=>d.name==='个人备忘').category,'个人笔记');
  assert.equal(state.knowledge.find(d=>d.name==='个人备忘').projectId,null);
  assert.equal(state.schedules.length,0);assert.equal(state.distillations.length,0);
  await size(1320,860);
  const checkChat=await call('conversations.create',{projectId:null,title:'答复验证',date:null,model:null});
  await button('项目').click();await button(checkChat.title).click();
  await page.getByText('会议纪要 · 最终答复',{exact:true}).first().waitFor();
  const history=await call('conversations.history',{id:checkChat.id});
  assert.deepEqual(history.map(m=>m.role),['user','assistant','tool']);
  for(const text of ['https://example.org/新建资料：测试','新建资料 如何操作：要先选项目吗？','新建资料 功能：能用吗？']){
   await input.fill(text);
   assert.equal(await button('发送消息').isEnabled(),false);
   await input.press('Enter');
  }
  await send('把这个文件保存到我的资料','已取消');
  assert.equal(await snapshot(),editedSnapshot);
  await send('把上一条回复保存到我的资料','已保存到');
  const afterReply=(await call('state.get')).knowledge;
  assert.equal(afterReply.length,7);
  assert.deepEqual(afterReply.filter(d=>!state.knowledge.some(s=>s.id===d.id)).map(d=>d.content),['会议纪要 · 最终答复']);
  assert.deepEqual(await call('conversations.history',{id:checkChat.id}),history);
  console.log('No writes on bare URL, questions or cancelled file pointer. Only the final assistant text saved, chat history unchanged.');
  const guard=await app.evaluate(()=>globalThis.__referenceGuard);
  assert.deepEqual(guard,{blocked:[],picks:5});assert.deepEqual(errors,[]);
  console.log('OK. Home, personal and project chats. Native md/txt picker, full 1 MiB, cancellation and invalid UTF-8. Classification, fallback, correction, scoped @ lookup and citation. Old data intact.',guard);
 }catch(error){if(page)await page.screenshot({path:path.join(output,'failure.png'),scale:'css'});throw error;}
 finally{if(app)await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
