// Synthetic end-to-end test. Only the model responses and file picker are scripted.
// The app bridge, tool loop, renderer, Electron guest, navigation and inputs are real.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');

const root = path.resolve(__dirname, '../..');
const packaged = process.env.WORKDAY_ELECTRON_EXECUTABLE;
const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright/project-browser', packaged ? 'packaged' : 'source');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label) {
  const end = Date.now() + 18000;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(100);
  }
  throw Error('Timed out waiting for ' + label);
}

// The colored rectangle gives a pixel-level indication that Chromium painted the PDF,
// rather than merely opening a tab with a PDF URL or showing a download prompt.
function pdf() {
  const stream = '0 1 1 rg 42 180 316 350 re f\nBT /F1 26 Tf 48 556 Td (Browser PDF preview) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 620] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let data = '%PDF-1.4\n', xref = '0000000000 65535 f \n';
  objects.forEach((obj, i) => {
    xref += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
  });
  return data + 'xref\n0 6\n' + xref + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + data.length + '\n%%EOF\n';
}

async function documents(folder) {
  await fs.writeFile(path.join(folder, 'chart.pdf'), pdf());
  await fs.writeFile(path.join(folder, 'report.html'), '<!doctype html><title>Local report</title><h1>Rendered HTML</h1>');
  await fs.writeFile(path.join(folder, 'notes.md'), '# Rendered Markdown\n\n**Verified**');
  await fs.writeFile(path.join(folder, 'cost.csv'), 'Name,Cost\nProject,3280');
  await fs.copyFile(path.join(root,'tests/fixtures/attachment-image.jpg'),path.join(folder,'photo.jpg'));
  // Small OOXML parts exercise the actual unzip and DOM preview paths.
  for (const [name,entry,xml] of [
    ['report.docx','word/document.xml','<document><body><p><r><t>Word preview</t></r></p></body></document>'],
    ['slides.pptx','ppt/slides/slide1.xml','<slide><p><r><t>Slides preview</t></r></p></slide>'],
    ['table.xlsx','xl/worksheets/sheet1.xml','<worksheet><sheetData><row r="1"><c r="B1"><v>4088</v></c></row></sheetData></worksheet>']
  ]) {
    await fs.mkdir(path.dirname(path.join(folder,entry)), {recursive:true});
    await fs.writeFile(path.join(folder,entry),xml);
    execFileSync('/usr/bin/zip',['-q',name,entry],{cwd:folder});
  }
}

