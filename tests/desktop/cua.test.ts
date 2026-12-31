import {openCua} from "../../src/main/desktop/cua";
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {existsSync,readFileSync,statSync} from 'node:fs';
import type {DesktopDriver} from '../../src/main/desktop/contracts';

const fake=vi.hoisted(()=>({
  create:vi.fn(),session:vi.fn(),observe:vi.fn(),click:vi.fn(),scroll:vi.fn(),close:vi.fn(),
  shutdown:vi.fn(),destroy:vi.fn(),permission:vi.fn()
}));
vi.mock('@trycua/cua-driver',()=>{
  class Target {constructor(public inner:unknown){}}
  return {
    CuaDriver:{createPrivateWorker:fake.create},createTrustedSession:fake.session,
    currentMacOsPermissionStatus:fake.permission,
    SessionPermissionMode:{Bounded:1},DriverExecutionMode:{PrivateWorker:2},
    InputDeliveryMode:{Background:0},ActionDeliveryMode:{Background:0},ActionRoute:{GlobalInput:2},
    ActionEffect:{Confirmed:0,Unverifiable:2,Refused:4},
    ActionTarget:{Window:Target},ClickPosition:{Element:Target},
    ScrollDirection:{Up:0,Down:1},ScrollBy:{Line:0}
  };
});
const target={pid:42,windowId:7,title:'Fixture',instance:'fixture-1',bundleId:'app.test',app:'Sample'};
const sample={
  pid:42,windowId:7n,windowTitle:'Fixture',images:[],
  elements:[
    {elementIndex:0n,depth:0,role:'AXWindow',label:'Fixture',elementToken:'window'},
    {elementIndex:1n,parentIndex:0n,role:'AXButton',label:'下一页',elementToken:'next',enabled:true,actions:['AXPress']},
    {elementIndex:2n,parentIndex:0n,role:'AXButton',label:'撤销',elementToken:'off',enabled:false},
    {elementIndex:3n,parentIndex:0n,role:'AXTextField',label:'Password',isPassword:true,value:'do not disclose',elementToken:'secure'},
    {elementIndex:4n,depth:0,role:'AXMenuBar',elementToken:'menu'},
    {elementIndex:5n,parentIndex:4n,role:'AXMenuBarItem',label:'outside',elementToken:'apple'},
  ],
  observations:[
    {parentIndex:0n,role:'AXStaticText',label:'第 2 页'},
    {parentIndex:3n,role:'AXStaticText',label:'do not disclose'},
    {parentIndex:4n,role:'AXStaticText',label:'outside'}
  ]
};
const sent={effect:2,route:0,delivery:{mode:0}};
let driver:DesktopDriver|undefined;
let manifest:{path:string;mode:number;value:unknown};
let stop:AbortController;
async function start(){
  driver=await openCua(target,stop.signal);
  return driver;
}
beforeEach(()=>{
  stop=new AbortController();
  vi.resetAllMocks();
  fake.permission.mockReturnValue({accessibility:true,screenRecording:true});
  fake.create.mockImplementation(options=>{
    const path=options.configuredDriver.authorization.compatibilityCapabilityManifestPath;
    manifest={path,mode:statSync(path).mode&0o777,value:JSON.parse(readFileSync(path,'utf8'))};
    return {executionMode:()=>2,shutdown:fake.shutdown,uniffiDestroy:fake.destroy};
  });
  fake.session.mockReturnValue({close:fake.close,getWindowState:fake.observe,click:fake.click,scroll:fake.scroll});
  fake.observe.mockResolvedValue(sample);
  fake.click.mockResolvedValue(sent);
  fake.scroll.mockResolvedValue({isError:false,action:sent});
});
afterEach(async()=>{await driver?.close();driver=undefined;});

