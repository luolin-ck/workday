import {desktopCapturer,nativeImage,screen,systemPreferences,type Display,type NativeImage} from 'electron';
import type {ShotRect} from '../../shared/screenshots';
import {captureArea,fits} from './geometry';
import {SCROLL_LIMITS} from './stitch';

export class ScreenPermission extends Error {
 constructor(readonly reason:'denied'|'unavailable'){
  super(reason==='unavailable'?'已允许录屏，但未能读取画面。请重试截图。':'请在「录屏与系统录音」里允许 WorkDay 录制屏幕，才能截取画面。');
 }
}
function checkPermission(){
 if(process.platform!=='darwin')return;
 const status=systemPreferences.getMediaAccessStatus('screen');
 if(status==='restricted')throw Error('系统限制了屏幕录制，请联系设备管理员。');
 // Enumerating sources may itself open the system prompt. Do not do that
 // before an explicit enable action, including on a first-use shortcut.
 if(status!=='granted')throw new ScreenPermission('denied');
}
function unavailable(){
 return process.platform==='darwin'?new ScreenPermission('unavailable'):Error('系统未能读取屏幕，请重试。');
}

// Request access without requesting display images or audio.
export async function requestScreenAccess(){
 try{
  await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false});
 }catch{/* macOS may keep a previous decision. Show Settings in that case. */}
 return systemPreferences.getMediaAccessStatus('screen')==='granted';
}

// Electron images may carry a 2x representation. Keep the original pixels
// through cropping and stitching so screenshots remain sharp on Retina.
export function pixels(image:NativeImage):NativeImage{
 const scale=Math.max(1,...image.getScaleFactors());
 if(scale===1)return image;
 // Reimport a PNG with scale 1, so the image size and the bitmap agree.
 return nativeImage.createFromBuffer(image.toPNG({scaleFactor:scale}));
}
export async function desktopRegion(display:Display,area:ShotRect,scroll:boolean):Promise<NativeImage>{
 checkPermission();
 const {width,height}=display.bounds;
 const scale=Math.min(display.scaleFactor,Math.sqrt(32_000_000/(width*height)));
 const thumbnailSize={width:Math.round(width*scale),height:Math.round(height*scale)};
 let sources;
 try{sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize,fetchWindowIcons:false});}
 catch{checkPermission();throw unavailable();}
 checkPermission();
 const now=screen.getAllDisplays();
 const current=now.find(d=>d.id===display.id);
 if(!current||current.rotation!==display.rotation||current.scaleFactor!==display.scaleFactor||
    current.bounds.x!==display.bounds.x||current.bounds.y!==display.bounds.y||current.size.width!==width||current.size.height!==height)
   throw Error('显示器布局已变化，请重新截图。');
 const source=sources.find(s=>s.display_id===String(display.id))??
   (now.length===1&&sources.length===1&&!sources[0].display_id?sources[0]:undefined);
 if(!source||source.thumbnail.isEmpty())throw unavailable();
 const image=pixels(source.thumbnail);
 // Match the frozen frame's two rounded coordinate conversions. With a
 // fractional scale a direct display-to-selection crop can differ by 1 px.
 const work=captureArea(display.workArea,display.bounds,image.getSize());
 const crop=captureArea(area,display.workArea,work);
 crop.x+=work.x;
 crop.y+=work.y;
 if(!fits(crop)||(scroll&&(crop.width*crop.height>SCROLL_LIMITS.framePixels||crop.height>SCROLL_LIMITS.frameSide)))
  throw Error('截图区域过大，请重新框选较小区域。');
 const result=image.crop(crop);
 if(result.isEmpty())throw Error('未获得所选区域，请重试。');
 return result;
}
