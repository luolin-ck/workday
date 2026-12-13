import {Button,TextInput} from '@mantine/core';
import {useState} from 'react';
import {Modal, useApp} from '../shared/ui';
import type {Project,Conversation} from '../../shared/types';
import './project-archive.css';

export type ArchivedItem={kind:'project';row:Project}|{kind:'chat';row:Conversation};
export function ProjectArchive({onClose,onRestored}:{onClose:()=>void;onRestored:(item:ArchivedItem)=>Promise<void>}) {
  const {state}=useApp();
  const [query,setQuery]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const projects=new Map(state.projects.map(p=>[p.id,p]));
  const items:ArchivedItem[]=[
    ...state.projects.filter(p=>p.archived).map(row=>({kind:'project' as const,row})),
    ...state.conversations.filter(c=>c.archived).map(row=>({kind:'chat' as const,row}))
  ];
  async function restore(item:ArchivedItem) {
    if(busy)return;
    setBusy(true);setError('');
    try{await onRestored(item);onClose();}
    catch(e){setError(e instanceof Error?e.message:'恢复失败，请重试。');}
    finally{setBusy(false);}
  }
  const results=items.filter(x=>(x.kind==='project'?x.row.name:x.row.title).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <Modal title="查看归档" onClose={onClose}>
    {!!items.length&&<TextInput data-autofocus aria-label="搜索归档" placeholder="搜索已归档的项目和聊天" value={query} onChange={e=>setQuery(e.currentTarget.value)}/>}
    {!results.length&&<p className="muted">{items.length?'未找到匹配项。':'暂无归档项目或聊天。'}</p>}
    {results.map(item=>{
      const name=item.kind==='project'?item.row.name:item.row.title;
      const parent=item.kind==='chat'&&item.row.projectId?projects.get(item.row.projectId):undefined;
      const detail=item.kind==='project'?'项目 · 恢复后定时任务仍保持暂停':'聊天 · '+(parent?.name??'不在项目中');
      return <div key={item.kind+item.row.id} className="archive-item">
        <div>{name}<small>{detail}{parent?.archived?' · 请先恢复所属项目':''}</small></div>
        <Button type="button" size="compact-sm" disabled={busy||parent?.archived} onClick={()=>void restore(item)} aria-label={'恢复 '+name}>恢复</Button>
      </div>;
    })}
    {error&&<p role="alert" className="error">{error}</p>}
  </Modal>;
}
