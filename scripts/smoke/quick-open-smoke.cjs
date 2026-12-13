const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');

function prepare(root) {
  const Service = require(root+'/dist/main/service.js').AppService;
  const call = Service.prototype.call;
  globalThis.__unexpected = [];
  Service.prototype.call = async function(op, input) {
    if (/^(chat\.(send|retry|continue)|work\.start|sources\.(models|test)|schedules\.(run|toggle)|comfy\.open)$/.test(op)) {
      globalThis.__unexpected.push(op);
      throw Error('Unexpected execution');
    }
    const value = await call.call(this, op, input);
    if(op !== 'state.get')return value;
    const projectId = '6fb9a2ba-84c5-4c6a-bbd4-66890932d634';
    const project = {id:projectId,name:'上海研发',updatedAt:'2026-12-10T00:00:00Z',archived:false};
    const conversations = Array.from({length:126}, (_,i)=>({
      id:'1fcfc648-1e09-43bf-bb37-'+i.toString().padStart(12,'0'),
      projectId,title:'验收对话 '+i+' 数据与界面联调'.repeat(i%2?1:12),updatedAt:new Date(1700000000000+i*1000).toISOString()
    }));
    const schedules = ['月度复盘','整理周报'].map((name,index)=>({
      id:'7ce9642c-e4d8-48bf-a334-4da6019d4b7'+index,projectId,name,spec:{kind:'daily',time:'08:20',timezone:'Asia/Shanghai'},
      status:'paused',prompt:'隔离窗口验证',model:{sourceId:'fixture',modelId:'fixture'},updatedAt:'2026-12-11T00:00:00Z'
    }));
    return {...value,projects:[project],conversations,schedules};
  };
}

