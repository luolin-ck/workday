import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {installedBundle,refreshInstalledRegistration} from '../updates/swap';

// Only supplied to the screenshot controller for the installed app. Never
// accept a service, bundle identifier or command arguments from the renderer.
export function installedScreenRepair(appPath:string,appBundle?:string){
 const live=installedBundle(appPath);
 if(!live||live!==appBundle)return;
 return {
  refresh:()=>refreshInstalledRegistration(live),
  async reset(){
   await promisify(execFile)('/usr/bin/tccutil',['reset','ScreenCapture','local.workday.desktop'],{timeout:5000});
  }
 };
}
