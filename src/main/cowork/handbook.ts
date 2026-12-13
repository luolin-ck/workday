import {createHash, randomUUID} from 'node:crypto';
import type {HandbookCase, HandbookClaim, HandbookPrediction, HandbookSource, HandbookView, MethodFinding, ReviseClaim} from '../../shared/handbook';
import type {Conversation, Entity, Message, Project} from '../../shared/types';
import type {WorkSession} from '../../shared/cowork';
import type {Store} from '../storage/store';
import {requireThat} from '../validation';
import {assignedCase,type OrganizedCase} from './handbook-cases';

type Group = {caseId: string; sourceIds: string[]; principalId?:string; options?:{action:string;proposer:'user'|'assistant'|'unknown';sourceId:string}[]};
export interface ClaimRecord extends HandbookClaim {
  signature: string;
  supports: Group[];
  shared?: {text: string; trigger: string};
}
export interface SourceRecord extends HandbookSource {span: [number, number]; digest: string; family?:string}
export interface PredictionRecord extends HandbookPrediction {claimVersion: number; userMessageId: string; requestId: string; restored?:boolean; trainingCaseIds?:string[]; trainingFamilies?:string[]; decisionMessageId?: string}
const stamp = () => new Date().toISOString();
const fresh = (): Entity => {const at = stamp(); return {id: randomUUID(), version: 1, createdAt: at, updatedAt: at};};
const changed = <T extends Entity>(item: T): T => ({...item, version: item.version + 1, updatedAt: stamp()});
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const normalize = (text: string) => text.normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/gu, ' ');
const unique = <T>(values: T[]) => [...new Set(values)];
function deliverableFamily(name:string,quote:string) {
  if(!normalize(quote).includes(normalize(name)))return;
  const identifiers=name.match(/https?:\/\/[^\s，。]+|[\w\p{L}-]+\.(?:html?|md|pdf|xlsx?|docx?|png|json|csv)\b|\b[A-Z]{2,}-\d+\b/gu);
  if(identifiers?.length===1)return digest(normalize(identifiers[0]));
}
export function withdrawnMessages(store: Pick<Store,'list'>) {
  return new Set(store.list<SourceRecord>('handbookSources').filter(s => s.withdrawn).map(s => s.messageId));
}

export function original(store: Pick<Store,'list'|'get'>, conversationId: string, messageId: string, projectId: string | null, works?:readonly WorkSession[]) {
  const chat = store.get<Conversation>('conversations', conversationId);
  if (!chat || chat.archived || chat.projectId !== projectId || (projectId && store.get<Project>('projects', projectId)?.archived !== false)) return;
  const [id, supplement] = messageId.split(':input:');
  const msg = store.get<Message>('messages', id);
  if (!msg || msg.conversationId !== chat.id || msg.status !== 'complete' || msg.role === 'tool') return;
  if (!supplement) return {role: msg.role, text: msg.content};
  if (msg.role !== 'assistant') return;
  const work = (works??store.list<WorkSession>('workSessions')).find(w => w.assistantMessageId === msg.id && w.conversationId === chat.id && w.projectId === projectId);
  const item = work?.inbox.find(i => i.id === supplement && i.applied);
  if (item) return {role: 'user' as const, text: item.text};
}

function validSource(store: Store, s: SourceRecord, works?:readonly WorkSession[]) {
  if (s.withdrawn) return false;
  const current = original(store, s.conversationId, s.messageId, s.projectId, works);
  return !!current && current.role === s.role && digest(current.text) === s.digest &&
    Array.from(current.text).slice(...s.span).join('') === s.quote;
}

function readableClaim(row: ClaimRecord, allowed: Set<string>): HandbookClaim | undefined {
  const supports = row.supports.filter(g => g.sourceIds.length && g.sourceIds.every(id => allowed.has(id)));
  if (!supports.length) return;
  const {signature, supports: privateSupports, shared, ...claim} = row;
  return {...claim, sourceIds: unique(supports.flatMap(s => s.sourceIds)), caseIds: unique(supports.map(s => s.caseId))};
}

