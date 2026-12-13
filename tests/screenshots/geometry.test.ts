import {expect,it} from 'vitest';
import {captureArea,localSelection,toolbarBounds,pngSize,trustedCapture} from '../../src/main/screenshots/geometry';
const display={x:-1300,y:120,width:1300,height:820};
const view={x:-1300,y:144,width:1300,height:756};
const rect={x:10,y:10,width:360,height:300};
it('uses the actual overlay bounds and pixels on a secondary Retina display',()=>{
 const area=localSelection(rect,view,true);
 expect(area).toEqual({x:-1290,y:154,width:360,height:300});
 expect(captureArea(area,display,{width:2600,height:1640})).toEqual({x:20,y:68,width:720,height:600});
 expect(captureArea(area,display,{width:1300,height:820})).toEqual({x:10,y:34,width:360,height:300});
});
it('does not let an untrusted selection escape its own screen',()=>{
 for(const input of [null,{...rect,x:-1},{...rect,y:NaN},{...rect,height:800},{...rect,x:1.3},{...rect,width:Infinity},{...rect,width:5}]){
   expect(()=>localSelection(input,view,false)).toThrow();
 }
 expect(()=>localSelection({...rect,height:30},view,true)).toThrow();
 expect(()=>captureArea({...display,x:-1400},display,{width:2600,height:1640})).toThrow();
});
it('keeps the toolbar entirely outside the recording and on the correct monitor',()=>{
 for(const selection of [rect,{...rect,x:800,y:400},{...rect,x:800,height:743},{...rect,x:0,y:0,height:750}]){
  const area=localSelection(selection,view,true),t=toolbarBounds(area,view);
  expect(t.x>=view.x&&t.y>=view.y&&t.x+t.width<=view.x+view.width&&t.y+t.height<=view.y+view.height).toBe(true);
  expect(t.x+t.width<=area.x||t.y+t.height<=area.y||area.x+area.width<=t.x||area.y+area.height<=t.y).toBe(true);
 }
 expect(()=>toolbarBounds(view,view)).toThrow(/工具栏/);
});
it('bounds chat image sizes before native decoding',()=>{
 const bytes=Buffer.from('89504e470d0a1a0a0000000d49484452000002bc00001000','hex');
 expect(pngSize(bytes)).toEqual({width:700,height:4096});
 for(const image of [null,'x',Buffer.alloc(0),Buffer.alloc(64),bytes.subarray(0,12)])expect(()=>pngSize(image)).toThrow();
 bytes.writeUInt32BE(200000,20);expect(()=>pngSize(bytes)).toThrow();
});
it('rejects subframes, other windows and navigated renderers',()=>{
 const mainFrame={url:'file:///workday/index.html'},sender={mainFrame};
 expect(trustedCapture(sender,{sender,senderFrame:mainFrame},mainFrame.url)).toBe(true);
 expect(trustedCapture(sender,{sender,senderFrame:{...mainFrame}},mainFrame.url)).toBe(false);
 expect(trustedCapture(sender,{sender:{mainFrame},senderFrame:mainFrame},mainFrame.url)).toBe(false);
 expect(trustedCapture(sender,{sender,senderFrame:mainFrame},'file:///else')).toBe(false);
});
