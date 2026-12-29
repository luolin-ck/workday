// Scenario artwork acceptance: synthetic renderer overlays, isolated data and no external operations.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {_electron}=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright');
const {launchWithWeatherFixture,getMainFixturePage}=require('../fixtures/electron-fixture-launch.cjs');
const {setFixtureTheme}=require('../fixtures/appearance-fixture.cjs');
async function main(){
 const root=path.resolve(__dirname,'../..'),stage=!!process.env.WORKDAY_ELECTRON_EXECUTABLE;
 const output=path.join(root,'output/playwright',stage?'empty-art-refresh-stage':'empty-art-refresh-source');await fs.mkdir(output,{recursive:true});await fs.rm(path.join(output,'result.json'),{force:true});
 const data=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'wd-empty-art-refresh-')));let app,page,result;const checks=[],errors=[],screenshots=[];
 const nav=name=>page.getByRole('navigation',{name:'全局导航'}).getByRole('button',{name,exact:true});
 const tab=name=>page.getByRole('tab',{name,exact:true});
 const frame=async name=>{if(stage){await page.mouse.move(0,0);await page.screenshot({path:path.join(output,name),timeout:10000,animations:'disabled'});screenshots.push(name);}};
 async function mode(value){await app.evaluate((_,v)=>{globalThis.__emptyArt.mode=v;},value);await page.reload();await nav('Home').waitFor();}
 async function svgCheck(locator,label,sizeToken='--size-emptyArt'){
  await locator.waitFor({state:'visible'});
  const {drawing,...g}=await locator.evaluate((svg,token)=>{
   const r=svg.getBoundingClientRect(),box=svg.getBBox(),view=svg.viewBox.baseVal,style=getComputedStyle(svg);
   return {drawing:svg.innerHTML,viewBox:svg.getAttribute('viewBox'),width:parseFloat(style.width),height:parseFloat(style.height),
    expectedSize:token?parseFloat(style.getPropertyValue(token)):24,
    drawn:box.width>0&&box.height>0&&!svg.querySelector('image'),
    inside:box.x>=0&&box.y>=0&&box.x+box.width<=view.width&&box.y+box.height<=view.height,
    decorative:svg.getAttribute('aria-hidden')==='true'&&svg.getAttribute('focusable')==='false',
    accents:svg.querySelectorAll('.art-accent').length,x:r.x,y:r.y,right:r.right,bottom:r.bottom,viewportWidth:innerWidth};
  },sizeToken);
  assert.equal(g.viewBox,sizeToken?'0 0 96 96':'0 0 24 24',label);
  assert.equal(g.accents,1,label);
  assert.ok(g.drawn&&g.inside&&g.decorative,JSON.stringify({label,...g}));
  assert.ok(g.width===g.expectedSize&&g.height===g.expectedSize&&g.x>=-1&&g.right<=g.viewportWidth+1,JSON.stringify({label,...g}));
  return {label,...g,sha256:crypto.createHash('sha256').update(drawing).digest('hex')};
 }
 async function emptyCheck(art,title,label,compact=false){
  const box=page.locator('.empty').filter({has:page.getByRole('heading',{name:title,exact:true})});
  await box.waitFor({state:'visible'});assert.equal(await box.count(),1);
  const svg=box.locator('svg.empty-art[data-empty-art]');
  assert.equal(await svg.getAttribute('data-empty-art'),art);assert.equal(await box.locator('img').count(),0);
  const g=await svgCheck(svg,label,compact?'--size-emptyArtCompact':'--size-emptyArt');
  const placement=await box.evaluate(el=>{
   const a=el.querySelector('.empty-art').getBoundingClientRect(),h=el.querySelector('h3').getBoundingClientRect();
   const p=el.querySelector('p').getBoundingClientRect(),b=el.getBoundingClientRect();
   return {width:b.width,height:b.height,overlap:a.bottom>h.y+1||h.bottom>p.y+1,overflow:el.scrollWidth>el.clientWidth+1};
  });
  assert.ok(!placement.overlap&&!placement.overflow,JSON.stringify(placement));checks.push({...g,art,placement});
 }
 try{
  const env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
  app=await launchWithWeatherFixture(_electron,{executablePath:process.env.WORKDAY_ELECTRON_EXECUTABLE||require('electron'),args:stage?[]:[process.env.WORKDAY_EMPTY_APP_ROOT||root],env,timeout:30000},{mockHolidays:true,credentials:true});
  page=await getMainFixturePage(app);page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));await page.route(/^https?:\/\//,r=>r.abort());
  const win=await app.browserWindow(page);
  await win.evaluate(w=>{w.showInactive();w.setSize(1500,960);w.webContents.setBackgroundThrottling(false);});
  await app.evaluate(({ipcMain})=>{
   globalThis.__emptyArt={mode:'empty',external:[]};const original=ipcMain._invokeHandlers.get('workday:call');ipcMain.removeHandler('workday:call');
   ipcMain.handle('workday:call',async(e,op,input)=>{
    if(['chat.send','chat.retry','chat.continue','sources.test','sources.models','schedules.run','schedules.toggle','mcp.discover','mcp.call','mcp.readResource','git.connect','git.repositories','git.import','skills.approveRun'].includes(op)){globalThis.__emptyArt.external.push(op);throw Error('External operation blocked in empty art fixture');}
    if(op==='schedules.runs')return {ok:true,value:[]};
    const response=await original(e,op,input);if(op!=='state.get'||!response.ok)return response;
    const entity={id:'fixture-schedule',version:1,createdAt:'2026-01-01',updatedAt:'2026-01-01'};
    const state={...response.value,tasks:[],sources:[],schedules:[],skills:[],mcpServers:[],plugins:[],knowledge:[],defaultModel:null};
    if(globalThis.__emptyArt.mode==='history')state.schedules=[{...entity,name:'合成计划',prompt:'Fixture only',model:{sourceId:'fixture-source',modelId:'fixture'},projectId:null,context:{date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]},spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'},enabled:false,status:'paused',pauseReason:null,nextRunAt:null,nextSlot:null,sourceVersion:1}];
    if(globalThis.__emptyArt.mode==='populated'){
     state.skills=[{...entity,id:'fixture-skill',name:'合成 Skill',description:'合成内容',content:'# 合成',enabled:true,ownerPluginId:null}];
     state.mcpServers=[{...entity,id:'fixture-mcp',name:'合成 MCP',ownerPluginId:null,transport:'http',command:'',args:[],url:'https://fixture.invalid/mcp',enabled:false,configVersion:1,tools:[],resources:[],prompts:[]}];
     state.plugins=[{...entity,id:'fixture-plugin',pluginKey:'fixture-plugin',name:'合成 Plugin',description:'合成内容',enabled:true,packageVersion:'1.0.0',skillIds:[],mcpIds:[]}];
    }
    return {...response,value:state};
   });
  });
  await page.reload();await nav('Home').waitFor();
  for(const theme of ['mono','system','dark']){
   await setFixtureTheme(page,theme);
   for(const width of [1500,660]){
    const before=checks.length;
    await win.evaluate((w,width)=>w.setSize(width,960),width);await page.waitForFunction(width=>innerWidth===width,width);await mode('empty');
    await nav('Home').click();checks.push(await svgCheck(page.locator('.day-empty svg.empty-art[data-empty-art="tasks"]'),'tasks-'+theme+'-'+width));
    await nav('插件').click();for(const [name,art,title] of [['Skill','skills','为 AI 准备一套工作方法'],['MCP','mcp','连接一个可信的 MCP 服务'],['Plugin','plugins','以组合包管理能力']]){await tab(name).click();await emptyCheck(art,title,name+'-'+theme+'-'+width);assert.equal(await page.getByRole('button',{name:'新增 '+name,exact:true}).isVisible(),true);if(theme==='mono'||theme==='dark'&&width===660)await frame(`${theme}-${width}-${art}.png`);}
    await nav('知识库').click();
    await page.getByRole('tab',{name:/^知识树\s*0$/,selected:true}).waitFor();
    await emptyCheck('knowledge','知识树还没有内容','knowledge-'+theme+'-'+width,true);
    await nav('定时任务').click();await emptyCheck('schedules','为重复工作建立一个节奏','schedules-'+theme+'-'+width);
    await nav('Home').click();await page.getByRole('textbox',{name:'消息输入',exact:true}).click();
    await page.getByRole('button',{name:'配置模型源',exact:true}).click();
    await emptyCheck('models','添加模型源','models-compact-'+theme+'-'+width,true);await emptyCheck('models','还没有模型源','models-'+theme+'-'+width);assert.equal(await page.getByRole('button',{name:'添加模型源',exact:true}).isVisible(),true);if(theme==='mono'||theme==='dark'&&width===660)await frame(`${theme}-${width}-models.png`);
    await mode('history');await nav('定时任务').click();assert.equal(await page.locator('.empty:visible').count(),0);await page.getByRole('button',{name:'运行记录',exact:true}).click();await emptyCheck('runHistory','还没有运行记录','history-'+theme+'-'+width);if(theme==='mono'||theme==='dark'&&width===660)await frame(`${theme}-${width}-history.png`);await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('dialog').waitFor({state:'detached'});
    console.log(JSON.stringify({theme,width,passed:true,images:checks.length-before}));
   }
  }
  await mode('populated');await nav('插件').click();
  for(const name of ['Skill','MCP','Plugin']){
   await tab(name).click();
   const item=page.getByRole('button',{name:'查看 合成 '+name,exact:true});
   await item.waitFor({state:'visible'});assert.equal(await page.locator('.empty:visible').count(),0);
   const glyph=item.locator(`.component-badge[data-kind="${name.toLowerCase()}"] > svg.component-icon`);
   checks.push(await svgCheck(glyph,'populated-'+name,null));
  }
  await page.getByRole('button',{name:'查看 合成 Plugin',exact:true}).click();await page.getByRole('button',{name:'管理',exact:true}).click();const manager=page.getByRole('dialog');await manager.waitFor({state:'visible'});assert.equal(await manager.locator('.plugin-management-empty').count(),2);assert.equal(await manager.locator('.empty-art').count(),0);await frame('compact-plugin-management.png');await manager.getByRole('button',{name:'关闭',exact:true}).click();await manager.waitFor({state:'detached'});
  assert.deepEqual(errors,[]);assert.deepEqual(await app.evaluate(()=>globalThis.__emptyArt.external),[]);result={passed:true,kind:stage?'stage':'source',checks,screenshots,errors,externalRequests:0,personalData:false,compactManagementPreserved:true};
 }catch(e){result={passed:false,checks,screenshots,errors,error:String(e)};throw e;}
 finally{if(app)await app.close();await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result??{passed:false},null,2));await fs.rm(data,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
