const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
async function main(){
 const root=path.resolve(__dirname,'../..'),data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-context-api-'))),folder=path.join(data,'project'),kind=process.env.WORKDAY_ELECTRON_EXECUTABLE?'stage':'source',output=path.join(root,'output/playwright','project-context-api-'+kind);await fs.mkdir(path.join(folder,'src'),{recursive:true});await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(folder,'README.md'),'LOCAL_AUTO_SENTINEL');await fs.writeFile(path.join(folder,'src/answer.ts'),'const answer="LOCAL_DEEP_SENTINEL";');let app;
 try{
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;app=await launchWithWeatherFixture(_electron,{executablePath:process.env.WORKDAY_ELECTRON_EXECUTABLE||require('electron'),args:process.env.WORKDAY_ELECTRON_EXECUTABLE?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});const page=await getMainFixturePage(app);
  await app.evaluate(({app,net,safeStorage,BrowserWindow})=>{const load=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),{AppService}=load('./dist/main/service.js'),originalCall=AppService.prototype.call;AppService.prototype.call=function(op,p){globalThis.__legacyContextService=this;return originalCall.call(this,op,p);};
   safeStorage.isEncryptionAvailable=()=>true;safeStorage.encryptString=v=>Buffer.from('synthetic:'+v);safeStorage.decryptString=v=>v.toString().slice(10);const original=net.fetch.bind(net),commit='a'.repeat(40),readme='b'.repeat(40),deep='c'.repeat(40);globalThis.__projectApi={payloads:[],git:[]};
   const answer=(text,name,args)=>{
    const id=process.getBuiltinModule('crypto').randomUUID();
    const message=name?{role:'assistant',content:null,tool_calls:[{type:'function',id,function:{name,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:text};
    return Response.json({id,choices:[{message,finish_reason:name?'tool_calls':'stop'}]});
   };
   net.fetch=async(input,init={})=>{const url=new URL(typeof input==='string'?input:input.url??input.href),fixture=globalThis.__projectApi;if(url.hostname==='api.github.com'){
    if(init.method!=='GET'||init.redirect!=='error'||init.credentials!=='omit'||init.headers.Authorization!=='Bearer SYNTHETIC_CONTEXT_PAT')throw Error('Git boundary failed');fixture.git.push({path:url.pathname,query:url.search});
    if(url.pathname==='/user')return Response.json({id:5,login:'synthetic'});
    if(url.pathname==='/repos/synthetic/context')return Response.json({id:12,name:'context',owner:{login:'synthetic'},default_branch:'main',private:true,description:'Fixture',fork:true,parent:{id:13,name:'original',owner:{login:'upstream'}},token:'EXCLUDED_REMOTE_SECRET'});
    if(url.pathname.includes('/commits/'))return new Response(commit);
    if(url.pathname.includes('/git/trees/')){if(!url.pathname.endsWith(commit))throw Error('Tree not pinned');return Response.json({tree:[{path:'README.md',mode:'100644',type:'blob',sha:readme},{path:'src',mode:'040000',type:'tree',sha:'d'.repeat(40)},{path:'src/answer.ts',mode:'100644',type:'blob',sha:deep},{path:'.env',mode:'100644',type:'blob',sha:'e'.repeat(40)}],truncated:false});}
    if(url.pathname.includes('/git/blobs/')){if(![readme,deep].some(sha=>url.pathname.endsWith(sha)))throw Error('Hidden blob should not be read');const text=url.pathname.endsWith(deep)?'GITHUB_DEEP_SENTINEL':'GITHUB_AUTO_SENTINEL';return Response.json({encoding:'base64',size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')});}throw Error('Unexpected Git route');
   }
   if(url.hostname==='context-model.invalid'){
    const body=JSON.parse(init.body);fixture.payloads.push(body);
    const entry=body.tools?.find(t=>t.function.name==='workday_skill_read')?.function.parameters?.properties?.skillId?.enum?.[0];
    if(entry)return answer(null,'workday_skill_read',{skillId:entry,path:'SKILL.md'});
    const lastUser=body.messages.findLastIndex(m=>m.role==='user');
    const question=JSON.stringify(body.messages[lastUser]?.content);
    const source=question.includes('QUERY_GIT')?'github':question.includes('QUERY_LOCAL')?'local':null;
    if(!source)return answer('Plain next turn works');
    const results=body.messages.slice(lastUser+1).filter(m=>m.role==='tool').map(m=>JSON.parse(m.content)).filter(r=>r.source===source);
    if(!results.length)return answer(null,'workday_project_read',{source,operation:'overview',path:''});
    if(results.length===1)return answer(null,'workday_project_read',{source,operation:'read',path:'src/answer.ts'});
    return answer('Verified '+source+' context '+results.at(-1).text);
   }
   if(['ipwho.is','api.open-meteo.com','geocoding-api.open-meteo.com','sousuo.www.gov.cn'].includes(url.hostname))return original(input,init);throw Error('Unapproved fixture outbound domain');};
  });
  const call=async(op,input={})=>{const result=await page.evaluate(({op,input})=>window.workday.call(op,input),{op,input});assert.equal(result.ok,true,JSON.stringify(result));return result.value;};
  await call('knowledge.setAutoMemory',{enabled:false});
  const account=await call('git.connect',{secret:'SYNTHETIC_CONTEXT_PAT'}),repository={provider:'github',connectionId:account.connectionId,repositoryId:12,owner:'synthetic',name:'context',defaultBranch:'main'},project=await call('projects.save',{name:'Automatic context fixture',description:'',directory:folder,repository});await call('knowledge.save',{name:'Not selected',content:'UNSELECTED_KNOWLEDGE_SENTINEL',projectId:project.id});const source=await call('sources.save',{name:'Synthetic model',protocol:'chat-completions',baseUrl:'https://context-model.invalid/v1',models:[{id:'plain',name:'plain',supportsTools:false}]}),model={sourceId:source.id,modelId:'plain'},chat=await call('conversations.create',{projectId:project.id,date:null,model,title:'Automatic context fixture'}),context={date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]};
  const remoteProject=await app.evaluate(async(_electron,repository)=>{const time=new Date().toISOString(),p={id:process.getBuiltinModule('crypto').randomUUID(),version:1,createdAt:time,updatedAt:time,name:'Legacy remote source',description:'',directory:null,repository,archived:false};await globalThis.__legacyContextService.store.transaction(()=>globalThis.__legacyContextService.store.put('projects',p));return p;},repository),remoteChat=await call('conversations.create',{projectId:remoteProject.id,date:null,model});
  async function send(text,target=chat){const sent=await call('chat.send',{conversationId:target.id,text,model,context});for(let i=0;i<500;i++){const history=await call('conversations.history',{id:target.id}),reply=history.find(m=>m.requestId===sent.requestId&&m.role==='assistant');if(reply&&reply.status!=='running'){assert.equal(reply.status,'complete',reply.error);return {history,reply,sent};}await new Promise(r=>setTimeout(r,100));}throw Error('Request did not finish');}
  const previousGets=await app.evaluate(()=>globalThis.__projectApi.git.length);
  await send('Hello',remoteChat);
  assert.equal(await app.evaluate(()=>globalThis.__projectApi.git.length),previousGets);
  const git=await send('QUERY_GIT is this a fork?',remoteChat),local=await send('QUERY_LOCAL read source'),next=await send('PLAIN_NEXT');
  assert.ok(git.reply.content.includes('GITHUB_DEEP_SENTINEL'));
  assert.ok(local.reply.content.includes('LOCAL_DEEP_SENTINEL'));
  assert.ok(next.reply.content.includes('Plain next turn'));
  const fixture=await app.evaluate(()=>globalThis.__projectApi);
  for(const request of fixture.payloads){
   const instructions=JSON.stringify(request.messages.filter(m=>m.role==='system'||m.role==='developer'));
   assert.ok(!instructions.includes('GITHUB_AUTO_SENTINEL')&&!instructions.includes('LOCAL_AUTO_SENTINEL'));
  }
  const inputs=JSON.stringify(fixture.payloads);
  for(const value of ['Fork: true','upstream/original','GITHUB_AUTO_SENTINEL','LOCAL_AUTO_SENTINEL','a'.repeat(40)])assert.ok(inputs.includes(value),value);
  for(const value of [folder,'UNSELECTED_KNOWLEDGE_SENTINEL','SYNTHETIC_CONTEXT_PAT','EXCLUDED_REMOTE_SECRET'])assert.ok(!inputs.includes(value));
  const toolCount=history=>history.filter(m=>m.role==='tool'&&m.toolCalls?.[0]?.kind==='project').length;
  assert.equal(toolCount(next.history),2);assert.equal(toolCount(git.history),2);
  await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();await page.locator('.conversation-list').getByRole('button',{name:'Automatic context fixture',exact:true}).click();await page.getByRole('log',{name:'对话记录',exact:true}).waitFor();await page.getByText('Plain next turn works',{exact:true}).waitFor();await page.screenshot({path:path.join(output,'query-results.png'),animations:'disabled'});
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,kind,checks:['real IPC and AppService','zero repository requests until the project tool is called','on-demand fork overview and pinned blob read','on-demand local overview and file read','conversation follow-up with native tool history','unselected Knowledge/credential/absolute path isolation','completed response visible in project chat'],gitRequests:fixture.git,runtime:await app.evaluate(({app})=>({electron:process.versions.electron,executable:process.execPath,isolated:app.getPath('userData')}))},null,2));console.log(JSON.stringify({passed:true,checks:7,output}));
 }finally{if(app)await app.close();await fs.rm(data,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
