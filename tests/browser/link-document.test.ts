import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {ProjectBrowser} from '../../src/main/browser/project-browser';
import type {BrowserHost} from '../../src/main/cowork/browser-tool';

const fixture=vi.hoisted(()=>({url:'',document:'doc',login:false,read:0,loads:0,redirect:'',prompts:[] as string[],
 inspect:()=>{}}));
vi.mock('electron',()=>({
 dialog:{showMessageBox:async(_parent:unknown,options:{detail:string})=>{
  fixture.prompts.push(options.detail);return {response:1};
 }},
 session:{fromPartition:()=>({setPermissionRequestHandler(){},setPermissionCheckHandler(){},setDevicePermissionHandler(){},on(){}})},
 WebContentsView:class{
  setBounds(){}setVisible(){}
  webContents=Object.assign(new EventEmitter(),{
   isDestroyed:()=>false,isLoadingMainFrame:()=>false,getTitle:()=>'Synthetic page',getURL:()=>fixture.url,
   setWindowOpenHandler(){},navigationHistory:{canGoBack:()=>false,canGoForward:()=>false},close(){},
   loadURL:async(url:string)=>{fixture.loads++;fixture.url=fixture.redirect||url;},
   executeJavaScriptInIsolatedWorld:async(_world:number,scripts:{code:string}[])=>{
    if(scripts[0].code.includes('createTreeWalker')){fixture.read++;return 'Rendered fixture';}
    fixture.inspect();
    return {id:fixture.document,url:fixture.url,login:fixture.login};
   }
  });
 }
}));
async function setup(){
 Object.assign(fixture,{url:'',document:'doc',login:false,read:0,loads:0,redirect:'',prompts:[],inspect:()=>{}});
 const conversationId=randomUUID(),requestId=randomUUID(),scope={projectId:null,conversationId,draftKey:conversationId};
 const win={isVisible:()=>true,isMinimized:()=>false,isDestroyed:()=>false,getContentBounds:()=>({width:800,height:600}),
  contentView:{addChildView(){},removeChildView(){}},webContents:{getZoomFactor:()=>1,send:(_name:string,s:{activeId:string;reveal?:boolean})=>{
   if(s.reveal)void host.command(scope,{type:'bounds',id:s.activeId,x:1,y:1,width:400,height:500});
  }}};
 const host=new ProjectBrowser(win as never,{store:{get:()=>({id:conversationId,projectId:null,activeRequestId:requestId})}} as never);
 await host.command(scope,{type:'state'});
 const controller=new AbortController();
 const context:Parameters<NonNullable<BrowserHost['readLink']>>[0]={conversationId,projectId:null,requestId,recipient:'Fixture model',signal:controller.signal};
 return {host,context,scope,controller};
}
const link='https://example.test/book',target='https://docs.example.test/book?id=42#/chapter';
it('normalizes the requested address without prompting and treats a new fragment as a new location',async()=>{
 const {host,context}=await setup();
 await expect(host.readLink(context,'https://EXAMPLE.test:443/old/../book')).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.loads).toBe(1);
 await expect(host.readLink(context,link+'#/other')).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.url).toBe(link+'#/other');
 expect(fixture.prompts).toEqual([]);
 host.dispose();
});
it('reads a stable redirect without a dialog and only reuses the verified destination',async()=>{
 const {host,context}=await setup();fixture.redirect=target;
 await expect(host.readLink(context,link)).resolves.toMatchObject({text:'Rendered fixture',redirected:true});
 expect(fixture.read).toBe(1);
 await expect(host.readLink(context,link)).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.loads).toBe(1);
 fixture.url='https://different.example.test/private';fixture.document='not-the-same';
 await host.readLink(context,link);
 expect(fixture.loads).toBe(2);
 expect(fixture.url).toBe(target);
 expect(fixture.prompts).toEqual([]);
 host.dispose();
});
it.each(['change','abort','hash'] as const)('does not read a page changed during verification (%s)',async change=>{
 const {host,context,controller}=await setup();fixture.redirect=target;
 await host.readLink(context,link);
 fixture.read=0;
 let checks=0;
 fixture.inspect=()=>{
  if(++checks!==2)return;
  if(change==='abort')controller.abort();
  if(change==='change')fixture.document='replacement';
  if(change==='hash')fixture.url+='/new';
 };
 await expect(host.readLink(context,link)).rejects.toThrow();
 expect(fixture.prompts).toEqual([]);expect(fixture.read).toBe(0);
 host.dispose();
});
it('lets a transient login finish without extracting it or asking to share the login page',async()=>{
 const {host,context}=await setup();fixture.redirect='https://login.example.test/signin';fixture.login=true;
 const pending=host.readLink(context,link);
 void pending.catch(()=>{}); // Keep the old, immediately rejected implementation observable at the assertion below.
 await vi.waitFor(()=>expect(fixture.loads).toBe(1));
 await new Promise(r=>setTimeout(r,400));expect(fixture.read).toBe(0);expect(fixture.prompts).toEqual([]);
 fixture.url=link;fixture.login=false;fixture.document='after-login';
 await expect(pending).resolves.toMatchObject({text:'Rendered fixture'});expect(fixture.prompts).toEqual([]);
 host.dispose();
});

it('yields a persistent login without sharing text and requires the original tab without a permission prompt',async()=>{
 const {host,context}=await setup();fixture.redirect='https://login.example.test/signin';fixture.login=true;
 try{
  const wait=await host.readLink(context,link).catch(e=>e);
  expect(wait).toMatchObject({code:'WORK_INPUT_REQUIRED',tabId:expect.any(String)});
  expect(fixture.read).toBe(0);fixture.url=target;fixture.login=false;fixture.document='signed-in';
  await expect(host.readLink({...context,tabId:'other'},link)).rejects.toThrow();
  expect(fixture.prompts).toEqual([]);
  await expect(host.readLink({...context,tabId:wait.tabId},link)).resolves.toMatchObject({text:'Rendered fixture',redirected:true});
  expect(fixture.loads).toBe(1);expect(fixture.prompts).toEqual([]);expect(fixture.read).toBe(1);
 }finally{host.dispose();}
},20000);

it('checks the visible login document again when the load deadline wins the stability timer',async()=>{
 const {host,context}=await setup();fixture.redirect='https://login.example.test/signin';fixture.login=true;
 const now=Date.now.bind(Date);let offset=0;
 const clock=vi.spyOn(Date,'now').mockImplementation(()=>now()+offset);
 try{
  const pending=host.readLink(context,link).catch(error=>error);
  await vi.waitFor(()=>expect(fixture.loads).toBe(1));
  await new Promise(r=>setTimeout(r,100));offset=20000;
  expect(await pending).toMatchObject({code:'WORK_INPUT_REQUIRED',tabId:expect.any(String)});
  expect(fixture.read).toBe(0);
 }finally{clock.mockRestore();host.dispose();}
});

it('does not accept a login retry for a tab that never requested login',async()=>{
 const {host,context,scope}=await setup();
 const {activeId}=await host.command(scope,{type:'open',target:{kind:'link',url:link}});
 await host.command(scope,{type:'bounds',id:activeId!,x:1,y:1,width:400,height:500});
 fixture.url='https://different.example.test/private';
 await expect(host.readLink({...context,tabId:activeId!},link)).rejects.toThrow();
 expect(fixture.read).toBe(0);
 host.dispose();
});
