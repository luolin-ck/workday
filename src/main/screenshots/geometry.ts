import {captureLimits as limits,type ShotRect as Rect} from '../../shared/screenshots';
type Size=Pick<Rect,'width'|'height'>;
export function trustedCapture(owner:{mainFrame:unknown}|undefined,event:{sender:unknown;senderFrame:{url:string}|null},url:string){
 return !!owner&&event.sender===owner&&event.senderFrame===owner.mainFrame&&event.senderFrame?.url===url;
}
export function fits(size:Size){
 return Number.isSafeInteger(size.width)&&Number.isSafeInteger(size.height)&&size.width>0&&size.height>0&&
   size.width<=limits.width&&size.height<=limits.height&&size.width*size.height<=limits.pixels;
}
export function pngSize(value:unknown):Size{
 if(!(value instanceof Uint8Array)||value.length<24||value.length>limits.bytes)throw Error('截图数据无效或过大。');
 const bytes=Buffer.from(value.buffer,value.byteOffset,24);
 const size={width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
 if(bytes.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452'||!fits(size))throw Error('截图格式或尺寸无效。');
 return size;
}
function inside(a:Rect,b:Rect){
 return a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
}
export function localSelection(value:unknown,view:Rect,scroll:boolean):Rect{
 const r=value as Rect;
 if(!r||![r.x,r.y,r.width,r.height].every(Number.isSafeInteger)||!inside(r,{...view,x:0,y:0}))
   throw Error('请在同一块屏幕内重新框选。');
 if(scroll?(r.width<96||r.height<96):(r.width<8||r.height<8))
   throw Error(scroll?'滚动区域至少需要 96 × 96，请重新框选。':'选区太小，请重新框选。');
 return {x:view.x+r.x,y:view.y+r.y,width:r.width,height:r.height};
}
// Display and overlay bounds use logical desktop coordinates. Thumbnails may
// have a different scale or use a display with a negative desktop origin.
export function captureArea(area:Rect,display:Rect,image:Size):Rect{
 if(!inside(area,display)||!image.width||!image.height)throw Error('屏幕范围已变化，请重新截图。');
 const sx=image.width/display.width,sy=image.height/display.height;
 const x=Math.round((area.x-display.x)*sx),y=Math.round((area.y-display.y)*sy);
 return {x,y,width:Math.round((area.x+area.width-display.x)*sx)-x,height:Math.round((area.y+area.height-display.y)*sy)-y};
}
export function toolbarBounds(area:Rect,viewport:Rect):Rect{
 const width=366,height=52,gap=8;
 const x=Math.max(viewport.x,Math.min(area.x+area.width-width,viewport.x+viewport.width-width));
 const y=Math.max(viewport.y,Math.min(area.y,viewport.y+viewport.height-height));
 for(const place of [{x,y:area.y+area.height+gap},{x,y:area.y-height-gap},{x:area.x+area.width+gap,y},{x:area.x-width-gap,y}]){
  const rect={...place,width,height};
  if(inside(rect,viewport))return rect;
 }
 throw Error('请缩小选区，在上方或下方为工具栏留出 60 像素。');
}
