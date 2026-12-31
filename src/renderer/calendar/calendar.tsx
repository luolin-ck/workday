import { ActionIcon, Button, Checkbox, Menu, NativeSelect, TextInput, Textarea, UnstyledButton } from '@mantine/core';
import { MeetingRow, MeetingShortcuts } from '../meetings/MeetingRow';
import { useRecording } from '../meetings/recording';
import { Icon } from '../shared/icons';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Solar } from 'lunar-typescript';
import { DateTime } from 'luxon';
import { calendarWeek, shiftWeek, taskCalendarDate, dayTasks, type CalendarSchedule } from '../../shared/dates';
import { groupedTasks, groupedMeetings, newTaskKey, deadlineInput, runKey, scheduleMonth } from './agenda';
import './agenda.css';
import type { HolidayMark, HolidayResult, LocalMeeting, Meeting, MeetingsResult, Task, TaskPriority, WeatherPreference } from '../../shared/types';
import { Confirm, InputError, Hint, Field, localDate, Modal, ProjectPicker, useAction, useApp } from '../shared/ui';
import { AgendaBanner } from './AgendaBanner';
import { useLocalDay } from './use-local-day';
import { EmptyArt } from '../shared/art';
const taskPriorities: TaskPriority[] = ['P0', 'P1', 'P2'];
const lunarFormatter = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const lunarDayNames = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
];
export function lunarDate(day: Date) {
  // Convert the cell's civil date, independent of the device's timezone.
  const civilDate = new Date(0);
  civilDate.setUTCFullYear(day.getFullYear(), day.getMonth(), day.getDate());
  civilDate.setUTCHours(12);
  const parts: { type: string; value: string }[] = lunarFormatter.formatToParts(civilDate);
  const month = parts.find(part => part.type === 'month')!.value;
  const number = Number(parts.find(part => part.type === 'day')!.value);
  const name = lunarDayNames[number - 1];
  const year = parts.find(part => part.type === 'yearName')!.value;
  return { label: number === 1 ? month : name, full: `农历${year}年${month}${name}` };
}
export function solarTerm(day: Date) {
  // The library uses Beijing civil dates; never convert the cell through UTC.
  return Solar.fromYmd(day.getFullYear(), day.getMonth() + 1, day.getDate()).getLunar().getJieQi();
}
const lunarFestivals: Record<string, string> = {
  '1-1': '春节', '1-15': '元宵节', '2-2': '龙抬头', '5-5': '端午节',
  '7-7': '七夕', '7-15': '中元节', '8-15': '中秋节', '9-9': '重阳节',
  '12-8': '腊八节', '12-23': '北方小年', '12-24': '南方小年'
};
const solarFestivals: Record<string, string> = {
  '1-1': '元旦', '2-14': '情人节', '5-1': '劳动节', '6-1': '儿童节',
  '10-1': '国庆节', '10-31': '万圣节', '12-24': '平安夜', '12-25': '圣诞节'
};
const weekdayFestivals: Record<string, string> = {
  '5-2-0': '母亲节', '6-3-0': '父亲节', '11-4-4': '感恩节（美国）'
};
export function calendarAnnotation(day: Date) {
  const solar = Solar.fromYmd(day.getFullYear(), day.getMonth() + 1, day.getDate());
  const lunar = solar.getLunar();
  const term = lunar.getJieQi();
  // Leap months have negative month numbers, so festivals only match regular months.
  const festivals = [
    lunarFestivals[`${lunar.getMonth()}-${lunar.getDay()}`],
    solarFestivals[`${day.getMonth() + 1}-${day.getDate()}`],
    weekdayFestivals[`${day.getMonth() + 1}-${Math.ceil(day.getDate() / 7)}-${day.getDay()}`]
  ].filter(Boolean);
  if (lunar.getMonth() === 12 && lunar.getDay() >= 29 && lunar.next(1).getYear() !== lunar.getYear()) festivals.unshift('除夕');
  if (term === '清明') festivals.push('清明节');
  const label = [...festivals, ...(term && term !== '清明' ? [term] : [])].join(' · ');
  return { festivals, term, label };
}
export function monthDays(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  const offset = first.getDay();
  return Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), i - offset + 1, 12));
}
const slotStatus = { scheduled:'待执行', running:'执行中', success:'已执行', failed:'失败', cancelled:'已取消', interrupted:'已中断', missed:'已错过' };
function useScheduleMonth(days: Date[]) {
  const { state } = useApp();
  const [, redraw] = useState(0);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const month = scheduleMonth(state.schedules, state.runs, localDate(days[0]), localDate(days[days.length - 1]), timezone);
  useEffect(() => {
    const refresh = () => redraw(value => value + 1);
    // A newly committed run invalidates the snapshot. Also expire at a time boundary
    // if a scheduler tick is delayed or the machine wakes in another timezone.
    const tomorrow = DateTime.local().plus({days:1}).startOf('day').toMillis();
    const timer = setTimeout(refresh, Math.max(1, Math.min(month.expires, tomorrow) - Date.now()));
    window.addEventListener('focus', refresh);
    return () => { clearTimeout(timer); window.removeEventListener('focus', refresh); };
  }, [month, localDate()]);
  return { month, timezone };
}
export function TaskEditor({ task, date, onClose }: {
  task?: Task;
  date: string;
  onClose: () => void;
}) {
  const { call } = useApp();
  const [title, setTitle] = useState(task?.title ?? '');
  const [notes, setNotes] = useState(task?.notes ?? '');
  const [planned, setPlanned] = useState(task?.date ?? date);
  const [dueDate, setDueDate] = useState(task?.dueDate ?? '');
  const [projectId, setProjectId] = useState(task?.projectId ?? null);
  const [completed, setCompleted] = useState(task?.completed ?? false);
  const [completedDate, setCompletedDate] = useState(task?.completed ? taskCalendarDate(task) : '');
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? 'P2');
  return <Modal title={task ? '编辑待办' : '新增待办'} onClose={onClose} onSubmit={async () => {
    await call('tasks.save', { ...(task ? { id: task.id, expectedVersion: task.version } : {}), title: title.trim(), notes, date: planned, dueDate: dueDate || null, projectId, completed, completedDate: completed ? completedDate : null, priority });
  }}>
    <Field label="内容">
      <TextInput data-autofocus required maxLength={300} value={title} onChange={e => setTitle(e.target.value)} />
    </Field>
    <Field label="优先级">
      <NativeSelect aria-label="优先级" value={priority} onChange={event => setPriority(event.currentTarget.value as TaskPriority)}>
        {taskPriorities.map(value => <option value={value} key={value}>{value}</option>)}
      </NativeSelect>
    </Field>
    {task && <>
      <div className="form-row">
        <Field label="待办日期">
          <TextInput type="date" required value={planned} onChange={e => setPlanned(e.target.value)} />
        </Field>
        <Field label="截止日期">
          <TextInput type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
        </Field>
      </div>
      <Field label="所属项目">
        <ProjectPicker value={projectId} onChange={setProjectId} />
      </Field>
      <Field label="备注">
        <Textarea rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
      </Field>
      <div className="task-completion-field">
        <Checkbox className="check" checked={completed} onChange={e => {
          const checked=e.target.checked;setCompleted(checked);setCompletedDate(checked?localDate():'');
        }} label="已完成" />
        {completed && <TextInput type="date" aria-label="完成日期" required value={completedDate} onChange={e => setCompletedDate(e.target.value)} />}
      </div>
    </>}
  </Modal>;
}
function meetingTime(meeting:Meeting,timezone:string) {
  if(meeting.allDay)return '全天';
  const start=DateTime.fromISO(meeting.start).setZone(timezone),end=DateTime.fromISO(meeting.end).setZone(timezone);
  return start.toISODate()===end.toISODate()?`${start.toFormat('HH:mm')}–${end.toFormat('HH:mm')}`:`${start.toFormat('MM/dd HH:mm')}–${end.toFormat('MM/dd HH:mm')}`;
}
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
function holidayDescription(mark: HolidayMark) {
  return `${mark.name}，${mark.kind === 'rest' ? '放假休息' : '调休上班'}`;
}

