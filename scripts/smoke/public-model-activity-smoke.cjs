const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

// This subprocess speaks only the app-server frames needed by the fixture. It never opens a model connection.
function syntheticServer(){
 const fs=require('node:fs');
 const send=frame=>process.stdout.write(JSON.stringify(frame)+'\n');
 const event=(method,p={})=>send({method,params:{threadId:'thread',turnId:'turn',...p}});
 const item=(when,type,id,extra={})=>event('item/'+when,{item:{type,id,...extra}});
 let haveReceipt=false;
 require('node:readline').createInterface({input:process.stdin}).on('line',async line=>{
  const {id,method,params}=JSON.parse(line);
  if(id==null)return;
  if(method==='initialize')return send({id,result:{}});
  if(method==='config/read')return send({id,result:{config:{}}});
  if(method==='thread/start')return send({id,result:{thread:{id:'thread'}}});
  if(method==='thread/inject_items'){
   haveReceipt=params.items.some(i=>i.type==='function_call_output'&&i.call_id==='time-call');
   return send({id,result:{}});
  }
  if(method!=='turn/start')throw Error('Unexpected fixture method '+method);
  send({id,result:{turn:{id:'turn'}}});
  if(JSON.stringify(params.input).includes('中断')){
   item('started','contextCompaction','interrupt');
   return event('turn/completed',{turn:{id:'turn',status:'failed',error:{message:'PRIVATE_DIAGNOSTIC'}}});
  }
  if(haveReceipt){
   item('started','agentMessage','answer',{phase:'final_answer',text:''});
   event('item/agentMessage/delta',{itemId:'answer',delta:'已经核对本地时间。'});
   item('completed','agentMessage','answer',{phase:'final_answer',text:'已经核对本地时间。'});
   return event('turn/completed',{turn:{id:'turn',status:'completed'}});
  }
  item('started','agentMessage','note',{phase:'commentary',text:''});
  event('item/agentMessage/delta',{itemId:'note',delta:'我会先核对本地时间，再整理结果。'});
  item('completed','agentMessage','note',{phase:'commentary',text:'我会先核对本地时间，再整理结果。'});
  event('item/reasoning/textDelta',{itemId:'r',delta:'PRIVATE_REASONING'});
  item('completed','reasoning','r',{summary:['只需查询一次本地时间。'],content:['PRIVATE_REASONING']});
  item('completed','commandExecution','unverified',{command:'UNVERIFIED_COMMAND'});
  item('started','contextCompaction','compact');
  while(!fs.existsSync(process.env.WORKDAY_ACTIVITY_GATE))await new Promise(r=>setTimeout(r,80));
  item('completed','contextCompaction','compact',{summary:'PRIVATE_HISTORY'});
  event('thread/compacted');
  event('rawResponseItem/completed',{item:{type:'function_call',namespace:'workday',name:'workday_time',call_id:'time-call',arguments:'{}'}});
  event('rawResponse/completed');
  send({id:100,method:'item/tool/call',params:{threadId:'thread',turnId:'turn',callId:'time-call',namespace:'workday',tool:'workday_time',arguments:{}}});
 });
}

async function main(){
 const root=path.resolve(__dirname,'../..'),executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/public-model-activity');
 const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-activity-'));
 const gate=path.join(data,'release-turn'),cli=path.join(data,'fixture-codex');
 await fs.mkdir(output,{recursive:true});
 await fs.writeFile(cli,'#!'+process.execPath+'\n('+syntheticServer.toString()+')();\n',{mode:0o700});
 const env={...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:data,WORKDAY_CODEX_CLI:cli,WORKDAY_ACTIVITY_GATE:gate};
 for(const key of Object.keys(env))if(key==='ELECTRON_RUN_AS_NODE'||/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(key))delete env[key];
 let app;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app),errors=[];page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  const call=(op,input)=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  await call('knowledge.setAutoMemory',{enabled:false});
  const source=await call('sources.save',{name:'隔离的本地 CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const model={sourceId:source.id,modelId:'codex-default'};
  await call('settings.defaultModel',{model});
  const chat=await call('conversations.create',{projectId:null,date:null,model,title:'核对本地时间'});
  const open=async()=>{
   await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
   await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
  };
  const submit=async text=>{await page.getByRole('textbox',{name:'消息输入'}).fill(text);await page.getByRole('button',{name:'发送消息',exact:true}).click();};
  const history=()=>call('conversations.history',{id:chat.id});
  await open();await submit('请核对本地时间');
  const compact=page.getByText('正在压缩上下文',{exact:true}),summary=page.locator('.reply-process>summary');
  await compact.waitFor();
  assert.equal(await summary.count(),1);
  assert.equal(await page.locator('.model-summary').isVisible(),false);
  await summary.press('Enter');
  await page.getByText('只需查询一次本地时间。',{exact:true}).waitFor();
  await page.getByText('我会先核对本地时间，再整理结果。',{exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'activity-running.png'),animations:'disabled'});
  await page.reload();await open();await compact.waitFor();
  await fs.writeFile(gate,'ok');
  await page.getByText('已经核对本地时间。',{exact:true}).waitFor();
  assert.equal(await summary.count(),1);
  assert.equal(await page.locator('.activity-log').isVisible(),false);
  await summary.click();
  await page.getByText('已查询本地时间',{exact:true}).waitFor();
  await page.getByText('已压缩上下文',{exact:true}).waitFor();
  await page.reload();await open();await page.getByText('已经核对本地时间。',{exact:true}).waitFor();
  assert.equal(await page.locator('.activity-log').isVisible(),false);
  assert.equal(await summary.count(),1);
  assert.equal(await page.getByText('已压缩上下文',{exact:true}).count(),1);
  await summary.click();
  await page.getByText('已查询本地时间',{exact:true}).waitFor();
  await page.getByText('只需查询一次本地时间。',{exact:true}).waitFor();
  const first=(await history()).find(r=>r.role==='assistant');
  assert.equal(first.status,'complete');assert.equal(first.content,'已经核对本地时间。');
  assert.deepEqual(first.parts.map(p=>p.type==='activity'?p.activity.kind:p.type),['commentary','summary','compaction','tool','text']);
  await page.screenshot({path:path.join(output,'activity-complete.png'),animations:'disabled'});
  await submit('模拟中断');
  await page.locator('article.assistant').last().locator('.message-status:not(.running)').waitFor();
  await summary.last().click();
  await page.getByText('上下文压缩未确认完成',{exact:true}).waitFor();
  assert.equal(await compact.count(),0);
  assert.doesNotMatch(JSON.stringify(await history())+await page.locator('body').innerText(),/PRIVATE_|UNVERIFIED_COMMAND/);
  await page.screenshot({path:path.join(output,'activity-interrupted.png'),animations:'disabled'});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,isolatedAppServer:true,liveProgress:true,publicSummary:true,verifiedTool:true,compaction:true,reloadWhileRunning:true,reloadAfterFinish:true,failedCompactionClosed:true,privatePayloadAbsent:true,output}));
 }finally{await app?.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
