// Only the package download and audio source are fakes. No real permission prompt,
// model, microphone, or production database is used in this window test.
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const root=path.resolve(__dirname,'../..');
const output=path.join(root,'output/playwright/meeting-recording');

function fixture(load,root){
  const {MeetingModels}=load(root+'/pack.js');
  const capture=load(root+'/capture.js');
  const calls=globalThis.__recording={started:0,stopped:0};
  MeetingModels.prototype.install=async function(){
    this.state={...this.state,status:'installed',bytes:this.state.total};
    this.changed();
  };
  capture.startCapture=(_,events)=>{
    const round=++calls.started;
    setImmediate(()=>{
      if(round===3){events.error('无法使用麦克风。');return}
      events.ready('模拟麦克风');
      events.level(0.42);
      events.speech({text:round===1?'周一先做小范围测试。':'周五再看结果。',speaker:'发言人 1',startMs:0,endMs:100});
      events.partial('正在说话');
    });
    return {async stop(){calls.stopped++}};
  };
}
async function main(){
  await fs.mkdir(output,{recursive:true});
  await fs.mkdir(path.join(root,'test-data'),{recursive:true});
  const data=await fs.mkdtemp(path.join(root,'test-data/meeting-recording-'));
  const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-meetings'};
  delete env.ELECTRON_RUN_AS_NODE;
  const inject='('+fixture.toString()+')(require,'+JSON.stringify(path.join(root,'dist/main/meetings'))+')';
  const meeting={id:'fixture-day',title:'项目周会',start:new Date().toISOString(),
    end:new Date(Date.now()+3600000).toISOString(),allDay:false,startDate:null,endDate:null};
  const app=await launchWithWeatherFixture(_electron,{executablePath:require('electron'),args:[root],env},
    {mockHolidays:true,meetings:{status:'ready',meetings:[meeting]}},inject);
  const page=await getMainFixturePage(app);
  const win=await app.browserWindow(page);
  const button=(label,inPage=page)=>inPage.getByRole('button',{name:label,exact:true});
  const shot=name=>page.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
  const state=async()=>page.evaluate(async()=>{const reply=await window.workday.meetings.command({type:'state'});if(!reply.ok)throw Error(reply.error.message);return reply.value});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(5500);
  try{
    await page.getByRole('navigation',{name:'全局导航'}).waitFor();
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),data);
    assert.equal((await state()).pack.status,'absent');
    const popup=app.windows().find(w=>w!==page);
    assert.ok(popup);
    const menu=cmd=>popup.evaluate(c=>window.workdayMenubar.meetings.command(c),cmd);
    assert.equal((await menu({type:'install'})).ok,false);
    assert.equal((await menu({type:'start',meeting:null})).ok,false);
    assert.equal((await menu({type:'show',meeting:null})).ok,true);
    await button('前往设置').click();
    await button('下载并安装').waitFor();
    await shot('settings');
    await button('下载并安装').click();
    await button('移除',page.locator('.system-meeting-pack')).waitFor();
    assert.equal((await state()).active,null);
    await button('返回原会议').click();
    await button('录制临时会议').waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__recording.started),0);
    await button('录制临时会议').click();
    const row=page.locator('.day-meetings .meeting-row').filter({hasText:'临时会议'});
    await button('暂停',row).or(button('开始录制')).first().waitFor();
    assert.equal(await button('开始录制').count(),0,'Record should start directly without a second click');
    await button('暂停',row).waitFor();
    const active=(await state()).active;
    assert.equal(active.meetingId,null);
    assert.equal(await app.evaluate(()=>globalThis.__recording.started),1);
    assert.equal(active.device,'模拟麦克风');
    const projection=(await menu({type:'state'})).value;
    assert.equal(projection.active.partial,'');
    assert.deepEqual(projection.records,[]);
    assert.equal((await menu({type:'open',id:active.id})).ok,false);
    await shot('recording');
    await button('暂停',row).click();
    await button('继续',row).waitFor();
    assert.equal((await state()).active.status,'paused');
    await win.evaluate(w=>w.setSize(660,620));
    await page.waitForFunction(()=>innerWidth===660);
    await shot('paused');
    assert.equal((await menu({type:'resume',id:active.id})).ok,true);
    await button('暂停',row).waitFor();
    await button('查看原文',row).click();
    await page.locator('.transcript-entry').filter({hasText:'周五再看结果'}).waitFor();
    assert.equal((await menu({type:'state'})).value.detail,null);
    await shot('transcript');
    await button('结束',page.locator('.transcript')).click();
    await button('AI 整理纪要').waitFor();
    await button('纪要').click();
    await page.locator('.transcript-entry').filter({hasText:'周一先做小范围测试'}).last().waitFor();
    await shot('minutes');
    await page.getByRole('button',{name:/^查看原文 /}).first().click();
    assert.ok(await page.locator('.transcript-entry[data-highlight]').count());
    await button('返回纪要').click();
    const detail=(await state()).detail;
    assert.ok(detail.turns.some(t=>t.kind==='gap'));
    assert.ok(detail.turns.some(t=>t.speaker==='发言人 2'));
    assert.ok(detail.minutes.length>0);
    assert.deepEqual(await app.evaluate(()=>globalThis.__recording),{started:2,stopped:2});
    await button('原文').click();
    const edit=()=>page.getByRole('button',{name:/^修订 /}).first().click();
    await edit();
    const input=page.getByRole('textbox',{name:'内容',exact:true});
    await input.press('Home');
    await input.press('ArrowRight');
    await button('从光标处拆分').click();
    await button('确认拆分').click();
    await input.waitFor({state:'hidden'});
    assert.equal((await state()).detail.turns.length,detail.turns.length+1);
    await edit();
    await button('合并下一句').click();
    await button('确认合并').click();
    await input.waitFor({state:'hidden'});
    assert.equal((await state()).detail.turns[0].text,detail.turns[0].text);
    assert.equal((await state()).detail.minutes[0].stale,true);
    await button('删除会议记录').click();
    await button('删除').click();
    await page.locator('.transcript').waitFor({state:'hidden'});
    assert.deepEqual((await state()).records,[]);
    assert.equal((await menu({type:'show',meeting:null})).ok,true);
    await button('写手记').click();
    await page.getByRole('textbox',{name:'手记',exact:true}).fill('本地手记');
    await button('保存').click();
    await page.getByText('本地手记',{exact:true}).waitFor();
    assert.equal((await state()).detail.turns[0].kind,'note');
    assert.equal((await state()).active,null);
    assert.equal(await button('AI 整理纪要').isDisabled(),true);
    await page.keyboard.press('Escape');
    await page.locator('.transcript').waitFor({state:'hidden'});
    const scheduled=page.locator('[data-meeting-record="fixture-day"]');
    await scheduled.evaluate(button=>{button.click();button.click()});
    const calendarRow=page.locator('.day-meetings .meeting-row').filter({hasText:meeting.title});
    await button('暂停',calendarRow).waitFor();
    assert.equal((await state()).active.meetingId,meeting.id);
    assert.equal(await app.evaluate(()=>globalThis.__recording.started),4);
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.ok(await button('录制临时会议').isDisabled());
    await button('结束',calendarRow).click();
    await scheduled.waitFor();
    assert.equal((await state()).active,null);
    assert.deepEqual(errors,[]);
    console.log('PASS one-click temporary, menu and scheduled recording, double click, setup, menu isolation, pause, resume, transcript, minutes, source link, split, merge, delete and private notes');
  }catch(e){await shot('failure');throw e}
  finally{await app.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
