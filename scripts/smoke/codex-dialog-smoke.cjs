const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const { _electron }=require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');

const markers={
  first:'WD_FIRST_7291', firstReply:'FIRST_REPLY_2984', next:'WD_AFTER_RESTART_3948', nextReply:'THREAD_RESTORED_9830',
  stop:'WD_INTERRUPT_7293', partial:'正在处理模拟中断', read:'WD_PROJECT_READ_1948', file:'PROJECT_FILE_OK_4602',
  denied:'WD_DENIED_7094', fresh:'WD_FRESH_8387'
};
const contains=(value,needle)=>JSON.stringify(value).includes(needle);

async function main(){
  const root=path.resolve(__dirname,'../..');
  const data=await fs.mkdtemp('/private/tmp/workday-codex-smoke-');
  const projectDir=path.join(data,'fixture-project');
  await fs.mkdir(projectDir);
  await fs.writeFile(path.join(projectDir,'proof.txt'),markers.file);
  const executablePath=process.env.WORKDAY_ELECTRON_EXECUTABLE || require('electron');
  const packaged=!!process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output=process.env.WORKDAY_SMOKE_OUTPUT || path.join(root,'output/playwright/codex-dialog',packaged?'stage':'source');
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
  const checks=[], violations=[];
  const mock=createMockServer({respond:({body,user})=>{
    const roleContains=(role,marker)=>body.input.some(item=>item.role===role && contains(item.content,marker));
    if(user.includes(markers.fresh))return {text:roleContains('user',markers.first)?'BAD_CROSSED_THREADS':'ISOLATED_OK'};
    if(user.includes(markers.denied))return {tool:{id:'call_blocked_probe',name:'exec_command',args:{cmd:'printf harmless-fixture'}}};
    if(user.includes(markers.read)){
      const item=body.input.find(x=>x.type==='function_call_output' && x.call_id==='call_read_probe');
      if(item)return {text:contains(item.output,markers.file)?'TOOL_OUTPUT_VERIFIED':'BAD_TOOL_OUTPUT'};
      return {tool:{id:'call_read_probe',name:'workday_tool',args:{name:'workday_project',argumentsJson:JSON.stringify({source:'local',operation:'read',path:'proof.txt'})}}};
    }
    if(user.includes(markers.stop))return {text:markers.partial,hold:true,delay:15};
    if(user.includes(markers.next))return {text:roleContains('user',markers.first)&&roleContains('assistant',markers.firstReply)?markers.nextReply:'BAD_MISSING_PRIOR_TURN'};
    if(user.includes(markers.first))return {text:markers.firstReply,delay:15};
    violations.push('unexpected upstream input');
    return {error:422};
  }});
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  let app,page;
  async function start(){
    app=await launchWithWeatherFixture(_electron,{executablePath,args:packaged?[]:[root],env,timeout:45000},{mockHolidays:true});
    page=await app.firstWindow(); page.setDefaultTimeout(18000);
    page.on('pageerror',e=>violations.push(e.message));
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    await page.evaluate(()=>{window.__workdayProbeEvents=[];window.workday.subscribe(e=>{
      if(e.type!=='stateChanged')window.__workdayProbeEvents.push({type:e.type,id:e.requestId,text:e.text});
    });});
  }
  async function call(op,input){
    const result=await page.evaluate(({op,input})=>window.workday.call(op,input),{op,input});
    assert.equal(result.ok,true,op+' '+JSON.stringify(result.error || null));return result.value;
  }
  async function openChat(chat){
    await page.getByRole('button',{name:'项目',exact:true}).click();
    await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
    await page.getByRole('log',{name:'对话记录',exact:true}).waitFor();
  }
  async function send(text){
    await page.getByRole('textbox',{name:'消息输入',exact:true}).fill(text);
    await page.getByRole('button',{name:'发送消息',exact:true}).click();
  }
  async function savedThread(id){
    const SQL=await require('sql.js')({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')});
    const db=new SQL.Database(await fs.readFile(path.join(data,'workday.sqlite')));
    try{
      const row=db.exec('SELECT payload FROM conversations WHERE id=?',[id])[0]?.values[0]?.[0];
      const thread=row && JSON.parse(row).codexThread?.id;
      assert.equal(typeof thread,'string','isolated database has a saved engine thread');
      return thread;
    }finally{db.close();}
  }
  async function waitForReply(chatId,text,wanted='complete'){
    const end=Date.now()+35000;
    let last;
    while(Date.now()<end){
      const history=await call('conversations.history',{id:chatId});
      const u=history.find(m=>m.role==='user'&&m.content===text);
      last=u&&history.find(m=>m.role==='assistant'&&m.requestId===u.requestId);
      if(last && last.status===wanted)return last;
      if(last && last.status!=='running')throw Error(text+' ended '+last.status+': '+(last.error || last.content).slice(0,280));
      await new Promise(r=>setTimeout(r,65));
    }
    throw Error('Reply timed out '+text+' '+JSON.stringify(last && {status:last.status,error:last.error}));
  }
  try{
    await start();
    const source=await call('sources.save',{name:'SDK isolation fixture',baseUrl:'http://127.0.0.1:'+mock.server.address().port+'/v1',models:[{id:'workday-mock',name:'本地假模型',supportsTools:true}]});
    const model={sourceId:source.id,modelId:'workday-mock'};
    await call('settings.defaultModel',{model});
    const project=await call('projects.save',{name:'对话测试项目',description:'隔离的合成目录',directory:projectDir});
    const chat=await call('conversations.create',{projectId:project.id,date:null,model,title:'Codex 正常入口测试'});
    await openChat(chat);
    await send(markers.first);
    const first=await waitForReply(chat.id,markers.first);
    assert.equal(first.content,markers.firstReply);
    const streamed=await page.evaluate(id=>window.__workdayProbeEvents.filter(e=>e.id===id),first.requestId);
    assert(streamed.some(e=>e.type==='chatDelta'));
    assert(streamed.findIndex(e=>e.type==='chatDelta')<streamed.findIndex(e=>e.type==='chatDone'));
    assert.equal(await page.locator('article[data-message-id="'+first.id+'"] .message-content').innerText(),markers.firstReply);
    checks.push('WorkDay composer streamed a real Codex turn into the rendered transcript');
    const bound=await savedThread(chat.id);
    await app.close();app=null;
    await start();await openChat(chat);
    await send(markers.next);
    assert.equal((await waitForReply(chat.id,markers.next)).content,markers.nextReply);
    assert.equal(await savedThread(chat.id),bound);
    checks.push('Electron restart restored the same thread; second provider input contained both prior messages');
    await send(markers.stop);
    await page.locator('article.assistant .message-content').getByText(markers.partial,{exact:false}).waitFor();
    await page.getByRole('button',{name:'停止',exact:true}).click();
    const stopped=await waitForReply(chat.id,markers.stop,'cancelled');
    assert(stopped.content.includes(markers.partial));
    checks.push('Stop while the stream was open preserved visible text and settled the running turn');
    await send(markers.read);
    assert.equal((await waitForReply(chat.id,markers.read)).content,'TOOL_OUTPUT_VERIFIED');
    const history=await call('conversations.history',{id:chat.id});
    assert(history.some(m=>m.role==='tool'&&contains(m.content,markers.file)));
    checks.push('A permitted scoped WorkDay project read reached the fake model through a dynamic tool roundtrip');
    await send(markers.denied);
    const blocked=await waitForReply(chat.id,markers.denied,'failed');
    assert.match(blocked.error,/工具|授权|权限/);
    assert(!mock.requests.some(r=>Array.isArray(r.body.input)&&r.body.input.some(item=>item.type==='function_call_output'&&item.call_id==='call_blocked_probe')));
    checks.push('An unadvertised native shell call was rejected without a tool result');
    const fresh=await call('conversations.create',{projectId:null,date:null,model,title:'独立线程'});
    await openChat(fresh);await send(markers.fresh);
    assert.equal((await waitForReply(fresh.id,markers.fresh)).content,'ISOLATED_OK');
    checks.push('A different new conversation did not inherit historical model input');
    assert(mock.requests.every(r=>r.url==='/v1/responses'&&r.body.model==='workday-mock'));
    assert.deepEqual(violations,[]);
    await page.screenshot({path:path.join(output,'verified-window.png')});
    const result={passed:true,packaged,realElectron:true,realCodex:true,syntheticProvider:true,personalStoreUsed:false,checks,requests:mock.requests.length};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } catch(error){
    await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({error:String(error),checks,violations,requestCount:mock.requests.length},null,2));
    if(page)await page.screenshot({path:path.join(output,'failure.png'),timeout:1500}).catch(()=>{});
    throw error;
  } finally{
    if(app)await app.close().catch(()=>{});
    mock.server.closeAllConnections();await new Promise(r=>mock.server.close(r));
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
