const accelerator='Command+Shift+A';

export function registerRegionShortcut(
 shortcuts:Pick<Electron.GlobalShortcut,'register'|'unregister'>,
 trigger:()=>void,platform:NodeJS.Platform,isolatedDir:string|undefined
){
 let registered=false,disposed=false;
 function ensure(){
  // Isolated Electron sessions must never steal the installed app's shortcut.
  if(disposed||isolatedDir||platform!=='darwin')return 'local';
  if(!registered){
   try{registered=shortcuts.register(accelerator,()=>{if(!disposed)trigger();});}
   catch{return 'unavailable';}
  }
  return registered?'global':'unavailable';
 }
 ensure();
 return {
  ensure,
  dispose(){
   if(disposed)return;
   disposed=true;
   if(registered)shortcuts.unregister(accelerator);
  }
 };
}
