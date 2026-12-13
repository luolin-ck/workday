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

// Only the standalone remote window uses this policy. The local editor never
// shares a session, preload, proxy or navigation permission with Comfy Cloud.
export const CLOUD_URL='https://cloud.comfy.org/';
const cloudHosts=new Set([
 'cloud.comfy.org','api.comfy.org','cdn.comfy.org','comfy-hub-assets.comfy.org',
 'media.comfy.org','registry.comfy.org','storage.googleapis.com',
 'dreamboothy.firebaseapp.com','identitytoolkit.googleapis.com','securetoken.googleapis.com',
 'apis.google.com','challenges.cloudflare.com','www.gstatic.com','fonts.gstatic.com','fonts.googleapis.com'
]);
export function allowedCloudRequest(url:string,resourceType:string){
 try{
  const target=new URL(url);
  if(resourceType==='mainFrame')return target.origin==='https://cloud.comfy.org'&&target.protocol==='https:'&&!target.username&&!target.password;
  if(target.protocol==='blob:')return target.origin==='https://cloud.comfy.org';
  if(target.protocol==='data:')return ['image','font','media'].includes(resourceType);
  if(target.username||target.password||target.port)return false;
  if(target.protocol!=='https:'&&target.protocol!=='wss:')return false;
  return cloudHosts.has(target.hostname)||target.hostname.endsWith('.algolia.net');
 }catch{return false;}
}
export function cloudProxy(network:Exclude<import('../../shared/comfy').ComfyNetwork,{mode:'local'}>):Electron.ProxyConfig{
 return network.mode==='system'?{mode:'system'}:{mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+network.port};
}
