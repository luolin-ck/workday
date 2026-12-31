import { DateTime } from 'luxon';
import { calendarMeetings, calendarSchedules, taskCalendarDate } from '../../shared/dates';
import type { MeetingsResult, Schedule, ScheduleRun, Task } from '../../shared/types';

export function newTaskKey(event: Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'repeat'>) {
  if (event.isComposing || event.keyCode === 229 || event.repeat) return;
  if (event.key === 'Escape') return 'cancel';
  if (event.key === 'Enter') return 'continue';
}

export function deadlineInput(task: Task, dueDate: Task['dueDate']) {
  const { id, version, title, notes, date, projectId, priority, completed, completedDate } = task;
  return { id, expectedVersion: version, title, date, notes, dueDate, projectId, priority, completed, completedDate };
}

export function groupedTasks(tasks: Task[]) {
  const days = new Map<string, Task[]>(), deadlines = new Map<string, Task[]>();
  function add(groups: Map<string, Task[]>, key: string, task: Task) {
    const list = groups.get(key);
    if (list) list.push(task);
    else groups.set(key, [task]);
  }
  for (const task of tasks) {
    if (task.deletedAt) continue;
    add(days, taskCalendarDate(task), task);
    if (task.dueDate && !task.completed) add(deadlines, task.dueDate, task);
  }
  return { days, deadlines };
}

// The grid and selected-day panel consume the same immutable IPC snapshots.
const meetingCache = new WeakMap<MeetingsResult, ReturnType<typeof calendarMeetings>>();
export function groupedMeetings(result?: MeetingsResult | null) {
  if (!result || result.status !== 'ready' && !result.meetings.length) return;
  const cached = meetingCache.get(result);
  if (cached) return cached;
  const days = calendarMeetings(result.meetings, result.startDate, result.endDate, result.timezone);
  meetingCache.set(result, days);
  return days;
}

type ScheduleMonth = {
  runs: ScheduleRun[];
  days: ReturnType<typeof calendarSchedules>;
  results: Map<string, ScheduleRun>;
  created: number;
  expires: number;
};
const months = new WeakMap<Schedule[], Map<string, ScheduleMonth>>();
export const runKey = (id: string, at: string) => id + '/' + Date.parse(at);
export function scheduleMonth(plans: Schedule[], runs: ScheduleRun[], firstDay: string, lastDay: string, zone: string, now = Date.now()) {
  const key = [firstDay, lastDay, zone].join('/');
  let cache = months.get(plans);
  const cached = cache?.get(key);
  if (cached && cached.runs === runs && cached.created <= now && now < cached.expires) return cached;

  const start = DateTime.fromISO(firstDay, { zone }).toMillis();
  const end = DateTime.fromISO(lastDay, { zone }).plus({ days: 1 }).toMillis();
  const results = new Map<string, ScheduleRun>();
  const visible = runs.filter(run => {
    if (run.triggerType !== 'auto' || !run.scheduledFor) return false;
    const at = Date.parse(run.scheduledFor);
    if (!(at >= start && at < end)) return false;
    const id = runKey(run.scheduleId, run.scheduledFor);
    if (!results.has(id)) results.set(id, run);
    return true;
  });
  const days = calendarSchedules(plans, visible, firstDay, lastDay, new Date(now).toISOString(), zone);
  // Manual trials and ad hoc briefs have no scheduled slot. Keep one receipt per role and local day.
  const roles = new Map(plans.filter(p=>p.assistant).map(p=>[p.id,p]));
  const manual = new Map<string,ScheduleRun>();
  for (const r of runs) {
    const role = roles.get(r.scheduleId);
    if (!role || r.triggerType !== 'manual' || !r.delivery || r.assistantEpoch !== role.assistantEpoch) continue;
    const at = Date.parse(r.startedAt);
    if (!(at >= start && at < end && at <= now)) continue;
    const key = r.scheduleId + '/' + DateTime.fromMillis(at,{zone}).toISODate();
    const prev = manual.get(key);
    if (!prev || Date.parse(prev.startedAt)<at) manual.set(key,r);
  }
  for (const r of manual.values()) {
    const plan = roles.get(r.scheduleId)!;
    const date = DateTime.fromISO(r.startedAt,{zone}).toISODate()!;
    const items = days.get(date) ?? [];
    if (items.some(item=>item.scheduleId===plan.id && item.status!=='scheduled')) continue;
    const at = new Date(r.startedAt).toISOString();
    results.set(runKey(plan.id,at),r);
    items.push({scheduleId:plan.id,name:plan.name,at,timezone:plan.spec.timezone,status:r.status,gap:false});
    days.set(date,items.sort((a,b)=>a.at.localeCompare(b.at)));
  }
  let expires = Infinity;
  for (const slots of days.values()) {
    for (const slot of slots) {
      if (slot.status === 'scheduled') expires = Math.min(expires, Date.parse(slot.at) + 1);
    }
  }
  const value = { runs, days, results, created: now, expires };
  if (!cache) { cache = new Map(); months.set(plans, cache); }
  // Retain the grid, an adjacent month and a separately selected date.
  if (!cache.has(key) && cache.size >= 3) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}
