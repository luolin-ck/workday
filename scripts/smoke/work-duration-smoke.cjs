const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {createMockServer}=require('../fixtures/mock-model.cjs');

async function main(){
 const root=path.resolve(__dirname,'../..'),executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const built=executable?path.resolve(path.dirname(executable),'../Resources/app'):root;
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/recovery/stage-duration');
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-duration-')));
 await fs.mkdir(output,{recursive:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:path.join(data,'empty-codex-home'),WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
 delete env.ELECTRON_RUN_AS_NODE;
 let recovering=false,reads=0;
 const mock=createMockServer({respond:({body})=>{
  assert.equal(body.model,'original-model');
  if(!recovering && reads < 13) {
   assert.ok(body.tools.some(tool=>tool.name==='workday_time'));
   reads++;
   return {tool:{name:'workday_time',args:{}}};
  }
  return {text:recovering?'已从原工作的检查点完成':'合成的旧结果'};
 }});
 let app;
 try {
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  // Only expose the fixture's newly created Store, before the app loads its database.
  const attachStore=`(() => { const {Store}=require(${JSON.stringify(path.join(built,'dist/main/storage/store.js'))});
   const open=Store.open.bind(Store);Store.open=async(...args)=>{const s=await open(...args);
   if(s.file===${JSON.stringify(path.join(data,'workday.sqlite'))})globalThis.__durationSmokeStore=s;return s;}; })()`;
  app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},
   {mockHolidays:true,credentials:true},attachStore);
  const page=await getMainFixturePage(app);page.setDefaultTimeout(30000);
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  const call=(op,input)=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  await call('knowledge.setAutoMemory',{enabled:false});
  const oldSource=await call('sources.save',{name:'原模型源',baseUrl:'http://127.0.0.1:'+mock.server.address().port+'/v1',
   models:[{id:'original-model',name:'原模型',supportsTools:true}]});
  await call('sources.chatModels',{id:oldSource.id,expectedVersion:oldSource.version,chatModelIds:['original-model']});
  const oldModel={sourceId:oldSource.id,modelId:'original-model'};
  await call('settings.defaultModel',{model:oldModel});
  const cli=await call('sources.save',{name:'本地 CLI',baseUrl:'',protocol:'codex-cli',models:[]});
  const cliModel={sourceId:cli.id,modelId:'codex-default'};
  const chat=await call('conversations.create',{title:'历史工作的时限恢复',projectId:null,date:null,model:oldModel});
  const waitFor=async(get,test,label)=>{
   for(let i=0;i<400;i++){const value=await get();if(test(value))return value;await new Promise(r=>setTimeout(r,120));}
   throw Error(label);
  };
  const history=()=>call('conversations.history',{id:chat.id});
  const send=(model,text)=>call('chat.send',{conversationId:chat.id,model,text,context:chat.context});
  const old=await send(oldModel,'完成合成的历史工作');
  await waitFor(history,rows=>rows.some(m=>m.requestId===old.requestId&&m.role==='assistant'&&m.status==='complete'),'Old source did not finish');
  const work=(await call('work.list',{conversationId:chat.id}))[0];
  assert.ok(work.usage.modelCalls>12 && reads===13, 'The agent must continue past twelve rounds');
  assert.equal(work.harness.graph.budget,undefined);
  await app.evaluate(async(_electron,id)=>{
   const s=globalThis.__durationSmokeStore;
   if(!s)throw Error('Missing isolated test store');
   await s.transaction(()=>{
    const w=s.get('workSessions',id),r=s.get('requests',w.requestId),m=s.get('messages',r.assistantMessageId);
    const cp=w.runtime.agents[w.runtime.failedNodeRunId];
    if(!cp.receipts.some(t=>t.status==='complete'&&t.name==='workday_skill_read'))throw Error('Unverified synthetic receipt');
    // Recreate a pre-upgrade snapshot with its original graph hash and spent counters.
    w.harness.graph.budget={maxModelCalls:32,maxToolCalls:64,maxDurationMs:600000,maxAgentRounds:12};
    const currentHash=w.harness.ref.hash;
    w.harness.ref.hash='5b93b8cd0256c361d5f841a075ddd72b8a55d3abb63347f45bd0fef0d17fafe3';
    // Role keys include the immutable flow hash, so the older build also
    // saved its completed system-entry receipt under the old role identity.
    const task=s.get('settings',r.skillTask.key);
    const entries=Object.entries(task.roles);
    if(!entries.some(([key])=>key.includes(currentHash)))throw Error('Missing fixture role');
    task.roles=Object.fromEntries(entries.map(([key,role])=>[key.replace(currentHash,w.harness.ref.hash),role]));
    s.put('settings',task);
    const reason='模型调用已达到工作或节点预算';delete w.runtime.timeWindow;w.status='budget_exhausted';w.stopReason=reason;
    w.runtime.failureCode='BUDGET_EXHAUSTED';w.runtime.deadline=Date.now()-1000;w.runtime.graph={index:0,completed:false};
    cp.completed=false;cp.nativeHistory.pop();cp.text='';
    s.put('workSessions',w);s.put('requests',{...r,status:'failed',error:reason});
    s.put('messages',{...m,content:'',parts:[],status:'failed',error:reason});
   });
  },work.id);
  const later=await send(cliModel,'继续');
  const before=await waitFor(history,rows=>rows.some(m=>m.requestId===later.requestId&&m.role==='assistant'&&m.status==='failed'),'Isolated missing CLI did not fail');
  const laterMessage=before.find(m=>m.requestId===later.requestId&&m.role==='assistant');
  await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
  await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
  const action=page.getByRole('button',{name:/用「original-model · 原模型源」从检查点继续/});
  await action.waitFor();
  const picker=page.getByRole('combobox',{name:'选择模型与模型源',exact:true});
  assert.equal(await picker.inputValue(),'CLI 默认模型');
  await page.screenshot({path:path.join(output,'older-work-before-resume.png'),animations:'disabled'});
  const n=mock.requests.length;recovering=true;await action.click();
  const after=await waitFor(history,rows=>rows.some(m=>m.requestId===old.requestId&&m.role==='assistant'&&m.content==='已从原工作的检查点完成'&&m.status==='complete'),'Historical work could not resume');
  await action.waitFor({state:'hidden'});
  assert.equal(mock.requests.length-n,1,'Recovery must run only the remaining model call');
  assert.deepEqual(after.find(m=>m.id===laterMessage.id),laterMessage);
  const finished=await call('work.get',{id:work.id});
  assert.equal(finished.status,'completed');assert.equal(finished.usage.toolCalls,work.usage.toolCalls);
  assert.equal(finished.usage.modelCalls,work.usage.modelCalls+1);
  assert.equal(await picker.inputValue(),'CLI 默认模型');
  await page.screenshot({path:path.join(output,'older-work-resumed.png'),animations:'disabled'});assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,beyondTwelveRounds:true,legacyBudgetResume:true,originNamedOnButton:true,olderWorkIdPreserved:true,laterTurnPreserved:true,
   selectedCliPreserved:true,recoveryModelCalls:1,repeatedTools:0,isolated:true}));
 }finally{try{await app?.close();}finally{mock.server.closeAllConnections();await new Promise(r=>mock.server.close(r));}}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
