import {BaseWindow,View,ImageView,nativeImage} from 'electron';
import type {ScrollStitcher} from './stitch';
import type {ShotRect} from '../../shared/screenshots';

// Prefer a tall thumbnail alongside the selection. A side-mounted toolbar
// shares that space, so place the thumbnail below it. On a wide selection
// the only free space may be beside the toolbar itself.
function thumbnailBox(view:ShotRect,area:ShotRect,bar:ShotRect){
 const gap=12,top=area.y-view.y,left=area.x-view.x,right=left+area.width;
 for(const side of ['right','left']){
  const width=Math.min(152,(side==='right'?view.width-right:left)-2*gap);
  if(width<96)continue;
  const x=side==='right'?right+gap:left-gap-width;
  const overlapsBar=x+view.x<bar.x+bar.width&&x+view.x+width>bar.x&&area.y<bar.y+bar.height&&area.y+area.height>bar.y;
  const y=overlapsBar?bar.y+bar.height-view.y+gap:top;
  const height=Math.min(480,top+area.height-y);
  if(height>=64)return {x,y,width,height};
 }
 const bx=bar.x-view.x,available=view.width-bx-bar.width;
 const width=Math.min(100,Math.max(bx,available)-2*gap);
 if(width<1)throw Error('请为缩略图留出一些空间。');
 return {x:bx>=available?bx-gap-width:bx+bar.width+gap,y:bar.y-view.y,width,height:bar.height};
}

// The toolbar must take clicks, but the rest of the desktop must still receive
// the user's wheel events. A native, non-interactive layer needs no renderer.
export function scrollMask(view:ShotRect,area:ShotRect,bar:ShotRect){
 const mask=new BaseWindow({...view,title:'WorkDay 滚动选区',show:false,frame:false,transparent:true,
  backgroundColor:'#00000000',focusable:false,hasShadow:false,roundedCorners:false,
  resizable:false,fullscreenable:false,minimizable:false,skipTaskbar:true});
 try{
  mask.setIgnoreMouseEvents(true);
  if(process.platform==='darwin')mask.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  mask.setAlwaysOnTop(true,'pop-up-menu');
  mask.contentView.setBackgroundColor('#00000000');
  const bounds=mask.getContentBounds();
  const left=area.x-bounds.x,top=area.y-bounds.y,right=left+area.width,bottom=top+area.height;
  function strip(x:number,y:number,width:number,height:number,color:string){
   if(width<=0||height<=0)return;
   const layer=new View();
   layer.setBackgroundColor(color);
   layer.setBounds({x,y,width,height});
   mask.contentView.addChildView(layer);
  }
  // Native colors use ARGB. Paint even the blue outline *outside* the crop.
  const shade='#661f1f1c',line='#2f80ed';
  strip(0,0,bounds.width,top,shade);
  strip(0,bottom,bounds.width,bounds.height-bottom,shade);
  strip(0,top,left,area.height,shade);
  strip(right,top,bounds.width-right,area.height,shade);
  strip(left-2,top-2,area.width+4,2,line);
  strip(left-2,bottom,area.width+4,2,line);
  strip(left-2,top,2,area.height,line);
  strip(right,top,2,area.height,line);
  const box=thumbnailBox(bounds,area,bar);
  const preview=new ImageView();
  preview.setBackgroundColor('#ffffff');
  mask.contentView.addChildView(preview);
  mask.showInactive();
  return {window:mask,draw(stitch:ScrollStitcher){
   const small=stitch.thumbnail(box.width*3,box.height*3);
   const scale=Math.min(1,box.width/small.width,box.height/small.height);
   const width=Math.max(1,Math.round(small.width*scale)),height=Math.max(1,Math.round(small.height*scale));
   const image=nativeImage.createFromBitmap(small.data,{width:small.width,height:small.height});
   preview.setBounds({x:box.x+Math.floor((box.width-width)/2),y:box.y+Math.floor((box.height-height)/2),width,height});
   preview.setImage(image.resize({width,height,quality:'good'}));
  }};
 }catch(error){mask.destroy();throw error;}
}
