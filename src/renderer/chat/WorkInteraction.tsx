import { ActionIcon, Button, Textarea, TextInput, UnstyledButton } from '@mantine/core';
import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkSession } from '../../shared/cowork';
import type { Conversation } from '../../shared/types';
import { Icon } from '../shared/icons';
import { Hint, useAction, useApp, type Call } from '../shared/ui';

export function WorkControls({work,hasText,busy,onQueue,onControl}:{
  work:WorkSession;hasText:boolean;busy:boolean;onQueue:()=>void;
  onControl:(action:'work.resume'|'work.stop')=>void;
}) {
  const question=work.status==='waiting_user' ? work.question : undefined;
  const resume=work.status!=='running'&&!question;
  const primary=hasText?'排队发送':resume?'继续生成':'停止';
  const {state}=useApp();
  const describe=(ref:WorkSession['model'])=>ref.modelId+' · '+(state.sources.find(source=>source.id===ref.sourceId)?.name??'模型源已移除');
  const participants=work.opponent?'模型 A · '+describe(work.model)+'\n模型 B · '+describe(work.opponent):work.model.modelId;
  const hint=hasText?(question?'排队发送（Enter）':'排队发送（Enter） · 直接引导（⌘ / Ctrl + Enter）'):primary;
  return <div className="composer-model-controls">
    <span className="work-model" title={participants}>
      <Icon name="layers" size="sidebar"/><span>{work.model.modelId}</span>
      {work.opponent&&<><span aria-hidden="true">×</span><span>{work.opponent.modelId}</span></>}
    </span>
    <Hint position="top-end" label={hint}><span className="hint-target">
      <ActionIcon key={primary} type="button" className="primary send" aria-label={primary} disabled={busy}
        onClick={hasText?onQueue:()=>onControl(resume?'work.resume':'work.stop')}>
        {busy?<Icon name="loader-circle"/>:hasText?<Icon name="arrow-up"/>:resume?<Icon name="arrow-right"/>:<span className="stop-square" aria-hidden="true"/>}
      </ActionIcon>
    </span></Hint>
  </div>;
}

const correctionPrefix='纠正：';
type GoalEdit=Pick<WorkSession,'id'|'revision'|'epoch'>&{inputId:string;wasRunning:boolean};

function assertPausedGoal(snapshot:WorkSession,edit:GoalEdit) {
  if(snapshot.id!==edit.id||snapshot.epoch!==edit.epoch||snapshot.status!=='paused'||
    snapshot.revision!==edit.revision||snapshot.alignment?.revision!==edit.revision)
    throw Error('目标已变化，请查看最新回复。');
}

export async function beginGoalEdit(call:Call,work:WorkSession):Promise<GoalEdit> {
  const {id,revision,epoch}=work;
  const edit={id,revision,epoch,inputId:crypto.randomUUID(),wasRunning:work.status==='running'};
  const current=edit.wasRunning?await call('work.pause',{id}):work;
  assertPausedGoal(current,edit);
  return edit;
}

export async function finishGoalEdit(call:Call,edit:GoalEdit,correction?:string) {
  if(!edit.wasRunning&&!correction)return;
  const {id,inputId}=edit;
  // A different window may have resumed or redirected this task while the editor was open.
  assertPausedGoal(await call('work.get',{id}),edit);
  if(correction){
    const updated=await call('work.steer',{id,inputId,text:correctionPrefix+correction.trim()});
    if(updated.status!=='paused'||updated.revision!==edit.revision+1||updated.epoch!==edit.epoch)
      throw Error('目标已变化，请查看最新回复。');
  }
  await call('work.resume',{id});
}

function GoalEditor({busy,onSubmit,onCancel}:{busy:boolean;onSubmit:(text:string)=>void;onCancel:()=>void}) {
  const [value,setValue]=useState('');
  return <form className="work-question-answer" onSubmit={event=>{
    event.preventDefault();
    if(!busy&&value.trim())onSubmit(value.trim());
  }}>
    <TextInput autoFocus aria-label="纠正目标" placeholder="哪里需要调整？" maxLength={2000-correctionPrefix.length}
      value={value} disabled={busy} onChange={event=>setValue(event.currentTarget.value)}
      onKeyDown={event=>{
        if(event.nativeEvent.isComposing||event.keyCode===229){if(event.key==='Enter')event.preventDefault();return;}
        if(event.key==='Escape'&&!busy){event.preventDefault();event.stopPropagation();onCancel();}
      }}/>
    <Button type="button" size="compact-sm" variant="default" disabled={busy} onClick={onCancel}>取消</Button>
    <Button type="submit" size="compact-sm" disabled={busy||!value.trim()}>更新目标</Button>
  </form>;
}

