// Render a saved transcript through the real meeting controller. Only the
// model transport is replaced. No microphone, API or calendar is required.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');

const root=path.resolve(__dirname,'../..');
const output=path.join(root,'output/playwright/meeting-minutes');
const title='Agent Trace 评测指标讨论';
const speech=[
  '有些任务工具调用都成功了，但交付的文件还是打不开。',
  '我们决定按用户能否拿到可用的结果判断任务是否成功。',
  '排查时先核对交付结果，再查看执行记录，最后定位失败步骤。',
  '同一任务反复重试会产生多条记录，按调用次数统计会重复计算。',
  '大家确认同一任务只统计一次，重试次数单独记录。',
  '小林负责周五前补齐失败样本。',
  '用户主动取消的任务是否计入总量，还要再讨论。'
];
const documentReply={
  summary:{text:'评测要看用户拿到的结果能否使用。即使工具调用成功，交付的文件打不开也算失败。',ids:[1,2]},
  topics:[
    {heading:'怎样找出失败原因',text:'从交付结果往回查。先核对用户收到的文件，再查看执行记录，定位出错的步骤。',ids:[1,3]},
    {heading:'重试怎样影响统计',text:'一次任务可能留下多条调用记录。按任务统计可以避免重复计数，另外记录重试次数，便于看出哪些任务需要反复尝试。',ids:[4,5]}
  ],
  decisions:[{text:'同一任务只统计一次，重试次数单独记录。',ids:[5]}],
  actions:[{text:'小林负责周五前补齐失败样本。',ids:[6]}],
  openQuestions:[{text:'用户主动取消的任务是否计入总量？',ids:[7]}],
  diagram:{title:'排查失败的任务',steps:['核对交付结果','查看执行记录','定位失败步骤'].map(text=>({text,ids:[3]}))}
};

async function seed(directory,main){
  const {MeetingDatabase}=require(path.join(main,'meetings/database.js'));
  const {localMinutes}=require(path.join(main,'meetings/minutes.js'));
  const turns=speech.map((text,i)=>({id:randomUUID(),kind:'speech',speaker:'发言人 '+(1+i%2),
    text,startMs:i*60000,endMs:i*60000+8400}));
  turns.push({id:randomUUID(),kind:'note',speaker:'',text:'仅供本人查看的手记',startMs:380000,endMs:380000});
  const db=await MeetingDatabase.open(path.join(directory,'meetings'));
  try{
    db.save({id:randomUUID(),meetingId:'fixture',title,startedAt:new Date(Date.now()-420000).toISOString(),
      endedAt:new Date().toISOString(),durationMs:420000,version:1,names:{'发言人 1':'本地别名'},turns,
      minutes:localMinutes(turns),minutesStale:false},turns);
  }finally{db.close()}
  return turns;
}

function installModel(service,reply){
  const fixture=globalThis.__minutes={calls:0};
  async function run(request){
    fixture.calls++;
    fixture.input=JSON.stringify(request.messages);
    await new Promise(resolve=>{fixture.release=resolve});
    return {text:JSON.stringify(reply),calls:[],nativeOutput:[]};
  }
  service.AppService=class extends service.AppService{
    constructor(...args){args[4]=run;super(...args)}
  };
}

