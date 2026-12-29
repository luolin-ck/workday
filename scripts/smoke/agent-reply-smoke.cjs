// Replays a long agent turn with local fixtures. No model, browser or schedule execution.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme, assertBackground } = require('../fixtures/appearance-fixture.cjs');
const { openConversationFlows } = require('./workflow-navigation.cjs');

function planAt(titles, current) {
  return titles.map((title, i) => ({id:'step-' + i, title, status:i < current ? 'completed' : i === current ? 'running' : 'pending'}));
}

async function checkPlanLayout(plan, theme) {
  const result = await plan.evaluate(el => {
    const fragments = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()];
    };
    const centerX = rect=>rect.left + rect.width/2, centerY = rect=>rect.top + rect.height/2;
    const left = el.querySelector('summary>span').getBoundingClientRect().left;
    const iconX = centerX(el.querySelector('summary>svg').getBoundingClientRect());
    const list = el.querySelector('ol');
    const rows = [...list.children].map(item => {
      const lines = fragments(item.querySelector('span')), icon = item.querySelector('svg').getBoundingClientRect();
      const state = fragments(item.querySelector('small'))[0];
      return {
        lines:lines.length, right:state.right,
        inset:Math.max(...lines.map(line=>Math.abs(line.left-left)),Math.abs(centerX(icon)-iconX)),
        offset:Math.max(Math.abs(centerY(icon)-centerY(lines[0])),Math.abs(centerY(state)-centerY(lines[0])))
      };
    });
    return { rows, overflow:list.scrollWidth > list.clientWidth + 1 };
  });
  console.log(theme, 'plan', result);
  assert.ok(!result.overflow && result.rows[0].lines===1 && result.rows[1].lines>1);
  assert.ok(result.rows.every(item=>item.inset<1 && item.offset<2 && Math.abs(item.right-result.rows[0].right)<1),
    'The plan header, row icons, wrapped text and step states align');
}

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

function waitingExample(chat, model, reading = false) {
  const turn = example(chat, model, false);
  turn.history[0].content = '整理项目资料的入库步骤，并解释向量检索是怎么工作的。';
  const reply = turn.history[1];
  Object.assign(reply, {status:'running', content:'', parts:reply.parts.filter(p=>p.type==='tool')});
  if (reading) {
    Object.assign(reply.toolCalls.at(-1),{name:'workday_project_read',status:'running',result:undefined});
    turn.history[0].snapshot={model,attachments:[
      {name:'项目资料入库规范与检索示例（第二次评审修订稿）.md',size:2048,mime:'text/plain'},
      {name:'样本.csv',size:512,mime:'text/plain'}
    ]};
  }
  Object.assign(turn.work, {status:'running', artifacts:[]});
  return turn;
}

function fileDraftExample(chat, model) {
  const turn = example(chat, model, false);
  turn.work.artifacts = [];
  turn.history[0].content = '调整日程列表的间距和图标。';
  const reply = turn.history[1], content = '列表布局已更新，图标样式还需要你确认。';
  Object.assign(reply,{content,parts:[{type:'text',text:content}],toolCalls:[]});
  turn.drafts = ['src/renderer/calendar/schedules.tsx','src/renderer/calendar/styles/schedule-icons.css'].map((file,i)=>({
    id:randomUUID(),kind:'file',version:3,status:i ? 'pending' : 'applied',binding:null,
    requestId:reply.requestId,conversationId:chat.id,projectId:chat.projectId,messageId:reply.id,
    file:{path:file,before:'old',after:'next',beforeHash:'a',afterHash:'b'}
  }));
  return turn;
}

