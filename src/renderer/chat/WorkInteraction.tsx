import { ActionIcon, Button, TextInput } from '@mantine/core';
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

export function QueuedMessages({conversation,canSend}:{conversation:Conversation;canSend:boolean}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const entries=conversation.queuedMessages;
  if(!entries?.length)return null;
  return <section className="composer-queue" aria-label="待发送消息">
    <h4>待发送 <span>{entries.length}</span></h4>
    <ol>{entries.map((entry,index)=><li key={entry.id}>
      <div><span className="queued-text" title={entry.text}>{entry.text}</span>{entry.error&&<small>{entry.error}</small>}</div>
      {canSend&&index===0&&<Button type="button" size="compact-xs" variant="subtle" disabled={busy} onClick={()=>void run(()=>call('chat.sendQueued',{conversationId:conversation.id,inputId:entry.id}))}>发送队首</Button>}
      <ActionIcon type="button" variant="subtle" size="sm" aria-label={'撤回：'+entry.text} title="撤回" disabled={busy}
        onClick={()=>void run(()=>call('chat.dequeue',{conversationId:conversation.id,inputId:entry.id}))}><Icon name="x" size="xs"/></ActionIcon>
    </li>)}</ol>
  </section>;
}