(async()=>{
  const root=path.resolve(__dirname,'../..'), executable=process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const appRoot=executable?path.resolve(path.dirname(executable),'../Resources/app'):process.env.WORKDAY_QUICK_TEST_ROOT||root;
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-quick-'));
  const output=path.join(root,'output/playwright/quick-open',process.env.WORKDAY_CHECK_LABEL||'dev');
  await fs.mkdir(output,{recursive:true});
  const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-quick-fixture'};
  for(const key of Object.keys(env))if(/TOKEN|SECRET|API_KEY|PASSWORD/.test(key)||key==='ELECTRON_RUN_AS_NODE')delete env[key];
  const app=await launchWithWeatherFixture(_electron,{executablePath:executable||require('electron'),args:executable?[]:[appRoot],env,timeout:30000},
    {mockHolidays:true,credentials:true,meetings:{status:'ready',meetings:[]}},'('+prepare.toString()+')('+JSON.stringify(appRoot)+')');
  let page;
  try {
    page=await getMainFixturePage(app);
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const win=await app.browserWindow(page);
    const button=name=>page.getByRole('button',{name,exact:true});
    const box=page.locator('.quick-picker [role=combobox]');
    const active=page.locator('.quick-choice[aria-selected=true]');
    const draft=page.getByRole('textbox',{name:'消息输入',exact:true});
    async function open(query=''){
      await page.keyboard.press('Meta+k');
      await box.waitFor();await box.fill(query);
    }
    async function choose(query) {
      await open(query);await box.press('Enter');await box.waitFor({state:'hidden'});
    }
    await draft.fill('先保留这段草稿');
    await open('不存在的搜索结果');
    await page.locator('.quick-picker [role=status]').waitFor();
    await box.press('Escape');
    await box.waitFor({state:'hidden'});
    await page.locator('[aria-label="消息输入"]:focus').waitFor();
    assert.equal(await draft.inputValue(),'先保留这段草稿');
    await draft.fill('');
    console.log('Escape restores composer focus and preserves its draft');
    for(const theme of ['mono','blue','custom']){
      await setFixtureTheme(page,theme);
      if(theme==='custom'){
        await page.evaluate(()=>new Promise((resolve,reject)=>{
          const request=indexedDB.open('workday-appearance',1);
          request.onerror=()=>reject(request.error);
          request.onsuccess=()=>{
            const db=request.result, tx=db.transaction('appearance','readwrite');
            tx.oncomplete=()=>{db.close();resolve();};
            tx.onabort=()=>{db.close();reject(tx.error);};
            tx.objectStore('appearance').put({schemaVersion:1,theme:'custom',
              custom:{canvas:'#111318',surface:'#20242c',text:'#f2f4f8',muted:'#b4becd',accent:'#7aabff',border:'#434b59',card:'#292f39'},
              background:null},'current');
          };
        }));
        await page.reload();
        await page.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--color-scheme').trim()==='dark');
      }
      if(theme==='blue'){
        await button('设置').click();
        await page.getByRole('tab',{name:'系统',exact:true}).click();
        const group=page.getByRole('group',{name:'界面密度'});
        await group.getByRole('button',{name:'标准'}).click();
        await group.getByRole('button',{name:'标准',pressed:true,disabled:false}).waitFor();
      }
      for(const width of [1440,660]){
        await win.evaluate((w,width)=>w.setContentSize(width,width===660?620:860),width);
        await open('上海');
        await active.waitFor();
        await page.waitForTimeout(220);
        const rects=await page.locator('.quick-choice').evaluateAll(nodes=>nodes.slice(0,4).map(n=>{
          const rect=e=>e.getBoundingClientRect();
          return [rect(n.querySelector('svg')).x,rect(n.querySelector('span')).x,rect(n.querySelector('small')).right,rect(n).height];
        }));
        assert.equal(rects.length,4);
        assert.ok(rects.every(row=>row.every((v,i)=>Math.abs(v-rects[0][i])<=1)),JSON.stringify(rects));
        assert.ok(await page.locator('.quick-list').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
        await page.screenshot({path:path.join(output,theme+'-'+width+'.png'),scale:'css',animations:'disabled'});
        await box.fill('验收对话');
        await button('下一页').click();
        assert.match(await active.innerText(),/验收对话 65 /);
        await button('上一页').click();
        await box.press('ArrowUp');
        assert.match(await active.innerText(),/验收对话 0 /);
        await box.press('ArrowDown');
        assert.match(await active.innerText(),/验收对话 125 /);
        await box.press('PageDown');
        assert.match(await active.innerText(),/验收对话 65 /);
        await box.press('PageUp');
        assert.match(await active.innerText(),/验收对话 125 /);
        await box.press('Escape');await box.waitFor({state:'hidden'});
        console.log(theme,width,'aligned, scrollable, all results accessible');
      }
    }
    await open('上海　周报 ０８：２０');
    assert.match(await active.innerText(),/整理周报/);
    for(const key of ['ArrowDown','Enter','Escape'])await box.dispatchEvent('keydown',{key,isComposing:true,bubbles:true});
    await box.dispatchEvent('keydown',{key:'Escape',keyCode:229,bubbles:true});
    await page.waitForTimeout(260);
    assert.ok(await box.isVisible());
    await box.press('Enter');
    await page.getByRole('article',{name:'整理周报 定时任务详情'}).waitFor();
    await choose('月度复盘');
    await page.getByRole('article',{name:'月度复盘 定时任务详情'}).waitFor();
    await button('返回定时任务').click();
    await choose('月度复盘');
    await page.getByRole('article',{name:'月度复盘 定时任务详情'}).waitFor();
    await choose('文字色卡');
    await page.getByRole('dialog',{name:'文字色卡'}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'hidden'});
    await choose('日历');
    await draft.waitFor();
    assert.deepEqual(await app.evaluate(()=>globalThis.__unexpected),[]);
    assert.deepEqual(errors,[]);
    console.log('IME protected, direct schedule and workflow detail jumps, no generation or schedule mutation');
  }catch(error){
    await page?.screenshot({path:path.join(output,'failure.png'),scale:'css'}).catch(()=>{});
    throw error;
  }finally{await app.close();await fs.rm(data,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