function syntheticServer() {
  const state = {actions:[], screenshot:false, errors:[], pending:null, mode:'operate',draftRounds:0,requests:0};
  const server = http.createServer(async (req,res)=>{
    if (req.url === '/demo' || req.url === '/demo?draft=1') {
      res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
      res.end(`<!doctype html><title>Browser fixture</title><style>body{font:20px system-ui;padding:28px}input,button{font:inherit;margin:8px;padding:6px}</style>
        <h1>Selected project heading</h1><label>Note<input aria-label="Note" id="note"></label>
        <button onclick="document.querySelector('output').textContent='Saved '+document.querySelector('input').value+' '+(++window.count)">Save</button>
        <output>Ready</output><button aria-label="Visual" style="position:fixed;left:50%;top:65%;margin:0;transform:translate(-50%,-50%)" onclick="this.textContent='Visual click verified'">Visual target</button><script>window.count=0</script>`);
      return;
    }
    if(req.url!=='/v1/responses'){res.writeHead(404);res.end();return;}
    state.requests++;
    const reply = output=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({status:'completed',output}));};
    const tool = (name,args)=>reply([{type:'function_call',name,call_id:randomUUID(),arguments:JSON.stringify(args)}]);
    const answer = text=>reply([{type:'message',role:'assistant',content:[{type:'output_text',text}]}]);
    const act = args=>{state.actions.push(args.action);tool('workday_browser',args);};
    try {
      let raw='';for await(const c of req)raw+=c;
      const {input,tools=[]}=JSON.parse(raw);
      const entry=tools.find(t=>t.name==='workday_skill_read')?.parameters?.properties?.skillId?.enum?.[0];
      if(entry)return tool('workday_skill_read',{skillId:entry,path:'SKILL.md'});
      const result=()=>JSON.parse(input.findLast(i=>i.type==='function_call_output').output);
      if(state.mode==='revoke'&&state.pendingDispatched){
        assert.ok(['PERMISSION','SCOPE'].includes(result().error?.code),'takeover must block the delayed click');
        return answer('已由你接管浏览器。');
      }
      assert.ok(tools.some(t=>t.name==='workday_browser'),'browser tool should be available by default');
      if(state.mode==='draft'){
        switch(++state.draftRounds){
          case 1:return act({action:'navigate',url:'http://127.0.0.1:'+server.address().port+'/demo?draft=1'});
          case 2:return act({action:'observe'});
          case 3:assert.match(JSON.stringify(result()),/Selected project heading/);return answer('新对话已打开并读取网页。');
          default:throw Error('unexpected draft request');
        }
      }
      const control=(name)=>{const observed=result();const found=observed.controls?.find(c=>c.name===name);assert.ok(found,JSON.stringify(observed));return found.ref;};
      if(state.mode==='revoke'){
        if(!state.observedForTakeover){
          state.observedForTakeover=true;
          return act({action:'observe'});
        }
        const ref=control('Save');
        state.pending=()=>{state.pendingDispatched=true;act({action:'click',ref});};
        return;
      }
      switch(state.actions.length){
        case 0:return act({action:'observe'});
        case 1:return act({action:'type',ref:control('Note'),text:'same-page'});
        case 2:return act({action:'observe'});
        case 3:return act({action:'click',ref:control('Save')});
        case 4:return act({action:'observe'});
        case 5:assert.match(JSON.stringify(result()),/Saved same-page 1/);return act({action:'screenshot'});
        case 6:{
          const image=input.at(-1)?.content?.find?.(p=>p.type==='input_image')?.image_url;
          assert.match(image||'',/^data:image\/(png|jpeg);base64,/);
          assert.ok(image.length>1000);
          state.screenshot=true;
          const {width,height}=result();
          return act({action:'click',x:Math.floor(width/2),y:Math.floor(height*0.65)});
        }
        case 7:assert.equal(result().dispatched,true,JSON.stringify(result()));return act({action:'observe'});
        case 8:assert.match(JSON.stringify(result()),/Visual click verified/);return answer('已核对结果。\n\n[查看本地报告](./report.html)');
        default:throw Error('unexpected model round');
      }
    }catch(error){state.errors.push(String(error));res.writeHead(500);res.end('{}');}
  });
  return {state,server};
}

