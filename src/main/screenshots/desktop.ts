import {desktopCapturer,nativeImage,screen,systemPreferences,type Display,type NativeImage} from 'electron';
import type {ShotRect} from '../../shared/screenshots';
import {captureArea,fits} from './geometry';
import {SCROLL_LIMITS} from './stitch';

export class ScreenPermission extends Error {
 constructor(){super('请在「隐私与安全性 → 屏幕与系统音频录制」中允许 WorkDay 录制屏幕，然后重新打开应用。窗口、网页和对话长截图无需此权限。');}
}
export function checkPermission(afterCapture=false){
 if(process.platform!=='darwin')return;
 const status=systemPreferences.getMediaAccessStatus('screen');
 if(status==='denied'||status==='restricted'||(afterCapture&&status!=='granted'))throw new ScreenPermission();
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
 catch{checkPermission(true);throw Error('系统未能读取屏幕，请检查屏幕录制权限。');}
 checkPermission(true);
 const now=screen.getAllDisplays();
 const current=now.find(d=>d.id===display.id);
 if(!current||current.rotation!==display.rotation||current.scaleFactor!==display.scaleFactor||
    current.bounds.x!==display.bounds.x||current.bounds.y!==display.bounds.y||current.size.width!==width||current.size.height!==height)
   throw Error('显示器布局已变化，请重新截图。');
 const source=sources.find(s=>s.display_id===String(display.id))??
   (now.length===1&&sources.length===1&&!sources[0].display_id?sources[0]:undefined);
 if(!source||source.thumbnail.isEmpty())throw Error('没有找到所选显示器的画面，请检查屏幕录制权限。');
 const image=pixels(source.thumbnail);
 const crop=captureArea(area,display.bounds,image.getSize());
 if(!fits(crop)||(scroll&&(crop.width*crop.height>SCROLL_LIMITS.framePixels||crop.height>SCROLL_LIMITS.frameSide)))
  throw Error('截图区域过大，请重新框选较小区域。');
 const result=image.crop(crop);
 if(result.isEmpty())throw Error('未获得所选区域，请重试。');
 return result;
}
