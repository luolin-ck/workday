import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {ProjectBrowser} from '../../src/main/browser/project-browser';
import type {BrowserHost} from '../../src/main/cowork/browser-tool';

const fixture=vi.hoisted(()=>({url:'',document:'doc',login:false,read:0,loads:0,redirect:'',prompts:[] as string[],
 decide:async(_details:string)=>1}));
vi.mock('electron',()=>({
 dialog:{showMessageBox:async(_parent:unknown,options:{detail:string})=>{
  fixture.prompts.push(options.detail);return {response:await fixture.decide(options.detail)};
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
    return {id:fixture.document,url:fixture.url,login:fixture.login};
   }
  });
 }
}));
async function setup(){
 Object.assign(fixture,{url:'',document:'doc',login:false,read:0,loads:0,redirect:'',prompts:[],decide:async()=>1});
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
it('normalizes the requested address and explicitly approves the current visible document when only its fragment differs',async()=>{
 const {host,context}=await setup();
 await expect(host.readLink(context,'https://EXAMPLE.test:443/old/../book')).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.loads).toBe(1);expect(fixture.prompts).toHaveLength(1);
 await expect(host.readLink(context,link+'#section')).resolves.toMatchObject({redirected:true});
 expect(fixture.loads).toBe(1);expect(fixture.prompts).toHaveLength(2);expect(fixture.prompts[1]).toContain('右侧当前页：'+link);
 host.dispose();
});
it('asks for a separately visible redirect destination and reuses the already visible document on the next request',async()=>{
 const {host,context}=await setup();fixture.redirect=target;
 await expect(host.readLink(context,link)).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.prompts).toHaveLength(2);expect(fixture.prompts[1]).toContain(target);expect(fixture.prompts[1]).toContain('Fixture model');
 expect(fixture.read).toBe(1);
 await expect(host.readLink(context,link)).resolves.toMatchObject({text:'Rendered fixture'});
 expect(fixture.loads).toBe(1);expect(fixture.prompts).toHaveLength(3);expect(fixture.prompts[2]).toContain(target);
 host.dispose();
});
it.each(['deny','change','abort','hash'] as const)('never reads the redirected document after %s during final confirmation',async(change)=>{
 const {host,context,controller}=await setup();fixture.redirect=change==='hash'?link+'#/another-document':target;
 fixture.decide=async()=>{if(fixture.prompts.length===1)return 1;
  if(change==='abort')controller.abort();else if(change==='change')fixture.document='replacement-at-same-address';
  return change==='deny'||change==='hash'?0:1;
 };
 await expect(host.readLink(context,link)).rejects.toThrow();
 expect(fixture.prompts).toHaveLength(2);expect(fixture.read).toBe(0);
 host.dispose();
});
it('lets a transient login finish without extracting it or asking to share the login page',async()=>{
 const {host,context}=await setup();fixture.redirect='https://login.example.test/signin';fixture.login=true;
 const pending=host.readLink(context,link);
 void pending.catch(()=>{}); // Keep the old, immediately rejected implementation observable at the assertion below.
 await vi.waitFor(()=>expect(fixture.loads).toBe(1));
 await new Promise(r=>setTimeout(r,400));expect(fixture.read).toBe(0);expect(fixture.prompts).toHaveLength(1);
 fixture.url=link;fixture.login=false;fixture.document='after-login';
 await expect(pending).resolves.toMatchObject({text:'Rendered fixture'});expect(fixture.prompts).toHaveLength(2);
 expect(fixture.prompts[1]).toContain(link);expect(fixture.prompts[1]).not.toContain('/signin');host.dispose();
});

it('yields a persistent login without sharing text and requires the original tab and fresh approval to read',async()=>{
 const {host,context}=await setup();fixture.redirect='https://login.example.test/signin';fixture.login=true;
 try{
  const wait=await host.readLink(context,link).catch(e=>e);
  expect(wait).toMatchObject({code:'WORK_INPUT_REQUIRED',tabId:expect.any(String)});
  expect(fixture.read).toBe(0);fixture.url=target;fixture.login=false;fixture.document='signed-in';
  await expect(host.readLink({...context,tabId:'other'},link)).rejects.toThrow();
  expect(fixture.prompts).toHaveLength(1);
  await expect(host.readLink({...context,tabId:wait.tabId},link)).resolves.toMatchObject({text:'Rendered fixture',redirected:true});
  expect(fixture.loads).toBe(1);expect(fixture.prompts.at(-1)).toContain(target);expect(fixture.read).toBe(1);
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
