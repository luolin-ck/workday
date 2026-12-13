// Replays a long agent turn with local fixtures. No model, browser or schedule execution.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme, assertBackground } = require('../fixtures/appearance-fixture.cjs');

function example(chat, model, interrupted) {
  const requestId = randomUUID(), id = randomUUID(), createdAt = new Date().toISOString();
  const common = { conversationId:chat.id, requestId, createdAt, status:'complete', snapshot:{model} };
  const user = { ...common, id:randomUUID(), role:'user', content:'如何用代码做一支 30 秒的产品演示视频？请给出可复用的制作流程。' };
  const parts = [], toolCalls = [];
  const notes = ['整理演示目标和画面尺寸。','拆分产品首屏、功能演示和结束页。','检查每段分镜的时长。',
    '将画面时长按帧率换算为帧数。','让转场与分镜时间一致。','核对视频和音轨的总长度。',
    '为产品截图保留安全边距。','检查标题和字幕的对齐。','对比静帧和实际导出的画面。','检查第一个关键帧。',
    '核对切换帧。','逐项检查末帧。','整理导出选项。','确认帧率、总帧数与交付格式。','核对文件内容。','完成交付前的复核。'];
  const tools = ['write','read','validate','write'];
  for (const [i,text] of notes.entries()) {
    parts.push({type:'activity',activity:{id:'s'+i,kind:'summary',status:'complete',text}});
    if (i % 4 === 3) {
      const tool = {id:randomUUID(),name:'workday_artifact_'+tools[toolCalls.length],arguments:'{}',status:'success',result:'合成回执 '+i};
      toolCalls.push(tool);
      parts.push({type:'tool',id:tool.id});
    }
  }
  const answer = [
    '## 从分镜到成片',
    '建议把演示拆成 **3 个场景**，用一份数据表控制文案、素材和时长。换产品时，只需替换这份数据。',
    '1. **开场 · 0–4 秒**　用一张截图点出用户遇到的问题。\n2. **演示 · 4–25 秒**　跟随一次完整操作，用局部放大突出关键步骤。\n3. **收尾 · 25–30 秒**　展示操作结果，留出阅读时间。',
    '### 怎样验收',
    '以 `30 fps` 输出时，整片应有 **900 帧**。先检查转场前后的静帧，再导出 MP4，最后核对字幕与音轨。'
  ].join('\n\n');
  if (!interrupted) {
    const split = answer.indexOf('3 个场景');
    parts.push({type:'text',text:answer.slice(0,split)}, {type:'activity',activity:{id:'last',kind:'summary',status:'complete',text:'核对最终稿。'}}, {type:'text',text:answer.slice(split)});
  }
  const assistant = { ...common, id:randomUUID(), role:'assistant', replyToMessageId:user.id, parts, toolCalls, content:interrupted?'':answer };
  if (interrupted) Object.assign(assistant,{status:'failed',error:'模型调用已达到工作或节点预算'});
  const artifacts = ['分镜脚本.txt','帧数检查表.txt','视频制作指南.html'].map(name => ({
    id:randomUUID(), workId:id, name, mime:name.endsWith('.html')?'text/html':'text/plain', revision:1,
    validation:{status:'valid',errors:[],checks:[]},bytes:500,createdAt,relativePath:name,sha256:'a'.repeat(64)
  }));
  const work = { id, ...common, userMessageId:user.id, assistantMessageId:assistant.id, artifacts, model, events:[], inbox:[],
    status:interrupted?'budget_exhausted':'completed', canResumeTimeLimit:interrupted, stopReason:assistant.error };
  return { work, history:[user,assistant] };
}

