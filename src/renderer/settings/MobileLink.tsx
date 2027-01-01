import {Button, Group, NativeSelect, TextInput} from '@mantine/core';
import {useEffect, useRef, useState} from 'react';
import type {MobileCommand, MobileStatus} from '../../shared/mobile';
import {Field, useAction, useApp} from '../shared/ui';

export function MobileLinkSettings(){
  const {state, call} = useApp();
  const [current, setCurrent] = useState<MobileStatus>();
  const [expanded, setExpanded] = useState(false);
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [requested, setRequested] = useState(false);
  const [projectId, setProject] = useState('');
  const [pair, setPair] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const {busy, run} = useAction(setError);
  const revision = useRef(0);
  const projects = state.projects.filter(p => !p.archived);
  const live = !!current?.enabled;
  const selected = projects.find(p => p.id === (current?.projectId ?? projectId));
  const account = current?.signedIn;
  const pending = current?.pending;

  function forget(){
    setPair('');
    setCopied(false);
  }
  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      const id = revision.current;
      const next = await call('mobile.link', {type:'state'}).catch(() => undefined);
      if(!mounted || id !== revision.current || !next)return;
      setCurrent(next);
      if(!next.enabled || next.pending)forget();
    };
    if(!busy)void refresh();
    const timer = live && !busy ? setInterval(() => void refresh(), expanded ? 1000 : 3000) : undefined;
    return () => { mounted = false; clearInterval(timer); };
  }, [call, busy, live, expanded]);
  useEffect(() => {
    if(!pair)return;
    const timer = setTimeout(forget,60000);
    return () => clearTimeout(timer);
  },[pair]);

  function send(input:MobileCommand){
    void run(async () => {
      revision.current++;
      if(input.type !== 'pairing')forget();
      if(input.type === 'verify' || input.type === 'pause')setCode('');
      const {pairing, ...next} = await call('mobile.link', input);
      setCurrent(next);
      if(input.type === 'code')setRequested(true);
      if(input.type === 'pause' || input.type === 'verify')setRequested(false);
      if(input.type === 'pause'){ setProject('');setExpanded(false); }
      if(pairing)setPair(pairing);
    });
  }
  const resetButton = <Button type="button" disabled={busy} onClick={() => send({type:'reset'})}>重置配对</Button>;
  return <article className="entry-card mobile-link">
    <div className="section-heading">
      <div><h2>贾维斯手机查询</h2>
        <p role="status" className="muted">
          {pending ? '有一台手机等待确认配对。' : current?.note ?? '正在检查本机状态…'}
        </p>
      </div>
      <div className="actions">
        <Button type="button" aria-expanded={expanded} disabled={!current || busy}
          onClick={() => {forget();setExpanded(!expanded);setCode('');setError('');}}>
          {expanded ? '收起' : live ? '管理配对' : '设置连接'}
        </Button>
        {account && <Button type="button" disabled={busy} onClick={() => send({type:'pause'})}>
          {live ? '暂停并退出' : '退出登录'}
        </Button>}
      </div>
    </div>
    {expanded && (!account ? <>
      <p>仅使用你信任的账号服务。邮箱首次验证后注册，登录后还需单独授权一个项目。</p>
      <Field label="账号服务地址">
        <TextInput type="url" placeholder="https://…" autoComplete="off" maxLength={512}
          disabled={busy} value={server} onChange={e => {setServer(e.currentTarget.value);setRequested(false);setCode('');}}/>
      </Field>
      <Field label="登录邮箱">
        <TextInput type="email" maxLength={254} autoComplete="off" disabled={busy}
          value={email} onChange={e => {setEmail(e.currentTarget.value);setRequested(false);setCode('');}}/>
      </Field>
      <p className="muted">验证登录会替换该账号原来的电脑连接，手机需重新配对。</p>
      <Group gap="xs" align="end">
        <TextInput aria-label="邮箱验证码" placeholder="6 位验证码" maxLength={6} inputMode="numeric"
          autoComplete="off" disabled={busy || !requested} value={code} onChange={e => setCode(e.currentTarget.value)}/>
        <Button type="button" disabled={busy || !server.trim() || !email.trim()}
          onClick={() => send({type:'code',server:server.trim(),email:email.trim()})}>
          {requested ? '重新发送' : '获取验证码'}
        </Button>
        <Button type="button" className="primary" disabled={busy || !requested || !/^\d{6}$/.test(code)}
          onClick={() => send({type:'verify',server:server.trim(),email:email.trim(),code})}>验证并登录</Button>
      </Group>
    </> : <>
      <p className="muted break">{current.email} · {current.server}</p>
      {live ? <p className="break">已授权项目　<strong>{selected?.name}</strong></p> : <Field label="允许手机读取的项目">
        <NativeSelect disabled={busy || live} value={selected?.id ?? ''}
          data={[{label:projects.length ? '选择一个项目' : '请先在项目页创建项目',value:''},
            ...projects.map(p => ({label:p.name,value:p.id}))]}
          onChange={e => setProject(e.currentTarget.value)}/>
      </Field>}
      <p>已配对手机可查项目名、统计及最多五条待办的标题、优先级、状态、日期和版本。不含备注或文件。</p>
      <p className="muted">本次授权在暂停或退出 WorkDay 后失效。收起窗口时查询仍可运行。</p>
      {!live ? <Button type="button" className="primary" disabled={busy || !selected}
        onClick={() => send({type:'enable',projectId})}>开启只读查询</Button> : pending ? <>
        <p>请核对手机上显示的六位数字。数字不同或不是你发起的申请，请拒绝。</p>
        <Group gap="xs" justify="space-between">
          <Group gap="xs">
            <strong aria-label="配对核对数字" className="mobile-pair-digits">{pending.digits}</strong>
            <Button type="button" disabled={busy} onClick={() => send({type:'reject',id:pending.id})}>拒绝配对</Button>
            <Button type="button" className="primary" disabled={busy}
              onClick={() => send({type:'approve',id:pending.id})}>批准配对</Button>
          </Group>
          {resetButton}
        </Group>
      </> : <>
        <p role="status">{current.pairingNote ?? '在手机上发起连接，核对数字后在这里批准配对。'}</p>
        <Group gap="xs">
          <Button type="button" disabled={busy} onClick={() => pair ? forget() : send({type:'pairing'})}>
            {pair ? '隐藏配对串' : '显示配对串'}
          </Button>
          {resetButton}
        </Group>
        <p className="muted">也可显示配对串，在自己的手机上手动配对。重置后旧配对立即失效。</p>
        {pair && <>
          <TextInput aria-label="本次配对串" value={pair} readOnly autoComplete="off" onFocus={e=>e.currentTarget.select()}/>
          <Group gap="xs">
            <Button type="button" onClick={async () => {
              try{ await navigator.clipboard.writeText(pair);setCopied(true); }
              catch{setError('请选中配对串手动复制。');}
            }}>{copied ? '已复制' : '复制配对串'}</Button>
            <p className="muted">一分钟后自动隐藏。复制后请留意剪贴板同步。</p>
          </Group>
        </>}
      </>}
    </>)}
    {error && <p role="alert" className="error">{error}</p>}
  </article>;
}
