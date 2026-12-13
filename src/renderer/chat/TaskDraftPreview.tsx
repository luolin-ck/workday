import {Button,Checkbox,NativeSelect,Textarea,TextInput,UnstyledButton} from '@mantine/core';
import {useState} from 'react';
import {taskCalendarDate} from '../../shared/dates';
import type {Task,TaskAction,TaskDraft,TaskPriority} from '../../shared/types';
import {Field,Modal,useAction,useApp} from '../shared/ui';

type DraftProps={draft:TaskDraft;readOnly:boolean;onSelectTasks?:()=>void};
const statusLabel={applied:'已应用',undone:'已撤销',discarded:'已放弃',needsConfirmation:'待重新确认',pending:'待确认'};
function fields(action:TaskAction,task?:Task){
  const values=action.type==='complete'?{}:action.type==='reschedule'?{date:action.date}:action;
  return {
    title:('title' in values?values.title:undefined)??task?.title??'',
    notes:('notes' in values?values.notes:undefined)??task?.notes??'',
    date:('date' in values?values.date:undefined)??task?.date??'',
    priority:('priority' in values?values.priority:undefined)??task?.priority??'P2'
  };
}

function TaskChange({action,task,comparing}:{action:TaskAction;task?:Task;comparing:boolean}) {
  const next=fields(action,task);
  const compare=(from:string|undefined,to:string)=>comparing&&from!==undefined&&from!==to?
    <><del>{from||'空'}</del> → {to||'空'}</>:to;
  const kind={create:'新增',update:'修改',reschedule:'改期',complete:action.type==='complete'&&action.completed?'完成':'恢复未完成'}[action.type];
  return <div className="draft-change">
    <strong>{kind} · {compare(task?.title,next.title||'待办已移除')}</strong>
    {action.type==='complete'?
      <span>{compare(task?(task.completed?'已完成':'未完成'):undefined,action.completed?'已完成':'未完成')}</span>:
      <span>{compare(task?.date,next.date)} · {compare(task?.priority,next.priority)}</span>}
    {(action.type==='create'||action.type==='update')&&action.notes!==undefined&&(action.notes||task?.notes)&&
      <span className="draft-notes">备注 · {compare(task?.notes,action.notes)}</span>}
  </div>;
}

function TaskActionEditor({action,task,onSave,onClose,excluded}:{excluded:number;action:TaskAction;task?:Task;onSave:(action:TaskAction)=>Promise<void>;onClose:()=>void}) {
  const [next,setNext]=useState(()=>fields(action,task));
  const [completed,setCompleted]=useState(action.type==='complete'&&action.completed);
  return <Modal title="编辑待办草案" onClose={onClose} submit="保存修改" onSubmit={async()=>{
    if(action.type==='complete')return onSave({...action,completed});
    const title=next.title.trim();
    if(!title)throw Error('请输入待办名称。');
    if(action.type==='create')return onSave({...action,...next,title});
    return onSave({type:'update',taskId:action.taskId,expectedVersion:action.expectedVersion,...next,title});
  }}>
    {action.type==='complete'?<Checkbox label={task?.title??'标记为完成'} checked={completed}
      description={completed?'保存后将标为已完成':'保存后将恢复未完成'}
      onChange={event=>setCompleted(event.currentTarget.checked)}/>:<>
      <Field label="待办名称">
        <TextInput required maxLength={300} value={next.title} onChange={event=>setNext({...next,title:event.currentTarget.value})}/>
      </Field>
      <Field label="计划日期">
        <TextInput required type="date" value={next.date} onChange={event=>setNext({...next,date:event.currentTarget.value})}/>
      </Field>
      <Field label="优先级">
        <NativeSelect value={next.priority} onChange={event=>setNext({...next,priority:event.currentTarget.value as TaskPriority})}
          data={['P0','P1','P2']}/>
      </Field>
      <Field label="备注">
        <Textarea rows={3} value={next.notes} onChange={event=>setNext({...next,notes:event.currentTarget.value})}/>
      </Field>
    </>}
    <p className="muted">保存只修改草案，确认应用后才会更新月历。{excluded>0&&'本次保存会移除已排除的 '+excluded+' 项。'}</p>
  </Modal>;
}

export function TaskDraftPreview(props:DraftProps) {
  return <TaskDraftBody {...props} key={props.draft.version}/>;
}

