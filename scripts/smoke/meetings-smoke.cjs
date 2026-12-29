const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');

async function main(){
 const root=path.resolve(__dirname,'../..'),kind=process.env.WORKDAY_ELECTRON_EXECUTABLE?'packaged':'source';
 const data=path.join(root,'test-data','meetings-'+kind),output=path.join(root,'output/playwright/meetings',kind);
 await fs.rm(data,{recursive:true,force:true});await fs.mkdir(data,{recursive:true});await fs.mkdir(output,{recursive:true});await fs.rm(path.join(output,'result.json'),{force:true});
 const env={...process.env,WORKDAY_DATA_DIR:data,WORKDAY_CODEX_CLI:'/nonexistent/workday-meetings'};delete env.ELECTRON_RUN_AS_NODE;
 const checks=[],measurements=[],errors=[];let app,page;
 const meeting=(id,start,end,extra={})=>({id,title:'合成会议 '+id,start,end,allDay:false,startDate:null,endDate:null,...extra});
 const title='合成会议：用于验证单行省略和完整悬浮说明的非常长的会议标题';
 const fixtures=[meeting('timed','2026-10-15T09:00:00+08:00','2026-10-15T10:00:00+08:00',{title}),meeting('all-day','2026-10-14T16:00:00Z','2026-10-16T16:00:00Z',{allDay:true,startDate:'2026-10-15',endDate:'2026-10-17'})];
 const cell=date=>page.locator(`.day[aria-label^="${date}"]`);
 const nav=name=>page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name,exact:true});
 const control=value=>app.evaluate((_,value)=>Object.assign(globalThis.__meetingsFixture,value),value);
 const call=(op,input)=>page.evaluate(async({op,input})=>{const r=await window.workday.call(op,input);if(!r.ok)throw new Error(r.error.message);return r.value;},{op,input});
 const actions=()=>page.locator('.calendar .section-heading .actions');
 const refresh=()=>actions().getByRole('button',{name:'刷新日历',exact:true});
 const idle=()=>actions().locator('.calendar-refresh[aria-busy="false"]').waitFor();
 const sync=async()=>{await refresh().click();await idle();};
 const screenshot=name=>page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',scale:'css'});
 async function checkActions(label, narrow=false) {
  await idle();
  assert.equal(await actions().locator('.calendar-refresh').count(),1,label+': one refresh control');
  assert.deepEqual(await actions().getByRole('button').evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label')||button.innerText.trim())),
   narrow?['刷新日历','今天','月历']:['刷新日历','今天'],label+': no separate meeting action');
  const a=await refresh().boundingBox(),b=await actions().getByRole('button',{name:'今天',exact:true}).boundingBox();
  assert.ok(a.x+a.width<=b.x&&Math.abs((a.y+a.height/2)-(b.y+b.height/2))<=1,label+': refresh aligns with Today');
 }
 async function checkHint(status) {
  assert.equal(await refresh().getAttribute('data-state'),status);
  await page.mouse.move(0,0);
  await page.getByRole('tooltip').waitFor({state:'hidden'});
  await refresh().hover();
  await page.getByRole('tooltip').filter({hasText:'合成日历状态：'+status}).waitFor();
  await page.mouse.move(0,0);
 }
 async function month(year,number){const current=(await page.locator('.calendar h1').textContent()).match(/(\d+)年\s*(\d+)月/),offset=(year-Number(current[1]))*12+number-Number(current[2]);for(let i=0;i<Math.abs(offset);i++)await page.getByRole('button',{name:offset>0?'下个月':'上个月',exact:true}).click();}
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:process.env.WORKDAY_ELECTRON_EXECUTABLE||require('electron'),args:kind==='source'?[root]:[],env},{mockHolidays:true});
  page=await getMainFixturePage(app);page.setDefaultTimeout(8000);const mainWindow=await app.browserWindow(page);page.on('pageerror',error=>errors.push(error.message));await nav('Home').waitFor();
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),data);
  await actions().locator('.calendar-refresh[data-state="notDetermined"]').waitFor();
  await checkActions('initial');
  assert.equal(await page.locator('.day-meetings').count(),0,'unconnected calendar must not show a meeting category');
  assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.installedBeforeEntry),true);
  assert.ok((await app.evaluate(()=>globalThis.__meetingsFixture.calls)).every(call=>!call.requestAccess));
  await control({status:'notDetermined',meetings:[],queued:[{status:'ready',meetings:fixtures,delayMs:400}]});await refresh().click();
  await actions().locator('.calendar-refresh[data-state="loading"][aria-busy="true"]').waitFor();
  assert.equal(await refresh().isDisabled(),true);
  assert.equal(await page.locator('.day-meetings').count(),0,'loading stays in the month header');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await idle();
  assert.equal(await refresh().getAttribute('data-state'),'ready','focus during authorization must not overwrite the result');
  await control({status:'ready',meetings:fixtures});
  await idle();await month(2026,10);await sync();
  const requests=await app.evaluate(()=>globalThis.__meetingsFixture.calls);assert.equal(requests.filter(call=>call.requestAccess).length,1);assert.ok(requests.some(call=>call.startDate==='2026-09-27'&&call.endDate==='2026-11-08'));
  await cell('2026-10-15').click();assert.equal(await cell('2026-10-15').locator('.meeting-count').textContent(),'2');assert.equal(await cell('2026-10-16').locator('.meeting-count').textContent(),'1');assert.equal(await cell('2026-10-17').locator('.meeting-count').count(),0);
  assert.equal(await page.locator('.day-meetings .meeting-row').count(),2);
  const recordButtons=page.locator('.day-meetings [data-meeting-record]');
  assert.equal(await recordButtons.count(),2);
  for (const button of await recordButtons.all()) {
    const rect=await button.boundingBox();
    assert.ok(rect && rect.width>=24 && rect.height>=24);
  }
  await recordButtons.first().click();
  await page.getByText('录制前需安装会议转写包',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('录制前需安装会议转写包',{exact:true}).waitFor({state:'hidden'});
  assert.ok(await recordButtons.first().evaluate(button=>document.activeElement===button));
  const sourceId=await recordButtons.last().getAttribute('data-meeting-record');
  await recordButtons.last().click();
  await page.getByRole('button',{name:'前往设置',exact:true}).click();
  const optionalPack=page.locator('section[aria-label="可选功能包"]');
  await optionalPack.waitFor();
  assert.ok(await optionalPack.evaluate(section=>section.contains(document.activeElement)));
  assert.doesNotMatch(await optionalPack.innerText(),/首次录制时|只保存文字|下载中/);
  await optionalPack.getByRole('button',{name:'返回原会议'}).click();
  await page.waitForFunction(id=>document.activeElement?.getAttribute('data-meeting-record')===id,sourceId);
  await idle();
  await page.mouse.move(0,0);
  await page.locator('.day-meetings .meeting-label').filter({hasText:title}).focus();
  await screenshot('recording-controls');
  checks.push('visible recording controls, dismissible install guide and settings round-trip without download or recording');
  await page.locator('.meeting-title').filter({hasText:title}).hover();await page.getByRole('tooltip').filter({hasText:title}).waitFor();await page.mouse.move(0,0);
  checks.push('only manual refresh before the first decision requests access; focus during grant preserves its result; 42-day range, independent meeting counts, all-day end exclusion, read-only single-line details and full tooltip');
  const priorSync=await app.evaluate(()=>globalThis.__meetingsFixture.calls.length);
  await sync();
  assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.calls.length),priorSync+1,'one meeting query per refresh');
  assert.ok(!(await app.evaluate(()=>globalThis.__meetingsFixture.calls.at(-1))).requestAccess);
  checks.push('one refresh control handles meetings and calendar; loading disables the control; ordinary sync never requests permission');

  await control({status:'notDetermined',meetings:[]});await sync();
  const november=[meeting('after-grant','2026-11-15T09:00:00+08:00','2026-11-15T10:00:00+08:00')];
  await control({status:'ready',meetings:november,queued:[{status:'ready',meetings:fixtures,delayMs:400}]});
  assert.equal(await refresh().getAttribute('data-state'),'notDetermined');
  await refresh().click();await page.getByRole('button',{name:'下个月',exact:true}).click();
  await cell('2026-11-15').locator('.meeting-count').waitFor();assert.equal(await cell('2026-11-15').locator('.meeting-count').textContent(),'1');
  assert.equal((await app.evaluate(()=>globalThis.__meetingsFixture.calls.at(-1))).startDate,'2026-11-01');
  await control({meetings:fixtures});await page.getByRole('button',{name:'上个月',exact:true}).click();await cell('2026-10-15').locator('.meeting-count').waitFor();
  checks.push('month changes while awaiting authorization trigger a fresh query for the current visible range');

  await control({queued:[{status:'ready',meetings:[meeting('stale','2026-11-15T09:00:00+08:00','2026-11-15T10:00:00+08:00')],delayMs:400},{status:'ready',meetings:fixtures,delayMs:0}]});
  await page.getByRole('button',{name:'下个月',exact:true}).click();assert.equal(await page.locator('.meeting-count').count(),0,'new range immediately clears previous meetings');await page.getByRole('button',{name:'上个月',exact:true}).click();
  await cell('2026-10-15').locator('.meeting-count').waitFor();await page.waitForTimeout(500);assert.equal(await cell('2026-10-15').locator('.meeting-count').textContent(),'2');assert.equal(await page.getByText('合成会议 stale',{exact:true}).count(),0);
  await control({meetings:[]});await sync();assert.equal(await page.locator('.meeting-count,.meeting-row,.day-meetings').count(),0);
  assert.equal(await page.locator('.day-items .day-group-heading').textContent(),'事项0');
  await control({meetings:fixtures});await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await cell('2026-10-15').locator('.meeting-count').waitFor();
  await control({status:'error'});await sync();assert.equal(await page.locator('.meeting-count,.meeting-row,.day-meetings').count(),0);
  await checkHint('error');
  await control({status:'denied'});await sync();await checkHint('denied');
  await sync();assert.equal(await page.locator('.day-meetings').count(),0);
  await control({status:'unsupported'});await sync();
  assert.equal(await refresh().getAttribute('data-state'),'unsupported');
  assert.ok(await refresh().isEnabled(),'calendar refresh stays available without meeting support');
  assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.calls.filter(call=>call.requestAccess).length),2,'only the two manual refreshes in notDetermined request access');
  await control({status:'ready',meetings:fixtures});await nav('项目').click();await nav('Home').click();await cell('2026-10-15').locator('.meeting-count').waitFor();
  checks.push('stale response ignored after month changes; fresh deletion/error clears; focus and return Home refresh; denied retry never requests access');

  const source=await call('sources.save',{name:'合成模型',baseUrl:'https://fixture.invalid/v1',models:[{id:'fixture',name:'fixture',supportsTools:false}]});await call('sources.chatModels',{id:source.id,expectedVersion:source.version,chatModelIds:['fixture']});const model={sourceId:source.id,modelId:'fixture'};await call('settings.defaultModel',{model});
  for(let i=0;i<10;i++)await call('tasks.save',{title:'合成待办 '+i,notes:'',date:'2027-05-01',dueDate:i===0?'2026-01-01':i===1?'2027-05-01':null,projectId:null,completed:false});
  await call('tasks.save',{title:'合成完成',notes:'',date:'2027-05-01',dueDate:null,projectId:null,completed:true,completedDate:'2027-05-01'});
  await call('tasks.save',{title:'合成间距样例',notes:'',date:'2027-05-02',dueDate:null,projectId:null,completed:true,completedDate:'2027-05-02'});
  const schedule=await call('schedules.save',{name:'合成远期计划',prompt:'Synthetic fixture, never execute',projectId:null,model,context:{date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]},spec:{kind:'once',date:'2027-05-01',time:'09:00',timezone:'Asia/Shanghai'}});await call('schedules.toggle',{id:schedule.id,expectedVersion:schedule.version,enabled:true});
  const layoutMeetings=[meeting('layout','2027-05-01T09:00:00+08:00','2027-05-01T10:00:00+08:00',{title}),meeting('spacing','2027-05-02T09:00:00+08:00','2027-05-02T10:00:00+08:00')];
  await control({meetings:layoutMeetings});
  const before=await call('state.get',{});assert.ok(!JSON.stringify(before).includes(title));
  await setFixtureTheme(page, 'mono');await nav('Home').waitFor();await month(2027,5);await cell('2027-05-01').click();await cell('2027-05-01').locator('.meeting-count').waitFor();
  for(const [width,height] of [[1320,780],[1100,620],[971,700],[660,620]]){
   await mainWindow.evaluate((window,{width,height})=>window.setSize(width,height),{width,height});await page.waitForFunction(width=>innerWidth===width,width);
   if(width<=970){
    await page.locator('.week-strip .week-day[aria-pressed="true"][aria-label^="2027-05-01"] .week-dot').waitFor();
    await checkActions('week '+width,true);
    await control({meetings:[]});await sync();
    assert.equal(await page.locator('.day-meetings').count(),0);
    await control({meetings:layoutMeetings});await sync();
    await page.locator('.week-day[aria-pressed="true"][aria-label^="2027-05-01"][aria-label*="1项会议"]').waitFor();
    await page.locator('.day-meetings .meeting-title').filter({hasText:title}).waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.calls.filter(call=>call.requestAccess).length),2);
    await page.mouse.move(0,0);await screenshot('week-'+width);
    await page.locator('.calendar button[aria-expanded="false"]').click();
   }
   await cell('2027-05-01').locator('.meeting-count').waitFor();
   await checkActions('month '+width,width<=970);
   if(width===1320){await page.mouse.move(0,0);await screenshot('month-'+width);}
   await cell('2027-05-01').scrollIntoViewIfNeeded();
   await page.locator('.calendar').screenshot({path:path.join(output,`spacing-${width}.png`)});
   const simple=await cell('2027-05-02').evaluate(el=>[...el.querySelectorAll('.day-summary span')].map(node=>{const r=node.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right,fontSize:getComputedStyle(node).fontSize,icon:node.querySelector('svg').getBoundingClientRect().width};}));
   assert.equal(simple.length,2);assert.equal(simple[0].top,simple[1].top,`${width}: meeting and completed counts should share one row`);assert.equal(simple[0].fontSize,simple[1].fontSize);assert.equal(simple[0].icon,simple[1].icon);
   const geometry=await cell('2027-05-01').evaluate(el=>{const rect=node=>{const r=node.getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom};};return{cell:rect(el),heading:rect(el.querySelector('.day-heading')),events:rect(el.querySelector('.day-events')),counts:[...el.querySelectorAll('.day-summary span')].map(rect),tasks:rect(el.querySelector('.day-tasks')),overflow:document.documentElement.scrollWidth>innerWidth};});
   assert.ok(!geometry.overflow);assert.ok(geometry.counts.every(c=>c.top>=geometry.heading.bottom));assert.ok(geometry.events.right<=geometry.cell.right);assert.equal(await cell('2027-05-01').locator('.deadline-mark').count(),1);assert.equal(await cell('2027-05-01').locator('.schedule-count').textContent(),'1');assert.deepEqual(await cell('2027-05-01').locator('.day-tasks>span').allTextContents(),['10','1','1']);
   for(let i=0;i<geometry.counts.length;i++)for(let j=i+1;j<geometry.counts.length;j++){const a=geometry.counts[i],b=geometry.counts[j];assert.ok(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top,`${width}: count groups must not overlap`);}
   const inset=await cell('2027-05-01').evaluate(el=>({padding:parseFloat(getComputedStyle(el).paddingBottom),border:parseFloat(getComputedStyle(el).borderBottomWidth)}));
   assert.ok(Math.abs(geometry.cell.bottom-Math.max(...geometry.counts.map(c=>c.bottom))-inset.border-inset.padding)<1,`${width}: counts align to bottom padding`);
   assert.ok(geometry.counts.every(c=>c.left>=geometry.cell.left&&c.right<=geometry.cell.right&&c.bottom<=geometry.cell.bottom),`${width}: every icon count fits inside day cell ${JSON.stringify(geometry)}`);
   if(width<=970)await page.locator('.calendar button[aria-expanded="true"]').click();
   const details=await page.locator('.day-meetings .meeting-row').evaluate(el=>{
    const title=getComputedStyle(el.querySelector('.meeting-title')),time=getComputedStyle(el.querySelector('.meeting-time'));
    const color=token=>{const probe=document.createElement('span');probe.style.color='var(--'+token+')';el.append(probe);const value=getComputedStyle(probe).color;probe.remove();return value;};
    return {ellipsized:title.whiteSpace==='nowrap'&&title.textOverflow==='ellipsis',ink:title.color===color('text'),
     muted:time.color===color('muted'),subtle:time.backgroundColor===color('surface-subtle'),tabular:time.fontVariantNumeric==='tabular-nums'};
   });
   assert.ok(Object.values(details).every(Boolean),JSON.stringify(details));
   const list=page.locator('.day-panel .task-list');await list.evaluate(el=>{el.scrollTop=0;});
   assert.deepEqual(await list.locator('.day-group-heading').allTextContents(),['会议1','计划1','事项11']);
   const groups=await list.evaluate(el=>{
    const headings=[...el.querySelectorAll('.day-group-heading')].map(node=>{const r=node.getBoundingClientRect(),s=getComputedStyle(node);return{left:r.left,height:r.height,font:s.fontSize,padding:s.padding};});
    const rows=[el.querySelector('.day-meetings .meeting-row'),el.querySelector('.agenda-plan'),el.querySelector('.task-row')].map(node=>node.getBoundingClientRect().height);
    const fonts=[el.querySelector('.meeting-title'),el.querySelector('.task-title input')].map(node=>getComputedStyle(node).fontSize);
    const gap=el.querySelector('.task-row + .task-row').getBoundingClientRect().top-el.querySelector('.task-row').getBoundingClientRect().bottom;
    return{headings,rows,fonts,gap};
   });
   for (const heading of groups.headings.slice(1)) assert.deepEqual(groups.headings[0],heading,`${width}: category heading alignment and typography`);
   for (const height of groups.rows.slice(1)) assert.equal(groups.rows[0],height,`${width}: common meeting, schedule and item row height`);
   assert.equal(groups.rows[0],34);
   assert.equal(groups.headings[0].font,'12px');
   assert.equal(groups.gap,2);
   assert.equal(groups.fonts[0],groups.fonts[1]);
   const fixed=()=>page.locator('.conversation-column').evaluate(el=>['.day-panel>.day-heading','.task-add','.composer'].map(selector=>{const r=el.querySelector(selector).getBoundingClientRect();return{top:r.top,bottom:r.bottom};}));
   const beforeScroll=await fixed();await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});assert.deepEqual(await fixed(),beforeScroll,`${width}: only grouped list scrolls`);
   await list.evaluate(el=>{el.scrollTop=0;});await page.locator('.day-panel').screenshot({path:path.join(output,`groups-${width}.png`)});
   measurements.push({width,height,...geometry,groups});
  }
  checks.push('refresh aligns with Today across four widths; week refresh removes and restores meetings without a new grant; no overlapping counts and details ellipsize');
  await mainWindow.evaluate(window=>window.setSize(1320,780));await page.waitForFunction(()=>innerWidth===1320);
  await page.getByRole('button',{name:'新增待办',exact:true}).click();
  const draft=page.getByRole('textbox',{name:'新增待办内容',exact:true});await draft.waitFor();assert.equal(await draft.evaluate(el=>el===document.activeElement),true);
  const newBounds=await draft.boundingBox(),listBounds=await page.locator('.task-list').boundingBox();assert.ok(newBounds.y>=listBounds.y&&newBounds.y+newBounds.height<=listBounds.y+listBounds.height);
  await draft.fill('合成分组新增');await draft.press('Enter');await page.getByRole('textbox',{name:'待办内容 合成分组新增',exact:true}).waitFor();
  assert.equal(await page.locator('.day-items .day-group-heading').textContent(),'事项12');
  const edit=page.getByRole('textbox',{name:'待办内容 合成分组新增',exact:true});await edit.fill('合成分组失焦保存');await edit.blur();await page.getByRole('textbox',{name:'待办内容 合成分组失焦保存',exact:true}).waitFor();
  const saved=(await call('state.get',{})).tasks.filter(t=>t.title==='合成分组失焦保存');assert.equal(saved.length,1);assert.equal(saved[0].date,'2027-05-01');
  checks.push('meeting/items categories align at four widths; row height and title type match; only list scrolls; inline add focuses and scrolls into view, Enter and blur persist one item');
  await control({meetings:fixtures});await month(2026,10);await cell('2026-10-15').click();await cell('2026-10-15').locator('.meeting-count').waitFor();
  await app.evaluate(({app})=>{const load=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),{AppService}=load('./dist/main/service.js'),original=AppService.prototype.call;globalThis.__meetingChatPayload=null;AppService.prototype.call=function(op,input){if(op==='chat.send'){globalThis.__meetingChatPayload=JSON.parse(JSON.stringify(input));throw new Error('Synthetic send stopped before model request');}return original.call(this,op,input);};});
  await page.locator('.composer[data-collapsed="true"] textarea').focus();
  await page.locator('.composer[data-collapsed="false"] textarea').fill('合成问题');await page.getByRole('button',{name:'发送消息',exact:true}).click();
  await page.getByRole('alert').waitFor();
  const captured=await app.evaluate(()=>globalThis.__meetingChatPayload);assert.ok(captured);assert.ok(!JSON.stringify(captured).includes(title));assert.equal(captured.context.date,'2026-10-15');assert.equal(captured.context.calendarTasks,false);assert.deepEqual(captured.context.taskIds,[]);assert.ok(!('meetings'in captured.context));assert.ok(!JSON.stringify((await call('state.get',{})).conversations).includes(title));
  checks.push('initial Home payload retains only the selected date, with no meeting or task data; model send blocked by fixture');
  await screenshot('verified');
  await setFixtureTheme(page,'dark','standard');
  await checkActions('standard dark month');
  await mainWindow.evaluate(window=>window.setSize(660,620));
  await page.locator('.week-strip').waitFor();
  await checkActions('standard dark week',true);
  const beforeEnter=await app.evaluate(()=>globalThis.__meetingsFixture.calls.length);
  await refresh().focus();await page.keyboard.press('Enter');await idle();
  assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.calls.length),beforeEnter+1);
  assert.equal(await refresh().getAttribute('data-state'),'ready');
  assert.equal(await app.evaluate(()=>globalThis.__meetingsFixture.calls.filter(call=>call.requestAccess).length),2);
  await screenshot('dark-week-660');
  checks.push('standard density and dark theme retain the single action and keyboard refresh');
  assert.deepEqual(errors,[]);await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,kind,checks,measurements,personalData:false,nativeCalendarQueries:0,modelRequests:0},null,2));console.log(JSON.stringify({passed:true,kind,checks:checks.length,output}));
 }catch(error){if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}finally{if(app)await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
