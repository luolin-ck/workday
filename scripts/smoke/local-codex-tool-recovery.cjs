// Real CLI and WorkDay tool dispatch, synthetic provider. No login or real model is used.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const {toolOutput}=require('../fixtures/mock-responses.cjs');
const {modelCatalogSetting,workdayDirectTools}=require('../fixtures/local-codex-tools.cjs');

async function main(){
 const app=path.resolve(process.argv[2]??path.join(__dirname,'../..'));
 const cli=process.env.WORKDAY_CODEX_CLI,fixtureModel='gpt-6.2-astra';
 assert(path.isAbsolute(cli||''),'Set WORKDAY_CODEX_CLI to the tested executable');
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'workday-tool-recovery-'));
 const proxy='http://127.0.0.1:9';
 for(const key of Object.keys(process.env))if(!['PATH','TMPDIR','LANG','WORKDAY_CODEX_CLI'].includes(key))delete process.env[key];
 Object.assign(process.env,{HOME:home,CODEX_HOME:home,WORKDAY_DATA_DIR:home,HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost'});
 const question='请读取 WorkDay 的本地日期，只回复日期。';
 const action={kind:'tool',name:'workday_time',argumentsJson:'{}',reply:''};
 let store,service,unsubscribe,wireError,answer,callId;
 const mock=createMockServer({
  onError:error=>{wireError??=error;},
  respond:({body,requests})=>{
   const round=requests.length,format=body.text?.format;
   assert.equal(body.model,fixtureModel);
   assert(JSON.stringify(body.input).includes(question),'Original request missing');
   assert(!body.input.some(item=>item.call_id?.startsWith('denied_')),'Rejected call replayed');
   if(round<=2){
    assert(workdayDirectTools(body).some(t=>t.name===action.name),'Expected a direct authorized alternative');
    assert.notEqual(format?.type,'json_schema');
    return {customTool:{id:'denied_'+round,name:'exec',input:'text("unavailable_fixture")'}};
   }
   if(round===3){
    assert.equal(format?.type,'json_schema','Expected structured tool selection after two rejected batches');
    assert.deepEqual(workdayDirectTools(body),[]);
    assert.deepEqual([...format.schema.required].sort(),Object.keys(action).sort());
    const names=format.schema.properties.name.enum;
    assert(names.includes(action.name)&&!names.includes('exec'));
    return {text:JSON.stringify(action)};
   }
   assert.equal(round,4,'Recovery must finish after the verified tool result');
   const calls=body.input.filter(item=>item.type==='function_call');
   assert.equal(calls.length,1);
   const [call]=calls;
   assert.equal(call.namespace,'workday');assert.equal(call.name,action.name);
   callId=call.call_id;
   const outputs=body.input.filter(item=>item.type==='function_call_output');
   assert.equal(outputs.length,1);assert.equal(outputs[0].call_id,callId);
   answer=JSON.parse(toolOutput(outputs[0])).date;
   assert.match(answer,/^\d{4}-\d\d-\d\d$/);
   if(format?.type!=='json_schema')return {text:answer};
   const fields=format.schema.properties.name?{name:'',argumentsJson:''}:{};
   return {text:JSON.stringify({kind:'answer',...fields,reply:answer})};
  }
 });
 try{
  await new Promise((resolve,reject)=>mock.server.once('error',reject).listen(0,'127.0.0.1',resolve));
  await fs.writeFile(path.join(home,'config.toml'),[
   'model='+JSON.stringify(fixtureModel),'model_provider="fixture"',await modelCatalogSetting(cli,home,fixtureModel),
   '[model_providers.fixture]','name="Loopback fixture"','base_url="http://127.0.0.1:'+mock.server.address().port+'/v1"',
   'wire_api="responses"','supports_websockets=false','request_max_retries=0','stream_max_retries=0'
  ].join('\n'));
  const {Store}=require(path.join(app,'dist/main/storage/store.js'));
  const {Credentials}=require(path.join(app,'dist/main/storage/credentials.js'));
  const {AppService}=require(path.join(app,'dist/main/service.js'));
  const {emptyContext}=require(path.join(app,'dist/shared/types.js'));
  store=await Store.open(path.join(home,'workday.sqlite'));
  const credentials=new Credentials(path.join(home,'credentials.json'),{isEncryptionAvailable:()=>false});
  await credentials.init();
  service=new AppService(store,credentials,{},home,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
  await service.call('knowledge.setAutoMemory',{enabled:false});
  const source=await service.call('sources.save',{name:'Synthetic CLI',protocol:'codex-cli',baseUrl:'',models:[]});
  const model={sourceId:source.id,modelId:'codex-default'};
  const chat=await service.call('conversations.create',{projectId:null,date:null,model});
  const chunks=[],terminal=[];
  unsubscribe=service.subscribe(e=>{
   if(e.conversationId!==chat.id)return;
   if(e.type==='chatDelta'||e.type==='chatActivity')chunks.push(e.text??e.activity?.text??'');
   if(['chatDone','chatFailed','chatCancelled'].includes(e.type))terminal.push(e.type);
  });
  const {requestId}=await service.call('chat.send',{conversationId:chat.id,model,text:question,context:emptyContext()});
  for(let i=0;i<600&&!terminal.length;i++)await new Promise(resolve=>setTimeout(resolve,100));
  if(wireError)throw wireError;
  const request=store.get('requests',requestId);
  assert.equal(request.status,'complete','After '+mock.requests.length+' requests: '+(request.error??request.status));
  assert.deepEqual(terminal,['chatDone']);
  assert.equal(mock.requests.length,4);
  const work=store.get('workSessions',request.workId);
  assert.equal(work.usage.modelCalls,4);assert.equal(work.usage.toolCalls,1);
  const receipts=Object.values(work.runtime.agents).flatMap(a=>a.receipts);
  assert.deepEqual(receipts.map(r=>[r.name,r.callId,r.status]),[[action.name,callId,'complete']]);
  assert.equal(JSON.parse(receipts[0].result).date,answer);
  const message=store.get('messages',request.assistantMessageId);
  assert.equal(message.content,answer);
  assert.doesNotMatch(chunks.join('')+JSON.stringify(message.parts??[]),/argumentsJson|unavailable_fixture|denied_[12]/);
  console.log(JSON.stringify({passed:true,fixtureModel,loopbackRequests:mock.requests.length,rejectedCalls:2,
   structuredTool:action.name,verifiedReceipts:receipts.length,rawOutputHidden:true,terminal}));
 }finally{
  unsubscribe?.();
  try{await service?.dispose();store?.close();}finally{
   mock.server.closeAllConnections();await new Promise(resolve=>mock.server.close(resolve));
   await fs.rm(home,{recursive:true,force:true});
  }
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
