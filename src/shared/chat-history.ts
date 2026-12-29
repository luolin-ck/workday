import type {Message,ModelRef} from './types';
import type {HarnessGraph} from './cowork';

type UserIndex = {byId: Map<string, Message | null>; byRequest: Map<string, Message | null>};
export const chatMessageKey = (conversationId: string, id: string) => JSON.stringify([conversationId, id]);
function userIndex(messages: Message[]): UserIndex {
  const index: UserIndex = {byId: new Map(), byRequest: new Map()};
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const [map, id] of [[index.byId, message.id], [index.byRequest, message.requestId]] as const) {
      const idKey = chatMessageKey(message.conversationId, id);
      map.set(idKey, map.has(idKey) ? null : message);
    }
  }
  return index;
}
function linkedUser(message: Message, index: UserIndex): Message | undefined {
  const snapshot = message.snapshot && typeof message.snapshot === 'object' && !Array.isArray(message.snapshot)
    ? message.snapshot as {userMessageId?: unknown} : undefined;
  const declared = [message.replyToMessageId, snapshot?.userMessageId].filter(id => id !== undefined);
  const original = index.byRequest.get(chatMessageKey(message.conversationId, message.requestId));
  if (declared.length) {
    if (declared.some(id => typeof id !== 'string' || id !== declared[0])) return;
    const user = index.byId.get(chatMessageKey(message.conversationId, declared[0] as string));
    if (!user || original === null || (original && original.id !== user.id)) return;
    return user;
  }
  return original ?? undefined;
}

export function chatUserResolver(messages: Message[]): (message: Message) => Message | undefined {
  const index = userIndex(messages);
  return message => linkedUser(message, index);
}

// Keep stored attempts intact. Completed articles require an explicit successful replacement.
export function visibleChatMessages(messages: Message[]): Message[] {
  const users = userIndex(messages), newest = new Map<string, string>(), hidden = new Set<Message>();
  const byId = new Map<string, {message: Message; position: number} | null>();
  messages.forEach((message, position) => {
    const id = chatMessageKey(message.conversationId, message.id);
    byId.set(id, byId.has(id) ? null : {message, position});
  });
  messages.forEach((message, position) => {
    if (message.role !== 'assistant' || message.status !== 'complete') return;
    if (!byId.get(chatMessageKey(message.conversationId, message.id))) return;
    const replacement = (message.snapshot as {replacesMessageId?: unknown} | undefined)?.replacesMessageId;
    if (typeof replacement !== 'string') return;
    const target = byId.get(chatMessageKey(message.conversationId, replacement));
    if (!target || target.position >= position || target.message.role !== 'assistant' || target.message.status !== 'complete' || target.message.requestId === message.requestId) return;
    const user = linkedUser(message, users), previousUser = linkedUser(target.message, users);
    if (user && previousUser && user.id === previousUser.id) hidden.add(target.message);
  });
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'assistant') continue;
    const user = linkedUser(message, users);
    if (!user) continue;
    const turn = chatMessageKey(user.conversationId, user.id), latestRequest = newest.get(turn);
    if (latestRequest && latestRequest !== message.requestId && ['failed', 'cancelled'].includes(message.status)) hidden.add(message);
    if (!latestRequest) newest.set(turn, message.requestId);
  }
  return messages.filter(message => !hidden.has(message));
}

export function acceptRetryAttempt(messages: Message[], conversationId: string, retry: {requestId: string; userMessageId: string; continuationPrefix?:string}, createdAt: string): Message[] {
  const user = userIndex(messages).byId.get(chatMessageKey(conversationId, retry.userMessageId));
  if (!user) return messages;
  const matches = (message: Message) => message.conversationId === conversationId && message.requestId === retry.requestId && message.role === 'assistant';
  const prefixSnapshot=retry.continuationPrefix!==undefined?{continuationPrefix:retry.continuationPrefix}:{};
  if (messages.some(matches)) return messages.map(message => {
    if(!matches(message))return message;
    const prefixed=(message.snapshot as {continuationPrefix?:string}|undefined)?.continuationPrefix===retry.continuationPrefix;
    return {...message,replyToMessageId:message.replyToMessageId??user.id,
      content:retry.continuationPrefix!==undefined&&message.status==='running'&&!prefixed?retry.continuationPrefix+message.content:message.content,
      ...(retry.continuationPrefix!==undefined?{snapshot:{...(message.snapshot as object|undefined),...prefixSnapshot}}:{})};
  });
  return [...messages, {id: `stream-${retry.requestId}`, conversationId, requestId: retry.requestId, replyToMessageId: user.id, role: 'assistant', status: 'running', content: retry.continuationPrefix??'', ...(retry.continuationPrefix!==undefined?{snapshot:prefixSnapshot}:{}), createdAt}];
}