export function handbookView(store: Store, works?:readonly WorkSession[]): HandbookView {
  const evidence = store.list<SourceRecord>('handbookSources').filter(s => validSource(store, s, works));
  const allowed = new Set(evidence.map(s => s.id));
  const records = store.list<ClaimRecord>('handbookClaims');
  const claims = records.flatMap(row => readableClaim(row, allowed) ?? []);
  const sourceIds = new Set(claims.flatMap(c => c.sourceIds));
  const sources = evidence.filter(s => sourceIds.has(s.id)).map(({digest, span, ...s}) => s);
  const cases = store.list<OrganizedCase>('handbookCases').filter(c => sources.some(s => s.caseId === c.id)).map(c => {
    const own = sources.filter(s => s.caseId === c.id);
    const captionAvailable = !c.captionSourceIds?.length || c.captionSourceIds.every(id => allowed.has(id));
    const decisions=records.flatMap(row => row.supports.filter(g => g.caseId===c.id&&g.sourceIds.length&&g.sourceIds.every(id=>allowed.has(id))).map(g=>{
      const principal=evidence.find(s=>s.id===(g.principalId??g.sourceIds[0]))!;
      const msg=store.get<Message>('messages',principal.messageId.split(':input:')[0]);
      return {claimId:row.id,at:msg?.createdAt??principal.createdAt,chosenBy:row.origin==='observed'&&principal.role==='user'?'user' as const:'unknown' as const,
        options:row.alternatives.map(action=>({action,proposer:g.options?.find(o=>o.action===action&&allowed.has(o.sourceId))?.proposer??'unknown' as const}))};
    })).sort((a,b)=>a.at.localeCompare(b.at));
    const {assignments,...visibleCase}=c;
    return {...visibleCase, decisions, ...(!captionAvailable ? {title:'任务案例', deliverable:own.some(s => s.quote.includes(c.deliverable)) ? c.deliverable : ''} : {}),
      conversationIds: unique(own.map(s => s.conversationId))};
  });
  const byId = new Map(claims.map(c => [c.id, c]));
  const predictions = store.list<PredictionRecord>('handbookPredictions').filter(p => {
    const chat = store.get<Conversation>('conversations', p.conversationId);
    return byId.has(p.claimId) && chat && !chat.archived && chat.projectId === p.projectId;
  });
  const readablePredictions = predictions.map(p => {
    if (!p.decisionMessageId || evidence.some(s => s.messageId === p.decisionMessageId)) return p;
    return {...p, outcome:'unknown' as const};
  });
  return {cases, claims, sources, predictions:readablePredictions};
}

// A repeated subject is not a deliverable identifier. Only an exact, quoted artifact identifier
// can join different chats automatically. A shared source also links follow-ups in this chat.
function caseFor(store: Store, projectId: string | null, chatId: string, f: MethodFinding) {
  const cases = store.list<HandbookCase>('handbookCases').filter(c => c.projectId === projectId);
  const ids = new Set(f.evidence.map(e => e.messageId));
  const previous = store.list<SourceRecord>('handbookSources').find(s => !s.withdrawn && s.conversationId === chatId && ids.has(s.messageId) && validSource(store, s));
  const named = !!f.deliverable && f.evidence.some(e => e.quote.includes(f.deliverable)) &&
    /(?:[\w\p{L}-]+\.(?:html?|md|pdf|xlsx?|docx?|png|json|csv)|\b[A-Z]{2,}-\d+\b|^https?:\/\/)/u.test(f.deliverable);
  const assigned = assignedCase(cases,chatId,f);
  if(assigned && store.list<SourceRecord>('handbookSources').some(s=>s.caseId===assigned.id&&s.conversationId===chatId&&validSource(store,s))) return assigned;
  const matched = cases.find(c => c.id === previous?.caseId && normalize(c.deliverable) === normalize(f.deliverable)) ??
    cases.find(c => normalize(c.deliverable) === normalize(f.deliverable) && (c.conversationIds.includes(chatId) || named) &&
      store.list<SourceRecord>('handbookSources').some(s => s.caseId === c.id && validSource(store, s) && (c.conversationIds.includes(chatId) || s.quote.includes(c.deliverable))));
  if (matched && matched.conversationIds.includes(chatId)) return matched;
  const c = matched ? {...changed(matched), conversationIds: [...matched.conversationIds, chatId]} :
    {...fresh(), projectId, title: f.caseTitle, deliverable: f.deliverable, conversationIds: [chatId]};
  store.put('handbookCases', c);
  return c;
}

