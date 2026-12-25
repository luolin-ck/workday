import {Button} from '@mantine/core';
import {useEffect,useState,useSyncExternalStore} from 'react';
import {Modal} from '../shared/ui';
import {composerDrafts} from './composer-drafts';
import type {Conversation} from '../../shared/types';

export function DraftSwitcher({pendingKey,conversation,disabled,onRestore}:{pendingKey:string;conversation?:Conversation;disabled:boolean;onRestore:()=>void}) {
  const [show,setShow]=useState(false);
  const [deleting,setDeleting]=useState<string|null>(null);
  useSyncExternalStore(composerDrafts.subscribe,composerDrafts.version,composerDrafts.version);
  useEffect(()=>{void composerDrafts.recover();},[]);
  const drafts=composerDrafts.saved(pendingKey);
  const recovered=drafts.some(d=>d.recovered);
  return <>
    {composerDrafts.unavailable(pendingKey)&&<span className="muted" role="status">草稿未能安全保存，请在退出前复制文字。</span>}
    {!!drafts.length&&<Button variant="subtle" size="compact-xs" disabled={disabled} aria-haspopup="dialog" aria-expanded={show} onClick={()=>setShow(true)}>
      {recovered?'恢复草稿':'其他草稿'} · {drafts.length}
    </Button>}
    {show&&<Modal title="切换草稿" onClose={()=>{setShow(false);setDeleting(null);}}>
      <p className="muted">切换前会保留当前草稿。{recovered?'上次的草稿仅恢复文字，请核对模型、工作流和附件。':conversation?.continuity?'引用沿用当前对话的选择，退出后附件需重新添加。':'退出后只保留文字，附件和引用需重新添加。'}</p>
      {drafts.map(draft=><div key={draft.owner} className="task-scope-actions">
        <span>{draft.text.slice(0,140)||draft.context?.attachmentRefs?.[0]?.name||'已选上下文'}</span>
        {draft.recovered&&<Button size="compact-sm" variant="subtle" disabled={disabled} type="button" onClick={()=>{
          if(deleting!==draft.owner){setDeleting(draft.owner);return;}
          composerDrafts.discardRecovered(pendingKey,draft.owner);
          setDeleting(null);
          if(drafts.length===1)setShow(false);
        }}>{deleting===draft.owner?'确认删除':'删除'}</Button>}
        <Button size="compact-sm" disabled={disabled} type="button" onClick={()=>{
          composerDrafts.restore(pendingKey,draft.owner,conversation);
          setShow(false);setDeleting(null);
          onRestore();
        }}>打开草稿</Button>
      </div>)}
    </Modal>}
  </>;
}
