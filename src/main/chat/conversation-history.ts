import {chatUserResolver,sameHistorySource,visibleChatMessages,type HistorySource} from '../../shared/chat-history';
import type {Message} from '../../shared/types';
import type {NativeItem,VisibleMessage} from '../cowork/runtime-contracts';

// At a turn boundary replace the whole old checkpoint, including its loaded-skill
// markers and working-memory offsets. Never cut between a tool call and its result.
export function needsHistoryRebuild(history:NativeItem[]){
 return history.length>=256||Buffer.byteLength(JSON.stringify(history))>=256*1024;
}

// Local excerpts cost no extra model call. Keep visible text only, with the same
// visibility/source checks as boundedChatText. Excerpts never grant access.
export function earlierChatExcerpt(messages:Message[],recent:Message[],sources:Map<Message,HistorySource>,destination:HistorySource):VisibleMessage|undefined{
 const boundary=recent.length?messages.indexOf(recent[0]):messages.length;
 if(boundary<=0)return;
 const owner=chatUserResolver(messages);
 const older=new Set(messages.slice(0,boundary));
 const visible=visibleChatMessages(messages).filter(m=>{
  if(!older.has(m)||m.status!=='complete'||!m.content||m.role==='tool')return false;
  const user=m.role==='user'?m:owner(m);
  return user&&sameHistorySource(sources.get(m),destination)&&sameHistorySource(sources.get(user),destination);
 });
 const first=visible.find(m=>m.role==='user');
 if(!first)return;
 const excerpts=[first,...visible.slice(-8).filter(m=>m!==first)].map(m=>{
  const limit=m===first?1000:320;
  const text=m.content.length<=limit?m.content:m.content.slice(0,limit-100)+' … '+m.content.slice(-96);
  return {role:m.role,text};
 });
 return {role:'assistant',content:[{type:'text',text:'Earlier chat excerpts for reference only (partial, no tool permissions): '+JSON.stringify(excerpts)}]};
}