export function recordFindings(store: Store, projectId: string | null, chatId: string, findings: MethodFinding[]) {
  const withdrawn = withdrawnMessages(store);
  for (const f of findings) {
    const refs = f.evidence.flatMap(e => {
      const msg = original(store, chatId, e.messageId, projectId);
      if (!e.quote || !msg || withdrawn.has(e.messageId)) return [];
      const pos = msg.text.indexOf(e.quote);
      if (pos < 0) return [];
      const start = Array.from(msg.text.slice(0, pos)).length;
      return [{...e, role: msg.role, family:deliverableFamily(f.deliverable,e.quote), span: [start, start + Array.from(e.quote).length] as [number,number], digest: digest(msg.text)}];
    });
    if (!refs.length || refs.length !== f.evidence.length) continue;
    if (['declared','observed'].includes(f.origin) && !refs.some(r => r.role === 'user')) continue;
    const principal=refs[0];
    const denied=store.list<ClaimRecord>('handbookClaims').some(row=>row.projectId===projectId&&row.kind===f.kind&&row.status==='rejected'&&row.supports.some(g=>{
      const prior=store.get<SourceRecord>('handbookSources',g.principalId??g.sourceIds[0]);
      return prior&&prior.messageId===principal.messageId&&prior.digest===principal.digest&&prior.span[0]<principal.span[1]&&principal.span[0]<prior.span[1];
    }));
    if(denied) continue;
    const c = caseFor(store, projectId, chatId, f);
    const family=refs.map(r=>r.family).find(Boolean);
    const ids: string[] = [];
    for (const r of refs) {
      const existing = store.list<SourceRecord>('handbookSources').find(s => s.caseId === c.id && s.messageId === r.messageId && s.digest === r.digest && s.span[0] === r.span[0] && s.span[1] === r.span[1]);
      const s = existing ?? {...fresh(), projectId, conversationId: chatId, ...r, family:r.family??family, caseId: c.id, withdrawn: false};
      if (!existing) store.put('handbookSources', s);
      ids.push(s.id);
    }
    const sourceIds = unique(ids).sort();
    if (!c.captionSourceIds && !(c as OrganizedCase).assignments?.length && c.version === 1) store.put('handbookCases', {...c, captionSourceIds:sourceIds});
    const {caseTitle, deliverable, evidence, scope, optionSpeakers, ...fields} = f;
    const signature = digest(JSON.stringify([projectId, fields.kind, fields.origin, fields.scenario, fields.text, fields.trigger, fields.skip, fields.alternatives, fields.reason, fields.outcome, scope].map(x => typeof x === 'string' ? normalize(x) : x)));
    const old = store.list<ClaimRecord>('handbookClaims').find(r => r.signature === signature);
    if (old?.status === 'rejected' || old?.supports.some(g => g.caseId === c.id && JSON.stringify(g.sourceIds) === JSON.stringify(sourceIds))) continue;
    const options=(optionSpeakers??[]).flatMap(o=>{
      const i=refs.findIndex(r=>r.messageId===o.messageId&&r.quote.includes(o.action));
      return i<0?[]:[{action:o.action,proposer:o.proposer,sourceId:ids[i]}];
    });
    const group = {caseId: c.id, sourceIds, principalId:ids[0], options};
    const row: ClaimRecord = old ? {...changed(old), supports: [...old.supports, group]} : {
      ...fresh(), projectId, ...fields, signature, scope: scope === 'global' ? 'project' : scope,
      status: f.origin === 'policy' ? 'policy' : f.origin === 'declared' ? 'active' : 'candidate',
      caseIds: [], sourceIds: [], excludedCaseIds: [], supports: [group], revisions: []
    };
    store.put('handbookClaims', row);
  }
}

