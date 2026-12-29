const { writeFixtureAppearance, waitForAppearance, assertBackground } = require('../fixtures/appearance-fixture.cjs');
// WorkDay creates the native menu bar window only on macOS.
if (process.platform !== 'darwin') {
 console.log('Skipping the macOS menu bar window checks on '+process.platform);
 process.exit(0);
}

const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const Module=require('node:module');
const playwright=process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright';
const core=path.join(path.dirname(Module.createRequire(require.resolve(playwright)).resolve('playwright-core')),'lib/coreBundle.js');
const loadJavaScript=Module._extensions['.js'];let _electron,focusOverrideRemoved=false;
// shortcut: disable Playwright's forced visibility in memory until its Electron launcher exposes noDefaults.
Module._extensions['.js']=(module,file)=>{
 if(file!==core)return loadJavaScript(module,file);
 const source=require('node:fs').readFileSync(file,'utf8'),focus='this._client.send("Emulation.setFocusEmulationEnabled", { enabled: true })';
 assert.equal(source.split(focus).length,2,'Installed Playwright focus override changed');
 focusOverrideRemoved=true;
 module._compile(source.replace(focus,'this._client.send("Emulation.setFocusEmulationEnabled", { enabled: false })'),file);
};
try{({_electron}=require(playwright));}finally{Module._extensions['.js']=loadJavaScript;}
assert.ok(focusOverrideRemoved,'Playwright bundle was not loaded through the isolated test hook');
const {DateTime}=require('luxon');
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');

function measureFooter(){
 const footer=document.querySelector('.menubar-footer'),meeting=footer.querySelector('.menubar-new-meeting');
 const field=footer.querySelector('input')||footer.querySelector('.menubar-add[aria-expanded]');
 const rect=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
 const plus=footer.querySelector('svg'),label=document.createRange();
 if(!field.placeholder)label.selectNodeContents(field.lastChild);
 return {footer:rect(footer),content:rect(document.querySelector('.menubar-content')),meeting:rect(meeting),
  plus:rect(plus),meetingPlus:rect(meeting.querySelector('svg')),font:getComputedStyle(field).fontSize,
  meetingFont:getComputedStyle(meeting).fontSize,text:field.placeholder||field.lastChild.textContent,
  textX:field.placeholder?rect(field).x:label.getBoundingClientRect().x};
}

function measureAgenda({longTaskId,longMeetingTitle}) {
 const rect=element=>element.getBoundingClientRect();
 const centerX=box=>box.left+box.width/2,centerY=box=>box.top+box.height/2;
 // A button can be wider than its label. Measure text fragments, including separate React text nodes.
 function textRects(element) {
  const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT),boxes=[];
  for(let node=walker.nextNode();node;node=walker.nextNode()){
   if(!node.textContent.trim()||node.parentElement.closest('svg'))continue;
   const range=document.createRange();range.selectNodeContents(node);
   for(const box of range.getClientRects())if(box.width>0&&box.height>0)boxes.push(box);
  }
  if(!boxes.length)throw new Error('Empty text in measured element: '+element.className);
  return boxes;
 }
 const heading=id=>document.getElementById(id),taskTitle=heading('menubar-tasks-title'),meetingTitle=heading('menubar-meetings-title');
 const brand=document.querySelector('.menubar-brand'),weather=document.querySelector('.menubar-weather-temperature');
 const firstTextX=element=>textRects(element)[0].left,lastTextX=element=>Math.max(...textRects(element).map(box=>box.right));
 const headings=[brand,taskTitle,meetingTitle],tasks=[...document.querySelectorAll('.menubar-task')];
 const long=tasks.find(row=>row.dataset.taskId===longTaskId),title=long.querySelector('.menubar-item-title');
 const firstLine=textRects(title)[0],lineHeight=parseFloat(getComputedStyle(title).lineHeight);
 const visibleLines=textRects(title).filter(box=>centerY(box)>=rect(title).top&&centerY(box)<=rect(title).bottom);
 const hasSecondLine=visibleLines.some(box=>centerY(box)-centerY(firstLine)>lineHeight/2);
 const paddedRows=[brand.closest('.menubar-brand-line'),taskTitle.closest('.menubar-section-heading'),meetingTitle.closest('.menubar-section-heading'),document.querySelector('.menubar-meeting'),...tasks];
 const add=document.querySelector('.menubar-footer .menubar-add[aria-expanded="false"]'),footer=rect(add.closest('footer')),plus=rect(add.querySelector('svg'));
 const newMeeting=document.querySelector('.menubar-new-meeting');
 const addActions=[add,newMeeting].map(button=>{
  const icon=rect(button.querySelector('svg')),style=getComputedStyle(button);
  return {width:rect(button).width,height:rect(button).height,iconHeight:icon.height,
   labelOffset:firstTextX(button)-centerX(icon),font:style.font,foreground:style.color,radius:style.borderRadius};
 });
 const taskTextLeft=firstTextX(title);
 const leadingCenter=centerX(rect(meetingTitle.querySelector('svg')));
 const reference=meetingTitle.querySelector('svg'),shape=reference.getBBox(),scale=reference.getScreenCTM(),stroke=parseFloat(getComputedStyle(reference).strokeWidth);
 const clockReference={width:(shape.width+stroke)*scale.a,height:(shape.height+stroke)*scale.d,
  iconSizes:[reference,taskTitle.querySelector('svg'),long.querySelector('.menubar-task-state svg')].map(svg=>rect(svg).width),lineHeight};
 const canvas=document.createElement('canvas').getContext('2d');
 function clockInk(time){
  // DOM ranges locate each tabular digit; canvas metrics trim the font cell to the painted glyph.
  const walker=document.createTreeWalker(time,NodeFilter.SHOW_TEXT),range=document.createRange();
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(let node=walker.nextNode();node;node=walker.nextNode()){
   const style=getComputedStyle(node.parentElement);
   canvas.font=style.fontStyle+' '+style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
   for(const digit of node.textContent.matchAll(/\d/g)){
    range.setStart(node,digit.index);range.setEnd(node,digit.index+1);
    const cell=range.getBoundingClientRect(),metrics=canvas.measureText(digit[0]);
    const x=centerX(cell)-metrics.width/2,baseline=centerY(cell)+(metrics.fontBoundingBoxAscent-metrics.fontBoundingBoxDescent)/2;
    left=Math.min(left,x-metrics.actualBoundingBoxLeft);right=Math.max(right,x+metrics.actualBoundingBoxRight);
    top=Math.min(top,baseline-metrics.actualBoundingBoxAscent);bottom=Math.max(bottom,baseline+metrics.actualBoundingBoxDescent);
   }
  }
  return {width:right-left,height:bottom-top};
 }
 function measureTime(element){
  const fragments=textRects(element),hour=fragments[0];
  const minuteElement=element.querySelector('sup'),minute=minuteElement&&textRects(minuteElement)[0];
  return {left:Math.min(...fragments.map(box=>box.left)),right:Math.max(...fragments.map(box=>box.right)),hourY:centerY(hour),
   dateTime:element.dateTime,text:element.textContent,title:element.title,label:element.getAttribute('aria-label'),
   ink:minute?clockInk(element):null,minute:minuteElement?.textContent??null,minuteRise:minute?centerY(hour)-centerY(minute):null,
   hourHeight:hour.height,minuteHeight:minute?.height??null,minuteGap:minute?minute.left-hour.right:null};
 }
 const meetingRows=[...document.querySelectorAll('.menubar-meeting')].map(row=>{
  const name=row.querySelector('.menubar-item-title'),status=row.querySelector('.menubar-meeting-status');
  const allDay=[...row.querySelectorAll('*')].find(el=>el.childElementCount===0&&el.textContent==='全天');
  const times=[...row.querySelectorAll('time')];
  if(!name||!(times[0]||allDay))return {missingLabels:true};
  const nameRect=rect(name),visible=textRects(name).filter(box=>centerY(box)>=nameRect.top&&centerY(box)<=nameRect.bottom);
  if(!visible.length)return {missingLabels:true};
  const first=visible[0],lastY=Math.max(...visible.map(centerY)),clocks=times.map(measureTime);
  const start=clocks[0]??measureTime(allDay),end=clocks[1],statusText=status&&textRects(status)[0],style=getComputedStyle(row);
  return {long:name.textContent===longMeetingTitle,allDay:!!allDay,timeCount:times.length,clocks,
   titleIndent:first.left-taskTextLeft,statusIndent:statusText?statusText.left-taskTextLeft:null,
   timeCenters:[start,end].filter(Boolean).map(clock=>(clock.left+clock.right)/2-leadingCenter),
   timeGap:Math.min(first.left-start.right,end&&statusText?statusText.left-end.right:Infinity),startOffset:start.hourY-centerY(first),
   endOffset:end&&statusText?end.hourY-centerY(statusText):null,statusBelowTitle:statusText?centerY(statusText)-lastY:null,
   titleWrap:lastY-centerY(first),titleLineHeight:parseFloat(getComputedStyle(name).lineHeight),
   contentHeight:rect(row).height-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)-parseFloat(style.borderTopWidth)-parseFloat(style.borderBottomWidth)};
 });
 return {
  meetingRows,clockReference,addActions,
  collapsedAdd:{height:footer.height,buttonHeight:rect(add).height,meetingHeight:rect(newMeeting).height,minHeight:rect(long.querySelector('.menubar-task-state')).height,
   text:add.textContent.trim(),textOffset:firstTextX(add)-taskTextLeft,
   centerOffset:[centerX(plus)-leadingCenter,centerY(plus)-centerY(footer)],
   hitsButton:[add,newMeeting].every(button=>[.1,.5,.9].every(fraction=>button.contains(document.elementFromPoint(rect(button).left+rect(button).width*fraction,centerY(rect(button))))))},
  headerCenters:[brand,weather,document.querySelector('.menubar-month-stepper strong')].map(element=>centerY(rect(element))),
  iconCenters:[...headings.map(el=>centerX(rect(el.querySelector('svg')))),...tasks.map(row=>centerX(rect(row.querySelector('.menubar-task-state svg'))))],
  textStarts:[...headings.map(firstTextX),...tasks.map(row=>firstTextX(row.querySelector('.menubar-item-title')))],
  textEnds:[lastTextX(weather),lastTextX(taskTitle.closest('.menubar-section-heading').lastElementChild),lastTextX(meetingTitle.closest('.menubar-section-heading').lastElementChild),...tasks.map(row=>lastTextX(row.querySelector('.menubar-priority')))],
  wrapped:{hasSecondLine,text:centerY(firstLine),icon:centerY(rect(long.querySelector('.menubar-task-state svg'))),priority:centerY(textRects(long.querySelector('.menubar-priority'))[0])},
  rowPadding:paddedRows.flatMap(row=>{const style=getComputedStyle(row);return [parseFloat(style.paddingTop),parseFloat(style.paddingBottom)];}),
  lists:[...document.querySelectorAll('.menubar-meetings,.menubar-tasks')].map(list=>{
   const viewport=rect(list),content=rect(list.closest('.menubar-content')),style=getComputedStyle(list);
   return {overflow:list.scrollHeight-list.clientHeight,top:list.scrollTop,fade:list.dataset.fade,mask:style.maskImage,
    padding:parseFloat(style.scrollPaddingBlockStart),height:viewport.height,
    inside:viewport.top>=content.top-.5&&viewport.bottom<=content.bottom+.5,
    firstRows:[...list.children].slice(0,2).map(row=>rect(row).top>=viewport.top-.5&&rect(row).bottom<=viewport.bottom+.5)};
  }),
  pendingFirst:tasks.findIndex(row=>row.classList.contains('is-completed'))===tasks.filter(row=>!row.classList.contains('is-completed')).length,
  taskHeights:tasks.map(row=>rect(row).height)
 };
}

