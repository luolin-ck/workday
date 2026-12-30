import type { MeetingRecord } from './meeting-records';

// Stored offsets include pauses for wall-clock alignment and speaker review.
// Apply the same recording clock to every view before filtering or paging.
export function recordingOffsets(record: MeetingRecord) {
  const offsets = new Map<string, number>();
  let skipped = 0, gapEnd = 0;
  for (const turn of record.turns) {
    const ms = Math.max(0, turn.startMs - skipped);
    offsets.set(turn.id, record.endedAt ? Math.min(ms, record.durationMs) : ms);
    if (turn.kind === 'gap') {
      skipped += Math.max(0, turn.endMs - Math.max(gapEnd, turn.startMs));
      gapEnd = Math.max(gapEnd, turn.endMs);
    }
  }
  return offsets;
}
