import {EventEmitter} from 'node:events';
import {expect,it,vi} from 'vitest';
import {WorkflowCanvas} from '../../src/main/comfy/canvas';
import type {BrowserWindow} from 'electron';

vi.mock('electron',()=>({
 MessageChannelMain:class {
  port1=Object.assign(new EventEmitter(),{
   start(){},close:()=>{this.port1.emit('close');}
  });
  port2={reply:(data:unknown)=>this.port1.emit('message',{data}),disconnect:()=>this.port1.close()};
 }
}));
const graph={'12':{class_type:'SaveImage',inputs:{}}};
type Peer={reply:(data:unknown)=>void;disconnect:()=>void};
function load(deliver:(port:Peer)=>void){
 const host=new WorkflowCanvas({} as BrowserWindow);
 const webContents={
  isDestroyed:()=>false,
  getURL:()=>'http://127.0.0.1:8188/',
  postMessage:(_tag:string,_payload:string,[port]:Peer[])=>deliver(port)
 };
 Object.assign(host,{view:{webContents}});
 return host.importGraph(graph);
}

it('retains the import response when Electron closes its message port synchronously',async()=>{
 await expect(load(p=>p.reply('ok'))).resolves.toBeUndefined();
 await expect(load(p=>p.reply({missing:0}))).rejects.toThrow('SaveImage');
});
it('rejects an interrupted channel and a failed send without reporting success',async()=>{
 await expect(load(p=>p.disconnect())).rejects.toThrow('无法打开工作流');
 await expect(load(()=>{throw Error('stopped');})).rejects.toThrow('画布不可用');
});
