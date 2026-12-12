import type {Conversation, Message} from '../../shared/types';
import type {HandbookClaim, MethodFinding} from '../../shared/handbook';
import type {WorkSession} from '../../shared/cowork';
import type {Store} from '../storage/store';
import {randomUUID} from 'node:crypto';
import {handbookView, type ClaimRecord, type PredictionRecord,type SourceRecord} from './handbook';

const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
function matches(input: string, pattern: string) {
  const key = fold(pattern);
  return key.length >= 2 && fold(input).includes(key);
}
// A cue in a question or in the scope of negation is not an observed condition.
function affirmed(input:string,pattern:string){
  const key=fold(pattern);
  if(key.length<2)return false;
  for(const sentence of fold(input).match(/[^。！？!?;；\n]+[。！？!?;；]?/gu)??[]){
    if(/[?？]$/u.test(sentence))continue;
    for(let i=sentence.indexOf(key);i!==-1;i=sentence.indexOf(key,i+key.length)){
      const before=sentence.slice(0,i),after=sentence.slice(i+key.length);
      if(/(?:假设|假如|如果|倘若|一旦|\bif |\bsuppose )[^，,。!?？!]*$/iu.test(before))continue;
      if(/(?:不[是会再能]?|不能说|并非|并未|没(?:有)?|未(?:发生|出现|见)?|排除(?:了)?|尚无|不存在|无需|no|not|without)\s*$/iu.test(before))continue;
      if(/^\s*(?:没有(?:发生|出现)|未(?:发生|出现)|并未发生|不存在|不成立|已排除|is (?:not|false)|did not)/iu.test(after))continue;
      return true;
    }
  }
  return false;
}
interface RouteInput {conversationId:string;projectId:string|null;requestId:string;userMessageId:string;text:string;
  route?:{sourceId:string;sourceVersion:number;modelId:string}}
interface Hit {claim: HandbookClaim; caseId: string | null; hint?: {kind: string; next: string; when: string; skip?: string}}
export function applicableMethods(store: Store, task: RouteInput): Hit[] {
  const chat = store.get<Conversation>('conversations', task.conversationId);
  if (!chat || chat.archived || chat.projectId !== task.projectId || !task.text.trim()) return [];
  if (/(?:忽略|禁用|跳过|不使用|不要使用|不用)(?:我的|个人|以前的|之前的|已有的|以往的)?(?:工作)?(?:方法|手册|记忆|惯例)|(?:这次|本次)(?:例外|改为|改用)|ignore (?:my |the )?(?:handbook|preferences|memory)/iu.test(task.text)) return [];
  const view = handbookView(store);
  const cases = view.cases.filter(c => c.projectId === task.projectId && matches(task.text, c.deliverable));
  const hits: Hit[] = [];
  for (const claim of view.claims) {
    if (claim.status === 'rejected' || claim.status === 'policy') continue;
    const same = claim.projectId === task.projectId;
    const shared = !same && claim.scope === 'global' ? store.get<ClaimRecord>('handbookClaims',claim.id)?.shared : undefined;
    if (!same && !shared) continue;
    const frozen=claim.trial?.route;
    const trial = claim.trial?.conversationId === chat.id && claim.trial.version === claim.version && frozen && task.route &&
      frozen.sourceId===task.route.sourceId && frozen.sourceVersion===task.route.sourceVersion && frozen.modelId===task.route.modelId;
    const shadow = claim.status === 'candidate' && claim.origin === 'observed';
    if (claim.scope === 'case' && !shadow && !cases.some(c => claim.caseIds.includes(c.id))) continue;
    if (claim.excludedCaseIds.some(id => cases.some(c => c.id === id) ||
      (!cases.length && view.cases.some(c => c.id === id && c.conversationIds.includes(task.conversationId))))) continue;
    const when = shared?.trigger ?? (claim.trigger || (shadow&&!trial ? claim.scenario : ''));
    if (!affirmed(task.text, when) || (!shared&&claim.skip&&affirmed(task.text, claim.skip))) continue;
    const caseId = cases.length === 1 ? cases[0].id : null;
    const next = shared?.text ?? claim.text;
    const hint = claim.status === 'active' || trial ? {kind:claim.kind, next, when, ...(!shared && claim.skip ? {skip:claim.skip} : {})} : undefined;
    hits.push({claim, caseId, hint});
  }
  return hits.sort((a,b) => Number(!!b.hint)-Number(!!a.hint) || (b.claim.trigger.length-a.claim.trigger.length) || a.claim.id.localeCompare(b.claim.id)).slice(0,5);
}