export function WorkGoal({work,archived}:{work:WorkSession;archived?:boolean}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [edit,setEdit]=useState<GoalEdit>();
  const goal=work.alignment;
  if(!goal||goal.revision!==work.revision)return null;
  const canEdit=!archived&&(work.status==='running'||work.status==='paused');
  const editing=edit&&work.status==='paused'&&work.epoch===edit.epoch&&goal.revision===edit.revision;
  function finish(text?:string) {
    if(!edit||!editing||!canEdit)return;
    void run(async()=>{await finishGoalEdit(call,edit,text);setEdit(undefined);});
  }
  return <details className="turn-activity work-goal" open={work.status!=='completed'}>
    <summary><Icon name="square-check" size="md"/><span>本次目标</span><Icon name="chevron-right" size="xs" className="activity-chevron"/></summary>
    <div className="work-goal-body">
      <div className="work-goal-result">{goal.summary}</div>
      {!!goal.constraints.length&&<div>约束　{goal.constraints.join(' · ')}</div>}
      {!!goal.criteria.length&&<div>验收　{goal.criteria.join(' · ')}</div>}
      {goal.assumption&&<div>我暂时按「{goal.assumption}」理解。</div>}
      {canEdit&&(editing?<GoalEditor busy={busy} onSubmit={finish} onCancel={()=>finish()}/>:
        <UnstyledButton type="button" className="work-goal-edit" disabled={busy}
          onClick={()=>void run(async()=>setEdit(await beginGoalEdit(call,work)))}>纠正</UnstyledButton>)}
    </div>
  </details>;
}

export function WorkQuestion({workId,question}:{workId:string;question:NonNullable<WorkSession['question']>}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [answer,setAnswer]=useState('');
  const [correcting,setCorrecting]=useState(false);
  const login=question.kind==='browser_login';
  const submit=(value:string)=>void run(()=>call('work.answer',{id:workId,questionId:question.id,answer:value.trim()}));
  if(question.kind==='goal_confirm')return <div className="work-goal-question" role="group" aria-label={question.prompt}>
    {correcting?<GoalEditor busy={busy} onCancel={()=>setCorrecting(false)} onSubmit={value=>submit(correctionPrefix+value)}/>:
      <div className="work-question-options">
        {question.options.includes('按这个做')&&<Button type="button" size="compact-sm" disabled={busy} onClick={()=>submit('按这个做')}>按这个做</Button>}
        <Button type="button" variant="default" size="compact-sm" disabled={busy} onClick={()=>setCorrecting(true)}>纠正</Button>
      </div>}
  </div>;
  return <div className="work-question" role="group" aria-label={login?'网页登录':question.kind==='goal_clarify'?'目标澄清':'工作问询'}>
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
export function QueuedMessages({conversation,canSend,steerWorkId,onSendDraft}:{conversation:Conversation;canSend:boolean;steerWorkId?:string;onSendDraft?:(draft:RestoredDraft)=>Promise<void>}) {
  const {call}=useApp();
  const {busy,run}=useAction();
  const [edit,setEdit]=useState<{id:string;original:string;text:string}|null>(null);
  const entries=conversation.queuedMessages;
  const drafts=conversation.restoredDrafts;
  const list=useRef<HTMLOListElement>(null);
  const tail=entries?.at(-1)?.id;
  const previous=useRef(entries);
  useLayoutEffect(()=>{
    if(list.current&&tail&&!previous.current?.some(entry=>entry.id===tail))list.current.scrollTop=list.current.scrollHeight;
    previous.current=entries;
  },[entries,tail]);
  if(!entries?.length&&!drafts?.length)return null;
  return <>{!!entries?.length&&<section className="composer-queue" aria-label="待发送消息">
    <h4>待发送 <span>{entries.length}</span></h4>
    <ol ref={list}>{entries.map((entry,index)=><li key={entry.id}>
      <div><span className="queued-text" title={entry.text}>{entry.text}</span>{entry.error&&<small>{entry.error}</small>}</div>
      {steerWorkId&&<UnstyledButton type="button" className="queue-steer" aria-label={'引导：'+entry.text}
        title="将这条消息交给当前任务，不再排队发送" disabled={busy}
        onClick={()=>void run(()=>call('chat.steerQueued',{conversationId:conversation.id,workId:steerWorkId,inputId:entry.id}))}>引导</UnstyledButton>}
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
