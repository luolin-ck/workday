import type { Meeting, ModelRef, Result } from './types';

export interface MeetingPack {
  status: 'absent' | 'outdated' | 'downloading' | 'verifying' | 'installed' | 'removing' | 'failed' | 'unsupported';
  bytes: number;
  total: number;
  version: string;
  error?: string;
}

export interface MeetingHeader {
  id: string;
  meetingId: string | null; // Older transcripts may predate a calendar association.
  title: string;
  startedAt: string; // ISO, independent of the scheduled time
  endedAt: string | null;
  durationMs: number;
  version: number;
}
export interface MeetingTurn {
  id: string;
  startMs: number; // relative to startedAt, including pauses
  endMs: number;
  speaker: string; // stable local label, e.g. 发言人 1
  text: string;
  kind: 'speech' | 'gap' | 'note';
  uncertain?: boolean;
  original?: string;
}
export interface MeetingMinute {
  stale?: boolean;
  kind: '决定' | '行动项' | '待确认' | '要点' | '概览' | '议题' | '逻辑图';
  heading?: string;
  steps?: string[];
  text: string;
  turnIds: string[];
}
export interface MeetingRecord extends MeetingHeader {
  turns: MeetingTurn[];
  names: Record<string,string>;
  minutes: MeetingMinute[];
  minutesStale: boolean;
  reviewIncomplete?: boolean;
  generating?: boolean;
  minutesError?: string;
}
export interface MeetingActive extends MeetingHeader {
  status: 'preparing' | 'recording' | 'paused' | 'interrupted' | 'finishing';
  speakerCount?: number; // This recording only. 0 or unset means automatic.
  device: string;
  level: number; // 0..1
  partial: string;
  message?: string;
}
export interface MeetingState {
  revision: number;
  autoMinutes?: boolean;
  // Visible menu only. A level/partial update (null) retains this session's lines.
  // An absent preview clears them, including when the panel hides.
  preview?: Array<Pick<MeetingTurn, 'id' | 'startMs' | 'speaker' | 'text'>> | null;
  pack: MeetingPack;
  active: MeetingActive | null;
  records: MeetingHeader[];
  detail: MeetingRecord | null;
  error?: string;
}

export type MeetingCommand =
  | {type:'state' | 'install' | 'cancelInstall' | 'remove'}
  | {type:'autoMinutes'; enabled:boolean}
  | {type:'start'|'show'; meeting: Meeting}
  | {type:'pause' | 'resume' | 'finish' | 'cancelStart'; id:string}
  | {type:'speakerCount'; id:string; count:number}
  | {type:'open'; id:string|null}
  | {type:'note'; id:string; text:string}
  | {type:'saveNote'; text:string}
  | {type:'rename'; id:string; version:number; speaker:string; name:string}
  | {type:'revise'; id:string; version:number; turnId:string; text:string; speaker?:string}
  | {type:'split'; id:string; version:number; turnId:string; at:number}
  | {type:'merge'; id:string; version:number; turnId:string}
  | {type:'summarize'; id:string; version:number; model:ModelRef; configVersion:number}
  | {type:'delete'; id:string; version:number};

export interface MeetingBridge {
  onActivity?(listener:(revision:number,active:MeetingActive)=>void):()=>void;
  command(command:MeetingCommand): Promise<Result<MeetingState>>;
  subscribe(listener:(state:MeetingState)=>void):()=>void;
  onOpen(listener:(meeting:Meeting)=>void):()=>void;
}
