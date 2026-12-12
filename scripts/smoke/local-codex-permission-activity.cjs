// Real signed Electron shell, real local CLI, synthetic loopback provider and page.
// The two native dialog decisions are controlled independently of the model.
const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {respondBody}=require('../fixtures/mock-responses.cjs');
const root=path.resolve(__dirname,'../..');
async function until(fn,label){
 const end=Date.now()+45000;
 while(Date.now()<end){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,100));}
 throw Error('Timed out: '+label);
}

async function main(){
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const cli=process.env.WORKDAY_CODEX_CLI;
 assert(path.isAbsolute(cli),'Set WORKDAY_CODEX_CLI to installed Codex');
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/local-codex-permission-activity');
 const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-link-ui-'));
 const home=path.join(data,'cli');await fs.mkdir(home);await fs.mkdir(output,{recursive:true});
 let choice='deny',round=0,app,origin;
 const hits={allow:0,deny:0},errors=[];
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.url==='/allow'||req.url==='/deny'){
    hits[req.url.slice(1)]++;res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<h1>Approved fixture heading</h1><input value="unshared-fixture-input"><textarea>unshared-fixture-input</textarea><p style="opacity:0">unshared-fixture-input</p><p style="margin-top:200vh">Below fold fixture</p>');return;
   }
   if(req.url!=='/v1/responses'){res.writeHead(404);res.end();return;}
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw);assert.equal(body.model,'gpt-5.4');round++;
   if(round%2===0){
    const result=body.input.findLast(x=>x.type==='function_call_output');
    assert(result);const returned=JSON.stringify(result.output);
    if(choice==='allow'){assert.match(returned,/Approved fixture heading/);assert.match(returned,/Below fold fixture/);}
    else assert.match(returned,/拒绝/);
    assert.doesNotMatch(returned,/unshared-fixture-input/);
    await respondBody(body,res,[],{respond:()=>({text:choice==='allow'?'共享完成':'已尊重拒绝'})});return;
   }
   const url=origin+'/'+choice;const schema=require('../fixtures/local-codex-tools.cjs').workdayDirectTools(body).find(t=>t.name==='workday_read_link');
   assert(schema);assert.deepEqual(schema.parameters.properties.url.enum,[url]);
   res.writeHead(200,{'Content-Type':'text/event-stream'});let sequence=0;
   const event=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:sequence++,...fields})+'\n\n');
   const response={id:'resp_'+randomUUID(),object:'response',status:'in_progress',model:body.model,output:[]};
   event('response.created',{response});
   const commentary={type:'message',id:'msg_'+randomUUID(),role:'assistant',phase:'commentary',status:'completed',content:[{type:'output_text',text:'我会先申请读取示例网页。',annotations:[]}]};
   event('response.output_item.added',{output_index:0,item:{...commentary,content:[],status:'in_progress'}});
   event('response.output_text.delta',{output_index:0,item_id:commentary.id,content_index:0,delta:commentary.content[0].text});
   event('response.output_item.done',{output_index:0,item:commentary});
   const fc={type:'function_call',id:'fc_'+randomUUID(),call_id:'call_'+randomUUID(),namespace:'workday',name:'workday_read_link',arguments:JSON.stringify({url}),status:'completed'};
   event('response.output_item.added',{output_index:1,item:{...fc,arguments:'',status:'in_progress'}});
   event('response.output_item.done',{output_index:1,item:fc});
   event('response.completed',{response:{...response,status:'completed',output:[commentary,fc],usage:{input_tokens:10,output_tokens:8,total_tokens:18}}});res.end();
  }catch(e){errors.push(e.message);if(!res.headersSent)res.writeHead(500);res.end();}
 });
 try{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
  await fs.writeFile(path.join(home,'config.toml'),'model="gpt-5.4"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="Fixture"\nbase_url="'+origin+'/v1"\nwire_api="responses"\nsupports_websockets=false\nrequest_max_retries=0\nstream_max_retries=0\n');
  const env={...process.env,HOME:home,CODEX_HOME:home,WORKDAY_DATA_DIR:path.join(data,'workday'),HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',ALL_PROXY:'http://127.0.0.1:9',NO_PROXY:'127.0.0.1,localhost'};
  for(const k of Object.keys(env))if(/API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CREDENTIAL/i.test(k))delete env[k];delete env.ELECTRON_RUN_AS_NODE;
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:35000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app);page.setDefaultTimeout(15000);
  const call=async(op,input)=>{const r=await page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);assert(r.ok,r.error?.message);return r.value;};
  await app.evaluate(({dialog})=>{
   globalThis.prompts=[];
   dialog.showMessageBox=async(...args)=>{
    const opts=args.at(-1);globalThis.prompts.push({message:opts.message,detail:opts.detail,buttons:opts.buttons});
    return new Promise(resolve=>{globalThis.setDecision=value=>resolve({response:value,checkboxChecked:false});});
   };
  });
  await call('knowledge.setAutoMemory',{enabled:false});
  const source=await call('sources.save',{name:'Fixture CLI',protocol:'codex-cli',baseUrl:'',models:[]}),model={sourceId:source.id,modelId:'codex-default'};
  await call('settings.defaultModel',{model});
  await page.getByRole('button',{name:'项目',exact:true}).click();
  for(const [i,mode] of ['deny','allow'].entries()){
   choice=mode;const title='合成网页确认 '+mode;const conversation=await call('conversations.create',{title,projectId:null,date:null,model});
   await page.getByRole('button',{name:title,exact:true}).click();
   const composer=page.getByRole('textbox',{name:'消息输入',exact:true});await composer.fill('请查看这个测试网页 '+origin+'/'+mode);
   await page.getByRole('button',{name:'发送消息',exact:true}).click();
   const history=()=>call('conversations.history',{id:conversation.id});
   const prompts=await until(async()=>{assert.deepEqual(errors,[]);const h=await history();const a=h.findLast(m=>m.role==='assistant');assert(!a?.error,a?.error);const p=await app.evaluate(()=>globalThis.prompts);return p.length===i+1&&p;},'scoped native confirmation');
   assert.deepEqual(hits,{allow:0,deny:0});assert(prompts[i].detail.includes(origin+'/'+mode));assert(prompts[i].detail.includes('Fixture CLI · codex-default'));assert.deepEqual(prompts[i].buttons,['拒绝','允许读取一次']);
   await page.getByText('我会先申请读取示例网页。',{exact:true}).first().waitFor();
   await app.evaluate((_args,decision)=>globalThis.setDecision(decision),mode==='allow'?1:0);
   const final=await until(async()=>{assert.deepEqual(errors,[]);const h=await history(),a=h.findLast(m=>m.role==='assistant');assert(!a?.error,a?.error);return a?.status==='complete'&&a;},'completed UI chat');
   assert.equal(final.content,mode==='allow'?'共享完成':'已尊重拒绝');assert.equal(hits.deny,0);
   await page.screenshot({path:path.join(output,mode+'.png')});
  }
  assert.deepEqual(hits,{allow:1,deny:0});assert.equal(round,4);
  console.log(JSON.stringify({passed:true,executable:exe,realCli:true,decisions:2,pageLoads:hits,rounds:round,publicCommentary:true,fixtureOnly:true}));
 }finally{try{await app?.close();}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(data,{recursive:true,force:true});}}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
