import type {ShotRect} from '../../shared/screenshots';

export type Handle='n'|'s'|'e'|'w'|'ne'|'nw'|'se'|'sw'|'move';
type Size=Pick<ShotRect,'width'|'height'>;

const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));

// Always measure the drag from its initial rectangle so the fixed edge never drifts.
export function adjustRect(rect:ShotRect,handle:Handle,dx:number,dy:number,bounds:Size):ShotRect {
  const min=8;
  const x=Math.round(rect.x+dx),y=Math.round(rect.y+dy);
  if(handle==='move')return {
    ...rect,
    x:clamp(x,0,bounds.width-rect.width),
    y:clamp(y,0,bounds.height-rect.height),
  };
  const right=rect.x+rect.width,bottom=rect.y+rect.height;
  const left=handle.includes('w')?clamp(x,0,right-min):rect.x;
  const top=handle.includes('n')?clamp(y,0,bottom-min):rect.y;
  const endX=handle.includes('e')?clamp(x+rect.width,rect.x+min,bounds.width):right;
  const endY=handle.includes('s')?clamp(y+rect.height,rect.y+min,bounds.height):bottom;
  return {x:left,y:top,width:endX-left,height:endY-top};
}

function toolRange(available:number,length:number) {
  const room=Math.max(0,available-length);
  const margin=Math.min(8,room/2);
  return {min:margin,max:room-margin};
}

export function placeTools(rect:ShotRect,bar:Size,bounds:Size) {
  const gap=10;
  const x=toolRange(bounds.width,bar.width),y=toolRange(bounds.height,bar.height);
  const left=clamp(rect.x+rect.width-bar.width,x.min,x.max);
  const below=rect.y+rect.height+gap;
  const above=rect.y-gap-bar.height;
  const inside=rect.y+rect.height-gap-bar.height;
  const top=below<=y.max?below:above>=y.min?above:clamp(inside,y.min,y.max);
  // Keep the palette on the outside when possible, allowing one extra row of controls.
  const spaceAbove=top-y.min,spaceBelow=y.max-top;
  const eitherSideFits=Math.min(spaceAbove,spaceBelow)>=bar.height+gap;
  return {left,top,above:eitherSideFits?top<below:spaceAbove>spaceBelow};
}

export function pixelRect(rect:ShotRect,bounds:Size,image:Size):ShotRect {
  const sx=image.width/bounds.width,sy=image.height/bounds.height;
  const x=Math.round(rect.x*sx),y=Math.round(rect.y*sy);
  // Round edges instead of lengths, matching captureArea at fractional display scales.
  return {x,y,width:Math.round((rect.x+rect.width)*sx)-x,height:Math.round((rect.y+rect.height)*sy)-y};
}
