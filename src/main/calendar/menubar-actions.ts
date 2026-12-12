import {z} from 'zod';
import type {Operations} from '../../shared/api';
import type {Task} from '../../shared/types';
import {taskCalendarDate} from '../../shared/dates';
import {date,id,taskPriority,requireThat} from '../validation';

const identity={id,expectedVersion:z.number().int().positive().safe(),date};
const update=z.union([z.object({...identity,completed:z.boolean()}).strict(),z.object({...identity,priority:taskPriority}).strict()]);
export function parseMenubarTaskUpdate(value:unknown){
 const parsed=update.safeParse(value);
 requireThat(parsed.success,'事项更新参数无效');return parsed.data;
}
export function menubarTaskSave(tasks:Task[],request:ReturnType<typeof parseMenubarTaskUpdate>):Operations['tasks.save']['input']|null {
 const task=tasks.find(task=>task.id===request.id);
 requireThat(task&&!task.deletedAt,'事项已删除或不存在，请刷新后重试','CONFLICT');
 requireThat(task.version===request.expectedVersion,'事项已修改，请刷新后重试','CONFLICT');
 requireThat(taskCalendarDate(task)===request.date,'事项已移出所选日期，请刷新后重试','CONFLICT');
 if('completed' in request?request.completed===task.completed:request.priority===task.priority)return null;
 const {id,title,notes,date,dueDate,projectId,completed,priority,completedDate}=task;
 return {id,expectedVersion:request.expectedVersion,title,notes,date,dueDate,projectId,completed,priority,
  ...('completed' in request?{completed:request.completed}:{priority:request.priority,completedDate})};
}
