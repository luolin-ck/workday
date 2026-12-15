import {useEffect, useRef} from 'react';
import type {Knowledge,Task} from '../../shared/types';

type Intent = {kind: 'task'; task: Task} | {kind: 'knowledge'; knowledge: Knowledge} | {kind: 'example'; text: string};
type Destination = {projectId: string | null; conversationId: string | null; home: boolean};
let pending: (Destination & {intent: Intent}) | undefined;
const receivers = new Set<() => void>();

export function requestCompose(target: Destination, intent: Intent) {
  pending = {...target, intent};
  // A new page may still be mounting, or the same composer may already be open.
  requestAnimationFrame(() => receivers.forEach(receive => receive()));
}

export function useComposeIntent(projectId:string|null, conversationId:string|null, home:boolean, onIntent:(intent:Intent)=>void) {
  const latest = useRef(onIntent);
  latest.current = onIntent;
  useEffect(() => {
    const receive = () => {
      if (!pending || pending.projectId !== projectId || pending.conversationId !== conversationId || pending.home !== home) return;
      const {intent} = pending;
      pending = undefined;
      latest.current(intent);
    };
    receivers.add(receive);
    const frame = requestAnimationFrame(receive);
    return () => { receivers.delete(receive); cancelAnimationFrame(frame); };
  },[projectId,conversationId,home]);
}
