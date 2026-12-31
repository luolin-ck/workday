import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {expect,it,vi} from 'vitest';
const spawn=vi.hoisted(()=>vi.fn());
vi.mock('node:child_process',()=>({spawn}));
import {pickWindow} from '../../src/main/desktop/window';

async function pick(){
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill:vi.fn(),exitCode:null});
 spawn.mockReturnValueOnce(child);
 const signal=new AbortController().signal;
 const pending=pickWindow(signal);
 const send=(value:unknown)=>child.stdout.write(JSON.stringify(value)+'\n');
 const commands:string[]=[];
 child.stdin.on('data',chunk=>commands.push(chunk.toString().trim()));
 send({target:{pid:9999,windowId:1,bundleId:'com.apple.Preview',instance:'sample',app:'预览',title:'Test'}});
 const view=await pending;
 return {view,send,child,commands,signal};
}
it('observes an out-of-band takeover without retaining keyboard data or waiting for a new call',async()=>{
 const {view,child,send,signal}=await pick(),interrupt=vi.fn();
 const watch=view.watch!(interrupt,signal);
 send({valid:true});await watch;
 const pending=view.validate(signal);
 send({interrupted:true});
 await expect(pending).rejects.toThrow();
 expect(interrupt).toHaveBeenCalledOnce();
 expect(child.kill).toHaveBeenCalledOnce();
});
it('sends a mark, a protected query and Unicode text to the selected child and consumes the native readback status',async()=>{
 const {view,send,commands,signal}=await pick();
 const m=view.mark!({x:.2,y:.3,width:.1,height:.15},signal);
 send({marked:true});expect(await m).toBe(true);
 const field=view.searchField!(signal);
 send({field:'field-token'});expect(await field).toBe('field-token');
 const search=view.insertSearch!('field-token','计划',signal);
 send({status:'verified'});expect(await search).toBe('verified');
 expect(commands[0]).not.toMatch(/pid|windowId|display/);
 expect(commands[1]).toBe('search-field');
 expect(JSON.parse(commands[2])).toEqual({op:'search',id:'field-token',text:'计划'});
 view.close();
});
it('does not convert missing write evidence to a successful search',async()=>{
 const {view,send,signal}=await pick();
 const search=view.insertSearch!('field-token','计划',signal);
 send({});expect(await search).toBe('unknown');
 view.close();
});
it('parses only bounded OCR lines from the local helper',async()=>{
 const {view,send,commands,signal}=await pick();
 const image='data:image/png;base64,QUJD';
 const valid=view.readText!(image,signal),line={text:'合成报告',x:23,y:33,width:85,height:30};
 send({lines:[line]});expect(await valid).toEqual([line]);
 expect(JSON.parse(commands[0])).toEqual({op:'readText',image});
 const invalid=view.readText!(image,signal);
 send({lines:[{...line,width:1900}]});
 await expect(invalid).rejects.toThrow();
 view.close();
});
