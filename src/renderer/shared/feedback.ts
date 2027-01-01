import type { Task } from '../../shared/types';
import type { Operations, WorkDayBridge } from '../../shared/api';
import { systemFeedbackMessages, type SystemFeedbackMessage } from '../../shared/feedback';
export type Reporter = (text: string) => void;
export class InputError extends Error {}
export function reportFailure(error: unknown, report: Reporter, local?: Reporter, chat = false) {
  const text = error instanceof Error ? error.message : String(error);
  const field = error instanceof InputError || error instanceof SyntaxError || (error as {code?:string})?.code === 'INVALID';
  if (local && (chat || field)) local(text); else report(text);
}
export type Call = <K extends keyof Operations>(operation: K, input: Operations[K]['input'], report?: Reporter) => Promise<Operations[K]['output']>;
const reads = new Set(['mobile.link','context.conversations','skills.catalog','skills.externalList','skills.externalPreview','skills.externalOpen','context.attachments.preview','context.attachments.pick','context.attachments.remove','context.attachments.transfer','projects.pickDirectory','settings.executionDefaults','settings.executionPolicies','sources.codexStatus','sources.codexInstall','sources.openApiKeys','sources.usage','harness.list','harness.discover','workflow.openSource','workflow.n8nSearch','workflow.n8nBind','workflow.n8nCurrent','workflow.n8nRelease','workflow.n8nPreview','workflow.n8nCancel','workflow.n8nRun','workflow.n8nStatus','harness.get','work.list','work.get','media.read','work.artifact.read','work.artifact.open','credentials.status','state.get','weather.search','weather.query','meetings.query','holidays.query','holidays.openSource','conversations.history','components.session','components.readDraftFile','schedules.runs','mcp.call','mcp.readResource','data.backup','data.validate']);
export function createRuntimeCall(bridge: Pick<WorkDayBridge,'call'>, refresh: () => Promise<void>, report: Reporter, updateTasks?: (tasks:Task[])=>void): Call {
  return async (operation, payload, originReport = report) => {
    const result = await bridge.call(operation, payload);
    if (!result.ok) throw Object.assign(new Error(`${result.error.message}（${result.error.code}）`), {code: result.error.code});
    if (updateTasks && (operation === 'tasks.save' || operation === 'tasks.delete' || operation === 'tasks.restore' || operation === 'tasks.reorder')) {
      updateTasks(operation === 'tasks.reorder' ? result.value as Task[] : [result.value as Task]);
    } else if (!reads.has(operation)) await refresh().catch(() => originReport('操作已提交，但界面刷新失败。请刷新页面，勿重复提交。'));
    return result.value;
  };
}
export function createSystemReporter(notify: (input: {message: SystemFeedbackMessage}) => Promise<boolean>): Reporter {
  const sent = new Map<string, number>();
  return text => {
    if (!text.trim()) return;
    const message = systemFeedbackMessages.includes(text as SystemFeedbackMessage) ? text as SystemFeedbackMessage : systemFeedbackMessages[0];
    const now = Date.now();
    if (now - (sent.get(message) ?? -Infinity) < 5000) return;
    sent.set(message, now);
    try { void Promise.resolve(notify({message})).catch(() => {}); } catch {}
  };
}
export function createFeedbackStore() {
  type Slot = {key: string; text: string; target?: Slot};
  const slots = new Map<string, Slot>(), listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const retain = (slot: Slot) => { slots.delete(slot.key); slots.set(slot.key, slot); while (slots.size > 64) slots.delete(slots.keys().next().value!); };
  const getSlot = (key: string) => { let slot = slots.get(key); if (!slot) { slot = {key, text: ''}; retain(slot); } return slot; };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get(key: string) { return slots.get(key)?.text ?? ''; },
    reporter(key: string): Reporter {
      const origin = getSlot(key);
      return text => { let slot = origin; while (slot.target) slot = slot.target; slot.text = text.slice(0,600); retain(slot); emit(); };
    },
    clear(key: string) { const slot = slots.get(key); if (slot) { slot.text = ''; emit(); } },
    move(from: string, to: string) {
      const source = slots.get(from); if (!source || from === to) return;
      const target = getSlot(to); target.text = source.text || target.text; source.target = target; slots.delete(from); emit();
    },
  };
}
