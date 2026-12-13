import type {AppState} from '../../shared/types';
import {taskCalendarDate} from '../../shared/dates';
import type {Page} from './ui';
import {pages,pageLinks} from './navigation';

export type QuickResult =
  | {kind:'页面';id:Page;title:string;detail:string}
  | {kind:'项目'|'聊天'|'定时任务'|'工作流';id:string;title:string;detail:string}
  | {kind:'事项';id:string;title:string;detail:string;date:string};

const normalize = (text:string) => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
type Indexed = {item:QuickResult;title:string;metadata:string;updated:string};

// Build only while the chooser is open. Do not inspect messages, notes, graph
// contents or schedule prompts. Search metadata stays in this renderer.
export function quickIndex(state:AppState):Indexed[] {
  const projects = new Map(state.projects.filter(p=>!p.archived).map(p=>[p.id,p.name]));
  const scope = (id:string|null) => id ? projects.get(id) : '不在项目中';
  const rows:Indexed[] = [];
  const add = (item:QuickResult,updated='',aliases='')=>{
    rows.push({item,updated,title:normalize(item.title),metadata:normalize(item.detail+' '+aliases)});
  };
  for(const p of state.projects) if(!p.archived)
    add({id:p.id,kind:'项目',title:p.name,detail:'项目'},p.updatedAt);
  for(const c of state.conversations) {
    const name = scope(c.projectId);
    if(name&&!c.archived)add({id:c.id,kind:'聊天',title:c.title,detail:'聊天 · '+name},c.updatedAt);
  }
  for(const t of state.tasks) {
    const name = scope(t.projectId);
    if(!name||t.deletedAt)continue;
    const date = taskCalendarDate(t);
    add({id:t.id,kind:'事项',title:t.title,date,detail:[t.completed?'已完成':'待办',date,name].join(' · ')},t.updatedAt,'事项');
  }
  for(const s of state.schedules) {
    const name=scope(s.projectId);
    if(name)add({id:s.id,kind:'定时任务',title:s.name,detail:['计划',s.spec.time,name].join(' · ')},s.updatedAt,'定时任务');
  }
  for(const flow of state.comfyWorkflows??[]){
    const id=flow.ref.hash;
    add({id,kind:'工作流',title:flow.name,detail:'工作流 · '+(flow.builtin?'内置':id.slice(0,8))},'','ComfyUI');
  }
  rows.sort((a,b)=>a.updated>b.updated?-1:a.updated<b.updated?1:0);
  for(const id of pages){
    const {title=id,aliases=[]}=pageLinks[id];
    add({id,kind:'页面',title,detail:'页面'},'',aliases.join(' '));
  }
  return rows;
}

export function quickResults(source:AppState|Indexed[],query:string):QuickResult[]{
  const index=Array.isArray(source)?source:quickIndex(source);
  const text=normalize(query);
  if(!text)return index.map(row=>row.item);
  const terms=text.split(' ');
  // The index is already in recency order. Group by rank in a single pass.
  const exact:QuickResult[]=[],prefix:QuickResult[]=[],titles:QuickResult[]=[],details:QuickResult[]=[];
  for(const {item,title,metadata} of index){
    if(title===text||(item.kind==='页面'&&pageLinks[item.id].aliases?.some(alias=>normalize(alias)===text)))exact.push(item);
    else if(title.startsWith(text))prefix.push(item);
    else if(terms.every(term=>title.includes(term)))titles.push(item);
    else if(terms.every(term=>title.includes(term)||metadata.includes(term)))details.push(item);
  }
  return exact.concat(prefix,titles,details);
}