describe('bounded background driver',()=>{
  it('sets a single-window ceiling even for compatibility calls and removes its private manifest',async()=>{
    const d=await start();
    expect(manifest.mode).toBe(0o600);
    expect(manifest.value).toEqual({
      version:1,mode:'bounded',expires_after:'300s',idle_timeout:'120s',
      resources:{desktop:{windows:[{pid:42,window_id:7}],display:false}},
      allow:{tools:['get_window_state','click','scroll']}
    });
    expect(fake.create.mock.calls[0][0]).toMatchObject({
      hostBundleId:'local.workday.desktop',inheritStderr:false,environment:[],
      configuredDriver:{authorization:{allowedModes:[1],compatibilityMode:1,unrestrictedAcknowledged:false}}
    });
    expect(fake.session.mock.calls[0][1]).toMatchObject({mode:1,ttlSeconds:300n,idleTtlSeconds:120n,capabilityManifestPath:manifest.path});
    await d.close();await d.close();
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(fake.shutdown).toHaveBeenCalledTimes(1);
    expect(existsSync(manifest.path)).toBe(false);
  });
  it('reads the selected AX window without any screenshot, password or menu content',async()=>{
    const d=await start(),rows=await d.observe(stop.signal);
    expect(fake.observe.mock.calls[0][0]).toMatchObject({pid:42,windowId:7n,includeScreenshot:false,treeFormat:'elements'});
    expect(rows).toContainEqual(expect.objectContaining({token:'next',role:'AXButton',label:'下一页'}));
    expect(rows).toContainEqual(expect.objectContaining({token:'',enabled:false,label:'第 2 页'}));
    expect(JSON.stringify(rows)).not.toMatch(/Password|disclose|outside|apple/);
  });
  it('normalizes AX bounds relative to the selected window, ignoring other displays and dialogs',async()=>{
    const d=await start();
    const state={...sample,windowBounds:{x:-350,y:18,width:500,height:200},
      elements:[sample.elements[0],{...sample.elements[1],frame:{x:-250,y:118,w:40,h:20}},
        {...sample.elements[2],frame:{x:170,y:68,w:40,h:20}}]};
    fake.observe.mockResolvedValueOnce(state);
    const rows=await d.observe(stop.signal);
    expect(rows[0].bounds).toEqual({x:.2,y:.5,width:.08,height:.1});
    expect(rows[1].bounds).toBeUndefined();
    fake.observe.mockResolvedValueOnce({...state,elements:[...state.elements,{elementIndex:7n,parentIndex:0n,role:'AXSheet'}]});
    await expect(d.observe(stop.signal)).rejects.toThrow();
  });
  it('only sends a fresh enabled token once and never switches to foreground or coordinates',async()=>{
    const d=await start();
    await d.observe(stop.signal);
    for(const token of ['','off','apple','secure','unknown'])await expect(d.click(token,stop.signal)).rejects.toThrow();
    await d.click('next',stop.signal);
    expect(fake.click.mock.calls[0][0]).toMatchObject({
      target:{inner:{pid:42,windowId:7n}},position:{inner:{elementToken:'next'}},deliveryMode:0
    });
    await expect(d.click('next',stop.signal)).rejects.toThrow();
    expect(fake.click).toHaveBeenCalledTimes(1);
  });
  it('rejects stale window identity and discards earlier handles',async()=>{
    const d=await start();
    await d.observe(stop.signal);
    fake.observe.mockResolvedValueOnce({...sample,windowId:8n});
    await expect(d.observe(stop.signal)).rejects.toThrow();
    await expect(d.click('next',stop.signal)).rejects.toThrow();
    expect(fake.click).not.toHaveBeenCalled();
  });
  it('does not retry any failed dispatch or expose raw driver messages',async()=>{
    const d=await start();
    await d.observe(stop.signal);
    fake.click.mockRejectedValueOnce(new Error('raw private AX text'));
    await expect(d.click('next',stop.signal)).rejects.toThrow(/未知|未确认/);
    await expect(d.click('next',stop.signal)).rejects.toThrow();
    expect(fake.click).toHaveBeenCalledTimes(1);
  });
  it('never sends a scroll after cancellation between local frame collection and dispatch',async()=>{
    const d=await start();
    await d.observe(stop.signal);
    fake.observe.mockImplementationOnce(async()=>{
      stop.abort();
      return {...sample,screenshotWidth:800,screenshotHeight:400,images:[{}]};
    });
    await expect(d.scroll('up',stop.signal)).rejects.toThrow();
    expect(fake.scroll).not.toHaveBeenCalled();
    expect(fake.observe.mock.calls[1][0]).toMatchObject({pid:42,windowId:7n,includeScreenshot:true,includeAccessibilityTree:false});
  });
  it('pins background scroll to the centre of a single ephemeral window frame',async()=>{
    const d=await start();
    await d.observe(stop.signal);
    fake.observe.mockResolvedValueOnce({...sample,screenshotWidth:800,screenshotHeight:400,images:[{}]});
    await d.scroll('down',stop.signal);
    expect(fake.scroll.mock.calls[0][0]).toMatchObject({x:400,y:200,direction:1,target:{inner:{pid:42,windowId:7n}},deliveryMode:0});
  });
  it('fails closed if the worker cannot bind a bounded session',async()=>{
    fake.session.mockImplementationOnce(()=>{throw Error('manifest contents');});
    await expect(start()).rejects.toThrow();
    expect(fake.shutdown).toHaveBeenCalledTimes(1);
    expect(existsSync(manifest.path)).toBe(false);
  });
});
