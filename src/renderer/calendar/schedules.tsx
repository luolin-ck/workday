import { ActionIcon, Button, Menu, NativeSelect, TextInput, Textarea } from '@mantine/core';
import { Icon, type IconName } from '../shared/icons';
import { CatalogListItem } from '../shared/CatalogListItem';
import { useState } from 'react';
import { emptyContext, type Schedule, type ScheduleRun, type ScheduleSpec } from '../../shared/types';
import { BUILTIN_HARNESS_IDS, contextForHarness } from '../../shared/cowork';
import { InputError, ContextEditor, Empty, Field, Hint, localDate, Modal, ModelPicker, ProjectPicker, stamp, useAction, useApp } from '../shared/ui';
import { HarnessPicker } from '../harness/HarnessPicker';
function ScheduleEditor({ schedule, onClose }: {
  schedule?: Schedule;
  onClose: () => void;
}) {
  const { state, call } = useApp();
  const [name, setName] = useState(schedule?.name ?? '');
  const [prompt, setPrompt] = useState(schedule?.prompt ?? '');
  const [projectId, setProjectId] = useState(schedule?.projectId ?? null);
  const [model, setModel] = useState(schedule?.model ?? state.defaultModel);
  const [harness, setHarness] = useState(schedule?.harness ?? state.defaultHarness ?? null);
  const [context, setContext] = useState(() => contextForHarness(schedule?.context ?? emptyContext(),harness));
  const [kind, setKind] = useState<ScheduleSpec['kind']>(schedule?.spec.kind ?? 'daily');
  const [date, setDate] = useState(schedule?.spec.kind === 'once' ? schedule.spec.date : localDate());
  const [startDate, setStartDate] = useState(schedule?.spec.kind === 'biweekly' ? schedule.spec.startDate : localDate());
  const [time, setTime] = useState(schedule?.spec.time ?? '09:00');
  const [timezone, setTimezone] = useState(schedule?.spec.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [weekday, setWeekday] = useState(schedule?.spec.kind === 'weekly' ? schedule.spec.weekday : 1);
  return <Modal title={schedule ? '编辑定时任务' : '创建定时任务'} wide onClose={onClose} onSubmit={async () => {
    if (!model)
      throw new InputError('请选择固定的模型源与模型。');
    if (!harness) throw new InputError('请选择固定的 Harness 版本。');
    const spec: ScheduleSpec = kind === 'once' ? { kind, date, time, timezone } : kind === 'weekly' ? { kind, weekday, time, timezone } : kind === 'biweekly' ? { kind, startDate, time, timezone } : { kind, time, timezone };
    await call('schedules.save', { ...(schedule ? { id: schedule.id, expectedVersion: schedule.version } : {}), name: name.trim(), prompt, projectId, model, context, spec, harness });
  }}>
    <Field label="计划名称">
      <TextInput required data-autofocus maxLength={100} value={name} onChange={e => setName(e.target.value)} />
    </Field>
    <div className="form-row">
      <Field label="执行频率">
        <NativeSelect value={kind} onChange={e => setKind(e.target.value as ScheduleSpec['kind'])}>
          <option value="once">
            一次
          </option>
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
    <Field label="IANA 时区" hint="例如 Asia/Shanghai 或 America/New_York。显示与执行均依据此时区。">
      <TextInput required value={timezone} onChange={e => setTimezone(e.target.value)} />
    </Field>
    <div className="form-row">
      <Field label="结果所属项目">
        <ProjectPicker value={projectId} onChange={id => {
          setProjectId(id);
          setContext({ ...emptyContext(), date: context.date, skillRef: context.skillRef });
        }} />
      </Field>
      <Field label="固定模型 · 模型源">
        <ModelPicker value={model} onChange={setModel} required />
      </Field>
    </div>
    <Field label="固定 Harness"><HarnessPicker projectId={projectId} value={harness} onChange={next => {
      setContext(current => contextForHarness(current,next)); setHarness(next);
    }} simple={false} /></Field>
    <Field label="提示词">
      <Textarea required rows={5} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="例如：根据选择的资料，生成今天的工作摘要与待办草案。" />
    </Field>
    <details>
      <summary>
        绑定上下文、资料、Skill 与 MCP
      </summary>
      <ContextEditor value={context} onChange={setContext} projectId={projectId} scopeType="schedule" scopeId={schedule?.id ?? null} knowledgeEnabled={harness?.id===BUILTIN_HARNESS_IDS.knowledge} />
    </details>
    <p className="notice">
      应用运行时执行；退出或休眠错过的计划会记录为错过。仅生成结果与草案，由你确认应用待办。
    </p>
  </Modal>;
}
const statusText: Record<Schedule['status'] | ScheduleRun['status'], string> = { active: '已启用', paused: '已暂停', completed: '已完成', missed: '已错过', running: '执行中', success: '成功', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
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
export function Schedules() {
  const { state, call, openChat } = useApp();
  const [selectedId, select] = useState<Schedule['id'] | null>(null);
  const [edit, setEdit] = useState<Schedule | true | null>(null);
  const [logs, setLogs] = useState<{
    schedule: Schedule;
    runs: ScheduleRun[];
  } | null>(null);
  const { busy, run } = useAction();
  const s = state.schedules.find(item => item.id === selectedId);
  const runningIds = new Set(state.runs.filter(r => r.status === 'running').map(r => r.scheduleId));
  const runNow = (item: Schedule) => run(() => call('schedules.run', { id: item.id, triggerId: crypto.randomUUID() }));
  const loadLogs = (item: Schedule) => run(async () => {
    const runs = await call('schedules.runs', { id: item.id });
    setLogs({ schedule: item, runs });
  });
  const projectName = (item: Schedule) => item.projectId
    ? state.projects.find(project => project.id === item.projectId)?.name ?? '项目不可用' : '不在项目中';
  const toggleSchedule = (item: Schedule) => run(() => call('schedules.toggle', {
    id: item.id, expectedVersion: item.version, enabled: !item.enabled,
  }));
  function backToList() {
    select(null);
    requestAnimationFrame(() => document.getElementById(`schedule-item-${selectedId}`)?.focus());
  }
  return <section className="page">
    {s ? <article className="plugin-detail-page" aria-label={`${s.name} 定时任务详情`}>
      <Button type="button" className="plugin-detail-back" variant="subtle" autoFocus
        leftSection={<Icon name="chevron-left" size="sm" />} onClick={backToList}>返回定时任务</Button>
      <header className="plugin-detail-header">
        <span className="plugin-detail-logo"><Icon name="alarm-clock" size="nav" /></span>
        <div className="plugin-detail-heading-row">
          <div className="plugin-detail-heading-copy">
            <Hint label={s.name}><h1 tabIndex={0}>{s.name}</h1></Hint>
            <span className="plugin-detail-state">{scheduleTime(s.spec)} · {statusText[s.status]}</span>
          </div>
          <div className="plugin-detail-actions">
            <Menu position="bottom-end" withinPortal width="var(--size-pluginListMenu)">
              <Menu.Target><ActionIcon type="button" aria-label={`更多操作 ${s.name}`} disabled={busy}><Icon name="ellipsis" size="md" /></ActionIcon></Menu.Target>
              <Menu.Dropdown>
                <Menu.Item disabled={busy} onClick={() => void toggleSchedule(s)}>{s.enabled ? '暂停' : '启用'}</Menu.Item>
                <Menu.Item disabled={busy} onClick={() => void loadLogs(s)}>运行记录</Menu.Item>
              </Menu.Dropdown>
            </Menu>
            <Button type="button" leftSection={<Icon name="pencil" size="sm" />} disabled={busy} onClick={() => setEdit(s)}>编辑绑定</Button>
            <Button type="button" className="primary" disabled={busy || runningIds.has(s.id)} onClick={() => void runNow(s)}>
              {runningIds.has(s.id) ? '执行中…' : '立即运行'}
            </Button>
          </div>
        </div>
      </header>
      <section className="plugin-detail-section">
        <h2>提示词</h2><p className="plugin-detail-description">{s.prompt}</p>
      </section>
      <section className="plugin-detail-section">
        <h2>执行设置</h2>
        <dl className="plugin-detail-facts">
          <div><dt>执行时区</dt><dd>{s.spec.timezone}</dd></div>
          {s.enabled && s.nextRunAt && <div><dt>下次执行</dt><dd>{new Date(s.nextRunAt).toLocaleString('zh-CN', { timeZone: s.spec.timezone, hour12: false })}</dd></div>}
          {s.pauseReason && <div><dt>暂停原因</dt><dd>{s.pauseReason}</dd></div>}
          <div><dt>固定模型</dt><dd>{s.model.modelId} · {state.sources.find(src => src.id === s.model.sourceId)?.name ?? '源失效'}</dd></div>
          {s.harness && <div><dt>Harness</dt><dd>{state.harnesses?.find(item => item.id === s.harness?.id)?.name ?? 'Harness 不可用'} · v{s.harness.version}</dd></div>}
          <div><dt>所属项目</dt><dd>{projectName(s)}</dd></div>
        </dl>
      </section>
    </article> : <>
    <div className="section-heading">
      <h1>定时任务</h1>
      <Button type="button" className="primary" onClick={() => setEdit(true)}>
        <Icon name="plus" className="icon-inline" />创建计划
      </Button>
    </div>
    {!!state.schedules.length && <div className="plugin-list" role="list" aria-label="定时任务列表">
      {state.schedules.map(item => {
        const running = runningIds.has(item.id);
        return <CatalogListItem key={item.id} buttonId={`schedule-item-${item.id}`} name={item.name}
          icon={<Icon name="alarm-clock" />} description={scheduleTime(item.spec)}
          status={{ icon: scheduleStatusIcon[item.status], label: statusText[item.status] }}
          meta={`${item.spec.timezone} · ${projectName(item)}`}
          onOpen={() => select(item.id)} inlineActions>
          <ScheduleAction label="编辑绑定" icon="pencil" disabled={busy} onClick={() => setEdit(item)} />
          <ScheduleAction label={running ? '执行中…' : '立即运行'} icon={running ? 'loader-circle' : 'play'}
            disabled={busy || running} onClick={() => void runNow(item)} />
          <ScheduleAction label={item.enabled ? '暂停' : '启用'} icon={item.enabled ? 'toggle-right' : 'toggle-left'}
            disabled={busy} onClick={() => void toggleSchedule(item)} />
          <ScheduleAction label="运行记录" icon="history" disabled={busy} onClick={() => void loadLogs(item)} />
        </CatalogListItem>;
      })}
    </div>}
    {!state.schedules.length && <Empty art="schedules" title="为重复工作建立一个节奏">
      选择一次、每天、每周或每两周，绑定固定模型和所需资料。
    </Empty>}
    </>}
    {edit && <ScheduleEditor schedule={edit === true ? undefined : edit} onClose={() => setEdit(null)} />}

    {logs && <Modal title={`${logs.schedule.name} · 运行记录`} wide onClose={() => setLogs(null)}>
      <div className="actions">
        <Button type="button" disabled={busy} onClick={() => void loadLogs(logs.schedule)}>
          刷新记录
        </Button>
      </div>
      {logs.runs.map(r => <article className="run-log" key={r.id}>
        <div className="section-heading">
          <strong>
            {statusText[r.status] ?? r.status}
          </strong>
          <span className="tag">
            {r.triggerType === 'manual' ? '手动' : '自动'}
          </span>
        </div>
        <p>
          预定：
          {stamp(r.scheduledFor)}
          <br />
          开始：
          {stamp(r.startedAt)}
          · 结束：
          {stamp(r.endedAt)}
        </p>
        <p className="muted">
          {r.model.modelId}
          ·
          {state.sources.find(s => s.id === r.model.sourceId)?.name ?? '源失效'}
        </p>
        {r.error && <p className="error">
          {r.error}
        </p>}
        {r.conversationId && <Button type="button" onClick={() => {
          openChat(r.conversationId!);
          select(null);
          setLogs(null);
        }}>
          打开结果聊天<Icon name="arrow-right" className="icon-suffix" />
        </Button>}
      </article>)}
      {!logs.runs.length && <Empty art="runHistory" title="还没有运行记录">
        执行后会记录模型、状态与结果聊天。
      </Empty>}
    </Modal>}
  </section>;
}
