import {useState} from 'react';
import {Icon} from '../shared/icons';
import {Button,NativeSelect,TextInput,Textarea} from '@mantine/core';
import {Confirm,Field,Modal,ProjectPicker,useApp} from '../shared/ui';
import type {Conversation,Knowledge} from '../../shared/types';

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

function ReferenceEditor({doc,projectId,onClose,onSaved}:{
  doc?:Knowledge;projectId:string|null;onClose:()=>void;onSaved:(id:string|null)=>void;
}){
  const {state,call}=useApp();
  const [project,setProject]=useState(projectId);
  const [name,setName]=useState(doc?.name??'');
  const [content,setContent]=useState(doc?.content??'');
  const affected=doc&&state.schedules.filter(s=>s.enabled&&s.context.knowledgeRefs.some(r=>r.id===doc.id)).length;
  return <Modal title={doc?'编辑资料':'新建资料'} onClose={onClose} onSubmit={async()=>{
    const saved=await call('knowledge.save',{...(doc?{id:doc.id,expectedVersion:doc.version}:{}),name:name.trim(),projectId:project,content});
    onSaved(saved.projectId);
  }}>
    <Field label="资料名称"><TextInput data-autofocus value={name} required maxLength={200} onChange={e=>setName(e.currentTarget.value)}/></Field>
    <Field label="所属项目"><ProjectPicker value={project} onChange={setProject} disabled={!!doc}/></Field>
    <Field label="资料正文"><Textarea rows={9} required value={content} maxLength={1000000} onChange={e=>setContent(e.currentTarget.value)}/></Field>
    {!!affected&&<p className="notice">修改后将暂停 {affected} 个引用该资料的计划，需重新绑定。</p>}
  </Modal>;
}

export function References(props:ReferenceProps){
  const {state,call}=useApp();
  const [open,setOpen]=useState(true);
  const [filter,setFilter]=useState('*');
  const [search,setSearch]=useState('');
  const [editing,setEditing]=useState<Knowledge|true|null>(null);
  const [removing,setRemoving]=useState<Knowledge|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const automated=new Set(state.distillations?.map(e=>e.id));
  const docs=(state.knowledge??[]).filter(k=>!automated.has(k.id)&&!k.removed);
  const current=filter==='*'?props.currentChat?.projectId??null:filter||null;
  const label=current?state.projects.find(p=>p.id===current)?.name:'不在项目中';
  const list=open?docs.filter(k=>(filter==='*'||(k.projectId??'')===filter)&&
    (!search.trim()||(k.name+' '+k.content).toLowerCase().includes(search.trim().toLowerCase())))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)):[];
  const showProject=(id:string|null)=>{setFilter(id??'');setSearch('');};
  async function importDoc(){
    setBusy(true);setError('');
    try{const doc=await call('knowledge.import',{projectId:current});if(doc)showProject(doc.projectId);}
    catch(e){setError(e instanceof Error?e.message:'导入失败，请重试。');}
    finally{setBusy(false);}
  }
  return <section className="references">
    <Button className="reference-toggle" size="compact-sm" variant="subtle" aria-expanded={open} onClick={()=>setOpen(!open)}>
      我的资料 <span>{docs.length}</span><Icon name="chevron-right" size="sm" />
    </Button>
    {open&&<>
      <div className="reference-toolbar">
        <NativeSelect aria-label="按项目筛选资料" value={filter} onChange={e=>setFilter(e.currentTarget.value)}>
          <option value="*">所有项目</option><option value="">不在项目中</option>
          {state.projects.filter(p=>!p.archived).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
        <TextInput aria-label="搜索资料" placeholder="搜索名称或正文" value={search} onChange={e=>setSearch(e.currentTarget.value)}/>
        <Button className="primary" onClick={()=>setEditing(true)}><Icon name="plus" size="sm" />新建资料</Button>
        <Button loading={busy} onClick={()=>void importDoc()}>导入文件</Button>
      </div>
      <p className="muted">导入至「{label}」 · Markdown 或 TXT，最大 1 MB</p>
      {error&&<p className="error" role="alert">{error}</p>}
      {list.map(doc=>{
        const project=state.projects.find(p=>p.id===doc.projectId);
        return <div className="reference-row" key={doc.id}>
          <details><summary>{doc.name} <small>{project?.name??'不在项目中'}{project?.archived?' · 已归档':''}</small></summary>
            <div className="reference-body">{doc.content}</div>
          </details>
          {!project?.archived&&<div className="actions">
            <InsertReference {...props} doc={doc}/>
            <Button size="compact-sm" variant="subtle" onClick={()=>setEditing(doc)}>编辑</Button>
            <Button size="compact-sm" variant="subtle" onClick={()=>setRemoving(doc)}>移除</Button>
          </div>}
        </div>;
      })}
      {!list.length&&<p className="muted">{docs.length ? '没有匹配的资料。' : '新建或导入资料后，可以在对话中直接引用。'}</p>}
      {editing&&<ReferenceEditor doc={editing===true?undefined:editing} projectId={editing===true?current:editing.projectId} onClose={()=>setEditing(null)} onSaved={showProject}/>}
      {removing&&<Confirm title="移除资料" submit="移除" onClose={()=>setRemoving(null)} onConfirm={async()=>{
        await call('knowledge.remove',{id:removing.id,expectedVersion:removing.version});
      }}>移除「{removing.name}」后，引用它的定时任务将暂停。</Confirm>}
    </>}
  </section>;
}
