const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {_electron} = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const {launchWithWeatherFixture,getMainFixturePage} = require('../fixtures/electron-fixture-launch.cjs');
const {respondBody,toolOutput} = require('../fixtures/mock-responses.cjs');
const {sheet,readPreview,readInlineImage} = require('../fixtures/chat-artifact-preview.cjs');

const root = path.resolve(__dirname,'../..');
const reportName = '会话报告.html';
const reportHeading = '合成产物预览';
const previewPrompt = '请展开当前预览中的报告详情，核对结论。';
const report = '<!doctype html><html lang="zh"><head><title>会话报告</title></head><body><h1>'+reportHeading+
  '</h1><details><summary>报告详情</summary><p>核对结果为 42</p></details></body></html>';
const linkedReport = {name:'清单.html',content:'<!doctype html><html><body><h1 id="summary">合成清单</h1></body></html>'};
const linkedSource = {name:'示例源码.txt',content:'print("fixture 42")'};

function linkedReply(input) {
  // Build real links from this turn's write receipts, never from guessed paths.
  const turn=input.slice(input.findLastIndex(item=>item.role==='user')+1);
  const writes=new Set(turn.filter(item=>item.type==='function_call' && item.name==='workday_artifact_write').map(item=>item.call_id));
  const files=turn.filter(item=>item.type==='function_call_output' && writes.has(item.call_id))
    .map(item=>JSON.parse(toolOutput(item)).artifact);
  for(const file of [linkedReport,linkedSource]){
    if(!files.some(saved=>saved.name===file.name)) return {tool:{name:'workday_artifact_write',args:file}};
  }
  const href=file=>files.find(saved=>saved.name===file.name).relativePath;
  assert.match(href(linkedReport),/^work-artifacts\/[^/]+\/[^/]+\/content\.html$/);
  assert.match(href(linkedSource),/^work-artifacts\/[^/]+\/[^/]+\/content\.txt$/);
  return {text:[
    '| 交付物 | 类型 |','| --- | --- |',
    '| [查看清单]('+href(linkedReport)+'#summary) | HTML |',
    '| [查看源码]('+href(linkedSource)+') | 文本 |',
    '', '[打开源码文件]('+href(linkedSource)+')',
  ].join('\n')};
}