export function TodaySummary() {
  const { state } = useApp();
  const today = useLocalDay();
  const remaining = useMemo(() => state.tasks.filter(task =>
    task.date === today && !task.completed && !task.deletedAt
  ).length, [state.tasks, today]);
  return <span className="today-summary">
    {remaining ? `今日还有 ${remaining} 项待办，慢慢来` : '今日剩余待办 0 项，留一点时间给自己'}
  </span>;
}

export function CalendarDayHeading({ day, today, lunar, annotation, holiday }: {
  day: Date;
  today: boolean;
  lunar: ReturnType<typeof lunarDate>;
  annotation: ReturnType<typeof calendarAnnotation>;
  holiday?: HolidayMark;
}) {
  const shortName = holiday?.name.replace(/(清明|劳动|端午|中秋|国庆)节/g, '$1').replace(/、/g, '·');
  const label = annotation.festivals.length ? annotation.label : shortName || annotation.term || lunar.label;
  return <div className="day-heading">
    <span className="calendar-date">
      <span className={`day-number${today ? ' today' : ''}`}>{day.getDate()}</span>
      <span className={`lunar-date${annotation.term ? ' solar-term' : ''}${annotation.festivals.length || shortName ? ' festival' : ''}`} aria-hidden="true">{label}</span>
    </span>
    {holiday && <Hint label={holidayDescription(holiday)}><span className={`holiday-mark ${holiday.kind}`} aria-hidden="true">
      <span className="holiday-kind">{holiday.kind === 'rest' ? '休' : '班'}</span>
    </span></Hint>}
  </div>;
}

