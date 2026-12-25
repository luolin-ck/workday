import {Fragment,useState,type ReactNode} from 'react';
import {Button,TextInput,Textarea} from '@mantine/core';
import {Confirm,Field,Modal,ProjectPicker,useApp} from '../shared/ui';
import type {Conversation,Knowledge} from '../../shared/types';
import {ReadingLayout,type ReadingGroup} from './ReadingLayout';

function categoryLabel(doc:Knowledge){
  return doc.category??'未分类';
}

const editionTime=new Intl.DateTimeFormat('zh-CN',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});

function referenceDate(doc:Knowledge){
  return doc.projectSummary?doc.createdAt:doc.updatedAt;
}

export function referenceResults(docs:Knowledge[],search:string,projects:ReadonlyMap<string,string>){
  const term=search.trim().toLowerCase();
  return docs.filter(doc=>!term||[doc.name,categoryLabel(doc),doc.projectSummary?.projectName,projects.get(doc.projectId??''),doc.content]
    .some(text=>text?.toLowerCase().includes(term)))
    .sort((a,b)=>referenceDate(b).localeCompare(referenceDate(a)));
}

export interface ReferenceProps {
  currentChat?:Conversation;
  onInsert?:(doc:Knowledge)=>void;
}
export function InsertReference({doc,currentChat,onInsert}:ReferenceProps & {doc:Knowledge}){
  const {state}=useApp();
  if(!onInsert||doc.removed||doc.projectId&&!state.projects.some(p=>p.id===doc.projectId&&!p.archived))return null;
  const same=currentChat&&currentChat.projectId===doc.projectId;
  return <Button type="button" size="compact-sm" variant="subtle" onClick={()=>onInsert(doc)}>
    {same?'插入当前对话':'在新聊天中引用'}
  </Button>;
}

function ReferenceEditor({doc,onClose,onSaved}:{
  doc:Knowledge;onClose:()=>void;onSaved:(saved:Knowledge)=>void;
}){
  const {state,call}=useApp();
  const [name,setName]=useState(doc.name);
  const [content,setContent]=useState(doc.content);
  const [category,setCategory]=useState(doc.category??'');
  const affected=state.schedules.filter(s=>s.enabled&&s.context.knowledgeRefs.some(r=>r.id===doc.id)).length;
  return <Modal title="编辑资料" onClose={onClose} onSubmit={async()=>{
    const saved=await call('knowledge.save',{id:doc.id,expectedVersion:doc.version,name:name.trim(),projectId:doc.projectId,content,category:category.trim()||null});
    onSaved(saved);
  }}>
    <Field label="资料名称"><TextInput data-autofocus value={name} required maxLength={200} onChange={e=>setName(e.currentTarget.value)}/></Field>
    <div className="form-row">
      <Field label="所属项目"><ProjectPicker value={doc.projectId} onChange={()=>{}} disabled/></Field>
      <Field label="资料分类"><TextInput value={category} maxLength={80} placeholder="未分类" onChange={e=>setCategory(e.currentTarget.value)}/></Field>
    </div>
    <Field label="资料正文"><Textarea rows={9} required value={content} onChange={e=>setContent(e.currentTarget.value)}/></Field>
    {!!affected&&<p className="notice">修改后将暂停 {affected} 个引用该资料的计划，需重新绑定。</p>}
  </Modal>;
}

function SummaryEditor({doc,summary,onClose,onSaved}:{
  doc:Knowledge;summary:NonNullable<Knowledge['projectSummary']>;onClose:()=>void;onSaved:(saved:Knowledge)=>void;
}){
  const {call}=useApp();
  const [name,setName]=useState(doc.name);
  const [lead,setLead]=useState(summary.lead);
  const [sections,setSections]=useState(summary.sections);
  function change(index:number,field:'heading'|'body',value:string){
    setSections(items=>items.map((item,i)=>i===index?{...item,[field]:value}:item));
  }
  const clean=sections.map(({heading,body})=>({heading:heading.trim(),body:body.trim()}));
  const changed=name.trim()!==doc.name||lead.trim()!==summary.lead||
    clean.some(({heading,body},i)=>heading!==summary.sections[i].heading||body!==summary.sections[i].body);
  const complete=name.trim()&&lead.trim()&&clean.every(({heading,body})=>heading&&body);
  return <Modal title="纠正项目理解" wide onClose={onClose} submit="保存为新版" submitDisabled={!changed||!complete}
    onSubmit={async()=>{
      const saved=await call('knowledge.correctSummary',{
        id:doc.id,expectedVersion:doc.version,name:name.trim(),lead:lead.trim(),sections:clean
      });
      onSaved(saved);
    }}>
    <p className="muted correction-note">本次纠正只保存在本机，不会发送给模型。原文会保留。</p>
    <Field label="标题"><TextInput data-autofocus value={name} required maxLength={100} onChange={e=>setName(e.currentTarget.value)}/></Field>
    <Field label="导语"><Textarea autosize minRows={2} value={lead} required maxLength={600}
      onChange={e=>setLead(e.currentTarget.value.replace(/[\r\n]+/g,' '))}/></Field>
    {sections.map(({heading,body},i)=><Fragment key={i}>
      <Field label={`第 ${i+1} 节小标题`}><TextInput value={heading} required maxLength={100} onChange={e=>change(i,'heading',e.currentTarget.value)}/></Field>
      <Field label={`第 ${i+1} 节正文`}><Textarea autosize minRows={3} value={body} required maxLength={2000}
        onChange={e=>change(i,'body',e.currentTarget.value)}/></Field>
    </Fragment>)}
  </Modal>;
}

