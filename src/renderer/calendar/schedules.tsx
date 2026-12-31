import { ActionIcon, Button, Menu, NativeSelect, Switch, TextInput, Textarea } from '@mantine/core';
import { Icon, type IconName } from '../shared/icons';
import { AssistantDraft } from './AssistantDraft';
import type { DeliveryView } from '../../shared/assistant-delivery';
import { CatalogListItem } from '../shared/CatalogListItem';
import { useMemo, useRef, useState } from 'react';
import { isDebateHarness } from '../../shared/cowork';
import { DebateModels, validDebateModels } from '../harness/DebateModels';
import { sameScheduleBinding } from '../../shared/schedule-edit';
import { McpManager } from '../plugin/plugins';
import { emptyContext, type Schedule, type ScheduleRun, type ScheduleSpec } from '../../shared/types';
import { hasRetiredBinding, isRetiredModel, RETIRED_WORKFLOW_NOTICE } from '../../shared/retired-workflow';
import { Confirm, InputError, ContextEditor, Empty, Field, Hint, localDate, Modal, ModelPicker, ProjectPicker, useAction, useApp } from '../shared/ui';
import { currentSelection, HarnessPicker } from '../harness/HarnessPicker';
function scheduleReceipt(s: Schedule) {
  if (s.enabled && s.nextRunAt) return `下次执行 ${new Date(s.nextRunAt).toLocaleString('zh-CN',{timeZone:s.spec.timezone,hour12:false})}（${s.spec.timezone}）`;
  return [statusText[s.status], s.pauseReason].filter(Boolean).join(' · ');
}
function ScheduleEditor({ schedule: initial, assistantMode, onClose, onSaved }: {
  schedule?: Schedule;
  assistantMode?: boolean;
  onClose: () => void;
  onSaved: (saved: Schedule, trial?: boolean) => void;
}) {
  const { state, call } = useApp();
  const [schedule, setSchedule] = useState(initial);
  const [managing, setManaging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [grantError, setGrantError] = useState('');
  const locked = useRef(false);
  const assistant = assistantMode || !!schedule?.assistant;
  const [name, setName] = useState(schedule?.name ?? (assistant ? '项目晨报' : ''));
  const [prompt, setPrompt] = useState(schedule?.prompt ?? (assistant ? '列出三件最重要的事、阻塞和待决定事项。' : ''));
  const projects = state.projects.filter(p => !p.archived);
  const [projectId, setProjectId] = useState(schedule?.projectId ?? (assistant && projects.length === 1 ? projects[0].id : null));
  const [ai, setAi] = useState(schedule?.assistant?.ai ?? false);
  const [page, setPage] = useState(schedule?.assistant?.page ?? '');
  const repository = projects.find(p => p.id === projectId)?.repository;
  const [repo, setRepo] = useState(schedule?.assistant?.repository);
  // An old binding must never inherit the current defaults simply by opening the editor.
  const retired = hasRetiredBinding(schedule);
  const [model, setModel] = useState(retired ? null : schedule?.model ?? state.defaultModel);
  const [chosenHarness, setHarness] = useState(retired ? null : schedule?.harness ?? state.defaultHarness ?? null);
  const harness = currentSelection(state.harnesses, chosenHarness, schedule?.harness);
  const debate = !assistant && isDebateHarness(harness);
  const [opponent, setOpponent] = useState(retired ? null : schedule?.opponent ?? null);
  const needsBinding = retired && (!model || !harness || (debate && !validDebateModels(state.sources, model, opponent)));
  const [context, setContext] = useState(() => schedule?.context ?? emptyContext());
  const [kind, setKind] = useState<ScheduleSpec['kind']>(schedule?.spec.kind ?? 'daily');
  const [date, setDate] = useState(schedule?.spec.kind === 'once' ? schedule.spec.date : localDate());
  const [startDate, setStartDate] = useState(schedule?.spec.kind === 'biweekly' ? schedule.spec.startDate : localDate());
  const [time, setTime] = useState(schedule?.spec.time ?? '09:00');
  const [timezone, setTimezone] = useState(schedule?.spec.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [weekday, setWeekday] = useState(schedule?.spec.kind === 'weekly' ? schedule.spec.weekday : 1);
  const spec: ScheduleSpec = kind === 'once' ? { kind, date, time, timezone } : kind === 'weekly' ? { kind, weekday, time, timezone } : kind === 'biweekly' ? { kind, startDate, time, timezone } : { kind, time, timezone };
  const fields = { name: name.trim(), prompt, projectId, ...(debate&&opponent?{opponent}:{}), context, spec,
    ...(assistant ? {assistant:{ai, ...(repo ? {repository:repo} : {}), ...(page.trim() ? {page:page.trim()} : {})}} : {}) };
  const unchanged = !!(schedule && model && harness && sameScheduleBinding(schedule, {...fields, model, harness}));
  async function save(enabled?: boolean, trial = false) {
    if (locked.current) throw new InputError('正在保存计划，请稍候。');
    if (assistant && ai && prompt.length>1200) throw new InputError('汇报要求最多 1200 字。');
    if (!fields.name || !prompt.trim()) throw new InputError('请填写计划名称和提示词。');
    if (assistant && !projectId) throw new InputError('请先选择项目。');
    if (!assistant && !harness) throw new InputError('请选择工作流。');
    if (debate&&!validDebateModels(state.sources,model,opponent)) throw new InputError('请选择两个不同的对话模型，模型 A 需要支持工具调用。');
    if (!model) throw new InputError('请选择固定的模型源与模型。');
    locked.current = true;
    setSaving(true);
    try {
      const saved = await call('schedules.save', {
        ...(schedule ? { id: schedule.id, expectedVersion: schedule.version } : {}),
        ...fields, model, ...(!assistant && harness ? {harness} : {}), ...(enabled === undefined ? {} : { enabled }),
      });
      setSchedule(saved);
      onSaved(saved, trial);
    } catch (error) {
      throw new InputError(error instanceof Error ? error.message : '保存失败，请检查计划绑定。');
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }
  async function manageSchedule() {
    setGrantError('');
    try {
      if (!schedule) await save(false);
      setManaging(true);
    } catch (error) {
      setGrantError(error instanceof Error ? error.message : '请先保存计划。');
    }
  }
  function backFromGrants() {
    setManaging(false);
    const latest = state.schedules.find(s => s.id === schedule?.id);
    // A revocation can pause this plan. Only adopt that status change, never a concurrent edit.
    if (schedule?.enabled && latest?.status === 'paused' && latest.name === schedule.name &&
      latest.version === schedule.version + 1 && sameScheduleBinding(schedule, latest)) setSchedule(latest);
  }
  return <><Modal title={assistant ? (schedule ? '编辑项目助理' : '新建项目助理') : schedule ? '编辑定时任务' : '创建定时任务'} wide onClose={onClose} pending={saving || managing}
    submitDisabled={needsBinding} submit={unchanged ? '保存' : '保存为暂停'} onSubmit={() => save(unchanged ? undefined : false)}
    alternate={assistant ? (unchanged ? undefined : {label:'保存并试运行', onSubmit:()=>save(false,true)}) : unchanged && schedule?.enabled ? undefined : { label: '检查并启用', onSubmit: () => save(true) }}>
    {needsBinding && <p role="status" className="notice">{RETIRED_WORKFLOW_NOTICE}</p>}
    <Field label="计划名称">
      <TextInput required data-autofocus maxLength={100} value={name} onChange={e => setName(e.target.value)} />
    </Field>
    <div className="form-row">
      <Field label="执行频率">
        <NativeSelect value={kind} onChange={e => setKind(e.target.value as ScheduleSpec['kind'])}>
          {!assistant && <option value="once">一次</option>}
          <option value="daily">
            每天
          </option>
          <option value="weekly">
            每周
          </option>
          <option value="biweekly">每两周</option>
        </NativeSelect>
      </Field>
      {kind === 'once' && <Field label="日期">
        <TextInput type="date" required value={date} onChange={e => setDate(e.target.value)} />
      </Field>}
      {kind === 'biweekly' && <Field label="首次执行日期">
        <TextInput type="date" required value={startDate} onChange={e => setStartDate(e.target.value)} />
      </Field>}
      {kind === 'weekly' && <Field label="星期">
        <NativeSelect value={weekday} onChange={e => setWeekday(Number(e.target.value))}>
          {['一', '二', '三', '四', '五', '六', '日'].map((d, i) => <option value={i + 1} key={d}>
            周
            {d}
          </option>)}
        </NativeSelect>
      </Field>}
      <Field label="当地执行时间">
        <TextInput type="time" required value={time} onChange={e => setTime(e.target.value)} />
      </Field>
    </div>
    <Field label="执行时区" hint={assistant ? undefined : "例如 Asia/Shanghai 或 America/New_York。显示与执行均依据此时区。"}>
      <TextInput required value={timezone} onChange={e => setTimezone(e.target.value)} />
    </Field>
    <div className="form-row">
      <Field label="结果所属项目">
        <ProjectPicker value={projectId} onChange={id => {
          if (id !== projectId) { setRepo(undefined); setPage(''); }
          setProjectId(id);
          setContext({ ...emptyContext(), date: context.date, skillRef: context.skillRef });
        }} />
      </Field>
      {!debate&&<Field label={assistant && !ai ? '后续对话模型' : '固定模型 · 模型源'}>
        <ModelPicker value={model} onChange={setModel} required />
      </Field>}
    </div>
    {assistant ? <>
      <p className="muted">只读项目待办。可按需添加以下来源。</p>
      {(repository || repo) && <Switch label={repo ? '读取提交 · '+repo.owner+'/'+repo.name : '读取项目 GitHub 提交'} checked={!!repo}
        onChange={e=>setRepo(e.currentTarget.checked ? repository ?? undefined : undefined)} />}
      {repo && <Field label="分支"><TextInput required maxLength={255} value={repo.defaultBranch}
        onChange={e=>setRepo({...repo,defaultBranch:e.target.value})} /></Field>}
      <Field label="公开网页（可选）" hint="只读公开正文，不使用浏览器登录信息。">
        <TextInput type="url" placeholder="https://" value={page} onChange={e=>setPage(e.target.value)} />
      </Field>
      <Switch checked={ai} label="用 AI 提炼重点" onChange={e=>setAi(e.currentTarget.checked)} />
      {ai && <p className="muted">所选模型会收到汇报要求、事项标题和状态、优先级、日期及已选来源的提交标题、网页摘录。</p>}
    </> : <Field label="工作流"><HarnessPicker projectId={projectId} value={harness} onChange={setHarness} simple={false} /></Field>}
    {debate&&<>
      <DebateModels model={model} opponent={opponent} onModel={setModel} onOpponent={setOpponent} />
      <p className="notice">每次执行时，两个模型会收到本次提示词并交换方案，由模型 A 汇总交付。</p>
    </>}
    {(!assistant || ai) && <Field label={assistant ? '汇报要求' : '提示词'}>
      <Textarea required maxLength={assistant ? 1200 : 30000} rows={assistant ? 2 : 5} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="根据选择的资料，生成今天的工作摘要与待办草案。" />
    </Field>}
    {!assistant && <details>
      <summary>
        绑定上下文、资料、Skill 与 MCP
      </summary>
      <ContextEditor value={context} onChange={setContext} projectId={projectId} scopeType="schedule" scopeId={schedule?.id ?? null}
        onManageSchedule={saving ? undefined : manageSchedule} knowledgeEnabled />
      {grantError && <p role="alert" className="error">{grantError}</p>}
    </details>}
    {assistant && schedule && !unchanged && <p className="muted">
      修改后将暂停并重新试运行。{ai && schedule.prompt!==prompt && '原要求为「'+schedule.prompt+'」。'}
    </p>}
    {assistant ? <p className="notice">{unchanged && schedule ? scheduleReceipt(schedule) : '试运行后手动启用。错过两小时内的晨报会自动补一次。'}</p> : <p className="notice">
      {unchanged && schedule ? `保存后保留当前状态 · ${scheduleReceipt(schedule)}` : '启用前会检查模型、资料和工具授权。保存为暂停后，计划不会自动运行。'}
      <br />仅在应用运行时执行。退出或休眠期间错过的计划可手动补跑。
    </p>}
  </Modal>
    {managing && schedule && <Modal title={`管理 MCP 授权 · ${schedule.name}`} wide onClose={backFromGrants}>
      <p className="notice">{!initial && '计划已保存为暂停草稿。'}仅管理此计划的授权。关闭后回到编辑器，勾选要使用的工具。</p>
      <McpManager scheduleId={schedule.id} />
    </Modal>}
  </>;
}
const statusText: Record<Schedule['status'] | ScheduleRun['status'], string> = { active: '已启用', paused: '已暂停', completed: '已完成', missed: '已错过', running: '执行中', success: '成功', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
function runSummary(r:ScheduleRun) {
  const d = r.delivery;
  if (!d || r.status !== 'success') return [statusText[r.status],r.error].filter(Boolean).join(' · ');
  const seconds = Math.max(0,Math.ceil((Date.parse(r.endedAt!) - Date.parse(r.startedAt))/1000));
  return [d.partial ? '部分完成' : '已完成', '第 '+d.revision+' 版', seconds+' 秒', d.calls ? 'AI '+d.calls+' 次' : '本机整理',
    d.tokens != null ? d.tokens+' tokens' : '',...d.missing].filter(Boolean).join(' · ');
}
const scheduleStatusIcon: Record<Schedule['status'], IconName> = {
  active: 'calendar-clock', paused: 'pause', completed: 'check', missed: 'triangle-alert',
};
function ScheduleAction({ label, icon, disabled, onClick }: {
  label: string;
  icon: IconName;
  disabled: boolean;
  onClick: () => void;
}) {
  return <Hint label={label}>
    <span className="hint-target" tabIndex={disabled ? 0 : undefined} aria-label={disabled ? label : undefined}>
      <ActionIcon type="button" size="var(--size-pluginListAction)" aria-label={label} disabled={disabled} onClick={onClick}>
        <Icon name={icon} size="md" />
      </ActionIcon>
    </span>
  </Hint>;
}
function scheduleTime(spec: ScheduleSpec) {
  const day = spec.kind === 'once' ? spec.date : spec.kind === 'biweekly' ? `每两周 · 自 ${spec.startDate}` : spec.kind === 'weekly' ? `每周${' 一二三四五六日'[spec.weekday]}` : '每天';
  return `${day} ${spec.time}`;
}
export function Schedules({initialScheduleId}:{initialScheduleId?:string}={}) {
  const { state, call, openChat, refresh } = useApp();
  const [selectedId, select] = useState<Schedule['id'] | null>(initialScheduleId??null);
  const [edit, setEdit] = useState<Schedule | true | 'assistant' | null>(null);
  const [draft, setDraft] = useState<DeliveryView|null>(null);
  const [reset, setReset] = useState<Schedule | null>(null);
  const [once, setOnce] = useState('');
  const [receipt, setReceipt] = useState<Schedule | null>(null);
  const saved = receipt && (state.schedules.find(item => item.id === receipt.id && item.version >= receipt.version) ?? receipt);
  const [logId, setLogId] = useState<string|null>(null);
  const [limit, setLimit] = useState(30);
  const [manual, setManual] = useState<ScheduleRun|null>(null);
  const [failure, setFailure] = useState('');
  const { busy, run } = useAction(setFailure);
  const s = state.schedules.find(item => item.id === selectedId);
  const retired = hasRetiredBinding(s);
  const latest = manual && (state.runs.find(item => item.id === manual.id) ?? manual);
  const latestPlan = latest && state.schedules.find(item => item.id === latest.scheduleId);
  // Only keep the selection in component state. The history and receipt use the
  // same committed run as the calendar, including a result arriving mid-dialog.
  const logs = useMemo(() => {
    if (!logId) return null;
    const schedule = state.schedules.find(item => item.id === logId);
    if (!schedule) return null;
    const runs = state.runs.filter(item => item.scheduleId === logId).reverse();
    const format = new Intl.DateTimeFormat('zh-CN', {timeZone:schedule.spec.timezone, dateStyle:'short', timeStyle:'medium', hour12:false});
    return {schedule,runs,stamp:(at:string)=>format.format(new Date(at))};
  }, [logId,state.schedules,state.runs]);
  const runningIds = new Set(state.runs.filter(r => r.status === 'running').map(r => r.scheduleId));
  const last = s && state.runs.filter(r=>r.scheduleId===s.id).at(-1);
  const canRetry = (r: ScheduleRun) => r.status !== 'running' && (r.delivery?.partial || r.status !== 'success');
  const stop = (r: ScheduleRun) => run(async () => {
    await call('schedules.stopAssistant', {id:r.scheduleId,runId:r.id});
  });
  const runNow = (item: Schedule, retryRunId?: string, instruction?: string) => run(async () => {
    setReceipt(null);setManual(null);
    try {
      setManual(await call('schedules.run', { id: item.id, triggerId: crypto.randomUUID(), retryRunId, instruction:instruction?.trim() || undefined }));
      setOnce('');
    } catch (error) {
      throw new InputError(error instanceof Error ? error.message : '计划启动失败，请检查绑定。');
    }
  });
  function loadLogs(item: Schedule) {
    setLimit(30);
    setLogId(item.id);
  }
  function showSaved(item: Schedule, trial = false) {
    setFailure('');setManual(null);setReceipt(item);
    if (item.assistant) select(item.id);
    if (trial) void runNow(item);
  }
  const projectName = (item: Schedule) => item.projectId
    ? state.projects.find(project => project.id === item.projectId)?.name ?? '项目不可用' : '不在项目中';
  const toggleSchedule = (item: Schedule) => run(async () => showSaved(await call('schedules.toggle', {
    id: item.id, expectedVersion: item.version, enabled: !item.enabled,
  })));
  function backToList() {
    setOnce('');select(null);
    requestAnimationFrame(() => document.getElementById(`schedule-item-${selectedId}`)?.focus());
  }
  return <section className="page">
    {failure && !edit && <div className="agenda-receipt" role="alert">
      <span className="error">{failure}</span>
      <ActionIcon type="button" aria-label="关闭错误提示" onClick={() => setFailure('')}><Icon name="x" size="sm"/></ActionIcon>
    </div>}
    {latest && latestPlan && !latestPlan.assistant && !edit && (!s || s.id===latest.scheduleId) && <div className="agenda-receipt" role="status">
      <span>{latestPlan.name} · {statusText[latest.status]}{latest.error && ' · '+latest.error}</span>
      {latest.conversationId && <Button type="button" variant="subtle" size="compact-sm" onClick={() => openChat(latest.conversationId!)}>
        {latest.status==='running'?'查看进度':'查看结果'}
      </Button>}
      <ActionIcon type="button" aria-label="关闭运行提示" onClick={() => setManual(null)}><Icon name="x" size="sm"/></ActionIcon>
    </div>}
    {saved && !edit && (!s || s.id===saved.id) && <div className="agenda-receipt" role="status">
      <span>{saved.name} · {scheduleReceipt(saved)}</span>
      <ActionIcon type="button" aria-label="关闭保存提示" onClick={() => setReceipt(null)}><Icon name="x" size="sm"/></ActionIcon>
    </div>}
    {s ? <article className="plugin-detail-page" aria-label={`${s.name} 定时任务详情`}>
      <Button type="button" className="plugin-detail-back" variant="subtle" autoFocus
        leftSection={<Icon name="chevron-left" size="sm" />} onClick={backToList}>返回定时任务</Button>
      <header className="plugin-detail-header">
        <span className="plugin-detail-logo"><Icon name="alarm-clock" size="nav" /></span>
        <div className="plugin-detail-heading-row">
          <div className="plugin-detail-heading-copy">
            <Hint label={s.name}><h1 tabIndex={0}>{s.name}</h1></Hint>
            <span className="plugin-detail-state">{scheduleTime(s.spec)} · {retired && s.enabled ? '工作流已停用' : statusText[s.status]}</span>
          </div>
          <div className="plugin-detail-actions">
            <Menu position="bottom-end" withinPortal width="var(--size-pluginListMenu)">
              <Menu.Target><ActionIcon type="button" aria-label={`更多操作 ${s.name}`} disabled={busy}><Icon name="ellipsis" size="md" /></ActionIcon></Menu.Target>
              <Menu.Dropdown>
                {!s.assistant && <Menu.Item disabled={busy || retired} onClick={() => void toggleSchedule(s)}>{s.enabled ? '暂停' : '启用'}</Menu.Item>}
                {s.assistant && <Menu.Item disabled={busy || runningIds.has(s.id)} onClick={()=>setReset(s)}>清除进度</Menu.Item>}
                <Menu.Item disabled={busy} onClick={() => void loadLogs(s)}>运行记录</Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Button type="button" leftSection={<Icon name="pencil" size="sm" />} disabled={busy || runningIds.has(s.id)} onClick={() => setEdit(s)}>编辑绑定</Button>
            {s.assistant && s.previewedAt && <Button type="button" disabled={busy || retired || (!s.enabled && runningIds.has(s.id))}
              onClick={()=>void toggleSchedule(s)}>{s.enabled ? '暂停' : '启用'}</Button>}
            {s.assistant && last?.status==='running' ?
              <Button type="button" disabled={busy} onClick={()=>void stop(last)}>停止本次</Button> :
              <Button type="button" className="primary" disabled={busy || retired || runningIds.has(s.id)} onClick={() => void runNow(s,undefined,once)}>
                {runningIds.has(s.id) ? '执行中…' : s.assistant && !s.previewedAt ? '试运行' : '立即运行'}
              </Button>}
          </div>
        </div>
      </header>
      {s.assistant && <section className="plugin-detail-section">
        <h2>项目助理</h2>
        <p className="plugin-detail-description">
          项目待办
          {s.assistant.repository && ' · '+s.assistant.repository.owner+'/'+s.assistant.repository.name+' / '+s.assistant.repository.defaultBranch}
          {s.assistant.page && ' · '+s.assistant.page}
          {s.assistant.ai ? ' · AI 摘要' : ''}
        </p>
        {s.assistant.ai && <TextInput label="仅本次运行" placeholder="例如，优先关注本周要上线的事项" value={once} maxLength={600}
          disabled={busy || runningIds.has(s.id)} onChange={e=>setOnce(e.target.value)} />}
        {last && <>
          <p role="status">{runSummary(last)}</p>
          <div className="actions">
            {last.conversationId && <Button type="button" onClick={()=>openChat(last.conversationId!)}>查看晨报</Button>}
            {last.status==='success' && last.delivery && last.assistantEpoch===s.assistantEpoch &&
              <Button type="button" disabled={busy} onClick={()=>void run(async()=>{
                setDraft(await call('schedules.delivery',{kind:'get',runId:last.id}));
              })}>群消息草稿</Button>}
            {canRetry(last) && last.assistantEpoch===s.assistantEpoch && <Button type="button" disabled={busy || retired} onClick={()=>void runNow(s,last.id)}>补跑本次</Button>}
            <Button type="button" variant="subtle" onClick={()=>loadLogs(s)}>运行记录</Button>
          </div>
        </>}
      </section>}
      {(!s.assistant || s.assistant.ai) && <section className="plugin-detail-section">
        <h2>{s.assistant ? '汇报要求' : '提示词'}</h2><p className="plugin-detail-description">{s.prompt}</p>
      </section>}
      <section className="plugin-detail-section">
        <h2>执行设置</h2>
        <dl className="plugin-detail-facts">
          <div><dt>执行时区</dt><dd>{s.spec.timezone}</dd></div>
          {!retired && s.enabled && s.nextRunAt && <div><dt>下次执行</dt><dd>{new Date(s.nextRunAt).toLocaleString('zh-CN', { timeZone: s.spec.timezone, hour12: false })}</dd></div>}
          {s.pauseReason && (!retired || s.pauseReason !== RETIRED_WORKFLOW_NOTICE) && <div><dt>暂停原因</dt><dd>{s.pauseReason}</dd></div>}
          {!isRetiredModel(s.model) && <div><dt>{s.opponent?'模型 A · 汇总':s.assistant && !s.assistant.ai?'后续对话模型':'固定模型'}</dt><dd>{s.model.modelId} · {state.sources.find(src => src.id === s.model.sourceId)?.name ?? '源失效'}</dd></div>}
          {s.opponent&&<div><dt>模型 B</dt><dd>{s.opponent.modelId} · {state.sources.find(src => src.id === s.opponent?.sourceId)?.name ?? '源失效'}</dd></div>}
          {retired ? <div><dt>工作流</dt><dd>{RETIRED_WORKFLOW_NOTICE}</dd></div>
            : s.harness && <div><dt>工作流</dt><dd>{state.harnesses?.find(item => item.id === s.harness?.id)?.name ?? '工作流不可用'} · v{s.harness.version}</dd></div>}
          <div><dt>所属项目</dt><dd>{projectName(s)}</dd></div>
        </dl>
      </section>
    </article> : <>
    <div className="section-heading">
      <h1>定时任务</h1>
      <div className="actions">
      <Button type="button" onClick={()=>setEdit('assistant')}>新建项目助理</Button>
      <Button type="button" className="primary" onClick={() => setEdit(true)}>
        <Icon name="plus" className="icon-inline" />创建计划
      </Button>
      </div>
    </div>
    {!!state.schedules.length && <div className="plugin-list schedule-list" role="list" aria-label="定时任务列表">
      {state.schedules.map(item => {
        const running = runningIds.has(item.id);
        const itemRetired = hasRetiredBinding(item);
        return <CatalogListItem key={item.id} buttonId={`schedule-item-${item.id}`} name={item.name}
          icon={<Icon name="alarm-clock" />} description={(item.assistant ? '项目助理 · ' : '')+scheduleTime(item.spec)}
          status={itemRetired ? {icon: 'pause', label: '工作流已停用'} : {icon: scheduleStatusIcon[item.status], label: statusText[item.status]}}
          meta={`${item.spec.timezone} · ${projectName(item)}`}
          onOpen={() => select(item.id)} inlineActions>
          <ScheduleAction label="编辑绑定" icon="pencil" disabled={busy || running} onClick={() => setEdit(item)} />
          <ScheduleAction label={running ? '执行中…' : item.assistant && !item.previewedAt ? '试运行' : '立即运行'} icon={running ? 'loader-circle' : 'play'}
            disabled={busy || running || itemRetired} onClick={() => void runNow(item)} />
          <ScheduleAction label={item.enabled ? '暂停' : '启用'} icon={item.enabled ? 'toggle-right' : 'toggle-left'}
            disabled={busy || itemRetired || !!item.assistant && !item.enabled && (!item.previewedAt || running)} onClick={() => void toggleSchedule(item)} />
          <ScheduleAction label="运行记录" icon="history" disabled={busy} onClick={() => void loadLogs(item)} />
        </CatalogListItem>;
      })}
    </div>}
    {!state.schedules.length && <Empty art="schedules" title="为重复工作建立一个节奏">
      选择执行频率，绑定对话流程和模型。
    </Empty>}
    </>}
    {draft && <AssistantDraft initial={draft} onClose={()=>setDraft(null)} />}
    {reset && <Confirm title="清除进度" submit="暂停并清除" onClose={()=>setReset(null)} onConfirm={async()=>{
      showSaved(await call('schedules.resetAssistant',{id:reset.id,expectedVersion:reset.version}));
    }}>将暂停项目助理，清除待办和提交的读取进度。历史晨报保留。</Confirm>}
    {edit && <ScheduleEditor assistantMode={edit==='assistant'} schedule={typeof edit==='object' ? edit : undefined} onSaved={showSaved} onClose={() => setEdit(null)} />}

    {logs && <Modal title={`${logs.schedule.name} · 运行记录`} wide onClose={() => setLogId(null)}>
      <div className="actions">
        <span className="muted">{logs.schedule.spec.timezone} · 共 {logs.runs.length} 次</span>
        <Button type="button" disabled={busy} onClick={() => void run(refresh)}>
          刷新记录
        </Button>
      </div>
      {logs.runs.slice(0,limit).map(r => <article className="run-log" key={r.id}>
        <div className="section-heading">
          <strong>
            {statusText[r.status] ?? r.status}
          </strong>
          <span className="tag">
            {r.triggerType === 'manual' ? '手动' : '自动'}
          </span>
        </div>
        <p>
          {r.scheduledFor && <>预定 {logs.stamp(r.scheduledFor)}<br /></>}
          {r.status==='missed'?'记录':'开始'} {logs.stamp(r.startedAt)}
          {r.endedAt && r.status!=='missed' && <> · 结束 {logs.stamp(r.endedAt)}</>}
        </p>
        <p className="muted">
          {isRetiredModel(r.model) ? `${r.model.modelId} · 历史记录`
            : `${r.model.modelId} · ${state.sources.find(s => s.id === r.model.sourceId)?.name ?? '源失效'}`}
        </p>
        {r.delivery && <p>{runSummary(r)}</p>}
        {r.error && !r.delivery && <p className="error">
          {r.error}
        </p>}
        {r.status==='success' && r.delivery && logs.schedule.assistant && <Button type="button" disabled={busy} onClick={()=>void run(async()=>{
          const view=await call('schedules.delivery',{kind:'get',runId:r.id});
          setLogId(null);
          setDraft(view);
        })}>群消息草稿</Button>}
        {r.conversationId && <Button type="button" onClick={() => {
          openChat(r.conversationId!);
          select(null);
          setLogId(null);
        }}>
          打开结果聊天<Icon name="arrow-right" className="icon-suffix" />
        </Button>}
      </article>)}
      {logs.runs.length>limit && <Button type="button" variant="subtle" onClick={()=>setLimit(n=>n+30)}>加载更早记录</Button>}
      {!logs.runs.length && <Empty art="runHistory" title="还没有运行记录">
        执行后会记录状态与结果聊天。
      </Empty>}
    </Modal>}
  </section>;
}