function measurePriority(button){
 const range=node=>{const r=document.createRange();r.selectNodeContents(node);return r;};
 const list=button.closest('ul'),count=list.closest('section').querySelector('.menubar-section-heading > span');
 const label=range(document.createTreeWalker(button,NodeFilter.SHOW_TEXT).nextNode()).getBoundingClientRect(),target=button.getBoundingClientRect();
 const state={countOffset:label.right-range(count).getBoundingClientRect().right,leftGap:label.left-target.left,rightGap:target.right-label.right,
  position:{x:label.left+label.width/2-target.left,y:label.top+label.height/2-target.top}};
 const menu=document.querySelector('[role="menu"]');
 if(!menu)return state;
 const box=menu.getBoundingClientRect(),viewport=list.getBoundingClientRect();
 const coveredTitles=[...list.querySelectorAll('.menubar-item-title')].filter(title=>{
  const clip=title.getBoundingClientRect();
  return [...range(title).getClientRects()].some(r=>Math.min(r.right,box.right,clip.right,viewport.right)>Math.max(r.left,box.left,clip.left,viewport.left)
   &&Math.min(r.bottom,box.bottom,clip.bottom,viewport.bottom)>Math.max(r.top,box.top,clip.top,viewport.top));
 }).length;
 const items=[...menu.querySelectorAll('[role="menuitem"]')].map(item=>{
  const node=document.createTreeWalker(item,NodeFilter.SHOW_TEXT).nextNode(),text=range(node).getBoundingClientRect();
  let painted=false;
  for(let el=node.parentElement;el!==item;el=el.parentElement){
   const css=getComputedStyle(el);if(!['rgba(0, 0, 0, 0)','transparent'].includes(css.backgroundColor)||css.backgroundImage!=='none')painted=true;
  }
  const rect=item.getBoundingClientRect(),check=item.querySelector('.lucide-check')?.getBoundingClientRect();
  return {text:item.textContent.trim(),left:text.left,top:rect.top,bottom:rect.bottom,painted,checked:!!check?.width&&!!check.height};
 });
 return {...state,items,coveredTitles,width:box.width,inside:box.left>=0&&box.top>=0&&box.right<=innerWidth&&box.bottom<=innerHeight};
}

function measureBrand(button){
 const box=button.getBoundingClientRect(),style=getComputedStyle(button);
 const paths=[...button.querySelectorAll('.menubar-brand-mark path')];
 // Path boxes exclude the stroke. This mark has round strokes in its SVG viewBox coordinates.
 const inkLeft=Math.min(...paths.map(path=>{
  const transform=path.getScreenCTM(),stroke=parseFloat(getComputedStyle(path).strokeWidth);
  return path.getBoundingClientRect().left-stroke*Math.hypot(transform.a,transform.c)/2;
 }));
 const walker=document.createTreeWalker(button,NodeFilter.SHOW_TEXT);
 let text;
 for(let node=walker.nextNode();node;node=walker.nextNode()){
  if(node.textContent.trim()!=='WorkDay'||node.parentElement.closest('svg'))continue;
  const range=document.createRange();range.setStart(node,node.textContent.indexOf('WorkDay'));
  range.setEnd(node,range.startOffset+'WorkDay'.length);text=range.getBoundingClientRect();break;
 }
 if(!text||!Number.isFinite(inkLeft))throw new Error('WorkDay brand text or painted SVG path missing');
 const rightGap=box.right-text.right,hitX=text.right+rightGap/2,hitY=box.top+box.height/2;
 const clip={left:0,top:0,right:innerWidth,bottom:innerHeight};
 for(let parent=button.parentElement;parent;parent=parent.parentElement){
  const bounds=parent.getBoundingClientRect(),css=getComputedStyle(parent);
  if(css.overflowX!=='visible'){
   clip.left=Math.max(clip.left,bounds.left+parent.clientLeft);
   clip.right=Math.min(clip.right,bounds.left+parent.clientLeft+parent.clientWidth);
  }
  if(css.overflowY!=='visible'){
   clip.top=Math.max(clip.top,bounds.top+parent.clientTop);
   clip.bottom=Math.min(clip.bottom,bounds.top+parent.clientTop+parent.clientHeight);
  }
 }
 const width=parseFloat(style.outlineWidth),outset=Math.max(0,width+parseFloat(style.outlineOffset));
 return {leftGap:inkLeft-box.left,rightGap,textStart:text.left,rightPaddingPoint:{x:hitX-box.left,y:hitY-box.top},
  hitRightPadding:rightGap>0&&button.contains(document.elementFromPoint(hitX,hitY)),
  hovered:button.matches(':hover'),background:style.backgroundColor,
  focusVisible:document.activeElement===button&&button.matches(':focus-visible'),
  outline:{width,style:style.outlineStyle,color:style.outlineColor,
   clearance:[box.left-clip.left,box.top-clip.top,clip.right-box.right,clip.bottom-box.bottom].map(gap=>gap-outset)}
 };
}

async function checkQuickAddComposition(popup,popupWindow,input,snapshot){
 const cdp=await popup.context().newCDPSession(popup);
 const compose=text=>cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
 const tasks=()=>popup.evaluate(async()=>{const result=await window.workdayMenubar.getToday();if(!result.ok)throw Error(result.error.message);return result.value.tasks.length;});
 const initial=await tasks();
 try{
  await input.fill('待办');
  await compose('jihua');
  assert.equal(await input.inputValue(),'待办jihua','Chromium has marked text in the actual quick-add input');
  await snapshot('quickadd-composition');
  await input.press('Escape');
  assert.equal(await tasks(),initial);
  assert.equal(await popupWindow.evaluate(w=>w.isVisible()),true,'Escape cancelling an IME composition must leave the menu bar open');
  await compose('');
  assert.equal(await input.inputValue(),'待办','cancel removes only the marked text');
  await compose('jihua');
  await input.press('Enter');
  assert.equal(await tasks(),initial,'confirming a candidate must not submit a task');
  await cdp.send('Input.insertText',{text:'计划'});
  assert.equal(await input.inputValue(),'待办计划','the candidate is committed into the existing draft');
 }finally{await cdp.detach();}
}