export function Calendar({ date, onDate, month:controlledMonth, onMonth, meetings, meetingsLoading, onMeetingsRefresh, weekView = false, onToggleMonth }: {
  weekView?: boolean;
  onToggleMonth?: () => void;
  date: string;
  onDate: (date: string) => void;
  month?:Date;
  onMonth?:(month:Date)=>void;
  meetings?:MeetingsResult|null;
  meetingsLoading?:boolean;
  onMeetingsRefresh?:(requestAccess?:boolean)=>Promise<void>;
}) {
  const { state, call, refresh, report } = useApp();
  const { busy, run } = useAction();
  const today = localDate();
  const [ownMonth, setOwnMonth] = useState(() => new Date(`${date}T12:00:00`));
  const month=controlledMonth??ownMonth,setMonth=onMonth??setOwnMonth;
  const [holidayResults, setHolidayResults] = useState<Record<number, HolidayResult>>({});
  const [loadingYears, setLoadingYears] = useState<Set<number>>(new Set());
  const requestedYears = useRef(new Set<number>());
  const requests = useRef(new Map<number, number>());
  const requestSequence = useRef(0);
  const mounted = useRef(true);
  const weekDate = weekView ? date : null;
  const headingMonth = weekDate ? new Date(weekDate + 'T12:00:00') : month;
  const days = useMemo(() => weekDate
    ? calendarWeek(weekDate).map(key => new Date(key + 'T12:00:00'))
    : monthDays(month), [month, weekDate]);
  const annotations = useMemo(() => days.map(day => ({ annotation: calendarAnnotation(day), lunar: lunarDate(day) })), [days]);
  const visibleYears = [...new Set(days.map(day => day.getFullYear()))].sort((a, b) => a - b);
  const yearsKey = visibleYears.join(',');
  const holidayMarks = new Map(visibleYears.flatMap(year => holidayResults[year]?.data?.days ?? []).map(mark => [mark.date, mark]));
  const refreshing = busy || !!meetingsLoading || visibleYears.some(year => loadingYears.has(year));
  const requestAccess = meetings?.status === 'notDetermined';
  const refreshHint = refreshing ? '刷新中…'
    : requestAccess ? '刷新日历并申请读取钉钉会议'
    : meetings?.message ? `刷新日历 · ${meetings.message}`
    : onMeetingsRefresh ? '刷新日历并同步钉钉会议' : '刷新日历';
  const tasks = useMemo(() => groupedTasks(state.tasks), [state.tasks]);
  const meetingDays = groupedMeetings(meetings);
  const { month: scheduleGrid, timezone } = useScheduleMonth(days);
  const scheduledDays = scheduleGrid.days;
  const descriptions = useMemo(() => {
    const labels = new Map<CalendarSchedule, string>();
    for (const slots of scheduledDays.values()) for (const slot of slots) {
      const instant = DateTime.fromISO(slot.at), time = instant.setZone(timezone).toFormat('HH:mm');
      const origin = slot.status === 'scheduled' && slot.timezone !== timezone ? `（${slot.timezone} ${instant.setZone(slot.timezone).toFormat('MM-dd HH:mm')}）` : '';
      labels.set(slot, `${slot.name} ${time}${origin} · ${slot.gap ? '夏令时该时间不存在，' : ''}${slotStatus[slot.status]}`);
    }
    return labels;
  }, [scheduledDays, timezone]);
  function selectDate(key: string) {
    setMonth(new Date(key + 'T12:00:00'));
    onDate(key);
  }
  function shift(n: number) {
    if (weekView) selectDate(shiftWeek(date, n));
    else setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1, 12));
  }
  async function queryYear(year: number, refresh = false) {
    const sequence = ++requestSequence.current;
    requestedYears.current.add(year);
    requests.current.set(year, sequence);
    setLoadingYears(previous => new Set(previous).add(year));
    try {
      const result = await call('holidays.query', { year, ...(refresh ? { refresh: true } : {}) });
      if (result.year !== year || (result.data && result.data.year !== year)) throw new Error('节假日查询返回的年份不一致。');
      if (!mounted.current || requests.current.get(year) !== sequence) return;
      setHolidayResults(previous => ({ ...previous, [year]: { ...result, data: result.data ?? previous[year]?.data ?? null } }));
      if (refresh && result.status === 'error') report('节假日刷新失败，已保留原有安排。');
    } catch (error) {
      if (!mounted.current || requests.current.get(year) !== sequence) return;
      setHolidayResults(previous => ({ ...previous, [year]: { year, data: previous[year]?.data ?? null, status: 'error', message: error instanceof Error ? error.message : String(error) } }));
      if (refresh) report('节假日刷新失败，已保留原有安排。');
    } finally {
      if (mounted.current && requests.current.get(year) === sequence) {
        setLoadingYears(previous => { const next = new Set(previous); next.delete(year); return next; });
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requests.current.clear(); requestedYears.current.clear(); };
  }, []);
  useEffect(() => {
    for (const year of visibleYears) {
      if (!requestedYears.current.has(year)) void queryYear(year);
    }
  // Provider state updates must not start another annual query.
  }, [yearsKey]);
  return <section className="calendar">
    <div className="section-heading">
      <div className="calendar-title">
        <h1>{headingMonth.getFullYear()}年<span>{headingMonth.getMonth() + 1}月</span></h1>
        <ActionIcon type="button" aria-label={weekView ? '上周' : '上个月'} onClick={() => shift(-1)}>
          <Icon name="chevron-left" />
        </ActionIcon>
        <ActionIcon type="button" aria-label={weekView ? '下周' : '下个月'} onClick={() => shift(1)}>
          <Icon name="chevron-right" />
        </ActionIcon>
      </div>
      <div className="actions">
        <Hint label={refreshHint}>
          <span className="hint-target" tabIndex={refreshing ? 0 : undefined}>
            <ActionIcon type="button" className="calendar-refresh" aria-label="刷新日历" aria-description={refreshHint}
              data-state={refreshing ? 'loading' : meetings?.status} disabled={refreshing} aria-busy={refreshing}
              onClick={() => void run(async () => {
                await Promise.all([
                  refresh(),
                  onMeetingsRefresh?.(requestAccess),
                  ...visibleYears.map(year => queryYear(year, true)),
                ]);
              })}>
              <Icon name={refreshing ? 'loader-circle' : 'refresh-cw'} size="md" />
            </ActionIcon>
          </span>
        </Hint>
        <Button type="button" variant="subtle" onClick={() => selectDate(today)}>今天</Button>
        {onToggleMonth && <Button type="button" variant="subtle" aria-expanded={!weekView} onClick={onToggleMonth}>月历</Button>}
      </div>
    </div>
    {weekView ? <div className="week-strip">
      {days.map((day, i) => {
        const key = localDate(day);
        const { lunar } = annotations[i];
        const pending = tasks.days.get(key)?.filter(task => !task.completed).length ?? 0;
        const count = meetingDays?.get(key)?.length ?? 0;
        return <UnstyledButton key={key} type="button" className="week-day" aria-pressed={key === date}
          aria-label={`${key}，星期${weekdays[i]}，${lunar.full}，${pending}项未完成，${count}项会议`}
          onClick={() => selectDate(key)}>
          <span>{weekdays[i]}</span>
          <span className={`day-number${key === today ? ' today' : ''}`}>{day.getDate()}</span>
          <span className="lunar-date">{lunar.label}</span>
          {(pending > 0 || count > 0) && <span className="week-dot" aria-hidden="true" />}
        </UnstyledButton>;
      })}
    </div> : <>
      <div className="weekdays">
        {weekdays.map(d => <span key={d}>{d}</span>)}
      </div>
      <div className="month-grid">
        {days.map((day, i) => {
          const key = localDate(day);
          const { lunar, annotation } = annotations[i];
          const holiday = holidayMarks.get(key);
          const holidayLabel = holiday ? holidayDescription(holiday) : '';
          const daily = tasks.days.get(key) ?? [];
          const pending = daily.filter(t => !t.completed);
          const pendingPriority = taskPriorities.find(priority => pending.some(task => task.priority === priority)) ?? 'P2';
          const done = daily.length - pending.length;
          const overdue = pending.filter(t => t.dueDate && t.dueDate < today).length;
          const due = tasks.deadlines.get(key) ?? [];
          const deadlineLabel = `本日截止 ${due.length} 项`;
          const deadlineDetails = `${deadlineLabel}：${due.map(t => t.title).join('；')}`;
          const scheduled = scheduledDays.get(key) ?? [];
          const dailyMeetings=meetingDays?.get(key)??[];
          const meetingDetails=dailyMeetings.map(meeting=>`${meetingTime(meeting,meetings!.timezone)} ${meeting.title}`).join('；');
          const scheduleCount = new Set(scheduled.map(s => s.scheduleId)).size;
          const scheduleDetails = scheduled.map(slot => descriptions.get(slot)).join('；');
          const hint = `${key} · ${lunar.full}${annotation.label ? ` · ${annotation.label}` : ''}${holiday ? ` · ${holidayLabel}` : ''}${due.length ? ` · ${deadlineDetails}` : ''}${scheduleCount ? ` · 定时任务 ${scheduleCount} 项：${scheduleDetails}` : ''}${dailyMeetings.length ? ` · 会议 ${dailyMeetings.length} 项：${meetingDetails}` : ''}`;
          const label = `${key}，${lunar.full}，${annotation.label ? `${annotation.label}，` : ''}${holidayLabel ? `${holidayLabel}，` : ''}${pending.length}项未完成，${done}项已完成${overdue ? `，其中${overdue}项逾期` : ''}${due.length ? `，${due.length}项待办本日截止` : ''}${scheduleCount ? `，${scheduleCount}项定时任务` : ''}${dailyMeetings.length ? `，${dailyMeetings.length}项会议` : ''}`;
          return <Hint key={key} label={hint}><UnstyledButton type="button"
            className={`day ${day.getMonth() !== month.getMonth() ? 'outside' : ''} ${i % 7 === 0 || i % 7 === 6 ? 'weekend' : ''} ${key === date ? 'selected' : ''}`}
            data-holiday={holiday?.kind} aria-label={label} aria-pressed={key === date} onClick={() => onDate(key)}>
            <CalendarDayHeading day={day} today={key === today} lunar={lunar} annotation={annotation} holiday={holiday} />
            <div className="day-summary">
              {(due.length > 0 || scheduleCount > 0 || dailyMeetings.length > 0) && <div className="day-events">
                {due.length > 0 && <span className="deadline-mark" aria-label={deadlineLabel}><Icon name="calendar-clock" size="xs" /></span>}
                {scheduleCount > 0 && <span className="schedule-count" aria-label={`定时任务 ${scheduleCount} 项`}><Icon name="alarm-clock" size="sm" />{scheduleCount}</span>}
                {dailyMeetings.length>0&&<span className="meeting-count" aria-label={`会议 ${dailyMeetings.length} 项`}><Icon name="presentation" size="sm" />{dailyMeetings.length}</span>}
              </div>}
              <div className="day-tasks">
                {pending.length > 0 && <Hint label={`待办 ${pending.length} 项`}><span className="pending-count" data-pending-priority={pendingPriority} aria-label={`待办 ${pending.length} 项`}><Icon name="circle" size="sm" />{pending.length}</span></Hint>}
                {done > 0 && <Hint label={`已完成 ${done} 项`}><span className="done-count" aria-label={`已完成 ${done} 项`}><Icon name="check" size="sm" />{done}</span></Hint>}
                {overdue > 0 && <Hint label={`逾期 ${overdue} 项（包含在待办中）`}><span className="overdue-count" aria-label={`逾期 ${overdue} 项（包含在待办中）`}><Icon name="triangle-alert" size="sm" />{overdue}</span></Hint>}
              </div>
            </div>
          </UnstyledButton></Hint>;
        })}
      </div>
      <div className="calendar-legend">
        <span>
          <Icon name="circle" size="sm" className="icon-inline" />待办
        </span>
        <span>
          <Icon name="check" size="sm" className="icon-inline" />已完成
        </span>
        <Hint label="未完成且已超过截止日期，包含在待办总数中"><span tabIndex={0} className="overdue-legend">
          <Icon name="triangle-alert" size="sm" className="icon-inline" />逾期
        </span></Hint>
        {(meetings?.status==='ready'||!!meetings?.meetings.length)&&<span><Icon name="presentation" size="sm" className="icon-inline" />会议</span>}
      </div>
    </>}
  </section>;
}