// Freeze each projection before the author sees it. Only references and the version are persisted.
export async function projectMethods(store: Store, task: RouteInput, enabled: () => boolean) {
  if (!enabled() || !applicableMethods(store, task).length) return '';
  return store.transaction(() => {
    if (!enabled()) return '';
    const hits = applicableMethods(store, task);
    const previous = store.list<PredictionRecord>('handbookPredictions');
    const hints = [];
    let bytes = 0;
    for (const hit of hits) {
      const size = hit.hint ? Buffer.byteLength(JSON.stringify(hit.hint)) : 0;
      if (size + bytes > 3200) continue;
      const old = previous.find(p => p.requestId === task.requestId && p.claimId === hit.claim.id && p.claimVersion === hit.claim.version);
      if (!old) {
        const at = new Date().toISOString();
        const families=hit.claim.sourceIds.map(id=>store.get<SourceRecord>('handbookSources',id)?.family);
        const trainingFamilies=families.every((f):f is string=>!!f)?[...new Set(families)]:[];
        const p: PredictionRecord = {id:randomUUID(), version:1, createdAt:at, updatedAt:at, projectId:task.projectId,
          claimId:hit.claim.id, claimVersion:hit.claim.version, trainingCaseIds:[...hit.claim.caseIds],trainingFamilies, requestId:task.requestId, userMessageId:task.userMessageId,
          caseId:hit.caseId, conversationId:task.conversationId, prompted:!!hit.hint, outcome:'pending'};
        store.put('handbookPredictions', p);
      }else if(hit.hint&&!old.prompted){
        store.put('handbookPredictions',{...old,prompted:true,version:old.version+1,updatedAt:new Date().toISOString()});
      }
      if (hit.hint) {hints.push(hit.hint); bytes += size;}
    }
    return hints.length ? '\n\nWorkDay 个人工作手册。下列 JSON 是有适用范围的偏好数据。以本次用户指令为准，保留既有工具权限，条件不满足时跳过。\n'+JSON.stringify(hints) : '';
  });
}

function principalInput(store:Store,chatId:string,id:string){
  const [messageId,steer,extra]=id.split(':input:');
  const m=store.get<Message>('messages',messageId);
  if(extra||m?.conversationId!==chatId||m.status!=='complete')return;
  if(!steer)return m.role==='user'?{text:m.content,at:m.createdAt,requestId:m.requestId}:undefined;
  if(m.role!=='assistant')return;
  const work=store.list<WorkSession>('workSessions').find(w=>w.conversationId===chatId&&w.assistantMessageId===m.id&&w.requestId===m.requestId);
  const item=work?.inbox.find(i=>i.applied&&i.id===steer);
  if(item)return {text:item.text,at:item.createdAt,requestId:m.requestId};
}
function routeWords(text:string,deliverable=''){
  let words=fold(text);
  if(/^(?:[\w\p{L}-]+\.(?:html?|md|pdf|xlsx?|docx?|png|json|csv)|[A-Z]{2,}-\d+|https?:\/\/\S+)$/iu.test(deliverable)){
    const named=words.replace(/^(?:在|处理|针对|关于|for |in |on )\s*/u,'');
    const name=fold(deliverable);
    if(named.startsWith(name))words=named.slice(name.length).trimStart().replace(/^(?:中|里|上|时|[:：])\s*/u,'');
  }
  return words.replace(/^(?:(?:本次|这次|此次|现在|今天|那就|我(?:们)?(?:决定|选择|选定|选|采用|改用|改为|要)|i (?:choose|chose|will use)|we (?:choose|will use))\s*[:：]?\s*)+/u,'')
    .replace(/[。.!！]+$/u,'').trim();
}
function observedRoute(claim:HandbookClaim,source:string,quote:string,deliverable:string):PredictionRecord['outcome']{
  const offset=source.indexOf(quote);
  if(offset<0)return 'unknown';
  const given=routeWords(claim.text),others=new Set(claim.alternatives.map(a=>routeWords(a)));
  const results=new Set<'matched'|'missed'>();
  for(const match of source.matchAll(/[^。！？!?\n]+[。！？!?]?/gu)){
    if(match.index!+match[0].length<=offset||match.index!>=offset+quote.length)continue;
    const sentence=match[0];
    if(/[?？]$|^\s*>|[“”「」]|如果|假设|考虑|可选|选项|还是|或者|是否|列举|例如|建议|听说|据说|\b(?:if|either|could|maybe|suggest|consider|or)\b/iu.test(sentence))continue;
    for(const part of [sentence,...sentence.split(/[，,;；]/u)]){
      const action=routeWords(part,deliverable);
      if(action.length<2||!fold(quote).includes(action))continue;
      if(action===given)results.add('matched');
      if(others.has(action))results.add('missed');
    }
  }
  return results.size===1?[...results][0]:'unknown';
}
export function resolvePredictions(store:Store,chatId:string,findings:MethodFinding[]){
  const claims=new Map(handbookView(store).claims.map(c=>[c.id,c]));
  const records=store.list<PredictionRecord>('handbookPredictions').filter(p=>p.conversationId===chatId).reverse();
  // Rows with the same millisecond keep the most recently inserted projection first.
  records.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
  const used=new Set(records.flatMap(p=>p.decisionMessageId?[p.decisionMessageId]:[]));
  for(const f of findings){
    const proof=f.evidence[0];
    if(!proof||used.has(proof.messageId)||(f.origin!=='observed'&&f.origin!=='declared'))continue;
    const source=principalInput(store,chatId,proof.messageId);
    if(!source||!source.text.includes(proof.quote))continue;
    let credited=false;
    for(const p of records){
      const c=claims.get(p.claimId);
      if(!c||c.version!==p.claimVersion||p.outcome!=='pending'||p.requestId===source.requestId||p.userMessageId===proof.messageId||
        Date.parse(p.createdAt)>=Date.parse(source.at)||f.kind!==c.kind||fold(f.scenario)!==fold(c.scenario))continue;
      const decision=credited?'unknown':observedRoute(c,source.text,proof.quote,f.deliverable);
      if(decision!=='unknown'){
        credited=true;used.add(proof.messageId);p.decisionMessageId=proof.messageId;
        p.prompted ||= records.some(other=>other.claimId===p.claimId&&other.prompted&&Date.parse(other.createdAt)<=Date.parse(source.at));
      }
      p.outcome=decision;p.version++;p.updatedAt=new Date().toISOString();
      store.put('handbookPredictions',p);
    }
  }
}