async function main(){
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-minutes-'));
  const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-meetings'};
  delete env.ELECTRON_RUN_AS_NODE;
  const executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const appRoot=executable?path.resolve(path.dirname(executable),'../Resources/app'):root;
  const mainDir=path.join(appRoot,'dist/main');
  const turns=await seed(data,mainDir);
  const inject='('+installModel.toString()+')(require('+JSON.stringify(path.join(mainDir,'service.js'))+'),'+JSON.stringify(documentReply)+')';
  const app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env},
    {mockHolidays:true,meetings:{status:'ready',meetings:[]}},inject);
  let page;
  const shot=name=>page.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
  try{
    assert.equal(await fs.realpath(await app.evaluate(({app})=>app.getPath('userData'))),await fs.realpath(data));
    page=await getMainFixturePage(app);
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const win=await app.browserWindow(page);
    const button=name=>page.getByRole('button',{name,exact:true});
    const detail=()=>page.evaluate(async()=> (await window.workday.meetings.command({type:'state'})).value.detail);
    const doc=page.locator('article.minutes-document');
    await button('会议记录').waitFor();
    await page.evaluate(async()=>{
      const source=await window.workday.call('sources.save',{name:'隔离测试模型',baseUrl:'http://127.0.0.1:1/v1',
        models:[{id:'local-fixture',name:'合成纪要',supportsTools:false}]});
      if(!source.ok)throw Error(source.error.message);
      const saved=await window.workday.call('settings.defaultModel',{model:{sourceId:source.value.id,modelId:'local-fixture'}});
      if(!saved.ok)throw Error(saved.error.message);
    });
    for(const [theme,density,width,height] of [['mono','compact',1200,800],['dark','standard',660,620]]){
      await win.evaluate((w,[x,y])=>w.setContentSize(x,y),[width,height]);
      await page.waitForFunction(width=>innerWidth===width,width);
      await setFixtureTheme(page,theme,density);
      await button('会议记录').click();
      await page.locator('.meeting-history-row').filter({hasText:title}).click();
      if(density==='compact'){
        await page.locator('details.minutes-excerpts:not([open])').waitFor();
        const noCalls=async()=>assert.equal(await app.evaluate(()=>globalThis.__minutes.calls),0);
        await noCalls();
        await button('AI 整理纪要').click();
        await button('发送并整理').waitFor();
        await noCalls();
        await button('取消').click();
        await button('发送并整理').waitFor({state:'hidden'});
        await noCalls();
        await button('AI 整理纪要').click();
        await button('发送并整理').waitFor();
        await noCalls();
        await button('发送并整理').click();
        await page.locator('.minutes-progress').waitFor();
        await button('原文').click();
        const input=await app.evaluate(()=>{const f=globalThis.__minutes;f.release();return f.input});
        assert.ok(speech.every(text=>input.includes(text)));
        assert.doesNotMatch(input,/仅供本人查看的手记|本地别名|Agent Trace/);
        await doc.waitFor({state:'attached'});
        assert.equal(await button('原文').getAttribute('aria-pressed'),'true');
        await button('纪要').click();
      }
      await doc.waitFor();
      assert.equal(await app.evaluate(()=>globalThis.__minutes.calls),1);
      assert.deepEqual((await detail()).turns,turns);
      assert.deepEqual(await doc.locator('.minute-block[data-kind="议题"] h3').allTextContents(),
        documentReply.topics.map(t=>t.heading));
      assert.deepEqual(await doc.locator('.minutes-flow li').allTextContents(),documentReply.diagram.steps.map(s=>s.text));
      for(const kind of ['概览','决定','行动项','待确认'])await doc.locator('[data-kind="'+kind+'"]').waitFor();
      const scroll=page.locator('.transcript-scroll:visible');
      assert.ok(await scroll.evaluate(el=>el.scrollHeight>el.clientHeight &&
        [el,...el.querySelectorAll('.minute-block,.minutes-flow')].every(e=>e.scrollWidth<=e.clientWidth+1)));
      await page.mouse.move(1,1);
      await shot(density+'-overview');
      await doc.locator('.minutes-flow').evaluate(el=>el.scrollIntoView({block:'center'}));
      await shot(density+'-diagram');
      const action=doc.locator('.minute-block[data-kind="行动项"]');
      await action.scrollIntoViewIfNeeded();
      assert.ok(await scroll.evaluate(el=>el.scrollTop>0));
      await shot(density+'-actions');
      await action.getByRole('button',{name:'查看原文 05:00'}).click();
      await page.locator('.transcript-entry[data-highlight]').filter({hasText:speech[5]}).waitFor();
      await button('返回纪要').click();
      await doc.locator('.minute-block[data-kind="行动项"][data-highlight]').waitFor();
      await page.locator('.modal.wide .modal-footer').getByRole('button',{name:'关闭',exact:true}).click();
      await doc.waitFor({state:'detached'});
      await page.waitForFunction(async()=>!(await window.workday.meetings.command({type:'state'})).value.detail);
      assert.equal(await app.evaluate(()=>globalThis.__minutes.calls),1);
      console.log('PASS',density,theme,width,'AI minutes, diagram, scrolling and source navigation');
    }
    assert.deepEqual(errors,[]);
  }catch(error){if(page)await shot('failure');throw error}
  finally{
    await app.close();
    await fs.rm(data,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
