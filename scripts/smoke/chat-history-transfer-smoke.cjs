const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {selectModel}=require('../fixtures/model-picker-fixture.cjs');

async function main(){
 const root=path.resolve(__dirname,'../..'),executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/chat-history-transfer',executable?'stage':'source');
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-history-transfer-')));
 const cli=process.env.WORKDAY_CODEX_CLI||path.join(os.homedir(),'.local/bin/codex');
 await fs.access(cli,fs.constants.X_OK);
 await fs.mkdir(output,{recursive:true});
 const question='SYNTHETIC_UNANSWERED_QUESTION',first='FIRST_LOCAL_REQUEST',last='NEXT_LOCAL_REQUEST';
 const mock=createMockServer({respond:({body})=>{
  const required=body.tools?.find(tool=>tool.name==='workday_skill_read')?.parameters?.properties?.skillId?.enum?.[0];
  if(required)return {tool:{name:'workday_skill_read',args:{skillId:required,path:'SKILL.md'}}};
  if(body.model==='workday-mock')return {error:400,message:'Synthetic interrupted source'};
  const history=JSON.stringify(body.input);
  if(history.includes(last))return {text:history.includes('CLI_SHARED_OK')&&!history.includes(question)?'CLI_NEXT_OK':'SCOPE_MISMATCH'};
  if(history.includes('继续'))return {text:history.includes(question)?'CLI_SHARED_OK':'MISSING_SHARED_TEXT'};
  return {text:history.includes(question)?'UNEXPECTED_SHARED_TEXT':'CLI_UNSHARED_OK'};
 }});
 let app;
 try {
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  const baseUrl='http://127.0.0.1:'+mock.server.address().port+'/v1';
  const launcher=path.join(data,'isolated-codex');
  await fs.writeFile(launcher,['#!/bin/sh','export HOME="$CODEX_HOME" NO_PROXY=127.0.0.1,localhost',
   'export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9',
   'exec "$WORKDAY_FIXTURE_CLI" "$@"',''].join('\n'),{mode:0o700});
  const env={...process.env,CODEX_HOME:data,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:launcher,WORKDAY_FIXTURE_CLI:cli};
  for(const key of Object.keys(env))if(key==='ELECTRON_RUN_AS_NODE'||/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(key))delete env[key];
  await fs.writeFile(path.join(data,'config.toml'),['model="gpt-5.4"','model_provider="fixture"','[model_providers.fixture]',
   'name="Fixture"','base_url='+JSON.stringify(baseUrl),'wire_api="responses"','supports_websockets=false','request_max_retries=0','stream_max_retries=0'].join('\n'));
  app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app);
  page.setDefaultTimeout(30000);
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  const call=(op,input)=>page.evaluate(async([op,input])=>{const r=await window.workday.call(op,input);if(!r.ok)throw Error(r.error.message);return r.value;},[op,input]);
  await call('knowledge.setAutoMemory',{enabled:false});
  const remote=await call('sources.save',{name:'原模型源',baseUrl,models:[{id:'workday-mock',name:'模拟对话',supportsTools:true}]});
  await call('sources.chatModels',{id:remote.id,expectedVersion:remote.version,chatModelIds:['workday-mock']});
  const local=await call('sources.save',{name:'本地 CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const model={sourceId:remote.id,modelId:'workday-mock'};
  await call('settings.defaultModel',{model});
  const chat=await call('conversations.create',{title:'隔离的历史共享测试',projectId:null,date:null,model});
  await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
  await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
  const field=page.getByRole('textbox',{name:'消息输入'}),send=page.getByRole('button',{name:'发送消息',exact:true});
  const submit=async text=>{await field.fill(text);await send.click();};
  const waitReply=async(text,status,answer)=>{
   const deadline=Date.now()+60000;
   while(Date.now()<deadline){
    const history=await call('conversations.history',{id:chat.id});
    const user=history.find(m=>m.role==='user'&&m.content===text);
    const reply=user&&history.find(m=>m.role==='assistant'&&m.replyToMessageId===user.id);
    if(reply&&reply.status!=='running'){
     assert.equal(reply.status,status,reply.error);
     if(answer)assert.equal(reply.content,answer);
     return;
    }
    await new Promise(resolve=>setTimeout(resolve,120));
   }
   throw Error('Synthetic reply did not settle for '+text);
  };
  await submit(question);await waitReply(question,'failed');
  const picker=page.locator('.composer-footer').getByRole('combobox',{name:'选择模型与模型源',exact:true});
  await selectModel(picker,JSON.stringify([local.id,'codex-default']));
  const choice=page.locator('.context-chips').getByRole('button',{name:'带入此前对话',exact:true});
  await choice.waitFor();assert.equal(await choice.getAttribute('aria-pressed'),'false');
  const start=mock.requests.length;
  await submit(first);await waitReply(first,'complete','CLI_UNSHARED_OK');
  assert.ok(mock.requests.slice(start).every(r=>!JSON.stringify(r.body.input).includes(question)));
  await choice.hover();
  await page.getByRole('tooltip').filter({hasText:'本次向「本地 CLI」带入「原模型源」最近的提问与完整回复，最多 20 条。'}).waitFor();
  await choice.click();assert.equal(await choice.getAttribute('aria-pressed'),'true');
  await field.fill('继续');
  await page.screenshot({path:path.join(output,'one-send-choice.png'),animations:'disabled'});
  await send.click();await waitReply('继续','complete','CLI_SHARED_OK');
  await choice.waitFor();assert.equal(await choice.getAttribute('aria-pressed'),'false');
  const after=mock.requests.length;
  await submit(last);await waitReply(last,'complete','CLI_NEXT_OK');
  assert.ok(mock.requests.slice(after).every(r=>!JSON.stringify(r.body.input).includes(question)));
  await page.screenshot({path:path.join(output,'continued-chat.png'),animations:'disabled'});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,failedSourceTurn:true,uncheckedByDefault:true,oneSend:true,targetRetainsOwnReply:true,
   realCli:true,modelRequests:mock.requests.length,fixtureOnly:true}));
 } finally {try{await app?.close();}finally{mock.server.closeAllConnections();await new Promise(resolve=>mock.server.close(resolve));}}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
