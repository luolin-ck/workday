const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {_electron} = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {launchWithWeatherFixture,getMainFixturePage} = require('../fixtures/electron-fixture-launch.cjs');
const {respondBody} = require('../fixtures/mock-responses.cjs');
const {setFixtureTheme} = require('../fixtures/appearance-fixture.cjs');
const {readPreview,readInlineImage} = require('../fixtures/chat-artifact-preview.cjs');

const root = path.resolve(__dirname,'../..');
const fragments = ['第一段到了。','第二段接上。','第三段结束。'];
const image = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKklEQVR4nO3MQREAAAwCIPunMpoh9ttBANKjCAQCgUAgEAgEAoFAIPgeDMcLALU7nFbVAAAAAElFTkSuQmCC';

async function until(check, label) {
  const end = Date.now()+12000;
  while (Date.now()<end) {
    if (await check()) return;
    await sleep(35);
  }
  throw Error('Timed out: '+label);
}

async function main() {
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-stream-window-')));
  const theme = process.env.WORKDAY_SMOKE_THEME;
  if (theme) assert.ok(['mono', 'system', 'dark'].includes(theme));
  const out = path.join(root,'output/playwright/chat-visible-artifacts/stream-feedback',executable ? 'stage' : 'source',theme ? theme+'-standard' : '');
  await fs.mkdir(out,{recursive:true});
  const errors = [];
  let textResponse, imageResponse, app;
  const server=http.createServer(async(req,res)=>{
    try {
      let raw='';
      for await (const chunk of req) raw+=chunk;
      const body=JSON.parse(raw);
      if (req.url==='/v1/images/generations') {
        assert.equal(body.model,'image-fixture');
        imageResponse=res;
      } else {
        assert.equal(req.url,'/v1/responses');
        assert.equal(body.stream,true);
        if (body.tools?.length===1 && body.tools[0].name==='workday_skill_read') {
          await respondBody(body,res);
        } else {
          assert.equal(body.model,'text-fixture');
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
          res.flushHeaders();
          textResponse=res;
        }
      }
    } catch(error) { errors.push(String(error));res.end(); }
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const base='http://127.0.0.1:'+server.address().port+'/v1';
    const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
    app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
    const page=await getMainFixturePage(app);
    page.setDefaultTimeout(10000);
    page.on('pageerror',error=>errors.push(String(error)));
    if (theme) {
      await setFixtureTheme(page,theme);
      await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'设置',exact:true}).click();
      await page.getByRole('tab',{name:'系统',exact:true}).click();
      const density=page.getByRole('group',{name:'界面密度',exact:true});
      await density.getByRole('button',{name:'标准',exact:true}).click();
      await density.getByRole('button',{name:'标准',exact:true,pressed:true}).waitFor();
    }
    const call=async(op,input)=>{const result=await page.evaluate(({op,input})=>window.workday.call(op,input),{op,input});assert.equal(result.ok,true,JSON.stringify(result));return result.value;};
    await call('knowledge.setAutoMemory',{enabled:false});
    const text=await call('sources.save',{name:'合成文本',baseUrl:base,models:[{id:'text-fixture',name:'合成文本',supportsTools:true}]});
    await call('settings.defaultModel',{model:{sourceId:text.id,modelId:'text-fixture'}});
    const pictures=await call('sources.save',{name:'合成图片',baseUrl:base,models:[{id:'image-fixture',name:'合成图片',supportsChat:false,supportsTools:false}]});
    await call('sources.imageModels',{id:pictures.id,expectedVersion:pictures.version,imageModelIds:['image-fixture']});
    await call('settings.imageGeneration',{primary:{sourceId:pictures.id,modelId:'image-fixture'},fallback:null});
    await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
    const composer=page.getByRole('textbox',{name:'消息输入',exact:true});
    const send=async value=>{await composer.fill(value);await page.getByRole('button',{name:'发送消息',exact:true}).click();};
    const assistant=page.locator('article.assistant').last();
    await send('请依次回复三段测试文字。');
    await until(()=>textResponse,'text request reached loopback');
    const waiting=assistant.locator('[data-phase="waiting"]');
    await waiting.waitFor();
    await page.emulateMedia({reducedMotion:'no-preference'});
    const animating=()=>waiting.evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.playState==='running'));
    await until(animating,'visible waiting animation');
    await page.screenshot({path:path.join(out,'waiting.png')});
    const frameDir=process.env.WORKDAY_FEEDBACK_FRAMES && path.join(out,'frames');
    const origin=await waiting.boundingBox();
    const clip={x:Math.max(0,Math.floor(origin.x)-6),y:Math.max(0,Math.floor(origin.y)-8),width:330,height:68};
    let frame=0;
    async function recordFeedback() {
      if (!frameDir) return;
      await fs.mkdir(frameDir,{recursive:true});
      for (let i=0;i<4;i++) {
        await page.screenshot({path:path.join(frameDir,String(++frame).padStart(2,'0')+'.png'),clip});
        await sleep(140);
      }
    }
    await recordFeedback();
    await page.emulateMedia({reducedMotion:'reduce'});
    await until(async()=>!await animating(),'reduced motion disables waiting animation');
    await page.emulateMedia({reducedMotion:'no-preference'});
    const emit=value=>textResponse.write('data: '+JSON.stringify(value)+'\n\n');
    let received='';
    for (const delta of fragments) {
      emit({type:'response.output_text.delta',delta});
      received+=delta;
      await until(()=>assistant.locator('.message-content[data-streaming="true"]').evaluateAll((els,wanted)=>els.some(el=>el.textContent===wanted),received),'partial text '+received);
      const caret=await assistant.locator('[data-streaming] > :last-child').evaluate(el=>{
        const style=getComputedStyle(el,'::after');
        return {animation:style.animationName,width:parseFloat(style.width)};
      });
      assert.equal(caret.animation,'reply-caret');
      assert.ok(caret.width>0);
      if (delta===fragments[1]) await page.screenshot({path:path.join(out,'streaming.png')});
      await recordFeedback();
    }
    emit({type:'response.completed',response:{id:'fixture-response',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:received}]}]}});
    textResponse.end();
    await assistant.locator('[data-streaming="true"]').waitFor({state:'detached'});
    assert.equal(await assistant.locator('.message-content').last().textContent(),received);
    await recordFeedback();
    await send('生个图，跳动的小猫');
    await until(()=>imageResponse,'image request reached loopback');
    const imagePhase=assistant.locator('[data-phase="image"]');
    await imagePhase.waitFor();
    await until(async()=>/image-fixture/.test(await assistant.textContent()),'provider image phase visible');
    await page.screenshot({path:path.join(out,'image.png')});
    const win=await app.browserWindow(page);
    await win.evaluate(w=>w.setSize(660,620));
    await until(()=>page.evaluate(()=>innerWidth===660),'narrow window');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    imageResponse.writeHead(200,{'Content-Type':'application/json'});
    imageResponse.end(JSON.stringify({data:[{b64_json:image}]}));
    await assistant.getByText('图片已生成。',{exact:true}).waitFor();
    const card=assistant.locator('.message-artifacts').getByRole('button',{name:'预览 图片 source.png',exact:true});
    await readInlineImage(card,{width:64,height:64,mime:'image/png'});
    await card.locator('img').click();
    await readPreview(app,page,'source.png',{width:64,height:64});
    await imagePhase.waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({waitingAnimation:true,reducedMotion:true,partialTextCheckpoints:fragments.length,
      imageProgress:true,imageCompleted:true,narrowWindow:true,isolated:true,externalModelRequests:0,executable:executable||require('electron'),frames:out}));
  } finally {
    server.closeAllConnections();
    try { if(app) await app.close(); } finally {
      await new Promise(resolve=>server.close(resolve));
      await fs.rm(data,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