// Use the project ID to keep editions together across renames. Insertion order
// follows the newest matching document, while each byline keeps its old name.
function readingGroups(list:Knowledge[],names:Map<string,string>,actions:(doc:Knowledge)=>ReactNode){
  const groups=new Map<string,ReadingGroup>();
  for(const doc of list){
    const id=doc.projectId??'';
    const label=names.get(id)??'不在项目中';
    const summary=doc.projectSummary;
    const detail=summary?editionTime.format(new Date(doc.createdAt)):categoryLabel(doc);
    const group:ReadingGroup=groups.get(id)??{id,label,entries:[]};
    group.entries.push({
      id:doc.id,label:doc.name,title:doc.name,detail,
      article:summary,text:doc.content,actions:actions(doc),
      byline:summary?<>{summary.projectName} · Agent 的项目理解{summary.corrected&&' · 已纠正'} · <time dateTime={doc.createdAt}>{detail}</time></>:
        <>{label} · {detail}</>
    });
    groups.set(id,group);
  }
  return [...groups.values()];
}

export function References({docs,...props}:ReferenceProps & {docs:Knowledge[]}){
  const {state,call}=useApp();
  const [search,setSearch]=useState('');
  const [selected,setSelected]=useState<string>();
  const [editing,setEditing]=useState<Knowledge|null>(null);
  const [removing,setRemoving]=useState<Knowledge|null>(null);
  const projects=new Map(state.projects.map(p=>[p.id,p]));
  const names=new Map(state.projects.map(p=>[p.id,p.name]));
  for(const doc of docs){
    if(doc.projectId&&doc.projectSummary&&!names.has(doc.projectId))names.set(doc.projectId,doc.projectSummary.projectName);
  }
  const list=referenceResults(docs,search,names);
  function showSaved(saved:Knowledge){
    setSelected(saved.id);
    if(!referenceResults([saved],search,names).length)setSearch('');
  }
  function actions(doc:Knowledge){
    if(!doc.projectSummary&&doc.projectId&&projects.get(doc.projectId)?.archived)return null;
    return <div className="actions">
      {!doc.projectSummary&&<InsertReference {...props} doc={doc}/>}
      <Button size="compact-sm" variant="subtle" onClick={()=>setEditing(doc)}>{doc.projectSummary?'纠正':'编辑'}</Button>
      <Button size="compact-sm" variant="subtle" onClick={()=>setRemoving(doc)}>移除</Button>
    </div>;
  }

  return <section className="references">
      <ReadingLayout label="项目资料" groups={readingGroups(list,names,actions)} selected={selected} onSelect={setSelected}
        search={{label:'搜索资料',placeholder:'搜索项目和资料',value:search,onChange:setSearch}}
        empty={search.trim()?'没有匹配的资料':'Agent 会从对话中整理对项目的理解。你也可以从对话导入 Markdown 或 TXT 文件。'}/>
      <p className="muted reference-tip">{docs.some(doc=>doc.projectSummary)&&'纠正后会另存为新版，原文保留。'}在对话中输入「保存到我的资料」或「导入资料」可手动添加。</p>
      {editing?.projectSummary?<SummaryEditor doc={editing} summary={editing.projectSummary} onClose={()=>setEditing(null)} onSaved={showSaved}/>:
        editing&&<ReferenceEditor doc={editing} onClose={()=>setEditing(null)} onSaved={showSaved}/>}
      {removing&&<Confirm title="移除资料" submit="移除" onClose={()=>setRemoving(null)} onConfirm={async()=>{
        await call('knowledge.remove',{id:removing.id,expectedVersion:removing.version});
      }}>{removing.projectSummary?`只移除「${removing.name}」这一版，其他版本会保留。`:
        `移除「${removing.name}」后，引用它的定时任务将暂停。`}</Confirm>}
  </section>;
}
