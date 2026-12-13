import type { Task } from '../../shared/types';

// A delayed IPC reply or full snapshot must not undo a newer task event.
export function mergeTasks(current: Task[], changes: Task[]): Task[] {
  if (!changes.length) return current;
  const incoming = new Map(changes.map(task => [task.id, task]));
  let changed = false;
  const rows = current.map(task => {
    const next = incoming.get(task.id);
    incoming.delete(task.id);
    if (!next || task.version >= next.version) return task;
    changed = true;
    return next;
  });
  return incoming.size ? [...rows, ...incoming.values()] : changed ? rows : current;
}

// A write emits stateChanged before its IPC reply. Batch the two requests but
// let a commit during a running read trigger a fresh snapshot.
export function batchRefresh(read: () => Promise<void>) {
  let queued: Promise<void> | undefined;
  return () => {
    if (!queued) queued = new Promise<void>((resolve,reject) => {
      setTimeout(() => { queued = undefined; read().then(resolve,reject); }, 8);
    });
    return queued;
  };
}
