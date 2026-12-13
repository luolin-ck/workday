// Exercise the real cloud window and isolated proxy without contacting a remote host.
// A loopback-only HTTP proxy rejects each CONNECT. The success case serves an inert
// HTML fixture from the session's HTTPS protocol handler, with no TLS overrides.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
async function main(){
 const root=path.resolve(__dirname,'../..'),exe=process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-cloud-')));
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'missing-codex')};
 for(const name of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(name)||name==='ELECTRON_RUN_AS_NODE')delete env[name];
 const attempts=[];
 const proxy=http.createServer((_,res)=>{res.writeHead(502);res.end();});
 proxy.on('connect',(req,socket)=>{attempts.push(req.url);socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');});
 await new Promise((resolve,reject)=>proxy.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=proxy.address().port;
 let app;
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
  const page=await getMainFixturePage(app);
  const call=(op,input={})=>page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);
  assert.equal((await call('comfy.openCloud')).ok,false);
  assert.equal((await call('comfy.setNetwork',{network:{mode:'proxy',port}})).ok,true);
  assert.equal(attempts.length,0);
  const failed=await call('comfy.openCloud');
  assert.equal(failed.ok,false);
  assert.match(failed.error.message,/代理端口/);
  assert.ok(attempts.length>0&&attempts.every(url=>url==='cloud.comfy.org:443'));
  console.log('PASS actual proxy CONNECT, client error and cleanup, no upstream');
  await app.evaluate(({session})=>{
   const create=session.fromPartition;
   session.fromPartition=(partition,options)=>{
    const s=create(partition,options);
    if(partition.startsWith('workday-comfy-cloud-')){
     s.protocol.handle('https',()=>new Response('<!doctype html><title>Isolated test</title><p>Fixture</p>',{headers:{'Content-Type':'text/html'}}));
    }
    return s;
   };
  });
  const snapshot=()=>app.evaluate(async({BrowserWindow,session})=>{
   const windows=BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL()==='https://cloud.comfy.org/');
   if(windows.length!==1)return {count:windows.length};
   const w=windows[0],wc=w.webContents;
   return {
    count:1,id:wc.id,
    isolated:wc.session!==session.defaultSession&&!wc.session.isPersistent(),
    proxy:await wc.session.resolveProxy('https://cloud.comfy.org/'),
    title:wc.getTitle(),
    safe:await wc.executeJavaScript('!window.workday && !window.require && !window.process && !window.localStorage.getItem("fixture")'),
    visible:w.isVisible()
   };
  });
  const opened=await call('comfy.openCloud');
  assert.equal(opened.ok,true,opened.error?.message);
  const first=await snapshot();
  assert.deepEqual(first,{count:1,id:first.id,isolated:true,proxy:'PROXY 127.0.0.1:'+port,title:'Isolated test',safe:true,visible:true});
  assert.equal((await call('comfy.openCloud')).ok,true);
  assert.deepEqual(await snapshot(),first);
  assert.equal((await call('comfy.setNetwork',{network:{mode:'local'}})).ok,false);
  const close=()=>app.evaluate(async({BrowserWindow})=>{
   const cloud=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()==='https://cloud.comfy.org/');
   await cloud.webContents.executeJavaScript('localStorage.setItem("fixture","old")');
   cloud.destroy();
  });
  await close();
  assert.equal((await call('comfy.openCloud')).ok,true);
  const second=await snapshot();
  assert.notEqual(first.id,second.id);
  assert.equal(second.safe,true);
  await close();
  assert.equal((await call('comfy.setNetwork',{network:{mode:'local'}})).ok,true);
  assert.equal((await call('comfy.openCloud')).ok,false);
  assert.equal(await app.evaluate(()=>globalThis.__credentialFixture.credentialCalls),0);
  console.log('PASS isolated cloud window, no WorkDay bridge, single instance, no shared storage, locked while open, local reset');
 }finally{
  if(app)await app.close();
  proxy.closeAllConnections();
  await new Promise(resolve=>proxy.close(resolve));
  await fs.rm(data,{recursive:true,force:true});
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