type TaskReceipt = { task: Task } & ({ kind: 'delete' } | { kind: 'deadline'; previous: Task['dueDate'] } | { kind: 'rolled' });

function receiptText({ kind, task }: TaskReceipt) {
  if (kind === 'delete') return '已删除';
  if (kind === 'rolled') return `已移至 ${task.date}`;
  return task.dueDate ? `截止日期已设为 ${task.dueDate}` : '已清除截止日期';
}

function TaskDeadlineEditor({ task, onClose, onSaved }: { task: Task; onClose: () => void; onSaved: (saved: Task) => void }) {
  const { call } = useApp();
  const [dueDate, setDueDate] = useState(task.dueDate);
  async function save(value: Task['dueDate']) {
    try {
      onSaved(await call('tasks.save', deadlineInput(task, value)));
    } catch (error) {
      throw new InputError(error instanceof Error ? error.message : '修改截止日期失败，请重试。');
    }
  }
  return <Modal title="修改截止日期" onClose={onClose} submitDisabled={dueDate === task.dueDate}
    onSubmit={() => save(dueDate)}
    clearAction={task.dueDate ? { ariaLabel: '清除截止日期', onClear: () => save(null) } : undefined}>
    <TextInput type="date" aria-label="截止日期" aria-description={task.title} data-autofocus
      value={dueDate ?? ''} onChange={e => setDueDate(e.currentTarget.value || null)} />
  </Modal>;
}

