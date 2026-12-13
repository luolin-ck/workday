import { useEffect, useMemo, useState } from 'react';
import type { WorkArtifact, WorkInput, WorkSession, WorkStatus } from '../../shared/cowork';
import type { Message } from '../../shared/types';
import { useApp } from '../shared/ui';

export const activeWorkStatuses: WorkStatus[] = ['running', 'paused', 'waiting_user', 'interrupted'];
export function useCowork(conversationId: string | null, enabled: boolean) {
  const { state, call, report } = useApp();
  const [fetched, setFetched] = useState<WorkSession[]>([]);
  const hasSnapshot = state.workSessions !== undefined;
  useEffect(() => {
    if (!conversationId || !enabled || hasSnapshot) return;
    let latest = 0;
    const read = () => {
      const ticket = ++latest;
      void call('work.list', { conversationId }).then(items => { if (ticket === latest) setFetched(items); }).catch(error => { if (ticket === latest) report(error.message); });
    };
    read();
    const unsubscribe = window.workday.subscribe(event => { if (event.type === 'stateChanged') read(); });
    return () => { latest++; unsubscribe(); };
  }, [conversationId, enabled, hasSnapshot, call, report]);
  const works = useMemo(() => (state.workSessions ?? fetched).filter(work => enabled && work.conversationId === conversationId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [state.workSessions, fetched, enabled, conversationId]);
  return { works, activeWork: works.find(work => activeWorkStatuses.includes(work.status)) };
}

// Generated HTML never receives the application bridge, same-origin privileges,
// scripts, network access, forms, popups, or navigation from preview links.
export function artifactPreviewDocument(html: string) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  document.querySelectorAll('script, iframe, frame, frameset, object, embed, link, meta, base, form').forEach(node => node.remove());
  document.querySelectorAll('*').forEach(node => {
    for (const attribute of [...node.attributes]) {
      if (/^on/i.test(attribute.name) || ['srcdoc', 'formaction', 'action', 'target', 'download'].includes(attribute.name.toLowerCase()) || ((node.localName === 'a' || node.localName === 'area') && /href$/i.test(attribute.name))) node.removeAttribute(attribute.name);
    }
  });
  const csp = document.createElement('meta'); csp.httpEquiv = 'Content-Security-Policy';
  csp.content = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
  document.head.prepend(csp);
  return '<!doctype html>' + document.documentElement.outerHTML;
}
export function WorkFileContents({name,mime,text}:{name:string;mime:string;text:string}) {
  return <div className="artifact-preview">{mime === 'text/html' ? <iframe title={name+' 安全预览'} sandbox="" referrerPolicy="no-referrer" srcDoc={artifactPreviewDocument(text)}/> : <pre>{text}</pre>}</div>;
}
export function groupReplyWork(messages:Message[],works:WorkSession[]) {
  const owners=new Map<string,Message|null>();
  const replyIds=new Set<string>();
  const userTurns=new Map<string,string>();
  for (const message of messages) {
    if (message.role==='user') userTurns.set(message.id,message.conversationId);
    if (message.role!=='assistant') continue;
    replyIds.add(message.id);
    owners.set(message.requestId,owners.has(message.requestId)?null:message);
  }
  const workForReply=new Map<string,WorkSession>();
  const artifactsForReply=new Map<string,WorkArtifact[]>();
  const unboundArtifacts:WorkArtifact[]=[];
  // A retry can replace the assistant row. Keep guidance on the stable user turn
  // without creating a second prompt, a retry target or another jump marker.
  const inputs=new Map<string,Map<string,WorkInput>>();
  for (const work of works) {
    if (work.inbox?.length && userTurns.get(work.userMessageId)===work.conversationId) {
      const turn=inputs.get(work.userMessageId)??new Map<string,WorkInput>();
      for(const input of work.inbox) if(!turn.has(input.id)) turn.set(input.id,input);
      inputs.set(work.userMessageId,turn);
    }
    const live=owners.get(work.requestId);
    const replyId=replyIds.has(work.assistantMessageId) ? work.assistantMessageId :
      live?.id==='stream-'+work.requestId ? live.id : undefined;
    if (!replyId) {unboundArtifacts.push(...work.artifacts);continue;}
    if (!workForReply.has(replyId)) workForReply.set(replyId,work);
    if (work.artifacts.length) {
      const previous=artifactsForReply.get(replyId);
      artifactsForReply.set(replyId,previous ? [...previous,...work.artifacts] : work.artifacts);
    }
  }
  const guidanceByUser=new Map<string,WorkInput[]>();
  for (const [user,turn] of inputs) {
    guidanceByUser.set(user,[...turn.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.revision-b.revision));
  }
  return {owners,workForReply,artifactsForReply,unboundArtifacts,guidanceByUser};
}
