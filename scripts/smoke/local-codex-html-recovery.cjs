const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {modelCatalogSetting,workdayDirectTools}=require('../fixtures/local-codex-tools.cjs');

// Runs the installed CLI and actual WorkDay service, storage and attachment helper.
// All inference is served by the synthetic loopback endpoint in an empty CLI home.
async function main(){
 const app=path.resolve(process.argv[2]??path.join(__dirname,'../..'));
 const cli=process.env.WORKDAY_CODEX_CLI;
 assert(path.isAbsolute(cli||''),'Set WORKDAY_CODEX_CLI to the tested executable');
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'workday-html-recovery-'));
 for(const name of Object.keys(process.env))if(/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(name))delete process.env[name];
 const proxy='http://127.0.0.1:9';Object.assign(process.env,{HOME:home,CODEX_HOME:home,WORKDAY_DATA_DIR:home,HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost'});
 const html='<!doctype html><html lang="zh"><title>设计</title><body>合成图片交付物</body></html>';
 const structured={status:'ready',filename:'fixture.html',html,reply:'页面已生成，可在附件中预览。'};
 let service,store,skill,normalized,attempts=0,structuredRounds=0,hiddenText=false;
 const mock=createMockServer({respond:({body})=>{
  assert.equal(body.model,'gpt-6.2-astra');
  const image=body.input.flatMap(item=>Array.isArray(item.content)?item.content:[]).find(part=>part.type==='input_image');
  if(!normalized)normalized=image?.image_url;
  const schema=body.text?.format;
  if(schema?.type==='json_schema'){
   structuredRounds++;assert.equal(image?.image_url,normalized);assert(normalized?.startsWith('data:image/'));
   assert.deepEqual(workdayDirectTools(body),[]);
   assert.deepEqual([...schema.schema.required].sort(),['filename','html','reply','status']);
   assert(body.input.some(item=>item.type==='function_call_output'&&item.call_id==='read_fixture'),'Missing verified skill response');
   return {text:JSON.stringify(structured)};
  }
  if(!mock.requests.slice(0,-1).length){
   assert(workdayDirectTools(body).some(t=>t.name==='workday_skill_read'));
   return {tool:{id:'read_fixture',namespace:'workday',name:'workday_skill_read',args:{skillId:skill.id,path:'SKILL.md'}}};
  }
  if(++attempts>4)throw Error('WorkDay never requested structured recovery');
  return {customTool:{id:'unavailable_'+attempts,name:'exec',input:'text("fixture")'}};
 }});
 try{
  await new Promise((resolve,reject)=>{mock.server.once('error',reject);mock.server.listen(0,'127.0.0.1',resolve);});
  await fs.writeFile(path.join(home,'config.toml'),['model="gpt-6.2-astra"','model_provider="fixture"',await modelCatalogSetting(cli,home,'gpt-6.2-astra'),
   '[model_providers.fixture]','name="Loopback fixture"','base_url="http://127.0.0.1:'+mock.server.address().port+'/v1"','wire_api="responses"','supports_websockets=false','request_max_retries=0','stream_max_retries=0'].join('\n'));
  const {Store}=require(path.join(app,'dist/main/storage/store.js')),{Credentials}=require(path.join(app,'dist/main/storage/credentials.js'));
  const {AppService}=require(path.join(app,'dist/main/service.js')),{emptyContext}=require(path.join(app,'dist/shared/types.js'));
  store=await Store.open(path.join(home,'workday.sqlite'));const credentials=new Credentials(path.join(home,'credentials.json'),{isEncryptionAvailable:()=>false});await credentials.init();
  const dialogs={openAttachments:async()=>[path.join(__dirname,'../../tests/fixtures/attachment-image.jpg')]};
  service=new AppService(store,credentials,dialogs,home,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
  const snapshot=await service.skillRegistry.scan();
  skill=snapshot.skills.find(s=>s.name==='workday-system');assert(skill);
  await service.call('knowledge.setAutoMemory',{enabled:false});
  const source=await service.call('sources.save',{name:'Fixture',protocol:'codex-cli',baseUrl:'',models:[]}),model={sourceId:source.id,modelId:'codex-default'};
  const chat=await service.call('conversations.create',{projectId:null,date:null,model});
  const owner={projectId:null,conversationId:chat.id,draftKey:randomUUID()},attachmentRefs=await service.call('context.attachments.pick',{owner});
  const chunks=[];
  const listener=e=>{if(e.type==='chatDelta'&&e.conversationId===chat.id)chunks.push(e.text);if(e.type==='chatActivity'&&e.conversationId===chat.id)chunks.push(e.activity?.text??'');};
  const unsubscribe=service.subscribe(listener);
  try{
   const sent=await service.call('chat.send',{conversationId:chat.id,model,text:'根据附图制作并保存一个独立的 HTML 网页',context:{...emptyContext(),attachmentRefs},owner});
   for(let i=0;i<900&&store.get('requests',sent.requestId)?.status==='running';i++)await new Promise(r=>setTimeout(r,100));
   const request=store.get('requests',sent.requestId);assert.equal(request.status,'complete',request.error);
   assert.equal(structuredRounds,1);assert(normalized&&request.input.some(p=>p.type==='image'&&p.url===normalized));
   const work=store.list('workSessions').find(w=>w.requestId===request.id);assert(work);
   const artifacts=work.artifacts.filter(a=>a.name===structured.filename);assert.equal(artifacts.length,1);
   const [artifact]=artifacts;assert.equal(artifact.sha256,createHash('sha256').update(html).digest('hex'));
   assert.equal((await service.works.artifacts.read(work.id,artifact)).text,html);
   const message=store.get('messages',request.assistantMessageId);assert.equal(message.content,structured.reply);
   hiddenText=!(chunks.join('')+JSON.stringify(message.parts??[])).includes('<!doctype html>');assert(hiddenText);
   console.log(JSON.stringify({passed:true,app,fixtureModel:'gpt-6.2-astra',providerRequests:mock.requests.length,unsupportedAttempts:attempts,structuredRounds,
    originalImage:true,verifiedSkillRead:true,dynamicRecoveryTools:0,rawOutputHidden:hiddenText,savedArtifacts:1,htmlBytesMatch:true,personalData:false}));
  }finally{unsubscribe();}
 }finally{
  try{await service?.dispose();store?.close();}finally{mock.server.closeAllConnections();await new Promise(r=>mock.server.close(r));await fs.rm(home,{recursive:true,force:true});}
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
