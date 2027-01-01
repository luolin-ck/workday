import {DateTime} from 'luxon';
import {taskCalendarDate} from '../../shared/dates';
import type {Project} from '../../shared/types';
import type {Store} from '../storage/store';

export interface Answer {
  outcome:'success'|'partial'|'unsupported'|'failed';
  spoken:string;
  summary:string;
  evidence:string[];
}

function intent(text:string){
  const query=text.replace(/[\s，。！？,.!?]/gu,'').replace(/^贾维斯/,'').replace(/^(请)?(帮我)?(看看|查一下|查询|告诉我)?/,'');
  if(/^(今天|今日)(我)?(的|有|有哪些|还有哪些|有什么|还有什么)?(待办|任务|待办事项)(有哪些|是什么|还有哪些|怎么样|有多少|有几项|吗)?$/.test(query))return 'today';
  if(/^(项目|当前项目|这个项目)?(还|有|还有|有哪些|还有哪些|哪些|有什么)?(未完成|没完成|未办|没做完|待处理)(的)?(待办|事项|待办事项|任务)?(有哪些|有多少|有几项|吗)?$/.test(query))return 'open';
  if(/^(当前|这个)?(项目|待办|项目待办)?(的)?(进度|进展|概览|情况|状态|待办)(怎么样了?|如何|到哪了|有哪些|是什么|怎样|吗)?$/.test(query))return 'all';
}

const short=(text:string,size:number)=>{
  const chars=Array.from(text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ').trim());
  return chars.slice(0,size).join('')+(chars.length>size?'…':'');
};

export function answer(store:Store,project:Project,text:string):{reply:Answer;ids:string[]}{
  const scope=intent(text);
  if(!scope)return {ids:[],reply:{outcome:'unsupported',spoken:'目前只能查询获准项目的待办。',summary:'可以问项目进度、未完成的待办或今天的待办。仅凭待办无法判断能否上线。',evidence:[]}};
  const now=DateTime.local(), day=now.toISODate()!;
  const tasks=store.projectTasks(project.id).filter(t=>scope!=='today'||taskCalendarDate(t)===day);
  const pending=tasks.filter(t=>!t.completed);
  const count=tasks.length-pending.length;
  const label='「'+short(project.name,42)+'」'+(scope==='today'?'今天':'');
  const spoken=!tasks.length?label+'没有待办。':scope==='open'
    ?label+(pending.length?'还有 '+pending.length+' 项待办未完成。':'没有未完成的待办。')
    :label+'共 '+tasks.length+' 项待办，已完成 '+count+' 项，剩余 '+pending.length+' 项。';
  const sorted=(scope==='open'?pending:tasks).sort((a,b)=>Number(a.completed)-Number(b.completed)
    ||a.priority.localeCompare(b.priority)||(a.dueDate??'9999').localeCompare(b.dueDate??'9999')
    ||a.date.localeCompare(b.date));
  const sample=sorted.slice(0,5);
  const evidence=sample.map(t=>[
    t.priority,short(t.title,84),t.completed?'已完成':'未完成',
    t.completed?taskCalendarDate(t):t.dueDate?'截止 '+t.dueDate:'安排 '+t.date,
    '第'+t.version+'版'
  ].join(' · '));
  const summary='按电脑本地时间 '+now.toFormat('yyyy-MM-dd HH:mm')+' 核对。'
    +(sorted.length>sample.length?'按状态和优先级列出前 5 项。':'')
    +'统计仅反映待办状态。';
  return {ids:sample.map(t=>t.id),reply:{outcome:'success',spoken,summary,evidence}};
}
