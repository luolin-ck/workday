const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {readPreview}=require('../fixtures/chat-artifact-preview.cjs');

// Synthetic app-server; log only turn category, original-image hash and verified-fact presence.
function syntheticServer(){
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
 const dir=process.env.WORKDAY_DATA_DIR;
 const send=frame=>process.stdout.write(JSON.stringify(frame)+'\n');
 const event=(method,params)=>send({method,params:{threadId:'thread',turnId:'turn',...params}});
 const answer=text=>{
  event('item/started',{item:{type:'agentMessage',id:'answer',phase:'final_answer',text:''}});
  event('item/agentMessage/delta',{itemId:'answer',delta:text});
  event('item/completed',{item:{type:'agentMessage',id:'answer',phase:'final_answer',text}});
  event('turn/completed',{turn:{id:'turn',status:'completed'}});
 };
 let injected=[],instructions='',namespace;
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);if(id==null)return;
  if(method==='initialize')return send({id,result:{}});
  if(method==='config/read')return send({id,result:{config:{}}});
  if(method==='thread/start'){
   instructions=params.baseInstructions;namespace=params.dynamicTools.find(t=>t.type==='namespace')?.name;
   return send({id,result:{thread:{id:'thread'}}});
  }
  if(method==='thread/inject_items'){injected=params.items;return send({id,result:{}});}
  if(method!=='turn/start')throw Error('Unexpected fixture method '+method);
  send({id,result:{turn:{id:'turn'}}});
  if(params.input.some(p=>p.text==='请继续核对结果')){
   if(params.outputSchema?.properties?.name){
    return answer(JSON.stringify({kind:'answer',name:'',argumentsJson:'',reply:'已核对已有结果。'}));
   }
   event('item/agentMessage/delta',{itemId:'partial',delta:'DISCARDED_ATTEMPT'});
   event('rawResponseItem/completed',{item:{type:'custom_tool_call',call_id:'unavailable',name:'exec',input:'unused'}});
   return;
  }
  const parts=[...params.input,...injected.flatMap(i=>Array.isArray(i.content)?i.content:[])];
  const images=parts.filter(p=>p.type==='image'||p.type==='input_image').map(p=>
   crypto.createHash('sha256').update(p.url??p.image_url).digest('hex'));
  const followup=params.input.some(p=>p.text==='刚才为什么失败？');
  const retry=fs.existsSync(path.join(dir,'retry-enabled'));
  const fact=instructions.includes('"failure":"CLI_TOOL_NOT_OFFERED"')&&instructions.includes('"recordedToolCalls":0')&&instructions.includes('"userImageCount":1');
  const saved=injected.some(i=>i.type==='function_call_output'&&i.call_id==='write-file');
  fs.appendFileSync(path.join(dir,'trace.jsonl'),JSON.stringify({stage:followup?'followup':retry?'retry':'original',images,fact,saved})+'\n');
  if(followup)return answer(fact?'上轮工具调用在执行前被拒绝，没有执行回执。':'没有收到上轮的失败记录。');
  if(!retry){
   event('rawResponseItem/completed',{item:{type:'function_call',call_id:'rejected',name:'unavailable_fixture_tool',arguments:'{}'}});
   return;
  }
  if(saved)return answer('页面已保存。');
  const args={name:'图片还原.html',content:'<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>本地验收</title></head><body><h1>图片还原结果</h1></body></html>'};
  event('rawResponseItem/completed',{item:{type:'function_call',call_id:'write-file',name:'workday_artifact_write',arguments:JSON.stringify(args),namespace}});
  event('rawResponse/completed',{});
  send({id:99,method:'item/tool/call',params:{threadId:'thread',turnId:'turn',callId:'write-file',tool:'workday_artifact_write',arguments:args,namespace}});
 });
}