async function main(){
 const root=path.resolve(__dirname,'../..'),kind=process.env.WORKDAY_ELECTRON_EXECUTABLE?'stage':'source',nativePreview=process.env.WORKDAY_MENUBAR_NATIVE_PREVIEW==='1';
 await fs.mkdir(path.join(root,'test-data'),{recursive:true});
 const data=await fs.mkdtemp(path.join(root,'test-data/menubar-'+kind+'-')),output=process.env.WORKDAY_MENUBAR_SMOKE_OUTPUT?path.resolve(process.env.WORKDAY_MENUBAR_SMOKE_OUTPUT):path.join(root,'output/playwright/menubar-actions-'+kind+(nativePreview?'-preview':''));
 await fs.mkdir(output,{recursive:true});
 for(const name of ['result.json','failure.json','failure.png'])await fs.rm(path.join(output,name),{force:true});
 const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
 const day=DateTime.local().startOf('day'),today=day.toISODate(),tomorrow=day.plus({days:1}).toISODate();
 const meetings=[{id:'all',title:'团队共创日',start:day.toISO(),end:day.plus({days:1}).toISO(),allDay:true,startDate:today,endDate:tomorrow},{id:'design',title:'产品设计评审 · 让每一天更清晰',start:day.plus({hours:10}).toISO(),end:day.plus({hours:11}).toISO(),allDay:false,startDate:null,endDate:null},{id:'long',title:'跨团队协作与下一阶段里程碑讨论，这是一个用于验证紧凑布局的长会议标题',start:day.plus({hours:15,minutes:5}).toISO(),end:day.plus({hours:16}).toISO(),allDay:false,startDate:null,endDate:null}];
 for(const hour of [12,14,17])meetings.push({id:'sync-'+hour,title:'项目进度同步',start:day.plus({hours:hour}).toISO(),end:day.plus({hours:hour,minutes:30}).toISO(),allDay:false,startDate:null,endDate:null});
 const checks=[],errors=[],limitations=[];let app,page,popup,popupWindow,mainWindow;
 async function setFixture(values){await app.evaluate((_electron,values)=>Object.assign(globalThis.__meetingsFixture,values),values);}
 async function show(){await popupWindow.evaluate(p=>{p.show();p.focus();p.webContents.send('workday:menubar:invalidate');});await popup.waitForFunction(()=>document.visibilityState==='visible');}
 async function invalidate(){await app.evaluate(({powerMonitor})=>powerMonitor.emit('resume'));}
 async function call(operation,payload){return page.evaluate(async({operation,payload})=>{const r=await window.workday.call(operation,payload);if(!r.ok)throw Error(r.error.message);return r.value;},{operation,payload});}
 async function snapshot(name){await popup.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});}
 async function appearance(theme,density='compact'){
  await writeFixtureAppearance(page,theme,density);
  await popup.evaluate(()=>window.workdayMenubar.hide());await show();
  await waitForAppearance(popup,theme,density);
 }
 try{
  app=await launchWithWeatherFixture(_electron,{executablePath:process.env.WORKDAY_ELECTRON_EXECUTABLE||require('electron'),args:kind==='stage'?[]:[root],env,timeout:30000},{mockHolidays:true,meetings:{status:'ready',meetings}});
  for(let i=0;i<100&&app.windows().length<2;i++)await new Promise(r=>setTimeout(r,50));
  for(const candidate of app.windows()){if(await candidate.evaluate(()=>!!window.workdayMenubar))popup=candidate;else page=candidate;}
  assert.ok(page&&popup,'both isolated renderers available');popupWindow=await app.browserWindow(popup);mainWindow=await app.browserWindow(page);for(const p of [page,popup]){p.setDefaultTimeout(15000);p.on('pageerror',e=>errors.push(e.message));}
  await page.getByRole('navigation',{name:'全局导航'}).waitFor();
  const icon=await app.evaluate(({app,nativeImage})=>{const image=nativeImage.createFromPath(app.getAppPath()+'/dist/renderer/workday-menubarTemplate.png');return {size:image.getSize(),scales:image.getScaleFactors(),template:image.isTemplateImage()};});
  assert.deepEqual(icon.size,{width:18,height:18});assert.ok(icon.scales.includes(2)&&icon.template);checks.push('bundled 18px template icon includes retina representation');
  assert.equal(await popup.evaluate(()=>typeof window.workday),'undefined');assert.deepEqual((await popup.evaluate(()=>Object.keys(window.workdayMenubar))).sort(),['addTask','getDay','getHolidays','getTasks','getToday','getWeather','hide','meetings','openMeetingEditor','openToday','setHeight','subscribe','updateTask']);
  const initialVisibility=await popupWindow.evaluate(p=>({native:p.isVisible()}));
  assert.equal(await popup.evaluate(()=>document.visibilityState),'hidden',JSON.stringify(initialVisibility));checks.push('dedicated sandbox bridge; initially hidden');
  if(process.argv.includes('--ime-only')){
   await show();
   await popup.getByRole('button',{name:'新增待办',exact:true}).click();
   const input=popup.getByRole('textbox',{name:'事项标题',exact:true});
   await checkQuickAddComposition(popup,popupWindow,input,snapshot);
   await input.press('Enter');
   await popup.getByText('待办计划',{exact:true}).waitFor();
   const created=(await call('state.get',{})).tasks;
   assert.deepEqual(created.map(t=>t.title),['待办计划']);
   await input.press('Escape');
   await popup.waitForFunction(()=>document.hidden,null,{polling:50});
   assert.equal(await popupWindow.evaluate(w=>w.isVisible()),false,'ordinary Escape still dismisses the popup');
   assert.deepEqual(errors,[]);
   const result={passed:true,kind,composingEscape:'keeps popup open',composingEnter:'candidate only',submitted:created.length,ordinaryEscape:'hides popup',output};
   await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
  }
  const tasks=[];for(let i=0;i<11;i++)tasks.push(await call('tasks.save',{title:i===0?'把复杂的工作，整理成清晰的一天':i===1?'准备一份足够长的项目进展说明，检查长标题的换行与完整提示':'完成第 '+(i+1)+' 项今日计划',notes:'synthetic private note must not reach popup',date:today,dueDate:null,projectId:null,completed:i>7,completedDate:i>7?today:null,priority:i===0?'P0':i===1?'P1':'P2'}));
  if(nativePreview){const closed=new Promise(resolve=>app.once('close',resolve));await mainWindow.evaluate(w=>w.hide());console.log(JSON.stringify({nativePreviewReady:true,pid:app.process().pid,kind,data,output}));await closed;app=null;return;}
  await show();await popup.getByText(tasks[0].title,{exact:true}).waitFor();
  const view=await popup.evaluate(()=>window.workdayMenubar.getToday());assert.equal(view.ok,true);assert.equal(view.value.tasks.length,11);assert.equal(view.value.meetings.items.length,meetings.length);assert.ok(!JSON.stringify(view).includes('private note'));checks.push('today data projection with completed and long rows');
  assert.equal(await popup.locator('.menubar-selected-date').count(),0,'the duplicate date block has been removed');
  const weather=popup.locator('.menubar-brand-line > .menubar-weather');
  async function expectWeather(date,city,range){
    await popup.waitForFunction(({date,city,range})=>{
      const forecast=document.querySelector('.menubar-weather[data-weather-state="ready"]');
      return forecast?.dataset.weatherDate===date && (forecast.querySelector('.menubar-weather-city')?.textContent ?? null)===city && forecast.textContent.includes(range);
    },{date,city,range});
    assert.ok((await weather.textContent()).includes('阴'));
  }
  await expectWeather(today,null,'16–25℃');
  assert.doesNotMatch(await weather.textContent(),/出口城市/);
  for(const attribute of ['title','aria-label'])assert.doesNotMatch(await weather.getAttribute(attribute),/出口城市|上海市/);
  const brandBox=await popup.locator('.menubar-brand').boundingBox(),weatherBox=await weather.boundingBox();
  assert.ok(weatherBox.x>=brandBox.x+brandBox.width && weatherBox.y<brandBox.y+brandBox.height && brandBox.y<weatherBox.y+weatherBox.height,'forecast shares the row to the right of WorkDay');
  // Match the city's real persisted format in the separate main window.
  await page.evaluate(()=>localStorage.setItem('workday.weather',JSON.stringify({mode:'manual',location:{name:'杭州',region:'浙江省',country:'中国',latitude:30.29,longitude:120.16,timezone:'Asia/Shanghai'}})));
  await expectWeather(today,'杭州','16–25℃');
  await snapshot('weather-today');
  await popup.locator('.menubar-date[data-date="'+tomorrow+'"]').click();
  await expectWeather(tomorrow,'杭州','17–26℃');
  await popup.getByRole('combobox',{name:'选择年份'}).selectOption(String(day.year+2));
  await popup.locator('.menubar-weather[data-weather-state="unavailable"]').waitFor();
  assert.equal(await popup.locator('.menubar-weather-temperature').count(),0);
  await popup.getByRole('button',{name:'回到今天',exact:true}).click();
  await expectWeather(today,'杭州','16–25℃');
  await popup.getByRole('list',{name:'事项列表'}).waitFor();
  await popup.getByRole('list',{name:'会议列表'}).waitFor();
  checks.push('forecast is beside WorkDay, follows the selected date and shared city, and clears temperatures outside the forecast range');
  const agendaMeasurements={};
  for(const density of ['standard','compact']){
    await appearance('mono',density);
    await expectWeather(today,'杭州','16–25℃');
    const taskList=popup.getByRole('list',{name:'事项列表'}),meetingList=popup.getByRole('list',{name:'会议列表'});
    await taskList.waitFor();await meetingList.waitFor();
    const recordButtons=meetingList.locator('[data-record-meeting]');
    assert.equal(await recordButtons.count(),meetings.length);
    assert.equal(await popup.getByRole('button',{name:'录制临时会议',exact:true}).count(),0);
    assert.equal(await popup.getByRole('button',{name:'新增会议',exact:true}).count(),1);
    assert.ok(await recordButtons.evaluateAll(buttons=>buttons.every(button=>{
      const rect=button.getBoundingClientRect(),row=button.closest('li').getBoundingClientRect();
      const title=button.closest('li').querySelector('.menubar-item-title').getBoundingClientRect();
      return rect.width>=24 && rect.height>=24 && rect.left>=title.right && rect.top>=row.top && rect.bottom<=row.bottom;
    })),density+' recording buttons fit and stay clear of titles');
    await popup.waitForFunction(()=>{
      const shell=getComputedStyle(document.querySelector('.menubar-shell'));
      return innerHeight===Math.ceil(document.querySelector('.menubar-month').getBoundingClientRect().height+parseFloat(shell.borderTopWidth)+parseFloat(shell.borderBottomWidth));
    });
    agendaMeasurements[density]=await popup.evaluate(measureAgenda,{longTaskId:tasks[1].id,longMeetingTitle:meetings.find(m=>m.id==='long').title});
    agendaMeasurements[density].footer=await popup.evaluate(measureFooter);
    await snapshot('agenda-alignment-'+density);
    const brand=popup.getByRole('button',{name:'打开 WorkDay',exact:true});
    const away=popup.locator('.menubar-month-stepper strong');
    for(const action of await popup.locator('.menubar-footer .menubar-add').all()){
      await action.hover();
      await assertBackground(action,'var(--day-card-hover)');
    }
    await away.hover();
    const idleBackground=await brand.evaluate(button=>getComputedStyle(button).backgroundColor);
    await brand.hover();
    await popup.waitForFunction(idle=>{
      const button=document.querySelector('.menubar-brand');
      return button.matches(':hover')&&getComputedStyle(button).backgroundColor!==idle;
    },idleBackground);
    const hover=await brand.evaluate(measureBrand);
    if(hover.rightGap>=5)await brand.click({position:hover.rightPaddingPoint,trial:true});
    await snapshot('brand-hover-'+density);
    await away.hover();
    // The meeting list is the next tab stop after the brand in the actual popup.
    await meetingList.focus();await popup.keyboard.press('Shift+Tab');
    const focus=await brand.evaluate(measureBrand);
    await snapshot('brand-focus-'+density);
    agendaMeasurements[density].brand={idleBackground,hover,focus};
    // Click the actual priority label at the bottom of the scrolling list in each density.
    const lastPriority=taskList.locator('.menubar-task').last().getByRole('button',{name:/优先级/});
    await lastPriority.scrollIntoViewIfNeeded();
    const idle=await lastPriority.evaluate(measurePriority);
    assert.ok(await taskList.evaluate(list=>list.scrollTop)>0,density+' task list scrolls to the final row');
    await lastPriority.click({position:idle.position});
    await popup.getByRole('menuitem',{name:'P2（当前）',exact:true}).waitFor();
    await snapshot('priority-menu-'+density);
    const opened=await lastPriority.evaluate(measurePriority);
    agendaMeasurements[density].priority={idle,opened};
    await fs.writeFile(path.join(output,'agenda-alignment.json'),JSON.stringify(agendaMeasurements,null,2));
    await popup.keyboard.press('Escape');await popup.getByRole('menu').waitFor({state:'hidden'});
    assert.ok(await lastPriority.evaluate(button=>button===document.activeElement),density+' Escape returns focus to the trigger');
    await popup.keyboard.press('Enter');
    await popup.getByRole('menuitem',{name:'P2（当前）',exact:true}).press('Enter');
    await popup.getByRole('menu').waitFor({state:'hidden'});
    await taskList.evaluate(list=>{list.scrollTop=0;});
  }
  const expectedTimes=new Map(meetings.filter(m=>!m.allDay).flatMap(m=>[m.start,m.end]).map(stamp=>[stamp,DateTime.fromISO(stamp).setZone(view.value.timezone).toFormat('HH:mm')]));
  for(const [density,geometry] of Object.entries(agendaMeasurements)){
    const {idle,opened}=geometry.priority,priorityEvidence=density+' priority '+JSON.stringify(geometry.priority);
    assert.ok([idle,opened].every(s=>Math.abs(s.countOffset)<=1.5),priorityEvidence+' priority and count text must align');
    assert.ok(Math.min(opened.leftGap,opened.rightGap)>=3,priorityEvidence+' opened trigger needs padding on both sides of its text');
    assert.ok(opened.width<=96&&opened.inside&&opened.coveredTitles===0,priorityEvidence+' compact menu must fit without covering task titles');
    assert.deepEqual(opened.items.map(i=>i.text),['P0','P1','P2'],priorityEvidence);
    assert.deepEqual(opened.items.map(i=>i.checked),[false,false,true],priorityEvidence+' only the current item has a check');
    assert.ok(opened.items.every((item,index)=>!item.painted&&Math.abs(item.left-opened.items[0].left)<=1.5
      &&item.bottom-item.top<=32&&(index===0||item.top>=opened.items[index-1].bottom-.5)),priorityEvidence+' use one compact column of plain labels');
    const reference=geometry.clockReference;
    const rows=geometry.meetingRows;
    assert.ok(rows.length===meetings.length&&rows.every(row=>!row.missingLabels),density+' meetings have a visible name and time label');
    assert.ok(rows.some(row=>row.long&&row.titleWrap>=row.titleLineHeight/2),density+' the long meeting wraps in the actual fixture');
    assert.ok(rows.filter(row=>row.allDay).length===1,density+' one all-day row is present');
    for(const row of rows){
      const evidence=density+' meeting '+JSON.stringify(row);
      assert.ok(Math.abs(row.titleIndent)<=1.5,evidence+' name must align with the task text');
      assert.ok(row.timeCenters.every(offset=>Math.abs(offset)<=1.5),evidence+' time labels must share the leading icon center');
      assert.ok(row.timeGap>=0&&Math.abs(row.startOffset)<=2.5,evidence+' time must clear the name and align with its first line');
      if(row.allDay){
        assert.ok(row.timeCount===0&&row.statusIndent===null&&row.contentHeight<=row.titleLineHeight+2,evidence+' all-day meeting occupies one content line');
      }else{
        assert.ok(row.timeCount===2&&row.statusIndent!==null&&Math.abs(row.statusIndent)<=1.5,evidence+' status must align with the task text');
        assert.ok(row.endOffset!==null&&Math.abs(row.endOffset)<=2.5&&row.statusBelowTitle>=row.titleLineHeight/2,evidence+' end time must align with the status below the last title line');
        for(const clock of row.clocks){
          const expected=expectedTimes.get(clock.dateTime);
          assert.ok(expected&&clock.title.includes(expected)&&clock.label?.includes(expected),evidence+' time must expose its complete local HH:mm for hover and screen readers');
          assert.ok(clock.minute===expected.slice(-2)&&clock.text===expected.replace(':',''),evidence+' hour and two minute digits must be visible, with the minutes in a superscript');
          assert.ok(clock.minuteHeight<clock.hourHeight&&clock.minuteRise>=1&&clock.minuteGap>=-0.1,
            evidence+' minutes must be smaller than, raised above, and to the right of the hour');
          const w=clock.ink.width/reference.width,h=clock.ink.height/reference.height;
          assert.ok(w>=1.1&&w<=1.85&&h>=.6&&h<=1.15&&w*h>=.8&&w*h<=1.7&&clock.ink.width<=reference.lineHeight*1.3,
            density+' painted clock and stroked icon dimensions: '+JSON.stringify({time:clock.title,ink:clock.ink,reference,widthRatio:w,heightRatio:h,areaRatio:w*h}));
        }
      }
    }
    assert.ok(Math.max(...reference.iconSizes)-Math.min(...reference.iconSizes)<=0.5,density+' group icons must match the task icon size: '+JSON.stringify(reference));
    const add=geometry.collapsedAdd;
    assert.deepEqual(geometry.addActions[0],geometry.addActions[1],density+' both add actions share size, spacing and type');
    assert.ok(add.buttonHeight>=add.minHeight&&add.meetingHeight>=add.minHeight&&add.height-add.buttonHeight<=1.5&&add.hitsButton,density+' task and meeting buttons: '+JSON.stringify(add));
    assert.ok(add.text==='新增待办'&&Math.abs(add.textOffset)<=1.5&&add.centerOffset.every(offset=>Math.abs(offset)<=1),
      density+' add icon and label share the agenda columns: '+JSON.stringify(add));
    const {hover,focus,idleBackground}=geometry.brand;
    assert.ok(hover.hovered&&hover.background!==idleBackground,density+' brand has a visible hover state');
    for(const state of [hover,focus]){
      assert.ok(Math.min(state.leftGap,state.rightGap)>=5&&Math.abs(state.leftGap-state.rightGap)<=2.5,
        density+' brand painted left and text right gaps: '+JSON.stringify([state.leftGap,state.rightGap]));
      assert.ok(state.hitRightPadding,density+' right padding hits the brand button');
      assert.ok(Math.abs(state.textStart-geometry.textStarts[1])<=1.5,density+' brand label aligns with the task heading');
    }
    assert.ok(focus.focusVisible&&!focus.hovered,density+' keyboard Tab focuses the brand independently of hover');
    assert.ok(focus.outline.width>0&&focus.outline.style!=='none'&&!['transparent','rgba(0, 0, 0, 0)'].includes(focus.outline.color),
      density+' brand has a visible keyboard outline: '+JSON.stringify(focus.outline));
    assert.ok(Math.min(...focus.outline.clearance)>=-0.5,density+' ancestor clips the keyboard outline: '+JSON.stringify(focus.outline.clearance));
    for(const key of ['headerCenters','iconCenters','textStarts','textEnds']){
      const values=geometry[key],spread=Math.max(...values)-Math.min(...values);
      assert.ok(spread<=1.5,`${density} ${key} differ by ${spread.toFixed(2)} CSS px: ${JSON.stringify(values)}`);
    }
    const padding=geometry.rowPadding;
    assert.ok(Math.min(...padding)>0&&Math.max(...padding)-Math.min(...padding)<=1,
      density+' agenda rows share upper and lower spacing: '+JSON.stringify(padding));
    assert.ok(geometry.wrapped.hasSecondLine,density+' fixture shows two visible task title lines');
    for(const key of ['icon','priority'])assert.ok(Math.abs(geometry.wrapped[key]-geometry.wrapped.text)<=2.5,
      density+' '+key+' must align to the wrapped task’s first line: '+JSON.stringify(geometry.wrapped));
    assert.ok(geometry.pendingFirst,density+' pending tasks come first');
    assert.equal(geometry.lists.length,2);
    for(const list of geometry.lists){
      const evidence=density+' '+JSON.stringify(list);
      assert.ok(list.overflow>0&&list.mask.includes('linear-gradient')&&list.padding>0,evidence+' independently scrollable with edge fades');
      assert.equal(list.fade,'bottom',evidence+' first row remains crisp at the top');
      assert.ok(list.inside&&list.top===0&&list.firstRows.length===2&&list.firstRows.every(Boolean),evidence+' first two fixture rows fully visible on open');
    }
  }
  checks.push('brand hover/focus have balanced painted gaps in both densities, aligned text, a clickable trailing inset and an unclipped keyboard outline');
  checks.push('compact and standard agenda icon centers, text starts, actual rightmost label glyphs and wrapped first lines align; bottom priorities remain clickable');
  const calendarGeometry=()=>popup.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const shell=document.querySelector('.menubar-shell'),border=getComputedStyle(shell);
    return {
      desired:Math.ceil(rect('.menubar-month').height+parseFloat(border.borderTopWidth)+parseFloat(border.borderBottomWidth)),
      height:innerHeight,width:innerWidth,leftEdge:rect('.menubar-agenda').right,rightEdge:rect('.menubar-calendar-pane').left,
      header:rect('.menubar-header').top,calendar:rect('.menubar-month').top,footer:rect('.menubar-footer').top,
      taskHeader:document.querySelector('#menubar-tasks-title')?.getBoundingClientRect().top,
      meetingHeader:document.querySelector('#menubar-meetings-title')?.getBoundingClientRect().top,
    };
  });
  await popup.waitForFunction(()=>{
    const shell=getComputedStyle(document.querySelector('.menubar-shell'));
    return innerHeight===Math.ceil(document.querySelector('.menubar-month').getBoundingClientRect().height+parseFloat(shell.borderTopWidth)+parseFloat(shell.borderBottomWidth));
  });
  const populatedGeometry=await calendarGeometry();
  assert.ok(Math.abs(populatedGeometry.leftEdge-populatedGeometry.rightEdge)<1);
  assert.equal((await popupWindow.evaluate(win=>win.getContentBounds())).height,populatedGeometry.desired);
  assert.equal(await popup.locator('.menubar-date').count(),42);
  async function scrollList(name){
    const list=popup.getByRole('list',{name});
    await list.evaluate(el=>{el.scrollTop=(el.scrollHeight-el.clientHeight)/2;});
    await list.and(popup.locator('[data-fade="both"]')).waitFor();
    await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await list.and(popup.locator('[data-fade="top"]')).waitFor();
    return list.evaluate(el=>el.scrollTop);
  }
  assert.ok(await scrollList('事项列表')>0);
  assert.equal(await popup.getByRole('list',{name:'会议列表'}).evaluate(el=>el.scrollTop),0);
  assert.ok(await scrollList('会议列表')>0);
  assert.deepEqual(await calendarGeometry(),populatedGeometry);
  await snapshot('populated-scrolled');
  await popup.evaluate(()=>window.workdayMenubar.hide());
  await popup.waitForFunction(()=>document.hidden,null,{polling:50});
  await show();
  for(const name of ['会议列表','事项列表']){
    const list=popup.getByRole('list',{name});
    await list.and(popup.locator('[data-fade="bottom"]')).waitFor();
    assert.equal(await list.evaluate(el=>el.scrollTop),0,name+' returns to the first row on reopen');
  }
  checks.push('both independently scrolling lists leave the header, group titles, footer and month fixed');
  const row=id=>popup.locator(`.menubar-task[data-task-id="${id}"]`);
  const current=async id=>(await call('state.get',{})).tasks.find(t=>t.id===id);
  const request=task=>({id:task.id,expectedVersion:task.version,date:today});
  const update=payload=>popup.evaluate(payload=>window.workdayMenubar.updateTask(payload),payload);
  const saveFields=(task,changes)=>({id:task.id,expectedVersion:task.version,title:task.title,notes:task.notes,date:task.date,dueDate:task.dueDate,projectId:task.projectId,completed:task.completed,priority:task.priority,...changes});
  const first=tasks[0],firstRow=row(first.id);
  await firstRow.getByRole('button',{name:`完成事项 ${first.title}`,exact:true}).click();
  await firstRow.getByRole('button',{name:`恢复事项 ${first.title}`,exact:true}).waitFor();
  await page.getByRole('checkbox',{name:`完成 ${first.title}`,exact:true}).waitFor();
  assert.equal(await page.getByRole('checkbox',{name:`完成 ${first.title}`,exact:true}).isChecked(),true);
  let changed=await current(first.id);assert.equal(changed.completedDate,today);assert.equal(changed.version,first.version+1);
  for(const key of ['title','notes','date','dueDate','projectId','priority'])assert.equal(changed[key],first[key]);
  await firstRow.getByRole('button',{name:`恢复事项 ${first.title}`,exact:true}).click();
  await firstRow.getByRole('button',{name:`完成事项 ${first.title}`,exact:true}).waitFor();changed=await current(first.id);assert.equal(changed.completedDate,null);
  await page.waitForFunction(id=>!document.querySelector(`.task-row[data-task-id="${id}"] input[type="checkbox"]`).checked,first.id);
  checks.push('complete and restore persist through tasks.save, preserve other fields and synchronize main checkbox/counts');
  await firstRow.getByRole('button',{name:/优先级/}).click();
  await popup.getByRole('menuitem',{name:'P0（当前）',exact:true}).waitFor();
  assert.equal(await popupWindow.evaluate(p=>p.isVisible()),true);
  await popup.keyboard.press('Escape');await popup.getByRole('menu').waitFor({state:'hidden'});assert.equal(await popupWindow.evaluate(p=>p.isVisible()),true,'first Escape only closes priority menu');
  await popup.keyboard.press('Escape');assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false);await show();
  // Wait for the dropdown's own initial focus before sending keys. A programmatic
  // focus immediately after Enter can lose the selection to the focus trap.
  await popup.mouse.move(4,4);
  await firstRow.getByRole('button',{name:/优先级/}).press('Enter');
  await popup.waitForFunction(()=>document.querySelector('[role="menu"]')?.contains(document.activeElement));
  if(!await popup.getByRole('menuitem',{name:'P0（当前）',exact:true}).evaluate(el=>el===document.activeElement))
    await popup.keyboard.press('ArrowDown');
  await popup.keyboard.press('ArrowDown');
  await popup.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='P1');
  await popup.keyboard.press('Enter');
  await firstRow.getByRole('button',{name:`优先级 ${first.title}：P1`,exact:true}).waitFor();
  changed=await current(first.id);assert.equal(changed.priority,'P1');assert.equal(changed.completed,false);
  await page.getByRole('button',{name:`优先级 ${first.title}：P1`,exact:true}).waitFor();
  const beforeSame=changed.version;await firstRow.getByRole('button',{name:/优先级/}).click();await popup.getByRole('menuitem',{name:'P1（当前）',exact:true}).click();assert.equal((await current(first.id)).version,beforeSame);
  await firstRow.getByRole('button',{name:/优先级/}).click();await popup.getByRole('menuitem',{name:'P2',exact:true}).click();await firstRow.getByRole('button',{name:`优先级 ${first.title}：P2`,exact:true}).waitFor();
  const last=tasks.at(-1);await row(last.id).getByRole('button',{name:/优先级/}).click();
  const menu=popup.getByRole('menu');await menu.waitFor();const box=await menu.boundingBox(),viewport=await popup.evaluate(()=>({w:innerWidth,h:innerHeight}));assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=viewport.w&&box.y+box.height<=viewport.h,'last-row priority menu must fit inside panel');
  await snapshot('priority-bottom');await popup.keyboard.press('Escape');
  checks.push('P0/P1/P2, current check, same-value no-op, keyboard select, menu stays in popup, first Escape closes menu, second hides, bottom menu flips within viewport');
  // Main-window writes race with a delayed popup write; the existing service version gate must win.
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),Service=require('./dist/main/service.js').AppService;globalThis.__actionsOriginal=Service.prototype.call;globalThis.__actionsFixture={mode:'delay',calls:0};Service.prototype.call=async function(operation,payload){if(operation==='tasks.save'&&payload.id){globalThis.__actionsService=this;globalThis.__actionsFixture.calls++;if(globalThis.__actionsFixture.mode==='fail')throw new (require('./dist/main/validation.js').AppError)('DISK','合成错误：磁盘空间不足');if(globalThis.__actionsFixture.mode==='delay')await new Promise(resolve=>setTimeout(resolve,500));}return globalThis.__actionsOriginal.call(this,operation,payload);};});
  await firstRow.getByRole('button',{name:`完成事项 ${first.title}`,exact:true}).evaluate(el=>{el.click();el.click();});
  await popup.waitForFunction(id=>document.querySelector(`.menubar-task[data-task-id="${id}"]`).getAttribute('aria-busy')==='true',first.id);
  assert.equal(await firstRow.getByRole('button',{name:/优先级/}).isDisabled(),true);
  await popup.evaluate(()=>window.workdayMenubar.hide());
  await popup.waitForFunction(id=>document.querySelector(`.menubar-task[data-task-id="${id}"]`).getAttribute('aria-busy')==='false',first.id,{polling:50});
  assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false);assert.equal(await app.evaluate(()=>globalThis.__actionsFixture.calls),1);await show();
  await firstRow.getByRole('button',{name:`恢复事项 ${first.title}`,exact:true}).waitFor();
  await app.evaluate(()=>{globalThis.__actionsFixture.mode='fail';});const beforeFailure=await current(first.id);
  await firstRow.getByRole('button',{name:/优先级/}).click();await popup.getByRole('menuitem',{name:'P0',exact:true}).click();await firstRow.getByRole('alert').waitFor();assert.equal(await firstRow.getByRole('alert').innerText(),'合成错误：磁盘空间不足');assert.deepEqual(await current(first.id),beforeFailure);await snapshot('task-write-error');
  await app.evaluate(()=>{globalThis.__actionsFixture.mode='delay';globalThis.__actionsFixture.calls=0;});
  await firstRow.getByRole('button',{name:`恢复事项 ${first.title}`,exact:true}).click();
  await popup.waitForFunction(id=>document.querySelector(`.menubar-task[data-task-id="${id}"]`).getAttribute('aria-busy')==='true',first.id);
  const concurrent=await app.evaluate(async(_electron,fields)=>globalThis.__actionsOriginal.call(globalThis.__actionsService,'tasks.save',fields),saveFields(beforeFailure,{title:'并发修改仍被保留',priority:'P1'}));
  await firstRow.getByText('内容已修改，请刷新后重试',{exact:true}).waitFor();await firstRow.getByText(concurrent.title,{exact:true}).waitFor();assert.deepEqual(await current(first.id),concurrent);
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('./dist/main/service.js').AppService.prototype.call=globalThis.__actionsOriginal;delete globalThis.__actionsOriginal;delete globalThis.__actionsService;delete globalThis.__actionsFixture;});
  checks.push('duplicate click locked; pending save keeps hidden panel hidden; disk failure retains state with row error; main concurrent edit wins transaction and popup refreshes');
  const stale=await current(tasks[2].id);await call('tasks.save',saveFields(stale,{title:'主窗口最新内容'}));assert.equal((await update({...request(stale),completed:true})).error.code,'CONFLICT');
  const moved=await current(tasks[3].id);const movedLatest=await call('tasks.save',saveFields(moved,{date:tomorrow}));assert.equal((await update({...request(movedLatest),completed:true})).error.code,'CONFLICT');
  const deleted=await current(tasks[4].id);const deletedLatest=await call('tasks.delete',{id:deleted.id,expectedVersion:deleted.version});assert.equal((await update({...request(deletedLatest),completed:true})).error.code,'CONFLICT');
  const currentFirst=await current(first.id);assert.equal((await update({...request(currentFirst),date:day.minus({days:1}).toISODate(),priority:'P0'})).error.code,'CONFLICT');
  checks.push('stale version, deleted target and mismatched task dates cannot mutate authoritative tasks');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),Meetings=require('./dist/main/calendar/meetings.js').Meetings;globalThis.__actionMeetings=Meetings.prototype.query;Meetings.prototype.query=async()=>{throw Error('synthetic calendar read failure');};});
  await firstRow.getByRole('button',{name:/优先级/}).click();await popup.getByRole('menuitem',{name:'P0',exact:true}).click();await firstRow.getByRole('button',{name:`优先级 ${currentFirst.title}：P0`,exact:true}).waitFor();assert.equal((await current(first.id)).priority,'P0');assert.equal(await firstRow.getByRole('alert').count(),0);await invalidate();await popup.locator('.menubar-error').waitFor();
  checks.push('committed write and authoritative task projection succeed even when subsequent meeting refresh fails');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('./dist/main/calendar/meetings.js').Meetings.prototype.query=globalThis.__actionMeetings;delete globalThis.__actionMeetings;});await invalidate();
  // Keep the final changed record for a database reopen assertion, while the original smoke exercises its empty state.
  const finalFirst=await current(first.id);globalThis.actionExpected={id:finalFirst.id,completed:true,priority:'P0',title:finalFirst.title,notes:finalFirst.notes};
  assert.equal(await popup.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.equal(await popup.locator('.menubar-footer').getByRole('button',{name:'打开 WorkDay',exact:true}).count(),0);const footer=popup.getByRole('button',{name:'新增待办',exact:true});assert.ok(await footer.isVisible());await snapshot('populated-light');
  await appearance('system');
  for (const colorScheme of ['dark','light']) {
    await popup.emulateMedia({colorScheme});
    await waitForAppearance(popup,'system','compact');
    await assertBackground(popup.locator('.menubar-date[aria-current="date"]'),'var(--accent)');
    await snapshot('populated-system-'+colorScheme);
  }
  await appearance('dark');await snapshot('populated-dark');
  await appearance('mono');checks.push('light, system and dark modes keep the long-list footer reachable');
  const idleFooter=await popup.evaluate(measureFooter);
  await snapshot('footer-idle');
  await popup.getByRole('button',{name:'新增待办',exact:true}).click();
  const titleInput=popup.getByRole('textbox',{name:'事项标题',exact:true});
  await titleInput.waitFor();assert.equal(await titleInput.evaluate(el=>el===document.activeElement),true);
  assert.deepEqual(await popup.evaluate(measureFooter),idleFooter,'first click preserves the entire footer and list geometry');
  await snapshot('footer-focused');
  await titleInput.fill('   ');assert.equal(await popup.getByRole('button',{name:'保存事项',exact:true}).isDisabled(),true);
  await checkQuickAddComposition(popup,popupWindow,titleInput,snapshot);
  await titleInput.fill('  快捷录入：准备明日方案  ');await titleInput.press('Enter');
  await popup.waitForFunction(()=>document.querySelector('input[aria-label="事项标题"]').value==='');
  await popup.getByText('快捷录入：准备明日方案',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'待办内容 快捷录入：准备明日方案',exact:true}).waitFor();
  const saved=(await call('state.get',{})).tasks.find(t=>t.title==='快捷录入：准备明日方案');
  assert.ok(saved);assert.equal(saved.date,today);assert.equal(saved.priority,'P2');assert.equal(saved.completed,false);assert.equal(saved.projectId,null);assert.equal(saved.dueDate,null);assert.equal(saved.notes,'');tasks.push(saved);
  checks.push('header opens app; footer add row focuses inline entry; blank and IME Enter cannot submit; real task saved with default fields and both views refresh');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),Service=require('./dist/main/service.js').AppService;globalThis.__quickaddOriginal=Service.prototype.call;globalThis.__quickaddFixture={mode:'fail',calls:0};Service.prototype.call=async function(operation,payload){if(operation==='tasks.save'){globalThis.__quickaddFixture.calls++;if(globalThis.__quickaddFixture.mode==='fail')throw new (require('./dist/main/validation.js').AppError)('DISK','合成错误：磁盘空间不足');if(globalThis.__quickaddFixture.mode==='delay')await new Promise(resolve=>setTimeout(resolve,250));}return globalThis.__quickaddOriginal.call(this,operation,payload);};});
  await titleInput.fill('保留草稿后重新保存');await popup.getByRole('button',{name:'保存事项',exact:true}).click();
  await popup.getByText('合成错误：磁盘空间不足',{exact:true}).waitFor();assert.equal(await titleInput.inputValue(),'保留草稿后重新保存');
  await snapshot('quickadd-error');
  await popup.keyboard.press('Escape');assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false);await show();assert.equal(await titleInput.inputValue(),'保留草稿后重新保存');
  await app.evaluate(()=>{globalThis.__quickaddFixture.mode='delay';globalThis.__quickaddFixture.calls=0;});
  await titleInput.evaluate(el=>{el.form.requestSubmit();el.form.requestSubmit();});
  await popup.waitForFunction(()=>document.querySelector('input[aria-label="事项标题"]').disabled);
  await popup.evaluate(()=>window.workdayMenubar.hide());
  await popup.waitForFunction(()=>!document.querySelector('input[aria-label="事项标题"]').disabled,undefined,{polling:50});
  assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false,'save completion must not reopen popup');
  await show();assert.equal(await titleInput.inputValue(),'');assert.equal(await app.evaluate(()=>globalThis.__quickaddFixture.calls),1);
  const repeated=(await call('state.get',{})).tasks.filter(t=>t.title==='保留草稿后重新保存');assert.equal(repeated.length,1);tasks.push(repeated[0]);
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('./dist/main/service.js').AppService.prototype.call=globalThis.__quickaddOriginal;delete globalThis.__quickaddOriginal;delete globalThis.__quickaddFixture;});
  await titleInput.fill('点击图标保存事项');await popup.getByRole('button',{name:'保存事项',exact:true}).click();await popup.waitForFunction(()=>document.querySelector('input[aria-label="事项标题"]').value==='');
  const clicked=(await call('state.get',{})).tasks.find(t=>t.title==='点击图标保存事项');assert.ok(clicked);tasks.push(clicked);
  await titleInput.fill('下一个待办');await snapshot('quickadd-light');
  for(const density of ['compact','standard']){
    if(density==='standard')await appearance('mono',density);
    const before=agendaMeasurements[density].footer,after=await popup.evaluate(measureFooter);
    console.log(density+' footer before/after',before.footer.height,after.footer.height);
    assert.deepEqual(after,before,density+' entering a task must not move or resize the footer, agenda or meeting control');
    assert.equal(after.font,after.meetingFont);
    assert.equal(after.plus.height,after.meetingPlus.height);
    await snapshot('quickadd-'+density);
  }
  checks.push('stable task and meeting footer before and during entry in both densities');
  await appearance('system');await snapshot('quickadd-system');await appearance('dark');await snapshot('quickadd-dark');await appearance('mono');await titleInput.fill('');
  assert.equal(await popup.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);checks.push('failed save retains draft across hide; retry and button submit succeed; duplicate submits create one task; pending completion stays hidden; inline entry themes fit');
  await setFixture({status:'denied'});await invalidate();await popup.locator('#menubar-meetings-title').waitFor({state:'detached'});assert.equal(await popup.getByText('合成日历状态：denied',{exact:true}).count(),0);await snapshot('calendar-denied');
  await setFixture({status:'error'});await invalidate();await popup.getByText('合成日历状态：error',{exact:true}).waitFor();await snapshot('calendar-error');checks.push('calendar denied/error remain passive');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json'),Meetings=require('./dist/main/calendar/meetings.js').Meetings;globalThis.__savedMeetingQuery=Meetings.prototype.query;Meetings.prototype.query=async()=>{throw Error('synthetic private failure');};});await invalidate();await popup.getByRole('alert').waitFor();await snapshot('request-error');
  await titleInput.fill('保存成功不因刷新失败重试');await titleInput.press('Enter');await popup.waitForFunction(()=>document.querySelector('input[aria-label="事项标题"]').value==='');assert.equal(await popup.locator('#menubar-save-error').count(),0);const readFailed=(await call('state.get',{})).tasks.filter(t=>t.title==='保存成功不因刷新失败重试');assert.equal(readFailed.length,1);tasks.push(readFailed[0]);checks.push('successful save stays successful when calendar refresh fails');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('./dist/main/calendar/meetings.js').Meetings.prototype.query=globalThis.__savedMeetingQuery;delete globalThis.__savedMeetingQuery;});
  await setFixture({status:'ready',meetings:[],delayMs:1500});
  const reloadStart=Date.now();await popup.reload();await popup.locator('.menubar-content').getByRole('status').waitFor();await popup.locator('.menubar-task-state').first().waitFor();
  assert.ok(await popup.locator('.menubar-task-state').first().isEnabled());
  console.log('Local tasks visible and enabled after reload (ms), simulated meeting delay 1500 ms:',Date.now()-reloadStart);
  assert.ok(await popup.getByText('正在读取会议…',{exact:true}).isVisible(),'local tasks must be usable during a delayed calendar read');
  checks.push('local tasks remain interactive while native meetings are loading');await snapshot('loading');
  for(const task of (await call('state.get',{})).tasks)if(!task.deletedAt)await call('tasks.delete',{id:task.id,expectedVersion:task.version});
  if(!(await popupWindow.evaluate(p=>p.isVisible())))await show();
  await popup.locator('.menubar-content[aria-busy="false"]').waitFor({state:'attached'});
  await popup.locator('#menubar-tasks-title').waitFor({state:'detached'});await popup.locator('#menubar-meetings-title').waitFor({state:'detached'});
  assert.equal((await popupWindow.evaluate(win=>win.getContentBounds())).height,populatedGeometry.height);
  assert.equal((await calendarGeometry()).height,populatedGeometry.height);
  await snapshot('empty');checks.push('empty date hides both agenda sections and keeps the same native height as the populated date');
  const future=day.plus({months:1}).toISODate();
  await popup.getByRole('button',{name:'下个月',exact:true}).click();
  await popup.locator(`.menubar-date[data-date="${future}"][aria-pressed="true"]`).waitFor();
  const futureFooter=await popup.evaluate(measureFooter);
  assert.equal(await popup.locator('.menubar-footer time').getAttribute('datetime'),future);
  await popup.getByRole('button',{name:'新增待办',exact:true}).click();
  await popup.getByRole('textbox',{name:'事项标题',exact:true}).waitFor();
  assert.deepEqual(await popup.evaluate(measureFooter),futureFooter,'selected date keeps the same footer');
  await snapshot('quickadd-selected');
  await popup.getByRole('textbox',{name:'事项标题',exact:true}).fill('选定日期新增的合成事项');
  await popup.getByRole('button',{name:'保存事项',exact:true}).click();
  const futureTask=popup.getByRole('button',{name:'完成事项 选定日期新增的合成事项',exact:true});
  await futureTask.waitFor();await futureTask.click();
  await futureTask.waitFor({state:'detached'});
  const futureSaved=(await call('state.get',{})).tasks.find(t=>t.title==='选定日期新增的合成事项');
  assert.equal(futureSaved.date,future);assert.equal(futureSaved.completedDate,today);
  await popup.getByRole('button',{name:'新增会议',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'新增会议',exact:true});
  await editor.waitFor();
  assert.equal(await popupWindow.evaluate(w=>w.isVisible()),false);
  const meetingDate=editor.locator('[aria-label="会议日期"]'),subject=editor.getByPlaceholder('输入会议主题');
  assert.equal(await meetingDate.inputValue(),future);
  await subject.fill('保留原会议草稿');
  await popup.evaluate(date=>window.workdayMenubar.openMeetingEditor(date),today);
  assert.equal(await subject.inputValue(),'保留原会议草稿');
  assert.equal(await meetingDate.inputValue(),future);
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  await page.locator(`.calendar :is(.day,.week-day)[aria-label^="${future}"][aria-pressed="true"]`).waitFor();
  await show();checks.push('open shared new meeting editor on selected day, keep unsaved draft on repeated invocation');
  await popup.getByRole('combobox',{name:'选择年份'}).selectOption(String(day.year+2));
  await popup.locator(`.menubar-date[aria-pressed="true"][data-date^="${day.year+2}-"]`).waitFor();
  await popup.getByRole('button',{name:'回到今天',exact:true}).click();
  await popup.locator(`.menubar-date[data-date="${today}"][aria-pressed="true"]`).waitFor();
  await popup.getByRole('button',{name:'恢复事项 选定日期新增的合成事项',exact:true}).waitFor();
  assert.equal(await popup.locator('.menubar-tasks').getAttribute('data-fade'),null);
  assert.equal(await popup.locator('.menubar-tasks').evaluate(list=>getComputedStyle(list).maskImage),'none','a short list has no edge fades');
  await popup.reload();await popup.getByRole('button',{name:'新增待办',exact:true}).waitFor();
  checks.push('month and year switch, selected-date add and complete, return to today');
  await popup.keyboard.press('Escape');assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false);await show();
  await mainWindow.evaluate(w=>w.focus());
  if(await mainWindow.evaluate(w=>w.isFocused())){assert.equal(await popupWindow.evaluate(p=>p.isVisible()),false);checks.push('outside focus dismisses native popup');}
  else{limitations.push('Native outside-focus dismissal unavailable: OS did not focus the main window (locked desktop); unit blur coverage retained.');await popup.evaluate(()=>window.workdayMenubar.hide());}
  checks.push('Escape dismisses native popup');
  await mainWindow.evaluate(w=>w.close());
  assert.equal(await mainWindow.evaluate(w=>w.isVisible()),false);
  await show();await popup.getByRole('button',{name:'打开 WorkDay',exact:true}).click();await page.locator(`.calendar :is(.day,.week-day)[aria-label^="${today}"][aria-pressed="true"]`).waitFor();
  assert.equal(await mainWindow.evaluate(w=>w.isVisible()),true);checks.push('close main keeps app resident; open today restores and selects today');
  await show();const reloading=page.reload();await popup.evaluate(()=>window.workdayMenubar.openToday());await reloading;await page.locator(`.calendar :is(.day,.week-day)[aria-label^="${today}"][aria-pressed="true"]`).waitFor();checks.push('navigation survives main renderer reload/readiness handshake');
  await setFixture({status:'ready',meetings:[],delayMs:0});
  // The navigation/reload check above may still be finishing its native focus
  // transition. Keep the main window out of the subsequent clock-only check.
  await mainWindow.evaluate(win=>win.hide());
  await call('tasks.save',{title:'OLD_DAY_MARKER',notes:'',date:today,projectId:null,completed:true,completedDate:today,priority:'P2'});
  await call('tasks.save',{title:'NEW_DAY_MARKER',notes:'',date:tomorrow,projectId:null,completed:false,priority:'P2'});
  await show();await popup.getByText('OLD_DAY_MARKER',{exact:true}).waitFor();
  await popup.getByRole('button',{name:'新增待办',exact:true}).click();await popup.getByRole('textbox',{name:'事项标题',exact:true}).fill('跨午夜录入事项');
  await setFixture({delayMs:800});const beforeRollover=await app.evaluate(()=>globalThis.__meetingsFixture.calls.length);await invalidate();
  for(let i=0;i<100&&await app.evaluate(()=>globalThis.__meetingsFixture.calls.length)===beforeRollover;i++)await new Promise(r=>setTimeout(r,20));
  const nextTime=day.plus({days:1,hours:12}).toMillis();
  await app.evaluate(({app},millis)=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('luxon').Settings.now=()=>millis;},nextTime);
  await popup.clock.install({time:nextTime});await invalidate();await popup.waitForFunction(()=>!document.body.textContent.includes('OLD_DAY_MARKER'),undefined,{polling:50});
  const clockDeadline=Date.now()+12000;
  while(Date.now()<clockDeadline&&!await popup.getByText('NEW_DAY_MARKER',{exact:true}).count()){
   if(!await popupWindow.evaluate(win=>win.isVisible()))await popupWindow.evaluate(win=>{win.show();win.focus();});
   await popup.clock.runFor(200);await new Promise(resolve=>setTimeout(resolve,150));
  }
  await popup.getByText('NEW_DAY_MARKER',{exact:true}).waitFor();assert.equal((await popup.evaluate(()=>window.workdayMenubar.getToday())).value.date,tomorrow);assert.equal(await popup.getByText('OLD_DAY_MARKER',{exact:true}).count(),0);checks.push('date rollover clears old data and discards an outstanding previous-day result');
  await popup.getByRole('textbox',{name:'事项标题',exact:true}).press('Enter');await popup.clock.runFor(200);
  await popup.waitForFunction(()=>document.querySelector('input[aria-label="事项标题"]').value==='',undefined,{polling:50});
  const rollover=(await call('state.get',{})).tasks.find(t=>t.title==='跨午夜录入事项');assert.ok(rollover);assert.equal(rollover.date,tomorrow);checks.push('draft started yesterday saves using main-process submission date');
  await app.evaluate(({app})=>{const require=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');require('luxon').Settings.now=()=>Date.now();});
  const calls=await app.evaluate(()=>globalThis.__meetingsFixture.calls);assert.ok(calls.some(c=>c.requestAccess===false)&&calls.every(c=>c.requestAccess!==true),'passive calendar requests never request access');
  assert.deepEqual(errors,[]);await app.close();app=null;checks.push('explicit app quit exits isolated Electron');
  const SQL=await require('sql.js')({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}),db=new SQL.Database(await fs.readFile(path.join(data,'workday.sqlite')));
  const persisted=db.exec('SELECT payload FROM tasks')[0].values.map(row=>JSON.parse(row[0]));db.close();
  const persistedAction=persisted.find(t=>t.id===globalThis.actionExpected.id);for(const [key,value] of Object.entries(globalThis.actionExpected))assert.equal(persistedAction[key],value);checks.push('completion/priority/concurrent edit remain correct after database reopen');
  assert.equal(persisted.filter(t=>t.title==='跨午夜录入事项'&&t.date===tomorrow&&!t.completed&&t.priority==='P2'&&t.projectId===null).length,1);checks.push('created task survives persisted database reopen');
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({kind,data,checks,limitations,calendarCalls:calls.length,calendarAccessRequested:false,errors},null,2));console.log(JSON.stringify({kind,checks,limitations,output},null,2));
 }catch(error){
   const native=popupWindow?await popupWindow.evaluate(w=>({visible:w.isVisible(),focused:w.isFocused(),bounds:w.getBounds()})).catch(()=>null):null;
   const renderer=popup?await popup.evaluate(()=>({visibility:document.visibilityState,busy:document.querySelector('.menubar-content')?.getAttribute('aria-busy'),date:document.querySelector('.menubar-date[aria-pressed="true"]')?.dataset.date,rows:document.querySelectorAll('.menubar-task').length,errors:[...document.querySelectorAll('[role=alert]')].map(node=>node.textContent)})).catch(()=>null):null;
   if(native?.visible)await popup.screenshot({path:path.join(output,'failure.png'),timeout:3000}).catch(()=>{});
   await fs.writeFile(path.join(output,'failure.json'),JSON.stringify({checks,limitations,errors,native,renderer,error:String(error)},null,2));throw error;
 }finally{if(app)await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
