import { Button, Textarea, TextInput } from '@mantine/core';
import { useState } from 'react';
import type { DeliveryCommand, DeliveryView } from '../../shared/assistant-delivery';
import { Field, Modal, useAction, useApp } from '../shared/ui';

export function AssistantDraft({ initial, onClose }: { initial: DeliveryView; onClose: () => void }) {
  const {call} = useApp();
  const [view,setView] = useState(initial);
  const [organization,setOrganization] = useState(initial.organization);
  const [account,setAccount] = useState(initial.account);
  const [group,setGroup] = useState(initial.group);
  const [text,setText] = useState(initial.text);
  const [error,setError] = useState('');
  const [copied,setCopied] = useState(false);
  const {run,busy} = useAction(setError);
  const {runId,version:expectedVersion,status} = view;
  const dirty = organization!==view.organization || account!==view.account || group!==view.group || text!==view.text;
  const locked = busy || !['draft','ready','cancelled','notSent'].includes(status);
  const submit = (kind: DeliveryCommand['kind']) => run(async () => {
    const command: DeliveryCommand = kind === 'get' ? {kind,runId} :
      kind === 'save' ? {kind,runId,expectedVersion,organization,account,group,text} :
      kind === 'confirm' ? {kind,runId,expectedVersion,ticket:view.ticket} : {kind,runId,expectedVersion};
    const result = await call('schedules.delivery',command);
    setView(result);
    setOrganization(result.organization); setAccount(result.account); setGroup(result.group); setText(result.text);
    setCopied(false);
  });
  return <Modal title="群消息草稿" onClose={onClose} pending={busy} footerActions={<>
    {!locked && <Button disabled={!text.trim()} onClick={()=>void submit('save')}>保存草稿</Button>}
    {status==='ready' && !dirty && <>
      <Button disabled={busy} onClick={()=>void submit('cancel')}>取消发送</Button>
      <Button className="primary" disabled={busy || !view.ticket || !view.targetId} onClick={()=>void submit('confirm')}>确认发送一次</Button>
    </>}
    {status==='unknown' && <>
      <Button disabled={busy} onClick={()=>void submit('check')}>查询回执</Button>
      <Button disabled={busy} onClick={()=>void submit('markSent')}>已核实送达</Button>
      <Button disabled={busy} onClick={()=>void submit('markUnsent')}>已核实未送达</Button>
    </>}
    {status==='draft' && <Button className="primary" disabled={busy || !text.trim()} onClick={()=>void run(async()=>{
      await navigator.clipboard.writeText(text); setCopied(true);
    })}>{copied?'已复制':'复制正文'}</Button>}
  </>}>
    <div className="form-row">
      <Field label="组织"><TextInput disabled={locked} maxLength={100} value={organization} onChange={e=>setOrganization(e.target.value)} /></Field>
      <Field label="账号"><TextInput disabled={locked} maxLength={100} value={account} onChange={e=>setAccount(e.target.value)} /></Field>
    </div>
    <Field label="目标群"><TextInput disabled={locked} maxLength={100} value={group} onChange={e=>setGroup(e.target.value)} /></Field>
    <Field label="正文"><Textarea rows={5} value={text} maxLength={2000} readOnly={locked}
      onChange={e=>{setText(e.target.value);setCopied(false);}} /></Field>
    <p className="notice" role="status">{dirty ? '修改后请重新保存。' : [view.reason,view.channel,view.targetId,view.receiptId,
      view.expiresAt && '有效至 '+new Date(view.expiresAt).toLocaleTimeString()].filter(Boolean).join(' · ')}</p>
    {error && <p className="error" role="alert">{error}</p>}
  </Modal>;
}