export function reviseClaim(store: Store, p: ReviseClaim) {
  const view = handbookView(store);
  const row = store.get<ClaimRecord>('handbookClaims', p.claimId);
  requireThat(row && view.claims.some(c => c.id === row.id), '判断的来源已不可用');
  requireThat(row.version === p.expectedVersion, '判断已更新，请刷新后重试', 'CONFLICT');
  const updated = changed(row);
  delete updated.trial;
  if (p.action === 'reject') updated.status = 'rejected';
  else if (p.action === 'exception') {
    requireThat(p.caseId && view.cases.some(c => c.id === p.caseId && c.projectId === row.projectId), '请选择本范围内的案例');
    updated.excludedCaseIds = unique([...row.excludedCaseIds, p.caseId]);
  } else if (p.action === 'project') {if(updated.scope === 'global') updated.scope = 'project'; delete updated.shared;}
  else {
    requireThat(row.origin !== 'policy', '项目制度需保留原归属');
    updated.status = 'active';
    if (p.action === 'adopt' && updated.scope === 'case') updated.scope = 'project';
    if (p.action === 'global') {
      const sharedText=p.sharedText?.trim(), sharedTrigger=p.sharedTrigger?.trim();
      requireThat(sharedText && sharedTrigger, '跨项目使用须另写适用条件和可共享的做法');
      updated.shared = {text: sharedText, trigger: sharedTrigger};
      updated.scope = 'global';
    }
  }
  updated.revisions = [...row.revisions ?? [], {action:p.action, baseVersion:row.version, caseId:p.caseId ?? null, at:stamp()}];
  store.put('handbookClaims', updated);
  return true;
}

export function withdrawSource(store: Store, sourceId: string, version: number) {
  const source = store.get<SourceRecord>('handbookSources', sourceId);
  requireThat(source && source.version === version && !source.withdrawn, '来源已更新，请刷新后重试', 'CONFLICT');
  const blocked = new Set<string>();
  for (const s of store.list<SourceRecord>('handbookSources').filter(s => s.messageId === source.messageId)) {
    blocked.add(s.id);
    store.put('handbookSources', {...changed(s), withdrawn:true, quote:''});
  }
  for (const row of store.list<ClaimRecord>('handbookClaims')) {
    const supports = row.supports.filter(g => !g.sourceIds.some(id => blocked.has(id)));
    if (supports.length === row.supports.length) continue;
    if (supports.length) store.put('handbookClaims', {...changed(row), supports});
    else {
      if (row.status === 'rejected') store.put('handbookClaims', {...changed(row), supports:[], scenario:'', text:'', trigger:'', skip:'', alternatives:[], reason:null, outcome:null, shared:undefined});
      else store.remove('handbookClaims', row.id);
      for (const prediction of store.list<PredictionRecord>('handbookPredictions').filter(p => p.claimId === row.id)) store.remove('handbookPredictions', prediction.id);
    }
  }
  const remaining = store.list<ClaimRecord>('handbookClaims').flatMap(c => c.supports);
  const used = new Set(remaining.flatMap(g=>g.sourceIds));
  for(const orphan of store.list<SourceRecord>('handbookSources'))if(!orphan.withdrawn&&!used.has(orphan.id))store.remove('handbookSources',orphan.id);
  for(const p of store.list<PredictionRecord>('handbookPredictions'))if(p.decisionMessageId===source.messageId)
    store.put('handbookPredictions',{...changed(p),outcome:'unknown',decisionMessageId:undefined});
  for (const c of store.list<HandbookCase>('handbookCases')) {
    if (!remaining.some(g => g.caseId === c.id)) store.put('handbookCases', {...changed(c), title:'', deliverable:'', conversationIds:[],captionSourceIds:[],assignments:[]});
    else if(c.captionSourceIds?.some(id=>!used.has(id))){
      const own=store.list<SourceRecord>('handbookSources').filter(s=>s.caseId===c.id&&used.has(s.id)&&validSource(store,s));
      store.put('handbookCases',{...changed(c),title:'任务案例',deliverable:own.some(s=>s.quote.includes(c.deliverable))?c.deliverable:'',captionSourceIds:[]});
    }
  }
  return true;
}