async function main() {
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const kind = !executable ? 'source' : executable.startsWith('/Applications/') ? 'installed' : 'stage';
  const output = path.join(root,'output/playwright/chat-visible-artifacts',kind);
  await fs.mkdir(output,{recursive:true});
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-artifact-footer-')));
  const errors = [];
  const previewActions = [];
  let imageRequests = 0, app, page;
  const server = http.createServer(async (req,res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url === '/v1/images/generations') {
        assert.equal(body.model,'image-fixture');
        res.setHeader('content-type','application/json');
        const bytes=++imageRequests === 1 ? sheet(320,1,1) : sheet(128);
        res.end(JSON.stringify({data:[{b64_json:bytes.toString('base64')}]}));
        return;
      }
      assert.equal(req.url,'/v1/responses');
      assert.equal(body.model,'text-fixture');
      await respondBody(body,res,[],{respond:({user}) => {
        if (user.includes(previewPrompt)) {
          assert.ok(body.tools?.some(t=>t.name==='workday_browser'),'可见的内部产物应直接提供浏览器工具');
          const act=args=>{previewActions.push(args.action);return {tool:{name:'workday_browser',args}};};
          if (!previewActions.length) return act({action:'observe'});
          const result=JSON.parse(body.input.findLast(i=>i.type==='function_call_output').output);
          if (previewActions.length===1) {
            assert.ok(result.text.includes(reportHeading));
            assert.doesNotMatch(result.text,/核对结果为 42/);
            const summary=result.controls.find(c=>c.name==='报告详情');
            assert.ok(summary,JSON.stringify(result));
            return act({action:'click',ref:summary.ref});
          }
          if (previewActions.length===2) {
            assert.equal(result.dispatched,true,JSON.stringify(result));
            return act({action:'observe'});
          }
          assert.match(result.text,/核对结果为 42/);
          return {text:'已展开详情，核对结果为 42。'};
        }
        if (user.includes(linkedSource.name)) return linkedReply(body.input);
        if (!user.includes(reportName)) return {text:'这是一条纯文本回复。'};
        const written = body.input.some(item => item.type==='function_call' && item.name==='workday_artifact_write');
        if (written) return {text:'会话报告已保存。'};
        return {tool:{name:'workday_artifact_write',args:{name:reportName,content:report}}};
      }});
    } catch (error) { errors.push(String(error)); res.end(); }
  });
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port+'/v1';
    const env={...process.env,WORKDAY_DATA_DIR:data}; delete env.ELECTRON_RUN_AS_NODE;
    app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env,timeout:30000},{mockHolidays:true,credentials:true});
    page=await getMainFixturePage(app);
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(String(error)));
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),data);
    await app.evaluate(({app,dialog})=>{
      globalThis.__previewDialogs=[];
      dialog.showMessageBox=async(...args)=>{
        globalThis.__previewDialogs.push(args.at(-1).message);
        return {response:0,checkboxChecked:false};
      };
      const load=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');
      const {AppService}=load('./dist/main/service.js'),original=AppService.prototype.call;
      AppService.prototype.call=function(...args){
        globalThis.__previewHost=this.browserHost;
        AppService.prototype.call=original;
        return original.apply(this,args);
      };
    });
    const win=await app.browserWindow(page);
    await win.evaluate(w=>w.setSize(1370,850));
    const button=(container,name)=>container.getByRole('button',{name,exact:true});
    const call=async(op,input)=>{
      const response=await page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);
      assert.ok(response.ok,JSON.stringify(response.error));
      return response.value;
    };
    const snapshot=name=>page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    await call('knowledge.setAutoMemory',{enabled:false});
    const text=await call('sources.save',{name:'合成文本',baseUrl:base,models:[{id:'text-fixture',name:'本地文本',supportsTools:true}]});
    const model={sourceId:text.id,modelId:'text-fixture'};
    const image=await call('sources.save',{name:'合成图片',baseUrl:base,models:[{id:'image-fixture',name:'本地图片',supportsChat:false,supportsTools:false}]});
    await call('settings.defaultModel',{model});
    await call('sources.imageModels',{id:image.id,expectedVersion:image.version,imageModelIds:['image-fixture']});
    await call('settings.imageGeneration',{primary:{sourceId:image.id,modelId:'image-fixture'},fallback:null});
    const chat=await call('conversations.create',{title:'回复产物验收',projectId:null,date:null,model});
    async function openHistory(){
      await button(page.getByRole('navigation',{name:'全局导航'}),'项目').click();
      await button(page.locator('.conversation-list'),chat.title).click();
    }
    await openHistory();
    async function send(prompt){
      await page.getByRole('textbox',{name:'消息输入'}).fill(prompt);
      await button(page,'发送消息').click();
      for(let i=0;i<250;i++){
        assert.deepEqual(errors,[]);
        const history=await call('conversations.history',{id:chat.id});
        const user=history.find(m=>m.role==='user' && m.content===prompt);
        const message=user && history.find(m=>m.role==='assistant' && m.requestId===user.requestId);
        if(message && message.status!=='running'){
          assert.equal(message.status,'complete',message.error || message.content);
          return message;
        }
        await sleep(55);
      }
      throw Error('Fixture reply did not finish: '+prompt);
    }
    const reply=m=>page.locator('article.assistant[data-message-id="'+m.id+'"]');
    const cards=m=>reply(m).locator('.message-artifacts button.message-artifact');
    const card=(message,label)=>button(reply(message).locator('.message-artifacts'),'预览 '+label);
    async function assertOutputLayout(message,count){
      await cards(message).nth(count-1).waitFor();
      const article=reply(message);
      assert.equal(await cards(message).count(),count);
      assert.equal(await article.locator('.message-actions .message-artifact').count(),0);
      assert.equal(await article.getByRole('button',{name:/^(打开文件|打开所在目录|预览)$/}).count(),0);
      const beforeActions=await article.evaluate(el=>{
        const outputs=el.querySelector('.message-artifacts'),actions=el.querySelector('.message-actions');
        return actions && !!(outputs.compareDocumentPosition(actions)&Node.DOCUMENT_POSITION_FOLLOWING)
          && outputs.getBoundingClientRect().bottom<=actions.getBoundingClientRect().top+1;
      });
      assert.ok(beforeActions,'Artifacts must sit above this message’s actions');
    }
    async function verifyPreview(pane,guest) {
      const answer=await send(previewPrompt);
      assert.match(answer.content,/核对结果为 42/);
      assert.deepEqual(previewActions,['observe','click','observe']);
      assert.equal((await readPreview(app,page,reportName,html)).id,guest.id);
      // BrowserWindow.capturePage on macOS excludes the native preview child.
      const expanded = await app.evaluate(async ({webContents},id)=>{
        const contents=webContents.fromId(id);
        const open=await contents.executeJavaScript("document.querySelector('details')?.open");
        const image=await contents.capturePage();
        return {open,png:image.toPNG().toString('base64')};
      },guest.id);
      assert.equal(expanded.open,true);
      await fs.writeFile(path.join(output,'expanded-report.png'),Buffer.from(expanded.png,'base64'));
      // Retain a real turn binding across UI transitions. A new turn can use the
      // reopened view, but pending calls from the old turn must never follow it.
      const bind=()=>app.evaluate(({app},scope)=>{
        const load=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');
        const {bindBrowser}=load('./dist/main/cowork/browser-tool.js');
        const turn=bindBrowser(globalThis.__previewHost,{...scope,requestId:load('node:crypto').randomUUID()});
        if (!turn) throw Error('可见的产物未自动绑定');
        globalThis.__previewTurn=turn;
        turn.check();
      },{conversationId:chat.id,projectId:chat.projectId});
      const revoked=async()=>assert.equal(await app.evaluate(async()=>{
        try { await globalThis.__previewTurn.execute('stale',{action:'observe'},new AbortController().signal); }
        catch (error) { return error.code; }
        return 'allowed';
      }),'PERMISSION','收起或离开产物后，旧操作必须失效');
      for(const hide of [true,false]){
        await bind();
        if(hide){
          await button(pane,'收起浏览器').click();
          await pane.waitFor({state:'hidden'});
        }else{
          await button(pane,'新建标签页').click();
          await pane.getByRole('tab',{name:'新标签页',selected:true}).waitFor();
        }
        await revoked();
        if(hide) await button(page,'打开浏览器').click();
        else await pane.getByRole('tab',{name:/会话报告/}).click();
        assert.equal((await readPreview(app,page,reportName,html)).id,guest.id);
        await revoked();
        await app.evaluate(()=>globalThis.__previewTurn.release());
      }
      assert.deepEqual(await app.evaluate(()=>globalThis.__previewDialogs),[]);
    }
    async function openArtifact(message,label,file,expected,{keyboard=false,screenshot,verify=false,link}={}){
      const control=link||card(message,label);
      if(keyboard){
        await control.focus();
        await control.press('Enter');
      } else if (link) {
        await control.click();
      } else if (expected.width) {
        await control.locator('img').click();
      } else {
        await control.getByText(file,{exact:true}).click();
      }
      const pane=page.getByRole('region',{name:'浏览器与文件预览'});
      if(link){
        const warning=page.locator('.browser-warning');
        await pane.locator('[role="tab"][aria-selected="true"][title="'+file+'"]').or(warning).first().waitFor();
        assert.deepEqual(await warning.allTextContents(),[],'A reply link must open its own generated file');
      }
      await pane.waitFor();
      const guest=await readPreview(app,page,file,expected);
      if(file===linkedReport.name) assert.equal(new URL(guest.url).hash,'#summary');
      if(file===linkedSource.name) assert.equal(await app.evaluate(({webContents},id)=>
        webContents.fromId(id).executeJavaScript("document.querySelector('pre')?.textContent"),guest.id),linkedSource.content);
      await button(pane,'打开文件').waitFor();
      await button(pane,'打开所在目录').waitFor();
      assert.equal(await button(pane,'允许 AI 操作此页').count(),0,'WorkDay 产物预览不应显示星光授权按钮');
      assert.equal(await button(pane,'接管浏览器').count(),0,'未操作预览时应保持工具栏简洁');
      if(verify) await verifyPreview(pane,guest);
      if(screenshot){
        // BrowserWindow.capturePage omits native WebContentsView pixels on macOS.
        const bytes=link ? await app.evaluate(async({webContents},id)=>
          (await webContents.fromId(id).capturePage()).toPNG().toString('base64'),guest.id)
          : await win.evaluate(async w=>(await w.capturePage()).toPNG().toString('base64'));
        await fs.writeFile(path.join(output,screenshot+'.png'),Buffer.from(bytes,'base64'));
      }
      await button(pane,'收起浏览器').click();
      return guest;
    }
    async function sampleGif(message){
      const img=card(message,'动图 animation.gif').locator('img');
      const first=await img.screenshot({animations:'allow'});
      for(let i=0;i<8;i++){
        await sleep(125);
        const next=await img.screenshot({animations:'allow'});
        if(!next.equals(first)){
          await fs.writeFile(path.join(output,'inline-gif-frame-a.png'),first);
          await fs.writeFile(path.join(output,'inline-gif-frame-b.png'),next);
          return;
        }
      }
      throw Error('The decoded inline GIF stayed on a single painted frame');
    }
    const still={width:320,height:320,mime:'image/png'};
    const atlas={width:768,height:512,mime:'image/png'};
    const animated={width:128,height:128,mime:'image/gif'};
    const html={heading:reportHeading,mime:'text/html'};
    const single=await send('生成一张图片，画一只小猫。');
    assert.equal(single.media.length,1);
    await reply(single).locator('.message-artifacts .message-artifact,.message-actions .message-artifact').first().waitFor();
    const oldIcons=await reply(single).locator('.message-actions .message-artifact').count();
    if(!await cards(single).count() && oldIcons){
      await snapshot('missing-inline-picture');
      throw Error('BUSINESS RED: PNG was delivered, but the chat contains '+await reply(single).locator('img').count()+
        ' inline pictures and '+oldIcons+' footer-only artifact icon(s)');
    }
    await assertOutputLayout(single,1);
    const singleSize=await readInlineImage(card(single,'图片 source.png'),still);
    assert.ok(singleSize.cssWidth>=100 && singleSize.cssHeight>=100,'Still picture must be readable at desktop size');
    await openArtifact(single,'图片 source.png','source.png',still);
    const animation=await send('生图生成24帧帧表，最后合成 GIF 动图。');
    assert.deepEqual(animation.media.map(m=>[m.name,m.frameCount]),[['source.png',1],['animation.gif',24]]);
    await assertOutputLayout(animation,2);
    const sheetSize=await readInlineImage(card(animation,'帧表 source.png'),atlas);
    const gifSize=await readInlineImage(card(animation,'动图 animation.gif'),animated);
    assert.ok(sheetSize.cssWidth>=120 && gifSize.cssWidth>=64,'Both sheet and GIF should render as readable content');
    await reply(animation).screenshot({path:path.join(output,'visible-reply.png'),animations:'allow'});
    await sampleGif(animation);
    await openArtifact(animation,'帧表 source.png','source.png',atlas);
    await openArtifact(animation,'动图 animation.gif','animation.gif',animated,{keyboard:true,screenshot:'gif-preview'});
    const plain=await send('用一句话说明已完成。');
    await reply(plain).getByText('这是一条纯文本回复。',{exact:true}).waitFor();
    assert.equal(await reply(plain).locator('.message-artifact,.message-artifacts').count(),0);
    const file=await send('请生成 HTML 文件 '+reportName);
    await assertOutputLayout(file,1);
    await card(file,reportName).getByText(reportName,{exact:true}).waitFor({state:'visible'});
    await reply(file).screenshot({path:path.join(output,'visible-work-file.png'),animations:'disabled'});
    await openArtifact(file,reportName,reportName,html,{screenshot:'work-file-preview',verify:true});
    const linked=await send('请生成 HTML 清单和 '+linkedSource.name+'，列出交付物。');
    await assertOutputLayout(linked,2);
    const table=reply(linked).getByRole('table');
    const standalone=button(reply(linked).locator('.message-markdown'),'打开源码文件');
    const openTable=screenshot=>openArtifact(linked,'查看清单',linkedReport.name,{heading:'合成清单',mime:'text/html'},
      {link:button(table,'查看清单'),screenshot});
    await openTable('table-link-preview');
    await openArtifact(linked,'查看源码',linkedSource.name,{mime:'text/html'},{link:button(table,'查看源码')});
    await page.reload();
    await openHistory();
    await win.evaluate(w=>w.setSize(660,620));
    await page.waitForFunction(()=>innerWidth===660);
    await assertOutputLayout(animation,2);
    await readInlineImage(card(animation,'帧表 source.png'),atlas);
    await readInlineImage(card(animation,'动图 animation.gif'),animated);
    await reply(animation).screenshot({path:path.join(output,'narrow-visible-reply.png'),animations:'allow'});
    await openArtifact(animation,'帧表 source.png','source.png',atlas,{keyboard:true});
    await openArtifact(animation,'动图 animation.gif','animation.gif',animated);
    await openArtifact(file,reportName,reportName,html,{keyboard:true});
    await assertOutputLayout(linked,2);
    await openTable();
    await openArtifact(linked,'打开源码文件',linkedSource.name,{mime:'text/html'},{link:standalone,keyboard:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(errors,[]);
    assert.equal(imageRequests,2);
    const receipt={executable:executable||require('electron'),isolated:true,externalModelRequests:0,imageFixtureRequests:imageRequests,
      inlinePng:true,inlineSheet:true,inlineGif:true,gifAnimating:true,gifFrames:animation.media[1].frameCount,
      previewActions,previewDialogs:0,hideAndSwitchRevoke:true,tableLinks:true,standaloneLink:true,reopenedLinks:true,
      fileNameVisible:true,aboveActions:true,directClick:true,keyboardOpen:true,noDuplicateActions:true,plainReply:true,
      historyReopen:true,narrowWindow:true,previewFileActions:true,sizes:{single:singleSize,sheet:sheetSize,gif:gifSize},output};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(receipt,null,2)+'\n');
    console.log(JSON.stringify(receipt));
  } catch(error) {
    if(page) await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally {
    server.closeAllConnections();
    try {if(app) await app.close();} finally {
      await new Promise(resolve=>server.close(resolve));
      await fs.rm(data,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