export function DayTasks({ date, weatherPreference, meetings, meetingsLoading }: {
  date: string;
  weatherPreference: WeatherPreference;
  meetings?:MeetingsResult|null;
  meetingsLoading?:boolean;
}) {
  const { state, call, askTask, openDay, openMeetingEditor } = useApp();
  const { busy, run } = useAction();
  const [editing, setEditing] = useState<Task | null>(null);
  const [deadlineTask, setDeadlineTask] = useState<Task | null>(null);
  const [receipt, setReceipt] = useState<TaskReceipt | null>(null);
  const [undoError, setUndoError] = useState('');
  function notify(next: TaskReceipt | null) { setReceipt(next); setUndoError(''); }
  async function undo(change: Exclude<TaskReceipt, { kind: 'rolled' }>) {
    const { task } = change;
    try {
      const restored = change.kind === 'deadline' ? await call('tasks.save', deadlineInput(task, change.previous))
        : await call('tasks.restore', { id: task.id, expectedVersion: task.version });
      notify(null);
      if (change.kind === 'delete' && taskCalendarDate(restored) !== date) openDay?.(taskCalendarDate(restored), task.id);
    } catch (error) {
      const current = state.tasks.find(t => t.id === task.id);
      setUndoError((error as {code?:string}).code === 'CONFLICT'
        ? `事项已变更，未覆盖后续修改。${current && !current.deletedAt ? `当前为「${current.title}」· ${taskCalendarDate(current)}` : ''}`
        : error instanceof Error ? error.message : '撤销失败，请重试。');
    }
  }
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [newTitles, setNewTitles] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const drafts = useRef(titles);
  const bases = useRef(new Map<string, Task>());
  const pending = useRef(new Map<string, Promise<Task>>());
  const newInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const today = localDate();
  const taskDays = useMemo(() => groupedTasks(state.tasks).days, [state.tasks]);
  const visible = useMemo(() => dayTasks(taskDays.get(date) ?? [], date), [taskDays, date]);
  const creating = newTitles[date] !== undefined;
  const [dragging, setDragging] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<{ id: string; after: boolean } | null>(null);
  const drag = useRef<{ id: string; completed: boolean; date: string; signature: string; items: { id: string; expectedVersion: number }[] } | null>(null);
  const dragPointer = useRef<{ x: number; y: number } | null>(null);
  const signature = `${date}:${visible.map(t => `${t.id}/${t.version}`).join(',')}`;
  const canReorder = visible.length > 1 && !busy && !editing && !creating && !saving.size && !visible.some(t => titles[t.id] !== undefined);
  function clearDrag() { drag.current = null; dragPointer.current = null; setDragging(null); setInsertion(null); }
  useEffect(clearDrag, [signature]);
  useEffect(() => {
    if (!dragging) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') clearDrag(); };
    let frame: number;
    let lastFrame = performance.now();
    const scroll = (time: number) => {
      const elapsed = Math.min(100, time - lastFrame); lastFrame = time;
      const container = list.current, pointer = dragPointer.current;
      if (!drag.current) return;
      if (container && pointer) {
        const bounds = container.getBoundingClientRect();
        const edge = Math.min(bounds.height / 4, container.querySelector<HTMLElement>('.task-row')?.offsetHeight ?? bounds.height / 10);
        if (pointer.x >= bounds.left && pointer.x <= bounds.right && pointer.y >= bounds.top && pointer.y <= bounds.bottom) {
          const distance = pointer.y < bounds.top + edge ? pointer.y - bounds.top - edge : pointer.y > bounds.bottom - edge ? pointer.y - bounds.bottom + edge : 0;
          const before = container.scrollTop;
          container.scrollTop += distance * elapsed / 60;
          if (before !== container.scrollTop) {
            const target = document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>('.task-row[data-task-id]');
            const rect = target?.getBoundingClientRect();
            const next = target && rect && container.contains(target) && target.dataset.taskId !== drag.current.id && visible.find(task => task.id === target.dataset.taskId)?.completed === drag.current.completed
              ? { id: target.dataset.taskId!, after: pointer.y >= rect.top + rect.height / 2 } : null;
            setInsertion(previous => previous?.id === next?.id && previous?.after === next?.after ? previous : next);
          }
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);
    window.addEventListener('keydown', cancel);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', cancel); };
  }, [dragging]);
  function validDrag(event: DragEvent, target?: Task) {
    return canReorder && drag.current?.signature === signature && event.dataTransfer.types.includes('application/x-workday-task') && (!target || target.completed === drag.current?.completed);
  }
  function dropPosition(event: DragEvent<HTMLDivElement>, id: string) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { id, after: event.clientY >= bounds.top + bounds.height / 2 };
  }
  function dropTask(event: DragEvent<HTMLDivElement>, targetTask: Task) {
    if (!validDrag(event, targetTask)) return;
    event.preventDefault();
    const snapshot = drag.current!;
    const target = dropPosition(event, targetTask.id);
    clearDrag();
    if (snapshot.id === target.id || event.dataTransfer.getData('application/x-workday-task') !== snapshot.id) return;
    const items = snapshot.items.filter(item => item.id !== snapshot.id);
    items.splice(items.findIndex(item => item.id === target.id) + Number(target.after), 0, snapshot.items.find(item => item.id === snapshot.id)!);
    if (items.every((item, index) => item.id === snapshot.items[index].id)) return;
    void run(() => call('tasks.reorder', { date: snapshot.date, items }));
  }
  useEffect(() => {
    if (creating) {
      newInput.current?.focus({ preventScroll: true });
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    }
  }, [date, creating]);
  function changeTitle(id: string, title?: string) {
    const next = { ...drafts.current };
    if (title === undefined) { delete next[id]; bases.current.delete(id); }
    else next[id] = title;
    drafts.current = next;
    setTitles(next);
    setErrors(previous => ({ ...previous, [id]: '' }));
  }
  async function saveTitle(task: Task): Promise<Task> {
    const underway = pending.current.get(task.id);
    if (underway) return underway;
    const title = drafts.current[task.id];
    if (title === undefined) return task;
    if (title.trim() === task.title) { changeTitle(task.id); return task; }
    const base = bases.current.get(task.id) ?? task;
    const request = (async () => {
      try {
        if (!title.trim()) throw new InputError('内容不能为空');
        const saved = await call('tasks.save', { id: base.id, expectedVersion: base.version, title: title.trim(), notes: base.notes, date: base.date, dueDate: base.dueDate, projectId: base.projectId, completed: base.completed });
        changeTitle(task.id);
        return saved;
      } catch (error) {
        bases.current.delete(task.id);
        setErrors(previous => ({ ...previous, [task.id]: error instanceof Error ? error.message : String(error) }));
        throw error;
      }
    })();
    pending.current.set(task.id, request);
    setSaving(previous => new Set(previous).add(task.id));
    try { return await request; }
    finally {
      pending.current.delete(task.id);
      setSaving(previous => { const next = new Set(previous); next.delete(task.id); return next; });
    }
  }
  function act(task: Task, action: (saved: Task) => unknown | Promise<unknown>) {
    void run(async () => action(await saveTitle(task)));
  }
  function removeNew(planned: string) {
    setNewTitles(previous => { const next = { ...previous }; delete next[planned]; return next; });
    setErrors(previous => ({ ...previous, [`new:${planned}`]: '' }));
  }
  async function saveNew(planned: string, title: string, continuous = false) {
    const key = `new:${planned}`;
    if (pending.current.has(key)) return false;
    if (!title.trim()) { if (!continuous) removeNew(planned); return true; }
    setErrors(previous => ({ ...previous, [key]: '' }));
    const request = call('tasks.save', { title: title.trim(), notes: '', date: planned, dueDate: null, projectId: null, completed: false });
    pending.current.set(key, request);
    setSaving(previous => new Set(previous).add(key));
    try {
      const saved = await request;
      if (saved.date !== planned) notify({kind:'rolled',task:saved});
      if (continuous && newInput.current && document.activeElement === newInput.current && newInput.current.dataset.day === planned) {
        setNewTitles(previous => ({ ...previous, [planned]: '' }));
        requestAnimationFrame(() => {
          if (newInput.current?.dataset.day === planned && list.current) list.current.scrollTop = list.current.scrollHeight;
        });
      } else removeNew(planned);
      return true;
    }
    catch (error) { setErrors(previous => ({ ...previous, [key]: error instanceof Error ? error.message : String(error) })); return false; }
    finally {
      pending.current.delete(key);
      setSaving(previous => { const next = new Set(previous); next.delete(key); return next; });
    }
  }
  const weekday = new Date(`${date}T12:00:00`).toLocaleDateString('zh-CN', { weekday: 'long' });
  const dayLabel = date === today ? weekday + ' · 今天' : weekday;
  return <section className="day-panel" aria-label={`${date} ${dayLabel}的日程`}>
    <AgendaBanner date={date} dayLabel={dayLabel} weatherPreference={weatherPreference} />
    <div className="task-list" ref={list} data-task-sorting={!!dragging || undefined}
      onDragOver={event => {
        if (!validDrag(event)) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move';
        dragPointer.current = { x: event.clientX, y: event.clientY };
      }} onDragLeave={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) { dragPointer.current = null; setInsertion(null); }
      }} onDrop={clearDrag}>
      <DayMeetings date={date} result={meetings} loading={meetingsLoading} onEdit={meeting => openMeetingEditor?.(date,meeting)} />
      <DaySchedules date={date} />
      <section className="day-group day-items" aria-label="事项">
        <DayGroupHeading icon="square" title="事项" count={visible.length} />
      {visible.map(t => {
        const movable = canReorder && visible.some(other => other.id !== t.id && other.completed === t.completed);
        const project = state.projects.find(p => p.id === t.projectId);
        const projectName = t.projectId ? project?.name ?? '项目' : '空';
        const characters = Array.from(projectName);
        const shortName = characters.length > 6 ? characters.slice(0, 6).join('') + '…' : projectName;
        const changeProject = (projectId: string | null) => {
          if (projectId === t.projectId) return;
          act(t, saved => call('tasks.save', { id: saved.id, expectedVersion: saved.version, title: saved.title, notes: saved.notes, date: saved.date, dueDate: saved.dueDate, projectId, completed: saved.completed }));
        };
        return <div className={`task-row ${t.completed ? 'completed' : ''}`} data-task-id={t.id} key={t.id}
          data-dragging={dragging === t.id || undefined} data-drop-position={insertion?.id === t.id ? insertion.after ? 'after' : 'before' : undefined}
          onDragOver={event => {
            if (!validDrag(event, t)) { setInsertion(null); return; }
            event.preventDefault(); event.dataTransfer.dropEffect = 'move';
            setInsertion(t.id === drag.current!.id ? null : dropPosition(event, t.id));
          }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInsertion(null); }}
          onDrop={event => dropTask(event, t)}>
          <UnstyledButton type="button" className="task-drag-handle" aria-label={`排序 ${t.title}`} aria-description="拖动或用上下方向键调整同状态事项的顺序" aria-disabled={!movable} draggable={movable}
            onDragStart={event => {
              if (!movable || pending.current.size || visible.some(task => drafts.current[task.id] !== undefined)) { event.preventDefault(); return; }
              drag.current = { id: t.id, completed: t.completed, date, signature, items: visible.map(task => ({ id: task.id, expectedVersion: task.version })) };
              event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-workday-task', t.id);
              event.dataTransfer.setDragImage(event.currentTarget.parentElement!, 0, event.currentTarget.parentElement!.offsetHeight / 2);
              setDragging(t.id);
            }} onDragEnd={clearDrag}
            onKeyDown={event => {
              if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
              event.preventDefault();
              if (!movable) return;
              const index = visible.findIndex(task => task.id === t.id), next = index + (event.key === 'ArrowUp' ? -1 : 1);
              if (next < 0 || next >= visible.length || visible[next].completed !== t.completed) return;
              const ordered = [...visible], button = event.currentTarget;
              [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
              void run(async () => {
                await call('tasks.reorder', { date, items: ordered.map(task => ({ id: task.id, expectedVersion: task.version })) });
                if (button.isConnected) { button.focus({ preventScroll: true }); button.scrollIntoView({ block: 'nearest' }); }
              });
            }}><Icon name="grip-vertical" size="taskAction" /></UnstyledButton>
          <Checkbox aria-label={`完成 ${t.title}`} checked={t.completed} disabled={busy} onChange={() => act(t, saved =>
            call('tasks.save', { id: saved.id, expectedVersion: saved.version, title: saved.title, notes: saved.notes, date: saved.date, dueDate: saved.dueDate, projectId: saved.projectId, completed: !saved.completed })
          )} />
        <Hint label={titles[t.id] ?? t.title}><div className="task-title">
          <TextInput aria-label={`待办内容 ${t.title}`} maxLength={300} value={titles[t.id] ?? t.title} readOnly={saving.has(t.id) || busy} error={errors[t.id]}
            onChange={event => { if (!bases.current.has(t.id)) bases.current.set(t.id, t); changeTitle(t.id, event.currentTarget.value); }}
            onBlur={() => void saveTitle(t).catch(() => {})}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
              if (event.key === 'Escape' && !saving.has(t.id)) { changeTitle(t.id); event.currentTarget.blur(); }
            }} />
        </div></Hint>
        <div className="task-actions" role="group" aria-label={`事项操作 ${t.title}`}>
          {t.dueDate && <Hint label={`截止日期：${t.dueDate}`}><span className={`task-deadline ${!t.completed && t.dueDate < today ? 'is-overdue' : ''}`} tabIndex={0} aria-label={`截止日期：${t.dueDate}`}>
            <Icon name="calendar-clock" size="taskAction" />
          </span></Hint>}
          <Menu position="bottom-end" width="var(--size-priorityMenu)" withinPortal>
            <Hint label={`优先级 ${t.priority}`}><span className="task-priority-control" data-reveal={t.priority === 'P2' || undefined}><Menu.Target><UnstyledButton type="button" className="task-priority-picker" data-priority={t.priority} disabled={busy} aria-label={`优先级 ${t.title}：${t.priority}`}>
              {t.priority}
            </UnstyledButton></Menu.Target></span></Hint>
            <Menu.Dropdown aria-label="选择优先级">
              {taskPriorities.map(priority => <Menu.Item key={priority} disabled={busy} rightSection={priority === t.priority ? <Icon name="check" size="sm" /> : undefined} onClick={() => {
                if (priority !== t.priority) act(t, saved => call('tasks.save', { id: saved.id, expectedVersion: saved.version, title: saved.title, notes: saved.notes, date: saved.date, dueDate: saved.dueDate, projectId: saved.projectId, completed: saved.completed, priority }));
              }}><span className="task-priority-label" data-priority={priority}>{priority}</span></Menu.Item>)}
            </Menu.Dropdown>
          </Menu>
          <Menu position="bottom-end" width="var(--size-taskMenu)" withinPortal>
            <Hint label={t.projectId ? `${projectName}${project?.archived ? '（已归档）' : ''}` : '未关联项目'}><span className="task-project-control" data-reveal={!t.projectId || undefined}><Menu.Target><UnstyledButton type="button" className="task-project-picker tag" disabled={busy} aria-label={`关联项目 ${t.title}：${projectName}`}>
              {t.projectId ? shortName : <Icon name="folder" size="taskAction" />}
            </UnstyledButton></Menu.Target></span></Hint>
            <Menu.Dropdown className="task-project-menu" aria-label="关联项目">
              <Menu.Label>关联项目</Menu.Label>
              <Menu.Item disabled={busy} rightSection={!t.projectId ? <Icon name="check" size="sm" /> : undefined} onClick={() => changeProject(null)}>空</Menu.Item>
              {state.projects.filter(p => !p.archived).map(p => <Menu.Item key={p.id} disabled={busy} title={p.name} rightSection={p.id === t.projectId ? <Icon name="check" size="sm" /> : undefined} onClick={() => changeProject(p.id)}>{p.name}</Menu.Item>)}
            </Menu.Dropdown>
          </Menu>
          <div className="task-tools" data-reveal>
            {askTask && <Hint label="交给 AI"><ActionIcon type="button" size="var(--size-taskAction)" className="task-quick-action" aria-label={`交给 AI ${t.title}`} disabled={busy || !!project?.archived} onClick={() => act(t, askTask)}>
              <Icon name="sparkles" size="taskAction" />
            </ActionIcon></Hint>}
            {!t.completed && <Hint label="修改截止日期"><ActionIcon type="button" size="var(--size-taskAction)" className="task-quick-action" aria-label={`修改截止日期 ${t.title}`} disabled={busy} onClick={() => act(t, setDeadlineTask)}>
              <Icon name="calendar-clock" size="taskAction" />
            </ActionIcon></Hint>}
            <Hint label="编辑与改期"><ActionIcon type="button" size="var(--size-taskAction)" className="task-edit-action" aria-label={`编辑与改期 ${t.title}`} disabled={busy} onClick={() => act(t, saved => setEditing(saved))}>
              <Icon name="pencil" size="taskAction" />
            </ActionIcon></Hint>
            <Hint label="删除待办"><span className="hint-target task-delete-action" tabIndex={busy ? 0 : undefined}><ActionIcon type="button" size="var(--size-taskAction)" className="danger-icon" aria-label={`删除 ${t.title}`} disabled={busy} onClick={() => act(t, async saved => {
              const task = await call('tasks.delete', { id: saved.id, expectedVersion: saved.version });
              notify({kind:'delete', task});
            })}>
              <Icon name="trash" size="taskAction" />
            </ActionIcon></span></Hint>
          </div>
        </div>
      </div>;
      })}
      {creating && <div className="task-row task-new-row" key={`new:${date}`}>
        <Checkbox disabled aria-label="新待办未保存" />
        <div className="task-title">
          <TextInput ref={newInput} data-day={date} aria-label="新增待办内容" placeholder={date < today ? '未完成事项将移至今天' : '回车继续添加，Esc 退出'} maxLength={300} value={newTitles[date]} readOnly={saving.has(`new:${date}`)} error={errors[`new:${date}`]}
            onChange={event => { const title = event.currentTarget.value; setNewTitles(previous => ({ ...previous, [date]: title })); setErrors(previous => ({ ...previous, [`new:${date}`]: '' })); }}
            onBlur={event => void saveNew(date, event.currentTarget.value)}
            onKeyDown={event => {
              const intent = newTaskKey(event.nativeEvent);
              if (!intent) return;
              event.preventDefault();
              if (intent === 'continue') void saveNew(date, event.currentTarget.value, true);
              else if (pending.current.has(`new:${date}`)) event.currentTarget.blur();
              else removeNew(date);
            }} />
        </div>
      </div>}
      {!visible.length && !creating && <div className="day-empty" role="img" aria-label="暂无待办"><EmptyArt kind="tasks" /></div>}
      </section>
    </div>
    {receipt && <div className="agenda-receipt" role="status">
      <span title={receipt.task.title}>{receiptText(receipt)} · {receipt.task.title}</span>
      {openDay && receipt.kind === 'rolled' && <UnstyledButton type="button" onClick={() => openDay(receipt.task.date,receipt.task.id)}>查看</UnstyledButton>}
      {receipt.kind !== 'rolled' && <UnstyledButton type="button" disabled={busy} onClick={() => void run(() => undo(receipt))}>{receipt.kind === 'delete' ? '撤销删除' : '撤销修改'}</UnstyledButton>}
      <ActionIcon type="button" aria-label="关闭事项提示" onClick={() => notify(null)}><Icon name="x" size="sm"/></ActionIcon>
    </div>}
    {undoError && <p className="error agenda-error" role="alert">{undoError}</p>}
    <div className="day-footer"><div className="task-add">
      <Hint label="新增待办"><UnstyledButton type="button" aria-label="新增待办" disabled={busy || saving.has(`new:${date}`)} onMouseDown={event => event.preventDefault()} onClick={async () => {
        if (creating && newTitles[date].trim() && !await saveNew(date, newTitles[date])) return;
        setNewTitles(previous => ({ ...previous, [date]: '' }));
        newInput.current?.focus();
        if (list.current) list.current.scrollTop = list.current.scrollHeight;
      }}><Icon name="plus" size="md" />新增待办</UnstyledButton></Hint>
    </div><MeetingShortcuts onAdd={() => openMeetingEditor?.(date)} /></div>
    {editing && <TaskEditor task={editing} date={date} onClose={() => setEditing(null)} />}
    {deadlineTask && <TaskDeadlineEditor task={deadlineTask} onClose={() => setDeadlineTask(null)}
      onSaved={task => notify({ kind: 'deadline', task, previous: deadlineTask.dueDate })} />}
  </section>;
}

