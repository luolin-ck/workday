import type {ContextOwner} from '../../shared/chat-context';
import type {ContextSelection,Task} from '../../shared/types';
import type {Call} from '../shared/ui';

export async function verifyConversation(call:Call,owner:ContextOwner,reference:{id:string;version:number;digest:string}) {
  const available=await call('context.conversations',{owner,query:'',id:reference.id});
  if(!available.some(c=>c.id===reference.id&&c.version===reference.version&&c.digest===reference.digest)){
    throw Error('对话内容已变化，请重新选择。');
  }
}

export function bindTaskScope(value:ContextSelection,homeDate:string|null):ContextSelection {
  if(!homeDate)return value;
  // A day summary is an explicit choice for a single date. Never carry it to another day.
  const calendarTasks=value.calendarTasks===true&&value.date===homeDate&&!value.taskIds.length;
  return {...value,date:homeDate,calendarTasks};
}

export function selectTask(value:ContextSelection,id:string,checked:boolean):ContextSelection {
  const taskIds=value.taskIds.filter(item=>item!==id);
  if(checked)taskIds.push(id);
  if(taskIds.length>100)throw Error('每次最多选择 100 项待办。');
  return {...value,taskIds,calendarTasks:false};
}

export function outOfScopeTask(value:ContextSelection,tasks:Task[],projectId:string|null) {
  return value.taskIds.some(id=>!tasks.some(task=>task.id===id&&!task.deletedAt&&task.projectId===projectId));
}
