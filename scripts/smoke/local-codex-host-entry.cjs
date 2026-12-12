const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {modelCatalogSetting,workdayDirectTools}=require('../fixtures/local-codex-tools.cjs');

async function main(){
 const app=path.resolve(process.argv[2]??path.join(__dirname,'../..'));
 assert(path.isAbsolute(process.env.WORKDAY_CODEX_CLI||''),'Set WORKDAY_CODEX_CLI to the installed executable');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-host-entry-smoke-'));
 for(const name of Object.keys(process.env))if(/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(name))delete process.env[name];
 const proxy='http://127.0.0.1:9';
 Object.assign(process.env,{HOME:dir,CODEX_HOME:dir,WORKDAY_DATA_DIR:dir,HTTPS_PROXY:proxy,HTTP_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost'});
 const fixtureModel=process.env.WORKDAY_SMOKE_MODEL||'gpt-5.4';
 const codeOnly=fixtureModel==='gpt-6.2-astra';
 const call={id:'call_fixture_time',name:'workday_time',namespace:'workday',args:{}};
 const corrected={...call,id:'call_fixture_corrected'};
 const unavailable={...call,id:'call_fixture_unoffered',namespace:'fixture_unoffered'};
 const wrong=codeOnly?{customTool:{id:unavailable.id,name:'exec',input:'text(await tools.workday_time({}))'}}:{tool:unavailable};
 const answers=[{text:'ONE'},{text:'TWO'},{tool:call},{text:'THREE'},wrong,{tool:corrected},{text:'FOUR'}];
 const html='<!doctype html><html lang="zh"><title>Fixture</title><body>合成图片往返已验证</body></html>';
 const write={id:'call_fixture_html',name:'workday_artifact_write',namespace:'workday',args:{name:'fixture.html',content:html}};
 if(codeOnly)answers.push({tool:write},{text:'SAVED'});
 let index=0;
 const mock=createMockServer({respond:()=>answers[index++]??{text:'UNEXPECTED_ROUND'}});
 let store,service;
 try{
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  const {port}=mock.server.address();
  await fs.writeFile(path.join(dir,'config.toml'),[
   'model='+JSON.stringify(fixtureModel),'model_provider="fixture"',...(codeOnly?[await modelCatalogSetting(process.env.WORKDAY_CODEX_CLI,dir,fixtureModel)]:[]),'[model_providers.fixture]','name="WorkDay fixture"',
   'base_url="http://127.0.0.1:'+port+'/v1"','wire_api="responses"','supports_websockets=false','request_max_retries=0','stream_max_retries=0'
  ].join('\n'));
  const {Store}=require(path.join(app,'dist/main/storage/store.js'));
  const {Credentials}=require(path.join(app,'dist/main/storage/credentials.js'));
  const {AppService}=require(path.join(app,'dist/main/service.js'));
  const {emptyContext}=require(path.join(app,'dist/shared/types.js'));
  store=await Store.open(path.join(dir,'workday.sqlite'));
  const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>false});
  await credentials.init();
  const dialogs={openAttachments:async()=>[path.join(__dirname,'../../tests/fixtures/attachment-image.jpg')]};
  service=new AppService(store,credentials,dialogs,dir,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
  await service.call('knowledge.setAutoMemory',{enabled:false});
  const source=await service.call('sources.save',{name:'Synthetic CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const model={sourceId:source.id,modelId:'codex-default'};
  const chat=await service.call('conversations.create',{projectId:null,date:null,model});
  async function send(text,expected,expectedTools,modelCalls=expectedTools+1,material={}){
   const {requestId}=await service.call('chat.send',{conversationId:chat.id,model,text,context:emptyContext(),...material});
   for(let i=0;i<600;i++){
    const request=store.get('requests',requestId);
    if(request.status==='running'){await new Promise(resolve=>setTimeout(resolve,100));continue;}
    assert.equal(request.status,'complete',request.error);assert.equal(store.get('messages',request.assistantMessageId).content,expected);
    const work=store.list('workSessions').find(w=>w.requestId===requestId),[checkpoint]=Object.values(work.runtime.agents);
    assert(checkpoint.hostSystemEntry.total>0&&checkpoint.hostSystemEntry.pages.length);
    assert.equal(work.usage.modelCalls,modelCalls,JSON.stringify({text,modelCalls:work.usage.modelCalls,wire:mock.requests.map(({body})=>({correcting:JSON.stringify(body).includes('previous tool selection'),outputs:(body.input??[]).filter(i=>i.type==='function_call_output').map(i=>i.call_id)}))}));assert.equal(work.usage.toolCalls,expectedTools);
    assert.deepEqual(checkpoint.receipts.map(r=>r.name),expectedTools?[expected==='SAVED'?write.name:'workday_time']:[]);
    assert.equal(store.get('sources',source.id).models[0].toolObservation?.status,expectedTools?'supported':undefined);
    return {work,request};
   }
   throw Error('Synthetic chat timed out');
  }
  await send('FIRST_FIXTURE_TEXT','ONE',0);await send('SECOND_FIXTURE_TEXT','TWO',0);await send('TIME_FIXTURE','THREE',1);
  await send('TIME_CORRECTION_FIXTURE','FOUR',1,3);
  if(codeOnly){
   const owner={projectId:null,conversationId:chat.id,draftKey:randomUUID()};
   const attachmentRefs=await service.call('context.attachments.pick',{owner});
   const {work,request}=await send('IMAGE_DELIVERABLE_FIXTURE','SAVED',1,2,{owner,context:{...emptyContext(),attachmentRefs}});
   const normalized=request.input.find(p=>p.type==='image')?.url;
   assert(normalized?.startsWith('data:image/'));
   const wire=mock.requests[7].body;
   assert(wire.input.some(item=>Array.isArray(item.content)&&item.content.some(part=>part.type==='input_image'&&part.image_url===normalized)),'Original normalized image was missing from provider request');
   assert(workdayDirectTools(wire).some(tool=>tool.name===write.name));
   const artifact=work.artifacts.find(a=>a.name===write.args.name);
   assert(artifact);assert.equal(artifact.sha256,createHash('sha256').update(html).digest('hex'));
   assert.equal((await service.works.artifacts.read(work.id,artifact)).text,html);
   assert(mock.requests[8].body.input.some(item=>item.type==='function_call_output'&&item.call_id===write.id));
  }
  assert.equal(mock.requests.length,codeOnly?9:7);
  for(const {body} of mock.requests){
   assert.equal(body.model,fixtureModel);
   assert(JSON.stringify([body.instructions,body.input]).includes("This is WorkDay's built-in, read-only operating guide."));
   assert(workdayDirectTools(body).some(tool=>tool.name==='workday_time'),'Missing direct WorkDay time tool');
   if(codeOnly){
    const groups=body.input.filter(item=>item.type==='additional_tools').flatMap(item=>item.tools??[]);
    const exec=groups.find(t=>t.name==='functions')?.tools?.find(t=>t.name==='exec');
    assert(!exec?.description?.includes('workday_time'),'WorkDay tools are nested inside the unavailable Code Mode host');
   }
   assert(!body.input.some(item=>item.type==='function_call'&&item.name==='workday_skill_read'));
  }
  assert(mock.requests[3].body.input.some(item=>item.type==='function_call_output'&&item.call_id===call.id));
  assert(JSON.stringify(mock.requests[5].body).includes('previous tool selection'));
  assert(!mock.requests.some(r=>r.body.input.some(item=>item.call_id===unavailable.id)));
  assert(mock.requests[6].body.input.some(item=>item.type==='function_call_output'&&item.call_id===corrected.id));
  assert(mock.requests[3].body.input.some(item=>item.type==='function_call'&&item.namespace==='workday'&&item.call_id===call.id));
  console.log(JSON.stringify({passed:true,executableRoot:app,fixtureModel,chatMessages:codeOnly?5:4,providerRequests:mock.requests.length,realModelToolCalls:codeOnly?3:2,hostEntryVerified:true,directWorkdayNamespace:true,correctedUnavailable:true,imageAndHtmlBytesVerified:codeOnly,personalData:false}));
 }finally{
  try{await service?.dispose();store?.close();}finally{
   mock.server.closeAllConnections();await new Promise(resolve=>mock.server.close(resolve));await fs.rm(dir,{recursive:true,force:true});
  }
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
