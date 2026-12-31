import {vi} from 'vitest';
import {ApplicationControl,type DesktopPlatform} from '../../src/main/desktop/host';
import type {DesktopContext,DesktopTarget,DesktopElement} from '../../src/main/desktop/contracts';

export const fakeImage='data:image/png;base64,QUJD';
export const scope={requestId:'request',conversationId:'chat',projectId:null};
export const page=(n=1):DesktopElement[]=>[
 {token:'',role:'AXStaticText',label:'第'+n+'页'},
 {token:'page'+n,role:'AXButton',label:'下一页',bounds:{x:.3,y:.4,width:.1,height:.08}},
 {token:'send',role:'AXButton',label:'发送',bounds:{x:.65,y:.4,width:.1,height:.08}}
];
export function setup(mode:'step'|'guide'|'navigate'='step',guideOnly=false) {
 const target:DesktopTarget={pid:23,windowId:4,instance:'1',bundleId:'com.apple.Preview',app:'预览',title:'合成报告'};
 const controller=new AbortController();
 const context:DesktopContext={...scope,signal:controller.signal,recipient:'model',guideOnly};
 const driver={observe:vi.fn(async()=>page()),click:vi.fn(async()=>{}),scroll:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 let takeover=()=>{};
 const selected={target,validate:vi.fn(async()=>true),capture:vi.fn(async()=>fakeImage),close:vi.fn(),
   readText:vi.fn(async()=>[{text:'报告日期为 12 月 31 日',x:12,y:24,width:150,height:30}]),
   mark:vi.fn(async()=>true),watch:vi.fn(async(cb:(()=>void)|undefined)=>{if(cb)takeover=cb;}),
   searchField:vi.fn(async():Promise<string|undefined>=>'native-secret-token'),
   insertSearch:vi.fn(async(_id:string,_text:string,_signal:AbortSignal)=> 'verified' as 'verified'|'refused'|'unknown')};
 const platform={
   enabled:()=>true,pick:vi.fn(async()=>selected),open:vi.fn(async()=>driver),status:vi.fn(),
   ask:vi.fn<DesktopPlatform['ask']>(async p=>p.kind==='screenshot'||p.kind==='readText'?
    {allow:true,image:fakeImage,frame:{width:800,height:400,crop:{x:200,y:40,width:400,height:200}}}:
    {allow:true,mode:p.kind==='read'?mode:undefined}),
   matches:vi.fn(()=>true)
 };
 const host=new ApplicationControl(platform);
 const observe=async()=> (await host.execute(context,{action:'observe'})).result as {controls:{label:string;ref?:string;markRef?:string}[];searchRef?:string};
 return {driver,platform,selected,host,context,observe,takeover:()=>takeover(),controller};
}
