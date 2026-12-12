import type { Message, ToolCall } from '../../shared/types';
import {upsertReplyActivity} from '../../shared/chat-stream';

import {chatMessageKey as key} from '../../shared/chat-history';
export {acceptRetryAttempt,chatUserResolver,visibleChatMessages} from '../../shared/chat-history';

// Map insertion order keeps the first appearance of a call in place when its
// result arrives. A late running snapshot cannot overwrite a finished receipt.
export function mergeToolCalls(first: ToolCall[] = [], updates: ToolCall[] = []): ToolCall[] {
  const calls = new Map(first.map(tool => [tool.id, tool]));
  for (const tool of updates) {
    const previous = calls.get(tool.id);
    if (tool.status==='waiting_user' && previous?.status && !['running','waiting_user'].includes(previous.status)) continue;
    if (previous?.status && (!tool.status || tool.status === 'running' &&
      (previous.status !== 'running' || previous.result && !tool.result))) continue;
    calls.set(tool.id, tool);
  }
  return [...calls.values()];
}

export function inlineToolMessages(messages: Message[]): Message[] {
  const owners = new Map<string, Message | null>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const request = key(message.conversationId, message.requestId);
    owners.set(request, owners.has(request) ? null : message);
  }
  const receipts = new Map<Message, ToolCall[]>();
  const folded = new Set<Message>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const owner = owners.get(key(message.conversationId, message.requestId));
    if (!owner) continue;
    const calls = receipts.get(owner) ?? [];
    if (message.toolCalls?.length) calls.push(...message.toolCalls);
    else {
      const previous = owner.toolCalls?.find(tool => tool.id === message.toolCallId);
      calls.push({...previous,id:message.toolCallId ?? message.id,name:previous?.name ?? '',arguments:previous?.arguments ?? '',result:message.content});
    }
    receipts.set(owner, calls);
    folded.add(message);
  }
  return messages.filter(message => !folded.has(message)).map(message => {
    const calls = receipts.get(message);
    return calls ? { ...message, toolCalls: mergeToolCalls(message.toolCalls, calls) } : message;
  });
}

export function failChatAttempt(messages: Message[], conversationId: string, requestId: string, errorText: string, createdAt: string): Message[] {
  const error = errorText || '回复失败，服务未提供错误详情。';
  const index = messages.findIndex(m => m.conversationId === conversationId && m.requestId === requestId && m.role === 'assistant');
  if (index >= 0) {
    return messages.map((m, i) => i === index ? { ...m, status: 'failed', error } : m);
  }
  const latestUser = messages.filter(m => m.conversationId === conversationId && m.role === 'user').at(-1);
  if (!latestUser) return messages;
  return [...messages, { id: `stream-${requestId}`, conversationId, requestId, replyToMessageId: latestUser.id, role: 'assistant', content: '', status: 'failed', error, createdAt }];
}

// A history request begun before a stream/acceptance update must not erase that update.
export function mergeChatHistory(result: Message[], current: Message[]): Message[] {
  const same = (left: Message, right: Message) => left.conversationId === right.conversationId &&
    (left.id === right.id || (left.role === 'assistant' && right.role === 'assistant' && left.requestId === right.requestId));
  const merged = result.map(message => {
    if (message.status !== 'running') return message;
    const live = current.find(item => same(item, message));
    if (live && live.status !== 'running') return live;
    if (message.role !== 'assistant' || !live) return message;
    // At a tool boundary text can be unchanged while a new ordered part is live.
    const newer = live.content.length >= message.content.length && (live.parts?.length ?? 0) >= (message.parts?.length ?? 0) ? live : message;
    let stream=newer;
    for(const p of (newer===live?message:live).parts??[])if(p.type==='activity')stream=upsertReplyActivity(stream,p.activity);
    return {...message, content:stream.content, parts:stream.parts,
      ...(message.toolCalls || live.toolCalls ? {toolCalls:mergeToolCalls(message.toolCalls,live.toolCalls)} : {})};
  });
  for (const live of current) {
    if (!merged.some(item => same(item, live))) merged.push(live);
  }
  return merged;
}