function documentExample(chat, model) {
  const turn = example(chat, model, false);
  turn.history[0].content = '整理这次检索评测的结果，附上查询示例和交付文件。';
  const content = [
    '## 检索评测结果',
    '对比了 **120 条问题**。混合检索对专有名词更敏感，也能找回只用近义词表达的内容。',
    '| 检索方式 | 命中问题 | 命中率 |\n|:--|--:|--:|\n| 关键词 | 84 | 70% |\n| 向量 | 96 | 80% |\n| 混合 | 108 | 90% |',
    '### 查询示例',
    '~~~ts\nconst matches = await search(query, { limit: 5 })\nreturn matches.map(item => item.title)\n~~~',
    '> 检索范围限于当前项目已入库的资料。'
  ].join('\n\n');
  Object.assign(turn.history[1], {content, parts:[{type:'text',text:content}], toolCalls:[]});
  const file=turn.work.artifacts[0];
  turn.work.artifacts=[{...file,name:'检索评测报告.md',mime:'text/markdown',bytes:2048},
    {...turn.work.artifacts[2],name:'结果对比.html',bytes:16384}];
  return turn;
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
    const reading = await create('读取项目文件');
    const edit = await create('调整日程列表'), edits = fileDraftExample(edit,model);
    const unfinished = await create('分镜与验收'), done = await create('用代码生成视频');
    const waiting = await create('资料入库与向量检索'), report = await create('检索方式评测');
    const completedTurn = example(done,model,false);
    completedTurn.work.plan = planAt(['拆分分镜','核对帧数','交付制作指南'],3);
    const titles = ['读取项目说明',
      '核对原始资料、分段结果和向量索引之间的对应关系，追踪一条示例查询从文字匹配、向量召回、结果排序到返回原始段落的完整过程，检查每个环节使用的数据',
      '整理检索过程和示例'];
    const updatePlan = async plan => app.evaluate(({BrowserWindow},{id,plan})=>{
      globalThis.__replyCases[id].work.plan=plan;
      for(const w of BrowserWindow.getAllWindows()) w.webContents.send('workday:event',{type:'stateChanged'});
    },{id:waiting.id,plan});
    await app.evaluate(({app,ipcMain},{data,cases})=>{
      if (app.getPath('userData')!==data) throw Error('Unexpected fixture data directory');
      globalThis.__replyCases=cases;
      const browser = ipcMain._invokeHandlers.get('workday:browser');
      globalThis.__draftOpens=[];
      ipcMain.removeHandler('workday:browser');
      ipcMain.handle('workday:browser',(event,scope,command)=>{
        if (command.type!=='open' || !cases[scope.conversationId]?.drafts) return browser(event,scope,command);
        globalThis.__draftOpens.push(command.target);
        return {ok:true,value:{scope,tabs:[],activeId:null}};
      });
      const original = ipcMain._invokeHandlers.get('workday:call');
      ipcMain.removeHandler('workday:call');
      ipcMain.handle('workday:call',async (event,op,input)=>{
        if (/^(chat\.|work\.(resume|start)|sources\.(models|test)|schedules\.run)/.test(op)) throw Error('Run disabled in this fixture');
        if (op==='conversations.history' && cases[input.id]) return {ok:true,value:cases[input.id].history};
        const result=await original(event,op,input);
        if (op==='state.get' && result.ok) {
          result.value.workSessions=Object.values(cases).map(c=>c.work);
          result.value.drafts=Object.values(cases).flatMap(c=>c.drafts??[]);
          for (const chat of result.value.conversations) {
            const work=cases[chat.id]?.work;
            if (work?.status==='running') chat.activeRequestId=work.requestId;
          }
        }
        return result;
      });
    },{data,cases:{[edit.id]:edits,[reading.id]:waitingExample(reading,model,true),[done.id]:completedTurn,[unfinished.id]:example(unfinished,model,true),
      [waiting.id]:waitingExample(waiting,{...model,modelId:'gpt-6.3-astra'}),[report.id]:documentExample(report,model)}});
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
    const plan=row.locator('.work-plan'),planSummary=plan.locator('summary');
    const cards=row.getByLabel('文件修改提案',{exact:true});
    await select(done);
    await row.locator('.message-artifact-file').first().waitFor();
    assert.ok(await plan.evaluate(el=>!el.open && el.nextElementSibling.matches('.reply-flow')));
    assert.match(await planSummary.innerText(),/已完成 3\/3/);
    await planSummary.press('Enter');
    await plan.locator('ol').waitFor();
    assert.equal(await plan.locator('li[data-step="completed"]').count(),3);
    await planSummary.press('Enter');
    await plan.locator('ol').waitFor({state:'hidden'});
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
    const dotOffset=await receipt.evaluate(el=>{
      const dot=getComputedStyle(el,'::before'),title=el.querySelector('summary').getBoundingClientRect();
      return Math.abs(el.getBoundingClientRect().top + parseFloat(dot.top) + parseFloat(dot.marginTop) +
        parseFloat(dot.height)/2 - title.top - title.height/2);
    });
    console.log({dotOffset});
    assert.ok(dotOffset<1,'Timeline dots align with the corresponding tool icons');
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
    for (const [theme,density,width,height] of [['mono','compact',1440,880],['dark','standard',1320,880],['system','compact',660,620]]) {
      await resize(width,height);
      if (theme==='system') await app.evaluate((_,id)=>{
        globalThis.__replyCases[id].drafts[1].file.path='src/renderer/calendar/styles/定时任务的运行时间及状态图标样式（标准与紧凑两种密度）.css';
      },edit.id);
      await setFixtureTheme(page,theme,density);
      await page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name:'项目',exact:true}).click();
      await select(edit);
      await cards.nth(1).waitFor();
      const sidebar=page.getByRole('separator',{name:'调整项目侧栏宽度'});
      if(theme==='system') await sidebar.press('End');
      await shot(theme+'-drafts');
      const first = await cards.first().boundingBox(), last = await cards.last().boundingBox();
      await page.screenshot({path:path.join(output,theme+'-files.png'),animations:'disabled',
        clip:{x:first.x-10,y:first.y-10,width:first.width+20,height:last.y+last.height-first.y+20}});
      const boxes=await cards.evaluateAll(nodes=>nodes.map(el=>{
        const target=el.querySelector('.file-draft-target');
        const {left,width}=el.getBoundingClientRect();
        return {left,width,name:target.querySelector('strong').getBoundingClientRect().left,
          overflow:el.scrollWidth>el.clientWidth+1};
      }));
      console.log(theme,'file drafts',boxes);
      assert.equal(boxes.length,2);
      assert.deepEqual(boxes[0],boxes[1]);
      assert.ok(!boxes[0].overflow && Math.abs(boxes[0].left-(await body.boundingBox()).x)<1);
      await cards.nth(1).getByRole('button',{name:'应用到文件夹'}).click({trial:true});
      if(theme==='system') {
        const pending=cards.nth(1);
        assert.ok(await pending.locator('strong').evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis'));
        assert.ok((await pending.getByRole('button',{name:'放弃'}).boundingBox()).y>(await pending.locator('small').boundingBox()).y);
        await pending.getByRole('button',{name:/查看修改前后内容/}).hover();
        await page.getByRole('tooltip').filter({hasText:'（标准与紧凑两种密度）.css'}).waitFor();
        await sidebar.press('Home');
      }
      if(theme==='mono') {
        await cards.first().getByRole('button',{name:/查看修改前后内容/}).press('Enter');
        await cards.first().getByRole('button',{name:'预览文件'}).click();
        assert.deepEqual(await app.evaluate(()=>globalThis.__draftOpens),[
          {kind:'fileDraft',draftId:edits.drafts[0].id,version:3},{kind:'link',url:edits.drafts[0].file.path}
        ]);
      }
      await select(report);
      await body.locator('table').waitFor();
      await shot(theme+'-report');
      if(await log.evaluate(el=>el.scrollTop>0)) {
        await log.evaluate(el=>{el.scrollTop=0;});
        await shot(theme+'-report-start');
      }
      assert.ok(await log.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Report fits the reading column');
      assert.ok(await page.evaluate(()=>{
        const field=document.querySelector('.composer-input textarea');
        const start=field.getBoundingClientRect().left+parseFloat(getComputedStyle(field).paddingLeft);
        return ['.message-markdown h2','.message-table-scroll','.message-code-block','.message-artifact-file']
          .every(s=>Math.abs(document.querySelector(s).getBoundingClientRect().left-start)<1);
      }),'Heading, table, code and files line up with the composer text');
      await updatePlan(planAt(titles,1));
      await select(waiting);
      await row.locator('.message-status.running').waitFor();
      await plan.locator('[aria-current="step"]').getByText('进行中',{exact:true}).waitFor();
      assert.match(await planSummary.innerText(),/已完成 1\/3/);
      await checkPlanLayout(plan,theme);
      await shot(theme+'-waiting');
      const layout = await page.evaluate(()=>{
        const rect=selector=>document.querySelector(selector).getBoundingClientRect();
        const center=sel=>{const r=rect(sel);return r.top+r.height/2;};
        return {
          labelOffset:Math.abs(rect('.reply-process>summary>span').left-rect('.message-status.running>span').left),
          detailsOffset:Math.abs(center('.message-status.running')-center('.message-action[aria-label="消息详情"]')),
          modelGap:rect('.send').left-rect('.work-model').right,
          controlsOffset:Math.abs(center('.work-model')-center('.send')),
          inset:rect('.composer-input').right-rect('.send').right,
          overflow:['.messages','.composer-input'].some(s=>{const el=document.querySelector(s);return el.scrollWidth>el.clientWidth+1;})
        };
      });
      console.log(theme,layout);
      assert.ok(layout.labelOffset<1,'Process summary and status text share a left edge');
      assert.ok(layout.detailsOffset<1,'Message details stay beside the waiting status');
      assert.ok(layout.modelGap>=10 && layout.inset>=9 && layout.controlsOffset<1 && !layout.overflow);
      await row.getByRole('button',{name:'消息详情'}).click();
      await page.getByRole('dialog',{name:'消息详情'}).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog',{name:'消息详情'}).waitFor({state:'hidden'});
      const field=page.getByRole('textbox',{name:'消息输入'});
      const footer=page.locator('.composer-footer');
      const stop=await footer.getByRole('button',{name:'停止',exact:true}).boundingBox();
      await field.fill('下一步检查资料来源');
      assert.deepEqual(await footer.getByRole('button',{name:'排队发送'}).boundingBox(),stop);
      await field.fill('');
      await footer.getByRole('button',{name:'停止',exact:true}).waitFor();
      assert.equal(await footer.getByRole('button').count(),1);
      await page.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await row.locator('.activity-pulse').evaluate(el=>el.getAnimations().length),0);
      await page.emulateMedia({reducedMotion:'no-preference'});
      await updatePlan(planAt(titles,2));
      await plan.locator('[aria-current="step"]').getByText(titles[2],{exact:true}).waitFor();
      assert.match(await planSummary.innerText(),/已完成 2\/3/);
      assert.equal(await plan.locator('[data-step="completed"]').count(),2);
      await updatePlan(planAt(Array.from({length:20},(_,i)=>'检查第 '+(i+1)+' 条样例'),18));
      await plan.locator('[aria-current="step"]').getByText('检查第 19 条样例',{exact:true}).waitFor();
      assert.ok(await plan.locator('ol').evaluate(list=>{
        const rect=list.getBoundingClientRect(),current=list.querySelector('[aria-current]').getBoundingClientRect();
        return list.scrollTop>0 && current.bottom<=rect.bottom+1 && current.top>=rect.top-1;
      }),'Long plans scroll inside the list to reveal the active step');
      await select(reading);
      const activeTool=row.locator('.tool-result[data-status="running"]>summary');
      await activeTool.waitFor();
      await shot(theme+'-tool');
      const toolOffset=await activeTool.evaluate(el=>{
        const center=node=>{const r=node.getBoundingClientRect();return r.top+r.height/2;};
        return Math.abs(center(el)-center(el.closest('article').querySelector('[aria-label="消息详情"]')));
      });
      console.log(theme,{toolOffset});
      assert.ok(toolOffset<1,'Details stay on the active tool line');
      assert.deepEqual(await log.locator('.sent-attachment-file small').allTextContents(),['Markdown · 2 KB','CSV · 512 B']);
      const file=log.locator('.sent-attachment-file').first();
      assert.match(await file.getAttribute('aria-label'),/评审修订稿）\.md$/);
      assert.ok(await file.locator('strong').evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis'));
      await activeTool.click();
      await row.locator('.tool-result[open] .activity-detail').waitFor();
      assert.ok(await log.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Long filenames and tool details fit without page overflow');
    }
    await resize(1320,780);
    await select(report);
    await body.locator('table').waitFor();
    await page.locator('.composer-footer').getByRole('combobox',{name:'选择工作流',exact:true}).click();
    await page.getByRole('option',{name:'标准执行 · v3',exact:true}).waitFor();
    await page.getByRole('option',{name:'对抗评审 · v3',exact:true}).waitFor();
    assert.equal(await page.getByRole('option',{name:/标准执行 · v[12]|对抗评审 · v[12]|读知识库|迭代改进/}).count(),0);
    await page.keyboard.press('Escape');
    await openConversationFlows(page);
    await page.getByRole('button',{name:/^任务判断.*直接执行/}).click();
    const catalog=page.locator('.harness-catalog');
    assert.doesNotMatch(await catalog.innerText(),/读知识库|迭代改进/);
    assert.doesNotMatch(await catalog.locator('.selected').innerText(),/默认/);
    assert.deepEqual(await page.locator('.harness-node strong').allTextContents(),['任务判断','流程规划','作者','交付验收']);
    assert.match(await page.locator('.harness-properties').innerText(),/直接执行.*定时任务.*先规划/s);
    await shot('flow-decision');
    await page.getByRole('list',{name:'按需规划'}).getByRole('button',{name:/^流程规划.*复杂任务/}).click();
    assert.match(await page.locator('.harness-properties').innerText(),/待办清单/);
    await shot('flow-plan');
    await catalog.getByRole('button',{name:/对抗评审 内置模板 · v3/}).click();
    const inspector=page.getByRole('complementary',{name:'节点详情'}), graph=page.locator('.harness-graph');
    await inspector.getByRole('heading',{name:'双模型对抗'}).waitFor();
    assert.equal(await page.getByRole('combobox',{name:'对话流程版本'}).count(),0);
    assert.deepEqual(await graph.locator('.harness-node strong').allTextContents(),['双模型对抗','汇总交付','交付验收']);
    assert.match(await graph.innerText(),/并行作答.*互评修订.*模型 A/s);
    assert.match(await inspector.innerText(),/选择模型.*第 1 轮.*独立作答.*第 2 轮.*交换初稿/s);
    await shot('flow-review');
    await graph.getByRole('button',{name:/汇总交付/}).click();
    await inspector.getByText(/核实依据，解决分歧/).waitFor();
    assert.match(await inspector.innerText(),/角色模型.*模型 A/s);
    await shot('flow-review-criteria');
    await resize(660,620);
    await inspector.scrollIntoViewIfNeeded();
    assert.ok(await graph.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1),
      'Debate and synthesis nodes fit a narrow window');
    await shot('flow-review-narrow');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,output,mode:executable?'stage':'source'}));
  } finally {
    try { await app?.close(); } finally { await fs.rm(data,{recursive:true,force:true}); }
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
