import type { Message, MessageActivity, MessagePart, ModelActivity } from './types';

export type ReplyStream = Pick<Message, 'content' | 'parts'>;
export const maxReplyActivities = 32;
export const maxActivityText = 4000;

// Construct a public record explicitly. CLI payloads can have private fields even on public events.
export function publicModelActivity(value:unknown):ModelActivity|undefined {
  if (!value || typeof value !== 'object') return;
  const {kind,id,status,text} = value as Record<string,unknown>;
  if (typeof id !== 'string' || !id || id.length > 300 || (status !== 'running' && status !== 'complete')) return;
  if (kind === 'compaction') return {kind,id,status};
  if ((kind === 'commentary' || kind === 'summary') && typeof text === 'string' && text.trim())
    return {kind,id,status,text:text.slice(0,maxActivityText)};
}

export function upsertReplyActivity<T extends ReplyStream>(reply:T, activity:MessageActivity):T {
  const parts = reply.parts ?? (reply.content ? [{type:'text' as const,text:reply.content}] : []);
  const index = parts.findIndex(p => p.type === 'activity' && p.activity.id === activity.id);
  if (index < 0) {
    if (parts.filter(p => p.type === 'activity').length >= maxReplyActivities) return reply;
    return {...reply,parts:[...parts,{type:'activity',activity}]};
  }
  const old = (parts[index] as Extract<MessagePart,{type:'activity'}>).activity;
  if (old.kind !== activity.kind || old.status === 'complete' || old.status === 'ended' && activity.status !== 'complete') return reply;
  if (old.status === activity.status && (!('text' in activity) || 'text' in old && old.text.length >= activity.text.length)) return reply;
  const updated = parts.slice();
  updated[index] = {type:'activity',activity};
  return {...reply,parts:updated};
}

export function endReplyActivities<T extends ReplyStream>(reply:T):T {
  if (!reply.parts?.some(p => p.type === 'activity' && p.activity.status === 'running')) return reply;
  return {...reply,parts:reply.parts.map(p => p.type === 'activity' && p.activity.status === 'running'
    ? {type:'activity',activity:{...p.activity,status:'ended'}} : p)};
}

export function appendReplyText<T extends ReplyStream>(reply: T, text: string): T {
  if (!text) return reply;
  const content = reply.content + text;
  if (!reply.parts) return { ...reply, content };
  const parts = reply.parts.slice();
  const last = parts.at(-1);
  if (last?.type === 'text') parts[parts.length - 1] = { type: 'text', text: last.text + text };
  else parts.push({ type: 'text', text });
  return { ...reply, content, parts };
}

export function markReplyTool<T extends ReplyStream>(reply: T, id: string): T {
  if (reply.parts?.some(part => part.type === 'tool' && part.id === id)) return reply;
  const parts: MessagePart[] = reply.parts?.slice() ?? (reply.content ? [{ type: 'text', text: reply.content }] : []);
  parts.push({ type: 'tool', id });
  return { ...reply, parts };
}

// On restart the model replaces its unfinished tail. Earlier commentary and
// completed tool positions still belong to this request.
export function resumeReply(reply: ReplyStream, prefix = ''): ReplyStream {
  if (!reply.parts) return { content: prefix };
  const settled = endReplyActivities(reply).parts!;
  const boundary = settled.map(p => p.type).lastIndexOf('tool');
  const parts = settled.filter((p,i) => i <= boundary || p.type !== 'text');
  return appendReplyText({ content: '', parts }, prefix);
}

export function finishReply(reply: ReplyStream, answer: string): ReplyStream {
  const settled = endReplyActivities(reply);
  const parts = settled.parts;
  if (!parts) return { ...settled, content: answer };
  const tail = parts.slice(parts.map(p => p.type).lastIndexOf('tool') + 1);
  const lastText = tail.map(p => p.type === 'text' ? p.text : '').join('');
  // A resumed or corrected turn may replace a draft without streaming the new
  // answer. Keep the earlier tool history and activities, not a second draft.
  if (lastText === answer) return { ...settled, content: answer };
  return resumeReply(settled, answer);
}
