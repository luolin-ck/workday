import {useState} from 'react';
import {Button,NativeSelect,TextInput,Textarea} from '@mantine/core';
import {Confirm,Field,Modal,ProjectPicker,useApp} from '../shared/ui';
import type {Conversation,Knowledge,Project} from '../../shared/types';

function categoryLabel(doc:Knowledge){
  return doc.category??'未分类';
}

export function referenceResults(docs:Knowledge[],project:string,category:string,search:string){
  const scoped=docs.filter(doc=>project==='*'||(doc.projectId??'')===project);
  const categories=[...new Set(scoped.map(categoryLabel))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const selectedCategory=categories.includes(category)?category:'';
  const term=search.trim().toLowerCase();
  const list=scoped.filter(doc=>(!selectedCategory||categoryLabel(doc)===selectedCategory)&&
    (!term||[doc.name,categoryLabel(doc),doc.content].some(text=>text.toLowerCase().includes(term))))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  return {categories,selectedCategory,list};
}

export interface ReferenceProps {
  currentChat?:Conversation;
  onInsert?:(doc:Knowledge)=>void;
}
export function InsertReference({doc,currentChat,onInsert}:ReferenceProps & {doc:Knowledge}){
  const {state}=useApp();
  if(!onInsert||doc.removed||doc.projectId&&state.projects.some(p=>p.id===doc.projectId&&p.archived))return null;
  const same=currentChat&&currentChat.projectId===doc.projectId;
  return <Button type="button" size="compact-sm" variant="subtle" onClick={()=>onInsert(doc)}>
    {same?'插入当前对话':'在新聊天中引用'}
  </Button>;
}

function ReferenceEditor({doc,onClose,onSaved}:{
  doc:Knowledge;onClose:()=>void;onSaved:(id:string|null)=>void;
}){
  const {state,call}=useApp();
  const [name,setName]=useState(doc.name);
  const [content,setContent]=useState(doc.content);
  const [category,setCategory]=useState(doc.category??'');
  const affected=state.schedules.filter(s=>s.enabled&&s.context.knowledgeRefs.some(r=>r.id===doc.id)).length;
  return <Modal title="编辑资料" onClose={onClose} onSubmit={async()=>{
    const saved=await call('knowledge.save',{id:doc.id,expectedVersion:doc.version,name:name.trim(),projectId:doc.projectId,content,category:category.trim()||null});
    onSaved(saved.projectId);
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

function ReferenceBody({doc,project}: {doc:Knowledge;project?:Project}){
  const [open,setOpen]=useState(false);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{doc.name} <small>{project?.name??'不在项目中'}{project?.archived?' · 已归档':''} · {categoryLabel(doc)}</small></summary>
    {open&&<div className="reference-body">{doc.content}</div>}
  </details>;
}

export function References({docs,...props}:ReferenceProps & {docs:Knowledge[]}){
  const {state,call}=useApp();
  const [filter,setFilter]=useState('*');
  const [category,setCategory]=useState('');
  const [search,setSearch]=useState('');
  const [editing,setEditing]=useState<Knowledge|null>(null);
  const [removing,setRemoving]=useState<Knowledge|null>(null);
  const {list,categories,selectedCategory}=referenceResults(docs,filter,category,search);
  const showProject=(id:string|null)=>{setFilter(id??'');setCategory('');setSearch('');};
  return <section className="references">
      <div className="reference-toolbar">
        <NativeSelect aria-label="按项目筛选资料" value={filter} onChange={e=>{setFilter(e.currentTarget.value);setCategory('');}}>
          <option value="*">所有项目</option><option value="">不在项目中</option>
          {state.projects.filter(p=>!p.archived).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="按分类筛选资料" value={selectedCategory} onChange={e=>setCategory(e.currentTarget.value)}>
          <option value="">所有分类</option>
          {categories.map(name=><option key={name} value={name}>{name}</option>)}
        </NativeSelect>
        <TextInput aria-label="搜索资料" placeholder="搜索名称、正文或分类" value={search} onChange={e=>setSearch(e.currentTarget.value)}/>
      </div>
      <p className="muted">在对话中输入“保存到我的资料：…”或“导入资料”，保存后自动分类。</p>
      {list.map(doc=>{
        const project=state.projects.find(p=>p.id===doc.projectId);
        return <div className="reference-row" key={doc.id}>
          <ReferenceBody doc={doc} project={project}/>
          {!project?.archived&&<div className="actions">
            <InsertReference {...props} doc={doc}/>
            <Button size="compact-sm" variant="subtle" onClick={()=>setEditing(doc)}>编辑</Button>
            <Button size="compact-sm" variant="subtle" onClick={()=>setRemoving(doc)}>移除</Button>
          </div>}
        </div>;
      })}
      {!list.length&&<p className="muted">{docs.length ? '没有匹配的资料。' : '暂无资料。可从对话导入 Markdown 或 TXT 文件。'}</p>}
      {editing&&<ReferenceEditor doc={editing} onClose={()=>setEditing(null)} onSaved={showProject}/>}
      {removing&&<Confirm title="移除资料" submit="移除" onClose={()=>setRemoving(null)} onConfirm={async()=>{
        await call('knowledge.remove',{id:removing.id,expectedVersion:removing.version});
      }}>移除「{removing.name}」后，引用它的定时任务将暂停。</Confirm>}
  </section>;
}
