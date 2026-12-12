import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {requireThat} from '../validation';
import type {Store,Table} from './store';

// Historical name retained for callers. Migration must never erase a conversation
// because its old engine is absent. Only private, unusable continuation IDs leave backups.
export function filterLegacyChatBackup(rows:Record<Table,any[]>,_images?:Record<string,any>):void {
 rows.conversations=rows.conversations.map(row=>{const {codexThread,...safe}=row;return safe;});
}
const journalId='legacy-chat-cleanup-media-v1';
async function directory(file:string){try{const st=await fs.lstat(file);requireThat(st.isDirectory()&&!st.isSymbolicLink(),'媒体恢复路径无效','SECURITY');return true;}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}}
export async function clearLegacyChats(store:Store,directoryPath:string):Promise<void>{
 const saved=store.get<{jobs:{id:string;owner:string|null}[]}>('settings',journalId);
 if(!saved)return;
 requireThat(Array.isArray(saved.jobs)&&saved.jobs.every(j=>z.string().uuid().safeParse(j.id).success&&(j.owner===null||z.string().uuid().safeParse(j.owner).success)),'旧媒体恢复记录无效','STORAGE');
 const root=path.join(await fs.realpath(directoryPath),'image-jobs');
 const unresolved:{id:string;owner:string|null;reason:string}[]=[];
 if(await directory(root))for(const job of saved.jobs){
  const retired=path.join(root,'.legacy-'+job.id),active=path.join(root,job.id);
  if(!await directory(retired))continue;
  const owners=store.list<any>('messages').filter(m=>m.imageJobId===job.id||m.media?.some((v:any)=>v.jobId===job.id)).map(m=>m.conversationId);
  const owner=job.owner??owners[0];
  if(!owner||!store.get('conversations',owner)||owners.some(id=>id!==owner)){unresolved.push({...job,reason:'无法确认归属，已保留媒体目录'});continue;}
  if(await directory(active)){unresolved.push({...job,reason:'原路径和恢复目录同时存在，已保留两份文件'});continue;}
  await fs.rename(retired,active);
 }
 await store.transaction(()=>{store.remove('settings',journalId);if(unresolved.length)store.put('settings',{id:'legacy-media-recovery',jobs:unresolved});});
}
