// Real macOS tray and windows, simulated pointer, microphone events and model.
if(process.platform!=='darwin')process.exit(0);
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {_electron}=require('../fixtures/menubar-electron.cjs');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {writeFixtureAppearance,waitForAppearance}=require('../fixtures/appearance-fixture.cjs');
const root=path.resolve(__dirname,'../..');
const output=path.join(root,'output/playwright/meeting-quiet');

function fixture(load,main,opening){
  const electron=load('electron');
  const {MeetingModels}=load(main+'/meetings/pack.js');
  const {MeetingController}=load(main+'/meetings/controller.js');
  let clock=Date.now();
  const open=MeetingController.open;
  MeetingController.open=function(...args){args[6]=()=>clock;return open.apply(this,args)};
  const capture=load(main+'/meetings/capture.js');
  const service=load(main+'/service.js');
  const q=globalThis.__quiet={starts:0,calls:0,images:[]};
  const tooltip=electron.Tray.prototype.setToolTip;
  const image=electron.Tray.prototype.setImage;
  electron.Tray.prototype.setToolTip=function(...args){
    q.tray=this;
    return tooltip.apply(this,args);
  };
  electron.Tray.prototype.setImage=function(icon){
    q.images.push({size:icon.getSize(),template:icon.isTemplateImage()});
    return image.call(this,icon);
  };
  MeetingModels.prototype.init=async function(){
    this.state={...this.state,status:'installed',bytes:this.state.total};
  };
  capture.startCapture=(_,events)=>{
    const round=++q.starts;
    setImmediate(()=>{
      events.ready('模拟麦克风');
      events.level(.4);
      let index=0;
      q.speak=text=>{
        const i=index++;
        clock+=5000;
        events.speech({text,speaker:'发言人 '+(1+i%2),startMs:i*5000,endMs:i*5000+4900});
      };
      (round===1?opening:[round===2?'下周复盘。':'第二场开场。']).forEach(q.speak);
      q.partial=()=>events.partial('我们还需要确认');
      q.partial();
    });
    return {async stop(graceful){
      if(!graceful||q.closing||round>2)return;
      q.stopped=true;
      events.partial('停止后才返回的缓存文字');
      await new Promise(resolve=>{q.finishTail=resolve});
    }};
  };
  service.AppService=class extends service.AppService{
    constructor(...args){
      args[4]=async request=>{
        q.calls++;
        q.input=JSON.stringify(request.messages);
        await new Promise(resolve=>{q.release=resolve});
        const doc={summary:{text:'团队按交付结果判断任务是否成功。',ids:[3]},
          topics:[{heading:'后续安排',text:'周五前补齐数据。',ids:[4]}]};
        return {text:JSON.stringify(doc),calls:[],nativeOutput:[]};
      };
      super(...args);
    }
  };
}
async function main(){
  await fs.mkdir(output,{recursive:true});
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-quiet-'));
  const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-meetings'};
  delete env.ELECTRON_RUN_AS_NODE;
  const executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const appRoot=executable?path.resolve(path.dirname(executable),'../Resources/app'):root;
  const lines=['开场介绍。','先检查失败样本。','用交付结果判断任务是否成功。','周五前补齐数据。',
    '先看导出报表的例子。','页面提示导出成功，下载的表格却少了一列。','那就要检查文件本身。','还要看导出的时间范围。',
    '导出的范围和筛选条件应该一致。','这次要测几组数据？','先选三个项目，每个项目做两组。','还要补一个空项目。',
    '空项目应该怎么处理？','保留表头，说明没有匹配的记录。','这条也记到验收清单。','好，我们接着看另一个例子。',
    '数据没错，但有两条记录重复了。','同一个任务可能会重试好几次。','能用任务编号去重吗？',
    '可以，统计成功率时只看最后的交付结果。','那失败的尝试还保留吗？','保留，排查原因时要看每次尝试的记录。',
    '明白了。报表按任务统计，详情里再展开每次尝试。','对，这样也能看出哪些任务需要反复重试。',
    '我来补两个测试。一个任务重试三次后成功，另一个重试后依然失败。报表里应该正好是两个任务，成功率是百分之五十。'];
  const inject='('+fixture.toString()+')(require,'+JSON.stringify(path.join(appRoot,'dist/main'))+','+JSON.stringify(lines)+')';
  const meeting={id:'fixture-quiet',title:'评测指标讨论',start:new Date().toISOString(),
    end:new Date(Date.now()+3600000).toISOString(),allDay:false,startDate:null,endDate:null};
  const app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[root],env},
    {mockHolidays:true,meetings:{status:'ready',meetings:[meeting]}},inject);
  try{
    const page=await getMainFixturePage(app);
    const popup=app.windows().find(w=>w!==page)??await app.waitForEvent('window',{predicate:w=>w!==page,timeout:12000});
    const mainWindow=await app.browserWindow(page),panel=await app.browserWindow(popup);
    const errors=[];
    for(const p of [page,popup]){
      p.setDefaultTimeout(12000);
      p.on('pageerror',error=>errors.push(error.message));
    }
    const button=name=>popup.getByRole('button',{name,exact:true});
    const state=()=>page.evaluate(async()=>(await window.workday.meetings.command({type:'state'})).value);
    const shot=name=>popup.screenshot({path:path.join(output,name+'.png'),scale:'css',animations:'disabled'});
    const tray=event=>app.evaluate((_,name)=>{
      const q=globalThis.__quiet;
      q.away=false;
      q.tray.emit(name);
    },event);
    const status=()=>panel.evaluate(w=>({visible:w.isVisible(),focused:w.isFocused(),width:w.getBounds().width}));
    await page.getByRole('button',{name:'会议记录',exact:true}).waitFor();
    assert.equal(await fs.realpath(await app.evaluate(({app})=>app.getPath('userData'))),await fs.realpath(data));
    await page.evaluate(async()=>{
      const source=await window.workday.call('sources.save',{name:'隔离模型',baseUrl:'http://127.0.0.1:1/v1',
        models:[{id:'local-fixture',name:'合成纪要',supportsTools:false}]});
      if(!source.ok)throw Error(source.error.message);
      const saved=await window.workday.call('settings.defaultModel',{model:{sourceId:source.value.id,modelId:'local-fixture'}});
      if(!saved.ok)throw Error(saved.error.message);
    });
    await mainWindow.evaluate(w=>{w.hide();w.on('show',()=>{globalThis.__quiet.raised=true})});
    await page.waitForFunction(()=>document.hidden,null,{polling:80});
    await popup.waitForFunction(()=>!!window.workdayMenubar?.meetings&&document.hidden,null,{polling:80});
    await app.evaluate(({screen})=>{
      const q=globalThis.__quiet;
      screen.getCursorScreenPoint=()=>{
        if(q.away)return {x:-10000,y:-10000};
        const b=q.tray.getBounds();
        return {x:b.x+1,y:b.y+1};
      };
    });
    await tray('click');
    await popup.waitForFunction(()=>!document.hidden,null,{polling:80});
    await popup.locator('[data-record-meeting="fixture-quiet"]').click();
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    await page.waitForFunction(async()=>(await window.workday.meetings.command({type:'state'})).value.active?.status==='recording',null,{polling:80});
    assert.equal((await state()).active.status,'recording');
    assert.equal((await status()).visible,false);
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),0);
    await tray('mouse-enter');
    await popup.waitForFunction(()=>!document.hidden,null,{polling:80});
    await popup.locator('.menubar-partial').filter({hasText:'我们还需要确认'}).waitFor();
    assert.deepEqual(await status(),{visible:true,focused:false,width:620});
    assert.equal(await popup.locator('.menubar-agenda').isVisible(),false);
    assert.equal(await popup.locator('.menubar-calendar-pane').isVisible(),false);
    const preview=popup.locator('.menubar-preview');
    const rows=preview.locator('ol li');
    const latest=button('回到最新');
    const speak=async text=>{
      lines.push(text);
      await app.evaluate((_,text)=>globalThis.__quiet.speak(text),text);
    };
    const fullTranscript=async()=>{
      const content=await rows.allInnerTexts();
      assert.equal(content.length,lines.length);
      content.forEach((row,i)=>{
        assert.ok(row.includes(lines[i]),'Missing or out-of-order speech '+i);
        assert.ok(row.includes('发言人 '+(1+i%2)),'Missing speaker '+i);
        assert.ok(row.includes(new Date(i*5000).toISOString().slice(14,19)),'Missing recording time '+i);
      });
      const layout=await preview.evaluate(view=>{
        const entries=[...view.querySelectorAll('ol li')];
        const rects=entries.map(row=>row.getBoundingClientRect());
        const left=row=>[...row.children].map(cell=>cell.getBoundingClientRect().left);
        const columns=left(entries[0]);
        const shell=view.closest('.menubar-shell'),recorder=view.closest('.menubar-recorder');
        return {fullWidth:recorder.clientWidth>=shell.clientWidth-2,
          aligned:columns.length===3&&entries.every(row=>left(row).every((x,i)=>Math.abs(x-columns[i])<1)),
          overflow:view.scrollWidth>view.clientWidth+1,
          overlap:rects.some((r,i)=>i>0&&r.top<rects[i-1].bottom-1)};
      });
      assert.deepEqual(layout,{fullWidth:true,aligned:true,overflow:false,overlap:false});
    };
    const atBottom=async()=>{
      await popup.waitForFunction(count=>{
        const view=document.querySelector('.menubar-preview');
        return view?.querySelectorAll('ol li').length===count&&view.scrollHeight>view.clientHeight&&
          view.scrollHeight-view.scrollTop-view.clientHeight<=2;
      },lines.length).catch(async error=>{
        console.error('Transcript position',await preview.evaluate(v=>({rows:v.querySelectorAll('li').length,
          top:v.scrollTop,height:v.clientHeight,content:v.scrollHeight,fade:v.dataset.fade})));
        throw error;
      });
      await latest.waitFor({state:'hidden'});
      assert.equal(await preview.getAttribute('data-fade'),'top');
    };
    const readOpening=async()=>{
      await preview.hover();
      await popup.mouse.wheel(0,-10000);
      await latest.waitFor();
      await popup.waitForFunction(()=>document.querySelector('.menubar-preview').scrollTop<=1);
      assert.equal(await preview.getAttribute('data-fade'),'bottom');
      assert.ok(await rows.first().evaluate(row=>row.getBoundingClientRect().top>=row.closest('.menubar-preview').getBoundingClientRect().top-1));
    };
    const cleared=()=>popup.waitForFunction(()=>!document.querySelector('.menubar-preview li,.menubar-partial'),null,{polling:80});
    await fullTranscript();
    await atBottom();
    await shot('recording');
    await speak('现在补充最新结论。');
    await atBottom();
    await readOpening();
    await speak('补充一项需要复核的记录。');
    await rows.nth(lines.length-1).waitFor({state:'attached'});
    await latest.waitFor();
    assert.ok(await preview.evaluate(view=>view.scrollTop<=1),'New speech must not interrupt reading earlier turns');
    await shot('recording-history');
    await latest.click();
    await atBottom();
    await speak('继续跟进新发言。');
    await atBottom();
    await app.evaluate(()=>globalThis.__quiet.partial());
    await popup.locator('.menubar-partial').filter({hasText:'我们还需要确认'}).waitFor();
    await atBottom();
    await app.evaluate(()=>{globalThis.__quiet.away=true});
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    await cleared();
    await speak('面板收起期间记录的发言。');
    assert.equal(await rows.count(),0);
    await writeFixtureAppearance(page,'dark','standard');
    await tray('mouse-enter');
    await popup.waitForFunction(()=>!document.hidden,null,{polling:80});
    await waitForAppearance(popup,'dark','standard');
    await atBottom();
    await fullTranscript();
    await shot('recording-dark');
    await readOpening();
    await latest.click();
    await atBottom();
    await app.evaluate(({powerMonitor})=>{powerMonitor.emit('lock-screen')});
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    await cleared();
    assert.equal((await status()).visible,false);
    await app.evaluate(({powerMonitor})=>{powerMonitor.emit('unlock-screen')});
    assert.equal((await status()).visible,false);
    await writeFixtureAppearance(page,'mono','compact');
    await tray('mouse-enter');
    await popup.waitForFunction(()=>!document.hidden,null,{polling:80});
    await waitForAppearance(popup,'mono','compact');
    await popup.getByLabel('实际发言人数').selectOption('2');
    await button('暂停').click();
    await button('继续').waitFor();
    assert.equal((await state()).active.speakerCount,2);
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),0);
    await shot('paused');
    await button('继续').click();
    await preview.getByText('下周复盘。').waitFor();
    await button('结束').click();
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    const stopped=await state();
    assert.equal(await app.evaluate(()=>globalThis.__quiet.stopped),true);
    assert.equal(stopped.active.status,'finishing');
    assert.equal(stopped.active.partial,'');
    assert.equal(stopped.detail,null);
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),0);
    const images=await app.evaluate(()=>globalThis.__quiet.images);
    assert.ok(images.length>=5&&images.every(i=>i.template&&i.size.width===18),JSON.stringify(images));
    await tray('click');
    await popup.locator('.menubar-calendar-pane').waitFor();
    await popup.locator('.menubar-agenda').waitFor();
    await cleared();
    assert.equal((await status()).width,620);
    assert.equal(await popup.locator('.menubar-recorder').count(),0);
    await shot('calendar');
    await tray('click');
    await app.evaluate(()=>globalThis.__quiet.finishTail());
    await page.waitForFunction(async()=>!(await window.workday.meetings.command({type:'state'})).value.active,null,{polling:80});
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),1);
    assert.equal((await state()).records[0].durationMs,stopped.active.durationMs);
    assert.match(await app.evaluate(()=>globalThis.__quiet.input),/下周复盘/);
    const version=(await state()).records[0].version;
    await app.evaluate(()=>globalThis.__quiet.release());
    await page.waitForFunction(async version=>{
      const state=(await window.workday.meetings.command({type:'state'})).value;
      return state.records.length===1&&state.records[0].version>version;
    },version,{polling:80});
    assert.equal(await app.evaluate(()=>!!globalThis.__quiet.raised),false);
    assert.equal(await mainWindow.evaluate(w=>w.isVisible()),false);
    assert.equal((await state()).detail,null);
    await mainWindow.evaluate(w=>w.show());
    await page.getByRole('button',{name:'查看原文',exact:true}).click();
    await page.locator('article.minutes-document').getByText('团队按交付结果判断任务是否成功。').waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),1);
    // Reproduce the empty future agenda while a new recording starts in the main window.
    await page.getByRole('button',{name:'关闭',exact:true}).last().click();
    await tray('click');
    await button('下个月').click();
    const selected=popup.locator('.menubar-date[aria-pressed="true"]');
    const date=await selected.getAttribute('data-date');
    assert.ok(date);
    assert.equal(await selected.getAttribute('aria-current'),null);
    await tray('click');
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    assert.ok(await page.evaluate(async()=>(await window.workday.meetings.command({type:'autoMinutes',enabled:false})).ok));
    await page.locator('[data-meeting-record="fixture-quiet"]').click();
    await page.waitForFunction(async()=>(await window.workday.meetings.command({type:'state'})).value.active?.status==='recording');
    await tray('mouse-enter');
    await preview.getByText('第二场开场。').waitFor();
    assert.equal(await rows.count(),1);
    assert.equal(await popup.locator('.menubar-agenda').isVisible(),false);
    assert.equal(await popup.locator('.menubar-calendar-pane').isVisible(),false);
    await button('结束').click();
    await popup.waitForFunction(()=>document.hidden,null,{polling:80});
    await tray('click');
    await popup.locator('.menubar-calendar-pane').waitFor();
    await popup.locator('.menubar-agenda').waitFor();
    assert.equal(await selected.getAttribute('data-date'),date);
    await cleared();
    assert.equal(await app.evaluate(()=>globalThis.__quiet.calls),1);
    console.log('PASS different selected month, main-window start, only the current meeting, original calendar selection restored');
    assert.deepEqual(errors,[]);
    console.log('PASS silent menu start, 620px full transcript with '+lines.length+' timed turns and speakers, auto-follow, history scroll, return to latest, non-focusing hover, light and dark, redaction on exit and lock event, speaker count, pause, resume, calendar restoration before model response, one automatic document and no main-window activation');
  }finally{
    await app.evaluate(()=>{
      const q=globalThis.__quiet;
      q.closing=true;
      q.finishTail?.();
      q.release?.();
    }).catch(()=>{});
    await app.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
