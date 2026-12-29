import type { MeetingRecord, MeetingTurn } from '../../shared/meeting-records';
import type { ModelRef, Source } from '../../shared/types';

export function speakerName(record: MeetingRecord, turn: MeetingTurn) {
  if (turn.kind === 'note') return '我的手记';
  if (turn.kind === 'gap') return '未记录';
  return Object.hasOwn(record.names, turn.speaker) ? record.names[turn.speaker] : turn.speaker;
}

export function displayedTurns(record: MeetingRecord, query: string, speaker: string, target?: string) {
  if (target) return record.turns;
  const term = query.trim().toLowerCase();
  return record.turns.filter(turn =>
    (!speaker || turn.speaker === speaker) &&
    (!term || turn.text.toLowerCase().includes(term) || speakerName(record, turn).toLowerCase().includes(term))
  );
}

// A null offset follows the tail. A numeric offset stays put as more words arrive.
export const batchSize = 80;
export function transcriptPage(turns: MeetingTurn[], offset: number | null, target?: string) {
  const tail = Math.max(0, turns.length - batchSize);
  const index = target ? turns.findIndex(turn => turn.id === target) : -1;
  const start = index >= 0 ? Math.max(0, Math.min(index - batchSize / 2, tail))
    : tail === 0 || offset === null || offset >= turns.length ? tail : Math.max(0, offset);
  const end = Math.min(start + batchSize, turns.length);
  return { start, end, entries: turns.slice(start, end) };
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
export function correctionOptions(record: MeetingRecord, turn: MeetingTurn, text: string, cursor: number) {
  const index = record.turns.findIndex(t => t.id === turn.id);
  if (!record.endedAt || turn.kind !== 'speech' || text !== turn.text || record.turns[index]?.text !== text) {
    return { at: null, next: null };
  }
  // selectionStart is a UTF-16 index. Never cut inside an emoji or combined character.
  const at = text.slice(0, cursor).trim() && text.slice(cursor).trim() &&
    graphemes.segment(text).containing(cursor)?.index === cursor ? cursor : null;
  const next = record.turns[index + 1];
  return { at, next: next?.kind === 'speech' && text.length + next.text.length < 10000 ? next : null };
}

export function summaryTarget(sources: Source[], model: ModelRef | null) {
  if (!model) return null;
  const source = sources.find(s => s.id === model.sourceId);
  if (!source?.enabled || source.protocol === 'codex-cli' || !source.chatModelIds?.includes(model.modelId)) return null;
  const selected = source.models.find(m => m.id === model.modelId && m.supportsChat !== false);
  return selected ? { model, source: source.name, name: selected.name, configVersion: source.configVersion } : null;
}