export function messageModel(message:Message):ModelRef|undefined {
  return (message.snapshot as {model?:ModelRef}|undefined)?.model;
}

export function singleHistoryDestination(graph:HarnessGraph|undefined, destination:string) {
  return !graph || graph.nodes.every(node=>node.type!=='debate' && (node.type==='verify' || node.type==='decision' || node.type==='plan' || (node.type==='loop'?node.body:[node]).every(role=>!role.model || role.model.sourceId===destination)));
}

export interface HistorySource {sourceId:string;sourceVersion:number}
export type HistoryTransfer=HistorySource & {destinationVersion:number};
export const sameHistorySource=(a:HistorySource|undefined,b:HistorySource|undefined)=>!!a&&a.sourceId===b?.sourceId&&a.sourceVersion===b.sourceVersion;

export function messageHistorySources(messages:Message[],legacy?:HistorySource){
  const attempts=new Map<string,HistorySource|null>(), sources=new Map<Message,HistorySource>();
  for(const item of messages){
    const sourceId=messageModel(item)?.sourceId,sourceVersion=(item.snapshot as {sourceVersion?:number}|undefined)?.sourceVersion;
    if(!sourceId||!sourceVersion)continue;
    const source={sourceId,sourceVersion},key=chatMessageKey(item.conversationId,item.requestId);
    attempts.set(key,attempts.has(key)&&!sameHistorySource(attempts.get(key)??undefined,source)?null:source);
  }
  // Older user rows only recorded the source version on their matching reply.
  let legacyPrefix=true;
  for(const item of messages){
    const model=messageModel(item);
    if(model)legacyPrefix=false;
    const source=attempts.get(chatMessageKey(item.conversationId,item.requestId));
    if(source&&model?.sourceId===source.sourceId)sources.set(item,source);
    else if(!item.snapshot&&legacyPrefix&&legacy)sources.set(item,legacy);
  }
  return sources;
}

export function boundedChatText(messages:Message[], sources:Map<Message,HistorySource>, destination:HistorySource, shared?:HistorySource):Message[] {
  const userFor=chatUserResolver(messages), result:Message[]=[];
  let remaining=60000;
  for(const item of visibleChatMessages(messages).reverse()){
    if(item.status!=='complete'||!item.content||item.role==='tool')continue;
    const user=item.role==='user'?item:userFor(item);
    if(!user)continue;
    const source=sources.get(item);
    if(!sameHistorySource(source,destination)&&!sameHistorySource(source,shared))continue;
    if(item.content.length>remaining||result.length===20)break;
    result.push(item);
    remaining-=item.content.length;
  }
  return result.reverse();
}

/** Only an identified source in this conversation can be selected for a transfer. */
export function previousHistorySource(messages:Message[], conversationId:string|null, destination?:HistorySource):HistorySource|undefined {
  if (!destination || !conversationId) return;
  const chat=messages.filter(m=>m.conversationId===conversationId),sources=messageHistorySources(chat);
  for (let i=chat.length-1;i>=0;i--) {
    const message=chat[i],source=sources.get(message);
    if (message.role==='user' && message.status==='complete' && message.content.trim() && source && source.sourceId!==destination.sourceId) {
      const rows=boundedChatText(chat,sources,destination,source);
      return rows.some(m=>sameHistorySource(sources.get(m),source))?source:undefined;
    }
  }
}
