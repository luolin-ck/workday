import type {ComfyViewport} from '../../shared/comfy';

export const COMFY_URL='http://127.0.0.1:8188';
export function allowedCanvasURL(url:string){
 try{
  const target=new URL(url);
  if(target.username||target.password)return false;
  return target.origin===COMFY_URL||target.origin==='ws://127.0.0.1:8188';
 }catch{return false;}
}
export function comfyBounds(rect:ComfyViewport,zoom:number,width:number,height:number){
 const x=Math.ceil(rect.x*zoom),y=Math.ceil(rect.y*zoom);
 const right=Math.min(width,Math.floor((rect.x+rect.width)*zoom));
 const bottom=Math.min(height,Math.floor((rect.y+rect.height)*zoom));
 return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
}