function DayGroupHeading({icon,title,count}:{icon:'presentation'|'square'|'alarm-clock';title:string;count?:number}) {
  return <h3 className="day-group-heading"><Icon name={icon} size="md" /><span>{title}</span>{count!==undefined&&<span className="day-group-count">{count}</span>}</h3>;
}

function DayMeetings({date,result,loading,onEdit}:{date:string;result?:MeetingsResult|null;loading?:boolean;onEdit:(meeting:LocalMeeting)=>void}) {
  const { state: { active } } = useRecording();
  const entries=!loading ? groupedMeetings(result)?.get(date)??[] : [];
  const current=entries.find(meeting => meeting.id===active?.meetingId);
  const pinned=active && !current;
  if(!entries.length && !pinned)return null;
  return <section className="day-group day-meetings" aria-label="会议">
    <DayGroupHeading icon="presentation" title="会议" count={entries.length + (pinned ? 1 : 0)} />
    {pinned && <MeetingRow meeting={null} active={active} />}
    {entries.map(meeting => {
      const local=result?.localMeetings?.[meeting.id];
      return <MeetingRow key={`${meeting.id}/${meeting.start}`} meeting={meeting} onEdit={local ? () => onEdit(local) : undefined}
        time={meetingTime(meeting,result!.timezone)} active={meeting===current ? active : null} />;
    })}
  </section>;
}

