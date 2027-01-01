// An isolated desktop, loopback mail/relay double and an independent WebCrypto peer.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {randomBytes, webcrypto:{subtle}} = require('node:crypto');
const {_electron} = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {launchWithWeatherFixture, getMainFixturePage} = require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme} = require('../fixtures/appearance-fixture.cjs');

const id = () => randomBytes(16).toString('hex');
const account = id(), desktop = id(), phone = id(), token = randomBytes(32).toString('hex');
const email = 'fixture@example.invalid',code = '123456';
const inbox = [],sent = [],requests = [];
const relay = http.createServer(async (req,res) => {
  let raw = '';
  for await (const block of req)raw += block;
  const body = raw ? JSON.parse(raw) : {};
  const send = data => {res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));};
  requests.push(req.url);
  if(req.url === '/v1/auth/code'){
    assert.deepEqual(body,{email,role:'desktop'});return send({ok:true});
  }
  if(req.url === '/v1/auth/verify'){
    assert.deepEqual(body,{email,code,role:'desktop',replace:true});
    return send({token,accountId:account,deviceId:desktop});
  }
  assert.ok(req.headers.authorization === 'Bearer '+token);
  if(req.url === '/v1/poll?wait=20')return send({messages:inbox.splice(0)});
  if(req.url === '/v1/send'){
    assert.equal(body.to,phone);
    assert.ok(!raw.includes('合成') && !raw.includes('验收') && /^(v1|a1|r1)\./.test(body.packet));
    sent.push(body.packet);
    return send({ok:true});
  }
  assert.equal(req.url,'/v1/logout');
  send({ok:true});
});
async function until(test){
  for(let i=0;i<150;i++){
    if(test())return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error('Timed out waiting for local relay');
}
async function pairByApproval(page,link,output,density,approve){
  const request=id();
  const key=await subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt']);
  const spki=Buffer.from(await subtle.exportKey('spki',key.publicKey)).toString('base64url');
  const text=['pair/1',account,phone,desktop,request,spki].join('|');
  const digest=await subtle.digest('SHA-256',Buffer.from(text));
  const digits=String(new DataView(digest).getUint32(0)%1000000).padStart(6,'0');
  const proposal={id:request,ts:Date.now(),spki};
  inbox.push({from:phone,packet:'p1.'+Buffer.from(JSON.stringify(proposal)).toString('base64url')});
  const shown=link.getByLabel('配对核对数字');
  await shown.waitFor();
  assert.ok((await shown.innerText()).trim()===digits);
  assert.equal(sent.length,0);
  assert.ok(await link.getByRole('button',{name:'重置配对',exact:true}).isVisible());
  assert.equal(await link.getByLabel('本次配对串').count(),0);
  assert.ok(await link.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await link.screenshot({path:path.join(output,'pending-'+density+'.png'),mask:[shown],maskColor:'#999'});
  await page.getByRole('button',{name:approve?'批准配对':'拒绝配对',exact:true}).click();
  await until(()=>sent.length===1);
  await shown.waitFor({state:'hidden'});
  const reply=sent.shift();
  if(!approve){assert.ok(reply==='r1.'+request);return;}
  assert.ok(reply.startsWith('a1.'+request+'.'));
  return Buffer.from(await subtle.decrypt({name:'RSA-OAEP'},key.privateKey,
    Buffer.from(reply.split('.')[2],'base64url'))).toString();
}
async function ask(pair,text){
  const [version,address,raw] = pair.split('.');
  assert.ok(version==='J1' && address===desktop);
  const key = await subtle.importKey('raw',Buffer.from(raw,'base64url'),'AES-GCM',false,['encrypt','decrypt']);
  const iv = randomBytes(12),request = {op:'ask',id:id(),ts:Date.now(),text};
  const params = (iv,from,to) => ({name:'AES-GCM',iv,additionalData:Buffer.from(['jarvis/1',account,from,to].join('|'))});
  const body = await subtle.encrypt(params(iv,phone,desktop),key,Buffer.from(JSON.stringify(request)));
  inbox.push({from:phone,packet:'v1.'+Buffer.concat([iv,Buffer.from(body)]).toString('base64url')});
  await until(()=>sent.length);
  const packet = Buffer.from(sent.shift().slice(3),'base64url');
  const result = JSON.parse(Buffer.from(await subtle.decrypt(params(packet.subarray(0,12),desktop,phone),key,packet.subarray(12))));
  assert.equal(result.id,request.id);
  assert.equal(result.op,'result');
  assert.ok(!JSON.stringify(result).includes('私有'));
  return result;
}
async function main(){
  const data = await fs.mkdtemp(path.join(os.tmpdir(),'workday-mobile-ui-'));
  const output = path.resolve('output/playwright/mobile-link');
  await fs.mkdir(output,{recursive:true});
  await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve));
  const server = 'http://127.0.0.1:'+relay.address().port;
  const env = {...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:path.join(data,'no-cli')};
  delete env.ELECTRON_RUN_AS_NODE;
  const screens = [],errors = [];
  let app;
  try{
    const limit = `(() => {
      const native=globalThis.fetch;
      globalThis.fetch=(url,init)=>{
        if(!String(url).startsWith(${JSON.stringify(server+'/v1/')}))throw Error('external test request disabled');
        return native(url,init);
      };
      require('electron').net.fetch=async()=>{throw Error('external test request disabled');};
    })()`;
    app = await launchWithWeatherFixture(_electron,{
      executablePath:require('electron'),args:[path.resolve('.')],env,timeout:30000
    },{mockHolidays:true},limit);
    const page = await getMainFixturePage(app);
    page.setDefaultTimeout(10000);
    await page.addLocatorHandler(page.locator('dialog.holiday-greeting[open]'),
      dialog=>dialog.evaluate(el=>el.close()));
    page.on('pageerror',() => errors.push('pageerror'));
    const call = async (name,input) => {
      const result = await page.evaluate(([op,payload]) => window.workday.call(op,payload),[name,input]);
      if(!result.ok)throw Error('Local IPC rejected '+name);
      return result.value;
    };
    const project = await call('projects.save',{name:'合成项目',directory:data,description:'私有描述'});
    const fields = {title:'验收待办',date:new Intl.DateTimeFormat('sv-SE').format(new Date()),notes:'私有备注',completed:false,projectId:project.id};
    const task = await call('tasks.save',fields);
    await call('tasks.save',{...fields,title:'私有项目',projectId:null});
    const button = name => page.getByRole('button',{name,exact:true});
    const link = page.locator('.mobile-link');
    for(const [theme,density,width,height] of [['dark','standard',1200,840],['mono','compact',660,620]]){
      await setFixtureTheme(page,theme,density);
      await app.evaluate(async ({BrowserWindow},size)=>{
        for(const win of BrowserWindow.getAllWindows()){
          if(await win.webContents.executeJavaScript('!!window.workday?.call')){
            win.setSize(...size);win.webContents.setBackgroundThrottling(false);win.showInactive();
          }
        }
      },[width,height]);
      await button('设置').click();
      await page.getByRole('tab',{name:'数据与连接'}).click();
      await button('设置连接').click();
      await link.scrollIntoViewIfNeeded();
      const metrics = await link.evaluate(node=>({
        sectionWidth:node.clientWidth,overflow:node.scrollWidth-node.clientWidth,
        offset:Math.abs(node.querySelector('h2').getBoundingClientRect().left-node.previousElementSibling.querySelector('h2').getBoundingClientRect().left)
      }));
      assert.ok(metrics.overflow<=1 && metrics.offset<=1);
      screens.push({theme,density,width,height,...metrics});
      await link.screenshot({path:path.join(output,density+'.png')});
    }
    assert.equal(requests.length,0);
    await page.getByLabel('账号服务地址').fill(server);
    await page.getByLabel('登录邮箱').fill(email);
    await button('获取验证码').click();
    await page.getByLabel('邮箱验证码').fill(code);
    await button('验证并登录').click();
    const picker = page.getByLabel('允许手机读取的项目');
    await picker.waitFor();
    assert.equal(requests.length,2);
    assert.ok(await button('开启只读查询').isDisabled());
    await picker.selectOption(project.id);
    await button('开启只读查询').click();
    const pairing = async () => {
      await button('显示配对串').click();
      return page.getByLabel('本次配对串').inputValue();
    };
    await pairByApproval(page,link,output,'compact',false);
    await setFixtureTheme(page,'dark','standard');
    await app.evaluate(({BrowserWindow})=>{
      for(const win of BrowserWindow.getAllWindows())if(win.isVisible())win.setSize(1200,840);
    });
    await button('设置').click();
    await page.getByRole('tab',{name:'数据与连接'}).click();
    await button('管理配对').click();
    const initial = await pairByApproval(page,link,output,'standard',true);
    assert.ok(initial===await pairing());
    await button('隐藏配对串').click();
    const before = await ask(initial,'有哪些未完成的待办？');
    assert.ok(before.evidence[0].includes('验收待办'));
    await call('tasks.save',{...fields,id:task.id,expectedVersion:task.version,completed:true});
    const after = await ask(initial,'项目进度怎么样？');
    assert.ok(after.spoken.includes('已完成 1'));
    await button('重置配对').click();
    const fresh = await pairing();
    assert.ok(fresh !== initial);
    assert.equal((await ask(fresh,'今天的待办')).outcome,'success');
    await button('隐藏配对串').click();
    assert.ok(await link.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await link.screenshot({path:path.join(output,'active.png')});
    await button('暂停并退出').click();
    await until(()=>requests.includes('/v1/logout'));
    assert.equal((await call('mobile.link',{type:'state'})).enabled,false);
    assert.deepEqual(errors,[]);
    const result={screens,synthetic:true,externalAPIs:false,localRelay:true,before,after,approved:true,rejected:true,rotated:true,paused:true};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));
    console.log('PASS isolated desktop, 2 layouts, reject/approve, 3 encrypted replies, changed evidence, reset and logout');
  }finally{
    await app?.close();
    relay.closeAllConnections();
    await new Promise(resolve=>relay.close(resolve));
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