async function main(){
 const root=path.resolve(__dirname,'../..'),executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-img-retry-')));
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/cli-image-retry');
 const file=path.join(data,'界面示意.jpg'),cli=path.join(data,'fixture-codex');
 await fs.mkdir(output,{recursive:true});await fs.copyFile(path.join(root,'tests/fixtures/attachment-image.jpg'),file);
 await fs.writeFile(cli,'#!'+process.execPath+'\n('+syntheticServer.toString()+')();\n',{mode:0o700});
 const env={...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:data,WORKDAY_CODEX_CLI:cli};
 for(const key of Object.keys(env))if(key==='ELECTRON_RUN_AS_NODE'||/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(key))delete env[key];
 let app;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app),errors=[];page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async options=>{
   if(options.title!=='添加聊天附件')throw Error('Unexpected file picker');
   return {canceled:false,filePaths:[file]};
  };},file);
  const call=(op,input)=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  const click=(root,name)=>root.getByRole('button',{name,exact:true}).click();
  const shot=name=>page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
  await call('knowledge.setAutoMemory',{enabled:false});
  const source=await call('sources.save',{name:'本地 CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const model={sourceId:source.id,modelId:'codex-default'};await call('settings.defaultModel',{model});
  const chat=await call('conversations.create',{projectId:null,date:null,model,title:'图片还原测试'});
  await click(page.getByRole('navigation',{name:'全局导航'}),'项目');await click(page.locator('.conversation-list'),chat.title);
  await click(page,'添加上下文');await page.getByRole('menuitem',{name:'上传附件',exact:true}).click();
  await page.getByRole('button',{name:'移除附件 界面示意.jpg'}).waitFor();
  const input=page.getByRole('textbox',{name:'消息输入'});
  const prompt='请按这张示意图，给我一个新的 HTML 看下效果';
  const submit=async text=>{await input.fill(text);await click(page,'发送消息');};
  const history=()=>call('conversations.history',{id:chat.id});
  const settled=async(question,status)=>{
   for(let i=0;i<280;i++){
    const rows=await history(),user=rows.find(m=>m.role==='user'&&m.content===question);
    const reply=user&&rows.findLast(m=>m.role==='assistant'&&m.replyToMessageId===user.id);
    if(reply?.status===status)return reply;
    await new Promise(r=>setTimeout(r,110));
   }
   throw Error('Unexpected final status for synthetic turn '+question+' / '+status);
  };
  await submit(prompt);const failed=await settled(prompt,'failed');
  assert.equal((await history()).filter(m=>m.requestId===failed.requestId&&m.role==='tool').length,0);
  await submit('刚才为什么失败？');const follow=await settled('刚才为什么失败？','complete');
  assert.equal(follow.content,'上轮工具调用在执行前被拒绝，没有执行回执。');
  const row=page.locator('article.assistant[data-message-id="'+failed.id+'"]');
  const retryButton=row.getByRole('button',{name:'重试此轮',exact:true});
  await retryButton.waitFor();await shot('image-followup-before-retry');await fs.writeFile(path.join(data,'retry-enabled'),'ok');
  await retryButton.click();const final=await settled(prompt,'complete');
  const timeline=await history();assert.deepEqual(timeline.find(m=>m.id===follow.id),follow);
  const trace=(await fs.readFile(path.join(data,'trace.jsonl'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  const original=trace.filter(r=>r.stage==='original'),retries=trace.filter(r=>r.stage==='retry'),queries=trace.filter(r=>r.stage==='followup');
  assert.ok(original.length>=2);assert.ok(retries.length>=2);assert.equal(queries.length,1);assert.ok(queries[0].fact);
  const [hash]=original[0].images;assert.match(hash,/^[0-9a-f]{64}$/);
  assert.ok([...original,...retries].every(r=>r.images.length===1&&r.images[0]===hash));assert.deepEqual(queries[0].images,[]);
  const work=(await call('work.list',{conversationId:chat.id})).find(w=>w.requestId===final.requestId);
  assert.equal(work.deliverable.required,true);assert.equal(work.deliverable.format,'html');assert.equal(work.status,'completed');
  assert.equal(work.artifacts.length,1);assert.equal(work.artifacts[0].name,'图片还原.html');assert.equal(work.artifacts[0].validation.status,'valid');
  const card=page.locator('article.assistant[data-message-id="'+final.id+'"]').getByRole('button',{name:'预览 图片还原.html',exact:true});
  await card.waitFor();await shot('image-retry-html-card');await card.click();
  await page.getByRole('region',{name:'浏览器与文件预览'}).waitFor();
  const preview=await readPreview(app,page,'图片还原.html',{heading:'图片还原结果',mime:'text/html'});
  // BrowserWindow.capturePage on macOS omits the pixels of an attached WebContentsView.
  const bytes=await app.evaluate(async({webContents},id)=>{
   const guest=webContents.fromId(id);
   await guest.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
   return (await guest.capturePage()).toPNG().toString('base64');
  },preview.id);
  await fs.writeFile(path.join(output,'image-retry-html-preview.png'),Buffer.from(bytes,'base64'));
  await submit('请继续核对结果');
  const corrected=await settled('请继续核对结果','complete');
  assert.equal(corrected.content,'已核对已有结果。');
  const correctedRow=page.locator('article.assistant[data-message-id="'+corrected.id+'"]');
  await correctedRow.getByText('已核对已有结果。',{exact:true}).waitFor();
  assert.doesNotMatch(await correctedRow.innerText(),/DISCARDED_ATTEMPT|argumentsJson|重试此轮/);
  assert.doesNotMatch(JSON.stringify(corrected.parts??[]),/DISCARDED_ATTEMPT|argumentsJson/);
  console.log('PASS automatic correction replaces rejected draft text in the same chat');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,isolatedAppServer:true,originalImage:true,correctionKeptImage:true,verifiedFollowupWithoutImage:true,
   historicalRetry:true,sameImageAfterRetry:true,laterReplyPreserved:true,htmlRequired:true,htmlValidated:true,openedHtmlPreview:true,originalRounds:original.length,retryRounds:retries.length,output}));
 }finally{await app?.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