async function main() {
  const root = path.resolve(__dirname,'../..'), executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'workday-reply-')));
  const output = process.env.WORKDAY_SMOKE_OUTPUT || path.join(root,'output/playwright/agent-reply',executable?'stage':'source');
  const env = { ...process.env, WORKDAY_DATA_DIR:data, CODEX_HOME:path.join(data,'codex'), WORKDAY_CODEX_CLI:path.join(data,'missing-cli') };
  delete env.ELECTRON_RUN_AS_NODE;
  await fs.mkdir(output,{recursive:true});
  const errors = [];
  let app;
  try {
    app = await launchWithWeatherFixture(_electron, {executablePath:executable || require('electron'),args:executable?[]:[root],env}, {mockHolidays:true,credentials:true});
    const page = await getMainFixturePage(app), win = await app.browserWindow(page);
    page.setDefaultTimeout(8000);
    page.on('pageerror',err=>errors.push(err.message));
    await page.route(/^https?:/,route=>{errors.push('Unexpected network request');return route.abort();});
    const resize = async (width,height) => {
      await win.evaluate((w,size)=>{w.setContentSize(...size);w.webContents.setBackgroundThrottling(false);w.showInactive();},[width,height]);
      await page.waitForFunction(width=>innerWidth===width,width);
    };
    await resize(1320,780);
    await setFixtureTheme(page,'mono');
    const call = async (op,input) => page.evaluate(async ([op,input])=>{
      const result=await window.workday.call(op,input);
      if (!result.ok) throw Error(result.error.message);
      return result.value;
    },[op,input]);
    const source = await call('sources.save',{name:'本地示例',baseUrl:'http://127.0.0.1:1/v1',models:[{id:'demo',name:'示例模型',supportsTools:true}]});
    await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['demo']});
    const model={sourceId:source.id,modelId:'demo'};
    const project = await call('projects.save',{name:'产品演示',directory:await fs.mkdtemp(path.join(data,'project-')),description:''});
    const create = title=>call('conversations.create',{title,projectId:project.id,date:null,model});
    const unfinished = await create('分镜与验收'), done = await create('用代码生成视频');
    await app.evaluate(({app,ipcMain},{data,cases})=>{
      if (app.getPath('userData')!==data) throw Error('Unexpected fixture data directory');
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call',async (event,op,input)=>{
        if (/^(chat\.|work\.(resume|start)|sources\.(models|test)|schedules\.run)/.test(op)) throw Error('Run disabled in this fixture');
        if (op==='conversations.history' && cases[input.id]) return {ok:true,value:cases[input.id].history};
        const result=await original(event,op,input);
        if (op==='state.get' && result.ok) result.value.workSessions=Object.values(cases).map(c=>c.work);
        return result;
      });
    },{data,cases:{[done.id]:example(done,model,false),[unfinished.id]:example(unfinished,model,true)}});
    await page.reload();
    await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
    const select = chat=>page.locator('.conversation-list').getByRole('button',{name:chat.title,exact:true}).click();
    const frame = ()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const shot = async name=>{
      await page.mouse.move(1,1);
      await frame();
      await page.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
      console.log('Captured',name);
    };
    const log=page.getByRole('log',{name:'对话记录'}), row=log.locator('article.assistant');
    const summary=row.locator('.reply-process>summary'),body=row.locator('.reply-flow>.message-markdown');
    await select(done);
    await row.locator('.message-artifact-file').first().waitFor();
    await shot('answer');
    assert.equal(await summary.count(),1);
    assert.equal(await body.count(),1);
    assert.equal(await body.locator('ol>li').count(),3);
    assert.equal(await body.locator('strong').first().innerText(),'3 个场景');
    assert.equal(await row.locator('.message-artifact-file').count(),3);
    assert.equal(await row.locator('.activity-log').isVisible(),false);
    assert.doesNotMatch(await log.innerText(),/公开摘要|合成回执|核对最终稿/);
    await summary.focus();
    assert.deepEqual(await summary.evaluate(node => {
      const style = getComputedStyle(node);
      return [style.padding,style.borderRadius];
    }), ['2px 8px','999px']);
    await assertBackground(body.locator('p > code').first(),'var(--surface-soft)');
    const top = async ()=>summary.evaluate(s=>s.getBoundingClientRect().top);
    const start = await top();
    await summary.press('Enter');
    await row.locator('.activity-log').waitFor();
    await frame();
    assert.ok(Math.abs(start-await top())<2,'Expanding a long log should not push its heading offscreen');
    assert.equal(await row.locator('.model-summary').count(),17);
    assert.equal(await row.locator('details.tool-result').count(),4);
    const timeline=row.locator('.reply-process > .activity-log');
    const steps=timeline.locator(':scope > *');
    assert.equal(await steps.count(),21);
    assert.equal(await timeline.evaluate(node=>getComputedStyle(node).borderLeftWidth),'1px');
    assert.ok(await steps.evaluateAll(nodes=>nodes.every(node=>{
      const dot=getComputedStyle(node,'::before');
      return dot.width==='5px'&&dot.height==='5px'&&getComputedStyle(node).fontSize==='12px';
    })));
    await assertBackground(steps.first(),'var(--border-strong)','::before');
    await assertBackground(steps.last(),'var(--text)','::before');
    await shot('process');
    const receipt = row.locator('details.tool-result').first();
    await receipt.locator('summary').click();
    await receipt.getByText('合成回执 3',{exact:true}).waitFor();
    await summary.click();
    await resize(660,620);
    await shot('narrow');
    assert.ok(await log.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await resize(1320,780);
    await select(unfinished);
    await row.getByText('回复未完成',{exact:true}).waitFor();
    await row.getByRole('button',{name:/从检查点继续/}).click({trial:true});
    assert.equal(await row.getByRole('button',{name:'重试此轮'}).count(),0);
    assert.doesNotMatch(await log.innerText(),/预算|上限|执行时间已到/);
    assert.equal(await row.locator('.message-artifact-file').count(),3);
    await shot('resume');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,output,mode:executable?'stage':'source'}));
  } finally {
    try { await app?.close(); } finally { await fs.rm(data,{recursive:true,force:true}); }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