async function main(){
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-browser-smoke-'));
  const folder=path.join(data,'project');await fs.mkdir(folder);await documents(folder);
  const {server,state}=syntheticServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
  let app,page,windowId;
  const checks=[];
  const button=name=>page.getByRole('button',{name,exact:true});
  const call=async(op,input)=>{const result=await page.evaluate(([op,input])=>window.workday.call(op,input),[op,input]);assert.equal(result.ok,true,JSON.stringify(result.error));return result.value;};
  const size=(width,height)=>app.evaluate(({BrowserWindow},{windowId,width,height})=>BrowserWindow.fromId(windowId).setSize(width,height),{windowId,width,height});
  // Read the native view that is actually attached to this window. Never inject actions here.
  const inspect=async(capture)=>app.evaluate(async({BrowserWindow},{windowId,capture})=>{
    const win=BrowserWindow.fromId(windowId);
    const view=win.contentView.children.find(v=>v.getVisible()&&v.webContents&&v.webContents!==win.webContents&&!v.webContents.isDestroyed());
    if(!view)return null;
    const wc=view.webContents;
    const page=await wc.executeJavaScript(`({title:document.title,body:document.body?.innerText.slice(0,300),heading:document.querySelector('h1')?.textContent,cell:document.querySelector('td:last-child')?.textContent,image:document.querySelector('img')?.naturalWidth||0,bridge:typeof window.workday})`).catch(()=>({}));
    const result={...page,id:wc.id,url:wc.getURL(),bounds:view.getBounds()};
    if(capture){
      const image=await wc.capturePage(),pixels=image.toBitmap();
      let cyan=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>220&&pixels[i+1]>220&&pixels[i+2]<40)cyan++;
      result.cyan=cyan;
      result.png=image.toPNG().toString('base64');
    }
    return result;
  },{windowId,capture});
  async function capture(name,accept=()=>true){
    const view=await until(async()=>{const v=await inspect(true);return v&&accept(v)&&v;},name+' painted');
    assert.ok(view.bounds.width>100&&view.bounds.height>100);
    assert.equal(view.bridge,'undefined','the guest must not inherit WorkDay IPC');
    await fs.writeFile(path.join(output,name+'.png'),Buffer.from(view.png,'base64'));
    return view;
  }
  async function pick(filename){
    await app.evaluate(({dialog},file)=>{
      const original=dialog.showOpenDialog;
      dialog.showOpenDialog=async()=>{dialog.showOpenDialog=original;return {canceled:false,filePaths:[file]};};
    },path.join(folder,filename));
    await button('打开文件预览').click();
  }
  try {
    app=await launchWithWeatherFixture(_electron,{executablePath:packaged||require('electron'),args:packaged?[]:[root],env,timeout:35000},{mockHolidays:true,credentials:true});
    page=await getMainFixturePage(app);page.setDefaultTimeout(15000);
    page.on('pageerror',error=>state.errors.push(error.message));
    windowId=await app.evaluate(async({BrowserWindow,dialog})=>{
      globalThis.__previewConfirmations=[];
      dialog.showMessageBox=async(...args)=>{globalThis.__previewConfirmations.push(args.at(-1).message);return {response:0,checkboxChecked:false};};
      for(const w of BrowserWindow.getAllWindows())if(await w.webContents.executeJavaScript('!!window.workday?.call')){
        w.webContents.setBackgroundThrottling(false);w.showInactive();return w.id;
      }
      throw Error('missing main window');
    });
    await size(1520,920);
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    await call('knowledge.setAutoMemory',{enabled:false});
    const source=await call('sources.save',{name:'Synthetic browser model',baseUrl:origin+'/v1',protocol:'responses',models:[{id:'fixture',name:'Fixture',supportsTools:true}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['fixture']});
    const model={sourceId:source.id,modelId:'fixture'};
    await call('settings.defaultModel',{model});
    const project=await call('projects.save',{name:'合成浏览器项目',description:'',directory:folder});
    const chat=await call('conversations.create',{title:'浏览器验收',projectId:project.id,date:null,model});
    await button('项目').click();await button('浏览器验收').click();
    const header=page.locator('.browser-chat > .browser-header');
    async function checkHeader(titled) {
      const result=await header.evaluate(el=>{
        const sidebar=document.querySelector('.project-shortcuts'),toggle=el.querySelector('.browser-icon');
        const a=el.getBoundingClientRect(),b=sidebar.getBoundingClientRect(),icon=toggle.getBoundingClientRect();
        return { title:!!el.querySelector('strong'),aligned:a.top===b.top&&a.bottom===b.bottom,
          height:a.height,expected:parseFloat(getComputedStyle(el).getPropertyValue('--size-browserHeader')),
          lines:[el,sidebar].map(n=>parseFloat(getComputedStyle(n).borderBottomWidth)),
          icon:[icon.width,icon.height],floating:getComputedStyle(toggle).position==='absolute' };
      });
      assert.equal(result.title,titled);assert.equal(result.aligned,true);
      assert.equal(result.height,result.expected);assert.deepEqual(result.lines,titled?[1,1]:[0,0]);
      assert.deepEqual(result.icon,[28,28]);assert.equal(result.floating,!titled);
    }
    await page.locator('.messages-empty').waitFor();
    await checkHeader(false);
    await button('打开浏览器').click();
    const address=page.getByRole('textbox',{name:'网址',exact:true});
    await address.waitFor();
    await checkHeader(true);
    await address.fill(origin+'/demo');await address.press('Enter');
    const live=await capture('website',v=>v.title==='Browser fixture');
    await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).webContents.send('workday:update-state',
      {status:'available',currentVersion:'0.2.0',version:'0.2.1'}),windowId);
    const card=page.getByRole('region',{name:'WorkDay 更新'});
    await card.waitFor();
    await card.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
    const top=(await card.boundingBox()).y;
    console.log(JSON.stringify({updateTop:top,browserBefore:live.bounds,browserWithCard:(await inspect())?.bounds}));
    await until(async()=>{const v=await inspect();return v?.id===live.id && v.bounds.y+v.bounds.height<=top;},'browser makes space above update card');
    await card.getByRole('button',{name:'稍后'}).click();
    await until(async()=>{const v=await inspect();return v?.id===live.id && v.bounds.height===live.bounds.height;},'browser restored after update card');
    checks.push('update card stays clickable above the native browser without losing the page');
    const separator=page.getByRole('separator',{name:'调整浏览器宽度'});
    await separator.press('ArrowLeft');
    await until(async()=>{const v=await inspect();return v?.id===live.id&&v.bounds.width!==live.bounds.width;},'split resize updates native guest');
    await button('展开浏览器').click();await button('恢复分栏').click();
    await button('新建标签页').click();
    const tab=page.getByRole('tab',{name:'Browser fixture',exact:true});
    await tab.click();
    await until(async()=>(await inspect())?.id===live.id,'same tab survives switching');
    checks.push('project browser, split resize, expand, multiple tabs and same instance');
    const noDialogs=async()=>assert.deepEqual(await app.evaluate(()=>globalThis.__previewConfirmations),[]);
    const takeover=button('接管浏览器');
    const send=async text=>{
      await page.getByRole('textbox',{name:'消息输入',exact:true}).fill(text);
      await button('发送消息').click();
    };
    assert.equal(await button('允许 AI 操作此页').count(),0);
    assert.equal(await takeover.count(),0);
    await send('请核对测试网页并填写备注。');
    await until(async()=>{
      assert.deepEqual(state.errors,[]);
      const reply=(await call('conversations.history',{id:chat.id})).findLast(m=>m.role==='assistant');
      if(reply?.status==='failed')throw Error('browser turn failed: '+reply.error);
      return reply?.status==='complete';
    },'browser model response');
    assert.deepEqual(state.actions,['observe','type','observe','click','observe','screenshot','click','observe']);
    assert.equal(state.screenshot,true);
    const changed=await capture('same-page-after-model-input',v=>v.body?.includes('Saved same-page 1'));
    assert.equal(changed.id,live.id);
    await takeover.waitFor({state:'hidden'});
    await noDialogs();
    checks.push('same-page input and clicks, screenshot sent and visual click verified without any dialog');
    await page.screenshot({path:path.join(output,'split-shell.png')});
    await page.getByRole('button',{name:/查看本地报告/}).click();
    await capture('html-from-chat',v=>v.heading==='Rendered HTML');
    checks.push('chat HTML link opened local project file');
    await tab.click();
    await until(async()=>(await inspect())?.id===live.id,'return to shared page');
    state.mode='revoke';
    await send('请观察网页，等我接管');
    await until(()=>{assert.deepEqual(state.errors,[]);return state.pending;},'held model response');
    await takeover.click();await takeover.waitFor({state:'hidden'});
    state.pending();state.pending=null;
    await until(async()=>{
      assert.deepEqual(state.errors,[]);
      const last=(await call('conversations.history',{id:chat.id})).findLast(m=>m.role==='assistant');
      return last&&last.status!=='running';
    },'settle stale action');
    await noDialogs();
    assert.equal((await inspect()).id,live.id);
    assert.match((await inspect()).body,/Saved same-page 1/);
    checks.push('takeover rejects outstanding model action');
    for(const [filename,accept] of [
      ['notes.md',v=>v.heading==='Rendered Markdown'],
      ['cost.csv',v=>v.cell==='3280'],
      ['photo.jpg',v=>v.image>0],
      ['report.docx',v=>v.body?.includes('Word preview')],
      ['slides.pptx',v=>v.body?.includes('Slides preview')],
      ['table.xlsx',v=>v.cell==='4088'],
      ['chart.pdf',v=>v.cyan>2500]
    ]){
      await pick(filename);
      await capture(filename.replace('.','-'),accept);
      checks.push(filename+' rendered');
      await page.getByRole('tab',{selected:true}).locator('..').getByRole('button').click();
    }
    await tab.click();
    await size(730,760);
    await page.locator('.project-browser[data-stacked=true]').waitFor();
    const narrow=await capture('narrow-guest',v=>v.id===live.id&&v.bounds.width<700);
    assert.ok(narrow.bounds.x>=0&&narrow.bounds.x+narrow.bounds.width<=731);
    await page.screenshot({path:path.join(output,'narrow-shell.png')});
    await button('展开浏览器').click();await button('恢复上下分栏').click();
    await button('收起浏览器').click();
    await until(async()=>!(await inspect()),'collapse hides native page');
    await checkHeader(true);
    await button('打开浏览器').click();
    await until(async()=>(await inspect())?.id===live.id,'reopen retains native page');
    checks.push('narrow window and collapse/reopen');
    await size(1520,920);
    await button('新建标签页').click();
    await page.getByRole('tab',{name:'新标签页',exact:true,selected:true}).waitFor();
    assert.equal(await address.inputValue(),'');
    assert.equal(await button('允许 AI 操作此页').count(),0);
    state.mode='draft';
    const blankPrompt='请在空白标签页中打开测试网页并告诉我标题。';
    await send(blankPrompt);
    await until(async()=>{
      assert.deepEqual(state.errors,[]);
      const rows=await call('conversations.history',{id:chat.id});
      const user=rows.find(m=>m.role==='user'&&m.content===blankPrompt);
      const last=user&&rows.find(m=>m.role==='assistant'&&m.replyToMessageId===user.id);
      if(last?.status==='failed')throw Error(last.error);
      return state.draftRounds===3&&last?.status==='complete';
    },'navigate from a blank tab');
    const blank=await capture('blank-navigated',v=>v.url===origin+'/demo?draft=1'&&v.heading==='Selected project heading');
    assert.notEqual(blank.id,live.id);
    await noDialogs();
    checks.push('AI opens the requested website in a blank tab without prompts');
    await button('项目操作 '+project.name).click();
    await page.getByRole('menuitem',{name:'新建聊天',exact:true}).click();
    await until(async()=>await page.locator('.conversation-row.selected').count()===0,'new project draft');
    await page.locator('.messages-empty').waitFor();
    await checkHeader(false);
    state.draftRounds=0;
    assert.equal(await address.count(),0,'new chat starts with an unopened browser');
    await until(async()=>!(await inspect()),'previous chat hidden');
    await send('请打开测试网页并告诉我标题。');
    const newChat=await until(async()=>{
      assert.deepEqual(state.errors,[]);
      const current=(await call('state.get',{})).conversations.find(c=>c.id!==chat.id&&c.projectId===project.id);
      return current&&!current.activeRequestId&&current;
    },'first send saves chat and finishes navigation');
    const history=()=>call('conversations.history',{id:newChat.id});
    const messages=await history(),last=messages.findLast(m=>m.role==='assistant');
    assert.equal(last?.status,'complete',last?.error);
    assert.equal(state.draftRounds,3);
    await address.waitFor();
    await takeover.waitFor({state:'hidden'});
    await button('发送消息').locator('..').hover();
    const tip=page.getByRole('tooltip').filter({hasText:'发送'});
    await tip.waitFor();
    const tipBox=await tip.boundingBox(),viewport=await page.locator('.browser-viewport').boundingBox();
    assert.ok(tipBox&&viewport&&tipBox.x+tipBox.width<=viewport.x+1,'send tooltip stays within the chat pane');
    const drafted=await capture('draft-navigated',v=>v.url===origin+'/demo?draft=1'&&v.heading==='Selected project heading');
    assert.notEqual(drafted.id,live.id);
    assert.notEqual(drafted.id,blank.id,'identical URLs in different chats must use different views');
    checks.push('first message opens browser on demand in its own chat, page visible while hovering send');
    await page.mouse.move(0,0);
    const composer=page.getByRole('textbox',{name:'消息输入',exact:true});
    await composer.fill('保留原有草稿');
    // Selecting text in the guest must leave the existing draft untouched.
    const requestsBefore=state.requests;
    const selected=await app.evaluate(async({webContents},id)=>{
      const guest=webContents.fromId(id);guest.focus();
      return guest.executeJavaScript("const range=document.createRange();range.selectNodeContents(document.querySelector('h1'));getSelection().removeAllRanges();getSelection().addRange(range);getSelection().toString()");
    },drafted.id);
    assert.equal(selected,'Selected project heading');
    assert.equal(await button('引用选中文本').count(),0);
    assert.equal(await composer.inputValue(),'保留原有草稿');
    assert.equal((await history()).length,messages.length);
    assert.equal(state.requests,requestsBefore);
    await page.screenshot({path:path.join(output,'selection-draft.png')});
    checks.push('page selection leaves the draft unchanged with no quote action or message sent');
    assert.deepEqual(state.errors,[]);
    const confirmations=await app.evaluate(()=>globalThis.__previewConfirmations.length);
    assert.equal(confirmations,0);
    const result={ok:true,packaged:!!packaged,checks,confirmations,actions:state.actions};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  }catch(error){
    const v=await inspect(true).catch(()=>null);
    if(v?.png){await fs.writeFile(path.join(output,'failed-guest.png'),Buffer.from(v.png,'base64'));delete v.png;}
    await page?.screenshot({path:path.join(output,'failed-shell.png'),timeout:3000}).catch(()=>{});
    const result={ok:false,checks,error:String(error),guest:v,actions:state.actions,errors:state.errors};
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.error(JSON.stringify(result));throw error;
  }finally{
    state.pending?.();
    try{await app?.close();}finally{
      server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
      await fs.rm(data,{recursive:true,force:true});
    }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
