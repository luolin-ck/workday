// Actual Electron UI and installed Codex CLI, with an isolated model endpoint and synthetic page.
const assert=require('node:assert/strict'),http=require('node:http'),os=require('node:os');
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {modelCatalogSetting,workdayDirectTools}=require('../fixtures/local-codex-tools.cjs');
const {respondBody}=require('../fixtures/mock-responses.cjs');
const {readPreview}=require('../fixtures/chat-artifact-preview.cjs');

async function run(){
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE,cli=process.env.WORKDAY_CODEX_CLI,repo=path.resolve(__dirname,'../..');
 const slowRead=process.argv.includes('--slow-approved-read');
 const firstDeltaDelay=slowRead?124000:0;
 const output=path.resolve(process.env.WORKDAY_SMOKE_OUTPUT||(slowRead?'output/playwright/cli-slow-approved-read':'output/playwright/cli-redirect-artifact'));
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'workday-redirect-artifact-'));
 const image=path.join(repo,'tests/fixtures/attachment-image.jpg'),model='gpt-6.2-astra';
 const webEvidence=slowRead?'合成资料的交付日为周三。':'PRIVATE_FIXTURE_REDIRECT_CONTENT';
 const html='<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>Fixture</title></head><body><h1>图片预览</h1><p>'+(slowRead?webEvidence:'合成示例')+'</p></body></html>';
 let app,origin,stage=0,skillId,imageHash,draftStarted=0,work,finishReport,switched=false;
 const errors=[],stages=[],providerRounds=[],cliSessions=new Map();
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==='/entry'){res.writeHead(302,{Location:'/report'});res.end();return;}
   if(req.url==='/report'){
    res.setHeader('Content-Type','text/html;charset=utf-8');
    const finish=()=>res.end('<h1>'+webEvidence+'</h1><textarea>EXCLUDED_FIXTURE_FIELD</textarea>');
    if(slowRead)finish();
    else finishReport=finish;
    return;
   }
   if(req.url!=='/v1/responses'){res.writeHead(404);res.end();return;}
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw);assert.equal(body.model,model);assert.doesNotMatch(raw,/EXCLUDED_FIXTURE_FIELD/);
   if(!slowRead||stage===0)assert(!raw.includes(webEvidence));
   else assert(body.input.some(item=>item.type==='function_call_output'&&item.call_id==='read_link'&&JSON.stringify(item.output).includes(webEvidence)),'Missing redirected page text');
   const photo=body.input.flatMap(i=>Array.isArray(i.content)?i.content:[]).find(p=>p.type==='input_image');
   assert(photo?.image_url.startsWith('data:image/'));const sha=createHash('sha256').update(photo.image_url).digest('hex');
   if(!imageHash)imageHash=sha;assert.equal(sha,imageHash);
   const tools=workdayDirectTools(body);
   const call=(name,id,args)=>{assert(tools.some(t=>t.name===name));return {tool:{namespace:'workday',name,id,args}};};
   let reply;
   const session=req.headers.session_id??req.headers['x-codex-session-id'];
   if(session&&!cliSessions.has(session))cliSessions.set(session,cliSessions.size+1);
   providerRounds.push({http:stage+1,cliSession:cliSessions.get(session)??null,hostModelCall:work?.usage.modelCalls??null,tools:tools.length,
    schema:body.text?.format?.type??null,priorSyntheticSkillResult:body.input.some(i=>i.type==='function_call_output'&&i.call_id==='skill')});
   switch(stage++){
    case 0:stages.push('read_link');reply=call('workday_read_link','read_link',{url:origin+'/entry'});break;
    case 1:{
     const receipt=body.input.find(item=>item.type==='function_call_output'&&item.call_id==='read_link');
     assert.ok(receipt);
     assert.match(JSON.stringify(receipt.output),slowRead?/redirected/:/SCOPE|PERMISSION/);
     stages.push('rejected_tool');reply={customTool:{id:'denied1',name:'exec',input:'/* synthetic unoffered call */'}};break;
    }
    case 2:stages.push('skill');assert.match(raw,/previous tool selection/);reply=call('workday_skill_read','skill',{skillId,path:'SKILL.md'});break;
    case 3:stages.push('rejected_tool_after_skill');assert.match(raw,/FIXTURE_MANUAL_ONLY/);reply={customTool:{id:'denied2',name:'exec',input:'/* synthetic unoffered call */'}};break;
    default:
     if(slowRead&&tools.length&&stage<=7){
      stages.push('rejected_tool_before_schema');
      reply={customTool:{id:'denied_extra_'+stage,name:'exec',input:'/* synthetic unoffered call */'}};
      break;
     }
     assert(!draftStarted,'Duplicate structured draft');stages.push('structured_artifact');assert.equal(tools.length,0);assert.equal(body.text?.format?.type,'json_schema');
     draftStarted=Date.now();
     reply={text:JSON.stringify({status:'ready',filename:'示意.html',html,reply:'已根据图片生成预览。'}),firstDeltaDelay,delay:slowRead?12:2};break;
   }
   await respondBody(body,res,[],{respond:()=>reply});
  }catch(error){errors.push(error.message);if(!res.headersSent)res.writeHead(500);res.end();}
 });
 try{
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));origin='http://127.0.0.1:'+server.address().port;
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(home,'config.toml'),[await modelCatalogSetting(cli,home,model),'model="'+model+'"','model_provider="fixture"','[model_providers.fixture]','name="Fixture"','base_url="'+origin+'/v1"','wire_api="responses"','supports_websockets=false','request_max_retries=0','stream_max_retries=0'].join('\n'));
  const env={...process.env,HOME:home,CODEX_HOME:home,WORKDAY_CODEX_CLI:cli,WORKDAY_DATA_DIR:path.join(home,'db'),HTTPS_PROXY:'http://127.0.0.1:9',HTTP_PROXY:'http://127.0.0.1:9',ALL_PROXY:'http://127.0.0.1:9',NO_PROXY:'127.0.0.1,localhost'};
  for(const key of Object.keys(env))if(key==='ELECTRON_RUN_AS_NODE'||/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(key))delete env[key];
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[repo],env,timeout:35000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app);page.setDefaultTimeout(15000);
  await app.evaluate(({dialog},file)=>{
   globalThis.fixturePrompts=[];
   dialog.showOpenDialog=async opts=>{if(opts.title!=='添加聊天附件')throw Error('Unexpected picker');return {canceled:false,filePaths:[file]};};
   dialog.showMessageBox=async(...args)=>{
    globalThis.fixturePrompts.push(args.at(-1).message);
    return {response:0,checkboxChecked:false};
   };
  },image);
  const call=(op,input)=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  await call('knowledge.setAutoMemory',{enabled:false});
  const skill=await call('skills.save',{name:'fixture-preview',description:'Read the synthetic diagram guide.',content:'FIXTURE_MANUAL_ONLY. The external CLI is optional. Use the attached image when the source is unavailable.'});
  skillId=skill.id;
  const source=await call('sources.save',{name:'Fixture CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const ref={sourceId:source.id,modelId:'codex-default'};await call('settings.defaultModel',{model:ref});
  const chat=await call('conversations.create',{title:'跳转后交付预览',projectId:null,date:null,model:ref});
  await page.getByRole('button',{name:'项目',exact:true}).click();await page.getByRole('button',{name:chat.title,exact:true}).click();
  await page.getByRole('button',{name:'添加上下文',exact:true}).click();await page.getByRole('menuitem',{name:'上传附件',exact:true}).click();
  await page.getByRole('button',{name:/移除附件/}).waitFor();
  await page.getByRole('textbox',{name:'消息输入'}).fill(origin+'/entry 请按这张图给我一个新的 HTML 看下效果。');
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
  const deadline=Date.now()+65000+firstDeltaDelay;let readVisible=false;
  do{
   assert.deepEqual(errors,[],JSON.stringify(providerRounds));work=(await call('work.list',{conversationId:chat.id}))[0];
   if(finishReport&&!switched){
    // Hold the redirected page until a different tab is active. Neither tab's
    // contents may enter the continuation or its HTML artifact.
    const pane=page.getByRole('region',{name:'浏览器与文件预览'});
    await pane.getByRole('button',{name:'新建标签页',exact:true}).click();
    await pane.getByRole('tab',{name:'新标签页',exact:true,selected:true}).waitFor();
    switched=true;finishReport();
   }
   if(slowRead&&draftStarted&&!readVisible){
    const trace=page.locator('.reply-process>summary');
    await trace.click();
    await page.getByText('已读取网页文字',{exact:true}).waitFor();
    await page.screenshot({path:path.join(output,'web-read.png')});readVisible=true;
    await trace.click();
   }
   if(work&&work.status!=='running')break;
   await new Promise(resolve=>setTimeout(resolve,120));
  }while(Date.now()<deadline);
  const draftElapsedMs=draftStarted?Date.now()-draftStarted:0;
  if(work?.status!=='completed'&&slowRead){
   await page.screenshot({path:path.join(output,'incomplete.png')});
   console.error(JSON.stringify({passed:false,stages,providerRounds,draftElapsedMs,workStatus:work?.status,usage:work?.usage,reason:work?.stopReason,artifacts:work?.artifacts.length}));
  }
  assert.equal(work?.status,'completed',work?.stopReason);assert.equal(work.deliverable.required,true);assert.equal(work.artifacts.length,1);
  if(slowRead)assert(draftElapsedMs>=firstDeltaDelay,'Expected a genuinely slow structured draft');
  assert.equal(work.artifacts[0].validation.status,'valid');assert.equal(work.artifacts[0].sha256,createHash('sha256').update(html).digest('hex'));
  assert.equal(work.usage.toolCalls,3);assert.equal(work.usage.modelCalls,5);
  assert.equal(switched,!slowRead);
  const prompts=await app.evaluate(()=>globalThis.fixturePrompts);assert.deepEqual(prompts,[]);
  const history=await call('conversations.history',{id:chat.id}),reply=history.findLast(m=>m.role==='assistant');
  assert.match(reply.content,/已根据图片生成预览/);assert.doesNotMatch(reply.content,/doctype|filename/);
  const card=page.getByRole('button',{name:'预览 示意.html',exact:true});
  await card.waitFor();
  if(slowRead)await page.screenshot({path:path.join(output,'html-card.png')});
  await card.click();
  const preview=await readPreview(app,page,'示意.html',{heading:'图片预览',mime:'text/html'});
  if(slowRead){
   const actual=await app.evaluate(async({webContents},id)=>{
    const guest=webContents.fromId(id);
    const text=await guest.executeJavaScript('document.querySelector("p")?.textContent');
    return {text,image:(await guest.capturePage()).toPNG().toString('base64')};
   },preview.id);
   assert.equal(actual.text,webEvidence);
   await fs.writeFile(path.join(output,'html-preview.png'),Buffer.from(actual.image,'base64'));
  }
  await page.screenshot({path:path.join(output,'redirect-artifact.png')});
  console.log(JSON.stringify({passed:true,executable:exe||null,cliModel:model,stages,providerRounds,usage:work.usage,prompts:prompts.length,originalImagePreserved:true,switchedTabStopped:switched,redirectedWebTextInArtifact:slowRead,firstDeltaDelay,draftElapsedMs,htmlBytesVerified:true,previewOpened:true}));
 }finally{
  await app?.close();server.closeAllConnections();await new Promise(ok=>server.close(ok));await fs.rm(home,{recursive:true,force:true});
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