function TaskDraftBody({draft,readOnly,onSelectTasks}:DraftProps) {
  const {call,state,report,openBrowser,openDay}=useApp();
  const {busy,run}=useAction();
  const [editing,setEditing]=useState<number|null>(null);
  const [advanced,setAdvanced]=useState<string|null>(null);
  const [excluded,setExcluded]=useState(new Set<number>());
  const [confirmed,setConfirmed]=useState(false);
  const moved=draft.status==='needsConfirmation',applied=draft.status==='applied';
  const editable=!readOnly&&(draft.status==='pending'||moved);
  const projectId=state.conversations.find(chat=>chat.id===draft.conversationId)?.projectId??null;
  const tasks=draft.actions.map((a,i)=>state.tasks.find(t=>t.id===(applied?draft.appliedTaskIds[i]:a.type==='create'?undefined:a.taskId)));
  const stale=(a:TaskAction,i:number)=>a.type!=='create'&&(moved||!tasks[i]||tasks[i]?.deletedAt||
    tasks[i]?.projectId!==draft.projectId||tasks[i]?.version!==a.expectedVersion);
  const selected=draft.actions.filter((_,i)=>!excluded.has(i));
  const conflict=editable&&draft.actions.some((a,i)=>!excluded.has(i)&&stale(a,i));
  const ref={id:draft.id,expectedVersion:draft.version};
  const save=(actions:TaskAction[])=>call('drafts.save',{...ref,actions,...(moved?{confirmProject:confirmed}:{})});
  const editAction=editing===null?null:draft.actions[editing];
  return <div className="draft-card task-draft">
    <div className="section-heading">
      <h4>{openBrowser&&editable&&!moved&&!conflict?
        <UnstyledButton title="查看待办修改前后内容" onClick={()=>openBrowser({kind:'taskDraft',draftId:draft.id,version:draft.version})}>待办草案 · {draft.actions.length} 项</UnstyledButton>:
        <>待办草案 · {draft.actions.length} 项</>}</h4>
      <span className="tag">{statusLabel[draft.status]}</span>
    </div>
    {draft.actions.map((action,i)=>{
      const task=tasks[i],name=fields(action,task).title||'待办已移除',included=!excluded.has(i);
      return <div className="task-draft-row" key={i} data-excluded={!included}>
        {editable&&<Checkbox size="xs" aria-label={'纳入草案 '+name} checked={included} disabled={busy}
          onChange={event=>{
            const next=new Set(excluded);
            if(event.currentTarget.checked)next.delete(i);else next.add(i);
            setExcluded(next);
          }}/>}
        <TaskChange action={action} task={task} comparing={editable}/>
        {editable&&<Button type="button" variant="subtle" size="compact-xs" aria-label={'编辑待办 '+name}
          disabled={busy||!!stale(action,i)||!included||moved} onClick={()=>setEditing(i)}>编辑</Button>}
        {applied&&task&&!task.deletedAt&&<Button type="button" variant="subtle" size="compact-xs" aria-label={'查看待办 '+task.title}
          onClick={()=>openDay?.(taskCalendarDate(task),task.id)}>查看</Button>}
      </div>;
    })}
    {editable&&<>
      {moved&&<Checkbox className="check" label={'确认将新增待办归属到「'+(state.projects.find(p=>p.id===projectId)?.name??'不在项目中')+'」'}
         checked={confirmed} onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
      {conflict&&<p className="notice">原待办已修改或移出范围。可取消勾选失效项，或重新选择待办生成新草案。
        {onSelectTasks&&<Button type="button" size="compact-xs" variant="subtle" onClick={onSelectTasks}>重新选择待办</Button>}</p>}
      {!!excluded.size&&<p className="muted">已排除 {excluded.size} 项，应用时仅保留勾选项。</p>}
      <div className="actions">
        <Button type="button" className="primary" disabled={busy||conflict||!selected.length||(moved&&!confirmed)}
          onClick={()=>void run(async()=>{
            const target=moved||excluded.size?await save(selected.map(a=>moved&&a.type==='create'?{...a,projectId}:a)):draft;
            await call('drafts.apply',{id:draft.id,expectedVersion:target.version});
            report('已将 '+selected.length+' 项待办应用到月历。');
          })}>应用到月历</Button>
        <Button type="button" variant="subtle" disabled={busy} onClick={()=>void run(()=>call('drafts.discard',ref))}>放弃</Button>
        <Button type="button" variant="subtle" disabled={busy} onClick={()=>setAdvanced(JSON.stringify(selected,null,2))}>高级 · 编辑 JSON</Button>
      </div>
      {editing!==null&&editAction&&<TaskActionEditor excluded={excluded.size} action={editAction} task={tasks[editing]} onClose={()=>setEditing(null)}
        onSave={async action=>{
          const actions=draft.actions.map((a,i)=>i===editing?action:a).filter((_,i)=>!excluded.has(i));
          await save(actions);
        }}/>}
      {advanced!==null&&<Modal title="编辑并重新验证任务草案" wide onClose={()=>setAdvanced(null)} submit="验证并保存" onSubmit={async()=>{
        const actions:unknown=JSON.parse(advanced);
        if(!Array.isArray(actions))throw Error('JSON 顶层必须是 actions 数组。');
        await save(actions);
      }}>
        <p className="muted">可使用 create、update、complete 和 reschedule。保存后仅保留下面列出的操作，所有字段和任务范围会重新校验。</p>
        <Field label="actions JSON 数组"><Textarea className="code" rows={15} value={advanced} onChange={event=>setAdvanced(event.currentTarget.value)} spellCheck={false}/></Field>
        {moved&&<Checkbox className="check" required checked={confirmed} onChange={event=>setConfirmed(event.currentTarget.checked)} label="我已检查草案的项目归属与当前任务范围"/>}
      </Modal>}
    </>}
    {applied&&draft.canUndo&&!readOnly&&<div className="actions">
      <Button type="button" variant="subtle" disabled={busy} onClick={()=>void run(async()=>{
        await call('drafts.undo',ref);
        report('已撤销本次草案修改。');
      })}>撤销本次应用</Button>
    </div>}
  </div>;
}