function DaySchedules({date}: {date: string}) {
  const { state, call, openChat, go } = useApp();
  const [retry, setRetry] = useState<CalendarSchedule | null>(null);
  const monthKey = date.slice(0,7);
  const days = useMemo(() => monthDays(new Date(monthKey + '-01T12:00:00')), [monthKey]);
  const { month, timezone } = useScheduleMonth(days);
  const slots = month.days.get(date);
  if (!slots?.length) return null;
  return <section className="day-group day-schedules" aria-label="当日计划">
    <DayGroupHeading icon="alarm-clock" title="计划" count={slots.length}/>
    {slots.map(slot => {
      const key = runKey(slot.scheduleId, slot.at);
      const result = month.results.get(key);
      const time = DateTime.fromISO(slot.at).setZone(timezone).toFormat('HH:mm');
      const status = result?.delivery?.partial && result.status==='success' ? '部分完成' : slotStatus[slot.status];
      const plan = state.schedules.find(s=>s.id===slot.scheduleId);
      const latest = plan?.assistant && state.runs.filter(r=>r.scheduleId===plan.id).at(-1);
      const canRetry = plan?.assistant ? !!(latest && latest.id===result?.id && latest.assistantKey && latest.assistantEpoch===plan.assistantEpoch &&
        (latest.status!=='success' || latest.delivery?.partial) && latest.status!=='running') : slot.status==='missed';
      const attention = plan?.assistant && result && (result.delivery?.partial || ['interrupted','failed','missed','cancelled'].includes(slot.status));
      const label = slot.name + ' · ' + status;
      const chatId = result?.conversationId;
      return <div key={key} className="meeting-row agenda-plan">
        <time dateTime={slot.at} className="meeting-time">{time}</time>
        <div className="agenda-plan-copy">
          <Hint label={label}><span tabIndex={0} className="meeting-title">{slot.name}</span></Hint>
          {(result?.error || result?.delivery?.partial) && <small>{result.error ?? result.delivery?.missing[0]}</small>}
        </div>
        {attention ? <UnstyledButton type="button" aria-label={'待我处理 '+slot.name+' · '+status}
          onClick={()=>go('定时任务',undefined,{id:slot.scheduleId})}>待我处理</UnstyledButton>
          : <span className="agenda-plan-state">{status}</span>}
        {chatId && <UnstyledButton type="button" aria-label={'打开结果 ' + slot.name} onClick={() => openChat(chatId)}>查看结果</UnstyledButton>}
        {canRetry && <UnstyledButton type="button" aria-label={'补跑 ' + slot.name}
          disabled={state.runs.some(r => r.scheduleId === slot.scheduleId && r.status === 'running')}
          onClick={() => setRetry(slot)}>补跑</UnstyledButton>}
      </div>;
    })}
    {retry && <Confirm title="补跑定时任务" submit="立即运行" onClose={() => setRetry(null)} onConfirm={async () => {
      try {
        const original = month.results.get(runKey(retry.scheduleId,retry.at));
        const run = await call('schedules.run', { id: retry.scheduleId, triggerId: crypto.randomUUID(),
          ...(original?.assistantKey ? {retryRunId:original.id} : {}) });
        if (run.conversationId) openChat(run.conversationId);
      } catch (error) {
        throw new InputError(error instanceof Error ? error.message : '补跑失败，请检查计划绑定。');
      }
    }}>
      {month.results.get(runKey(retry.scheduleId,retry.at))?.assistantKey ?
        <p>补跑「{retry.name}」，结果写回本次晨报。下次执行时间不变。</p> :
        <p>按当前绑定手动运行一次「{retry.name}」，可能消耗模型额度。原来的错过记录和下次执行时间都会保留。</p>}
    </Confirm>}
  </section>;
}
