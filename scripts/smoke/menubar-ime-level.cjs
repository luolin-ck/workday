// macOS WindowServer ordering, independent of Electron's requested window level.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {launchWithWeatherFixture}=require('../fixtures/electron-fixture-launch.cjs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
 if(process.platform!=='darwin')throw Error('Requires a macOS desktop session');
 const root=path.resolve(__dirname,'../..');
 const data=await fs.mkdtemp(path.join(os.tmpdir(),'workday-menubar-ime-')),addon=path.join(data,'ime.node');
 const include=process.env.WORKDAY_NODE_INCLUDE||path.resolve(path.dirname(process.execPath),'../include/node');
 execFileSync('/usr/bin/xcrun',['--sdk','macosx','clang','-fobjc-arc','-bundle','-undefined','dynamic_lookup','-framework','AppKit','-framework','CoreGraphics','-I',include,path.join(__dirname,'menubar-ime-native.m'),'-o',addon],{stdio:'inherit'});
 const electron=require(process.env.WORKDAY_PLAYWRIGHT_MODULE||'playwright')._electron;
 const exe=process.env.WORKDAY_ELECTRON_EXECUTABLE,env={...process.env,WORKDAY_DATA_DIR:data};delete env.ELECTRON_RUN_AS_NODE;
 let app;
 try{
  app=await launchWithWeatherFixture(electron,{executablePath:exe||require('electron'),args:exe?[]:[root],env},{mockHolidays:true,credentials:true},'globalThis.__imeProbe=require('+JSON.stringify(addon)+')');
  let page;
  for(let i=0;i<100&&!page;i++){
   for(const win of app.windows())if(await win.evaluate(()=>!!window.workdayMenubar).catch(()=>false))page=win;
   if(!page)await delay(50);
  }
  assert.ok(page,'menu bar fixture loaded');
  const popup=await app.browserWindow(page);
  const id=await popup.evaluate(w=>{w.show();w.focus();return Number(w.getMediaSourceId().split(':')[1]);});
  await page.getByRole('button',{name:'添加今日事项…'}).click();
  await page.getByRole('textbox',{name:'事项标题'}).focus();
  await page.evaluate(()=>{window.__imeStarts=0;document.addEventListener('compositionstart',()=>window.__imeStarts++);});
  const inspect=()=>app.evaluate((_electron,id)=>JSON.parse(globalThis.__imeProbe.snapshot(id)),id);
  const key=i=>app.evaluate((_electron,[id,i])=>globalThis.__imeProbe.key(id,i),[id,i]);
  const before=await inspect(),panel=before.windows.find(w=>w.id===id);assert.ok(panel&&before.key,'fixture panel is the native key window');
  let real=null,composition=false,reason='current input source is not Apple Simplified Pinyin';
  if(before.ime.startsWith('com.apple.inputmethod.SCIM')){
   for(let i=0;i<5;i++){await key(i);await delay(70);}
   for(let i=0;i<20&&!real;i++){
    const now=await inspect();composition=await page.evaluate(()=>window.__imeStarts>0);
    // Ignore the caret-mode indicator and menus elsewhere on the desktop.
    const {X:x,Y:y,Width:w,Height:h}=(now.windows.find(v=>v.id===id)||panel).rect;
    const item=now.windows.find(v=>v.owner!=='fixture'&&v.rect.Width>=95&&v.rect.Height>=20&&
     v.rect.X>=x-80&&v.rect.X<x+w+40&&v.rect.Y>=y-120&&v.rect.Y<y+h+100&&
     !before.windows.some(old=>old.id===v.id&&['X','Y','Width','Height'].every(k=>old.rect[k]===v.rect[k])));
    if(item&&composition)real={id:item.id,owner:item.owner,layer:item.layer,front:now.windows.indexOf(item)<now.windows.findIndex(v=>v.id===id)};
    else await delay(70);
   }
   if(composition)await key(5);
   if(real){
    let closed=false;
    for(let i=0;i<20&&!closed;i++){closed=!(await inspect()).windows.some(v=>v.id===real.id);if(!closed)await delay(50);}
    if(!closed){real=null;reason='the new window did not close with the composition';}
   }else reason=composition?'no identifiable system candidate appeared':'native composition did not start';
  }
  // Exercise a conservative floating candidate even when the active IME adapts its own level.
  await popup.evaluate(w=>{if(!w.isVisible()){w.show();w.focus();}});
  const [ordinary,proxy]=await app.evaluate(({BrowserWindow},id)=>{
   const owner=BrowserWindow.getAllWindows().find(w=>Number(w.getMediaSourceId().split(':')[1])===id),b=owner.getBounds();
   // Use a regular, independent native window. Show it last to challenge same-level ordering.
   const normal=new BrowserWindow({x:b.x+10,y:b.y+20,width:180,height:90,show:false,title:'WorkDay IME fixture'});
   const w=new BrowserWindow({x:b.x+20,y:b.y+40,width:130,height:40,show:false,frame:false,focusable:false,backgroundColor:'#eeeeee'});
   globalThis.__imeWindows=[normal,w];w.setAlwaysOnTop(true,'floating');w.showInactive();normal.showInactive();
   return [normal,w].map(win=>Number(win.getMediaSourceId().split(':')[1]));
  },id);
  const order=await inspect(),rank=wid=>order.windows.findIndex(w=>w.id===wid);
  assert.ok([ordinary,id,proxy].every(wid=>rank(wid)>=0),'all three native windows must be on screen together');
  const [normal,editor,candidate]=[ordinary,id,proxy].map(wid=>order.windows[rank(wid)]);
  const boxes=[normal.rect,editor.rect,candidate.rect];
  const overlap={
   width:Math.min(...boxes.map(r=>r.X+r.Width))-Math.max(...boxes.map(r=>r.X)),
   height:Math.min(...boxes.map(r=>r.Y+r.Height))-Math.max(...boxes.map(r=>r.Y))
  };
  const back={layer:normal.layer,behind:rank(ordinary)>rank(id)};
  const fixture={layer:candidate.layer,front:rank(proxy)<rank(id)};
  console.log(JSON.stringify({ordinary:back,popupLayer:editor.layer,floatingProxy:fixture,overlap,keyDelivery:before.pidEvents?'fixture PID':'fixture event queue',systemCandidate:real?{owner:real.owner,layer:real.layer,front:real.front}:null,composition,limitation:real?null:reason}));
  assert.ok(overlap.width>=40&&overlap.height>=20,'the probes and editor must share a visible area');
  if(real)assert.ok(real.front,'system IME candidate must be in front of the editor');
  assert.ok(back.layer<editor.layer,'editor must be strictly above regular application windows irrespective of display order');
  assert.ok(back.behind,'a regular window shown later must still be behind the editor');
  assert.ok(editor.layer<fixture.layer,'editor must be strictly below floating candidates irrespective of display order');
  assert.ok(fixture.front,'a floating candidate panel must be in front of the editor');
 }finally{if(app)await app.close();await fs.rm(data,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
