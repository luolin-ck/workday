import type { Operations } from './api';
import type { Schedule } from './types';

// IPC payloads are JSON. Preserve array order, but allow different object key order.
function bindingKey(value: Operations['schedules.save']['input'], harness = value.harness) {
  const { projectId, prompt, model, opponent, context, spec } = value;
  return JSON.stringify({ projectId, prompt, model, opponent, context, spec, harness, assistant:value.assistant }, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : item);
}

export function sameScheduleBinding(old: Schedule, next: Operations['schedules.save']['input']): boolean {
  return bindingKey(old) === bindingKey(next, next.harness ?? old.harness);
}
