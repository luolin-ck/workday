const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {createMockServer}=require('../fixtures/mock-model.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){const end=Date.now()+25000;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(70);}throw Error('Timed out: '+label);}
const listen=async server=>{await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));return 'http://127.0.0.1:'+server.address().port;};
async function main(){
 const root=path.resolve(__dirname,'../..'),exe=process.env.WORKDAY_ELECTRON_EXECUTABLE,data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-link-doc-'));
 const output=process.env.WORKDAY_SMOKE_OUTPUT||path.join(root,'output/playwright/browser-link-document');
 await fs.mkdir(output,{recursive:true});
 let state,origin,sourceOrigin,opens=0,logins=0,app,finishLoad;const errors=[];
 const target=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html;charset=utf-8');
  if(req.url==='/signin'){
   logins++;return res.end('<h1>登录</h1><input type="password" value="NEVER_SEND_LOGIN"><script>setTimeout(()=>location.replace("/document#/chapter"),650)</script>');
  }
  if(req.url==='/document')return res.end('<title>合成文档</title><h1>已登录的合成文档</h1><p id="body">共享这段正文。</p><textarea>NEVER_SEND_FIELD</textarea><p style="opacity:0">NEVER_SEND_HIDDEN</p><script>onhashchange=()=>document.getElementById("body").textContent="NEVER_SEND_CHANGED_DOCUMENT"</script>');
  res.writeHead(404);res.end();
 });
 const source=http.createServer((req,res)=>{
  if(req.url==='/slow'){
   finishLoad=()=>{res.setHeader('Content-Type','text/html');res.end('<h1>NEVER_SEND_BACKGROUND_TAB</h1>');};
   return;
  }
  if(req.url==='/entry'){opens++;res.writeHead(302,{Location:origin+'/signin'});}else res.writeHead(404);
  res.end();
 });
 const mock=createMockServer({onError:e=>errors.push(e.message),respond:({body})=>{
  assert.doesNotMatch(JSON.stringify(body.input),/NEVER_SEND/);
  if(!state.sent){
   const tool=body.tools.find(t=>t.name==='workday_read_link');assert(tool);state.sent=true;
   return {tool:{id:state.id,name:tool.name,args:{url:state.url}}};
  }
  const result=body.input.findLast(i=>i.type==='function_call_output'&&i.call_id===state.id);
  assert(result);state.receipt=JSON.parse(result.output);return {text:'本轮已结束。'};
 }});
 try{
  origin=await listen(target);sourceOrigin=await listen(source);const modelOrigin=await listen(mock.server);
  const env={...process.env,WORKDAY_DATA_DIR:data,CODEX_HOME:data,WORKDAY_CODEX_CLI:path.join(data,'missing-cli')};
  delete env.ELECTRON_RUN_AS_NODE;
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app);page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({dialog})=>{
   globalThis.__docPrompts=[];
   dialog.showMessageBox=async(...args)=>{
    globalThis.__docPrompts.push(args.at(-1).message);
    return {response:0,checkboxChecked:false};
   };
  });
  const call=(op,p)=>page.evaluate(async([op,p])=>{const r=await window.workday.call(op,p);if(!r.ok)throw Error(r.error.message);return r.value;},[op,p]);
  await call('knowledge.setAutoMemory',{enabled:false});
  const modelSrc=await call('sources.save',{name:'本机模拟源',baseUrl:modelOrigin+'/v1',models:[{id:'workday-mock',name:'模拟对话',supportsTools:true}]});
  const model={sourceId:modelSrc.id,modelId:'workday-mock'};await call('settings.defaultModel',{model});
  const chat=await call('conversations.create',{title:'可见页面读取验证',projectId:null,date:null,model});
  await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
  await page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
  const win=await app.browserWindow(page),winId=await win.evaluate(w=>w.id);
  const guest=async(operation)=>app.evaluate(async({BrowserWindow},{winId,operation})=>{
   const win=BrowserWindow.fromId(winId),view=win.contentView.children.find(v=>v.getVisible()&&v.webContents&&v.webContents!==win.webContents);
   if(!view)return null;
   if(operation==='changeBeforeRead'){
    // Change this synthetic SPA after identity checks but before its real text extractor runs.
    const wc=view.webContents,original=wc.executeJavaScriptInIsolatedWorld;
    wc.executeJavaScriptInIsolatedWorld=async function(world,scripts,...rest){
     if(world===1001&&scripts.some(s=>s.code.includes('createTreeWalker('))){
      wc.executeJavaScriptInIsolatedWorld=original;
      await wc.executeJavaScript('location.hash="#/other-document"');
     }
     return original.call(this,world,scripts,...rest);
    };
   }
   if(operation==='pixels')return (await view.webContents.capturePage()).toPNG().toString('base64');
   return {url:view.webContents.getURL(),title:view.webContents.getTitle(),id:view.webContents.id};
  },{winId,operation});
  const submit=async(mode,url=sourceOrigin+'/entry')=>{
   state={id:'read-'+randomUUID(),sent:false,url};
   const question='请读取文档（'+mode+'） '+url;
   await page.getByRole('textbox',{name:'消息输入'}).fill(question);
   await page.getByRole('button',{name:'发送消息',exact:true}).click();return question;
  };
  const noDialogs=async()=>assert.deepEqual(await app.evaluate(()=>globalThis.__docPrompts),[]);
  const complete=question=>until(async()=>{
   assert.deepEqual(errors,[]);const history=await call('conversations.history',{id:chat.id}),u=history.find(m=>m.role==='user'&&m.content===question);
   const r=u&&history.find(m=>m.role==='assistant'&&m.replyToMessageId===u.id);
   if(r?.error)throw Error(r.error);return r?.status==='complete';
  },'completed synthetic request');
  assert.equal(await page.getByRole('region',{name:'浏览器与文件预览'}).count(),0);
  await complete(await submit('跨站跳转'));
  await noDialogs();
  assert.equal(state.receipt.redirected,true);assert.equal(state.receipt.requestedUrl,sourceOrigin+'/entry');
  assert.match(state.receipt.text,/共享这段正文/);assert.doesNotMatch(JSON.stringify(state.receipt),/NEVER_SEND|\/signin/);
  const before=await guest('state');assert.equal(before.url,origin+'/document#/chapter');
  await complete(await submit('复用已打开页面'));
  assert.equal(state.receipt.redirected,true);assert.equal(state.receipt.requestedUrl,sourceOrigin+'/entry');
  assert.match(state.receipt.text,/共享这段正文/);assert.doesNotMatch(JSON.stringify(state.receipt),/NEVER_SEND|\/signin/);
  assert.equal((await guest('state')).id,before.id);assert.equal(logins,1);
  await page.screenshot({path:path.join(output,'read-redirect.png'),animations:'disabled'});
  await fs.writeFile(path.join(output,'visible-document.png'),Buffer.from(await guest('pixels'),'base64'));
  await guest('changeBeforeRead');
  await complete(await submit('读取期间改变文档'));
  await until(async()=>((await guest('state'))?.url===origin+'/document#/other-document'),'SPA route changed');
  assert.equal(state.receipt.error.code,'SCOPE');assert.doesNotMatch(JSON.stringify(state.receipt),/NEVER_SEND|共享这段正文/);
  await page.getByText(/读取网页文字失败.*页面已变化/).last().waitFor({state:'attached'});
  await page.screenshot({path:path.join(output,'changed-page-stopped.png'),animations:'disabled'});
  assert.equal(opens,1);
  await complete(await submit('重新读取原链接'));
  assert.equal(opens,2,'a changed SPA must not be reused for the original redirect');
  assert.equal((await guest('state')).url,origin+'/document#/chapter');
  assert.match(state.receipt.text,/共享这段正文/);
  const switched=await submit('加载中切换标签',sourceOrigin+'/slow');
  await until(()=>finishLoad,'pending page');
  await page.getByRole('button',{name:'新建标签页',exact:true}).click();
  await page.getByRole('tab',{name:'新标签页',exact:true,selected:true}).waitFor();
  finishLoad();
  await complete(switched);
  assert.ok(['SCOPE','PERMISSION'].includes(state.receipt.error.code));
  assert.equal(state.receipt.applied,false);
  assert.doesNotMatch(JSON.stringify(state.receipt),/NEVER_SEND|共享这段正文/);
  await noDialogs();
  assert.equal(opens,2);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,isolated:true,crossOriginRedirect:true,switchedTabStopped:true,transientLoginSkipped:true,
   sameVisibleTabReused:true,originLoads:opens,credentialFieldsExcluded:true,spaChangeStopped:true,dialogs:0,output}));
 }finally{try{await app?.close();}finally{for(const server of [mock.server,source,target]){server.closeAllConnections();await new Promise(ok=>server.close(ok));}}}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
