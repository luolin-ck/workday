import { ActionIcon, Button, Textarea, TextInput } from '@mantine/core';
import { useState } from 'react';
import type { WorkSession } from '../../shared/cowork';
import type { Conversation } from '../../shared/types';
import { Icon } from '../shared/icons';
import { useAction, useApp } from '../shared/ui';

export function WorkQuestion({workId,question}:{workId:string;question:NonNullable<WorkSession['question']>}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [answer,setAnswer]=useState('');
  const login=question.kind==='browser_login';
  const submit=(value:string)=>void run(()=>call('work.answer',{id:workId,questionId:question.id,answer:value.trim()}));
  return <div className="work-question" role="group" aria-label={login?'网页登录':'工作问询'} id={'work-question-'+workId} tabIndex={-1}>
    <p className="work-question-prompt"><Icon name={login?'globe':'info'} size="sm"/>{question.prompt}</p>
    {!!question.options.length&&<div className="work-question-options">
      {question.options.map(option=><Button key={option} type="button" size="compact-sm" variant="default" disabled={busy} onClick={()=>submit(option)}>{option}</Button>)}
    </div>}
    {question.allowText&&<form className="work-question-answer" onSubmit={e=>{e.preventDefault();if(answer.trim()&&!busy)submit(answer);}}>
      <TextInput aria-label="自填回答" placeholder={question.options.length?'或输入其他回答':'输入回答'} value={answer}
        maxLength={2000} disabled={busy} onChange={e=>setAnswer(e.currentTarget.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&(e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();}}/>
      <Button type="submit" size="compact-sm" disabled={busy||!answer.trim()}>提交回答</Button>
    </form>}
  </div>;
}

type RestoredDraft=NonNullable<Conversation['restoredDrafts']>[number];
export function QueuedMessages({conversation,canSend,onSendDraft}:{conversation:Conversation;canSend:boolean;onSendDraft?:(draft:RestoredDraft)=>Promise<void>}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [edit,setEdit]=useState<{id:string;original:string;text:string}|null>(null);
  const entries=conversation.queuedMessages;
  const drafts=conversation.restoredDrafts;
  if(!entries?.length&&!drafts?.length)return null;
  return <>{!!entries?.length&&<section className="composer-queue" aria-label="待发送消息">
    <h4>待发送 <span>{entries.length}</span></h4>
    <ol>{entries.map((entry,index)=><li key={entry.id}>
      <div><span className="queued-text" title={entry.text}>{entry.text}</span>{entry.error&&<small>{entry.error}</small>}</div>
      {canSend&&index===0&&<Button type="button" size="compact-xs" variant="subtle" disabled={busy} onClick={()=>void run(()=>call('chat.sendQueued',{conversationId:conversation.id,inputId:entry.id}))}>发送队首</Button>}
      <ActionIcon type="button" variant="subtle" size="sm" aria-label={'撤回：'+entry.text} title="撤回" disabled={busy}
        onClick={()=>void run(()=>call('chat.dequeue',{conversationId:conversation.id,inputId:entry.id}))}><Icon name="x" size="xs"/></ActionIcon>
    </li>)}</ol>
  </section>}
  {!!drafts?.length&&<section className="composer-queue" aria-label="恢复的草稿">
    <h4>恢复的草稿 <span>{drafts.length}</span></h4>
    <ol>{drafts.map(draft=><li key={draft.id}>
      {edit?.id===draft.id?<><div><Textarea aria-label="草稿文字" autoFocus autosize maxRows={3} maxLength={30000} value={edit.text}
        onChange={e=>setEdit({...edit,text:e.currentTarget.value})}/></div>
        <Button type="button" size="compact-xs" variant="subtle" disabled={busy||!edit.text.trim()} onClick={()=>void run(async()=>{
          await call('chat.editRestoredDraft',{conversationId:conversation.id,id:draft.id,expectedText:edit.original,text:edit.text});setEdit(null);
        })}>保存</Button>
        <Button type="button" size="compact-xs" variant="subtle" disabled={busy} onClick={()=>setEdit(null)}>取消</Button></>:<>
        <div><span className="queued-text" title={draft.text}>{draft.text}</span></div>
        <ActionIcon type="button" variant="subtle" size="sm" aria-label={'编辑草稿：'+draft.text} title="编辑草稿" disabled={busy}
          onClick={()=>setEdit({id:draft.id,original:draft.text,text:draft.text})}><Icon name="pencil" size="xs"/></ActionIcon>
        <ActionIcon type="button" variant="subtle" size="sm" aria-label={'发送草稿：'+draft.text} title={onSendDraft?'发送草稿':'选择可用模型后发送'} disabled={!canSend||!onSendDraft||busy}
          onClick={()=>void run(()=>onSendDraft!(draft))}><Icon name="arrow-up" size="xs"/></ActionIcon>
        <ActionIcon type="button" variant="subtle" size="sm" aria-label={'删除草稿：'+draft.text} title="删除草稿" disabled={busy}
          onClick={()=>void run(()=>call('chat.editRestoredDraft',{conversationId:conversation.id,id:draft.id,expectedText:draft.text,text:null}))}><Icon name="x" size="xs"/></ActionIcon>
      </>}
    </li>)}</ol>
  </section>}</>;
}
