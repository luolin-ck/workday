import { createContext, useContext, type ReactNode } from 'react';
import type { Meeting } from '../../shared/types';
import type { MeetingCommand, MeetingPack, MeetingState } from '../../shared/meeting-records';

export const initialState: MeetingState = {
  revision: -1, pack: { status: 'absent', version: '', bytes: 0, total: 0 },
  records: [], active: null, detail: null
};

export function packSize(pack: MeetingPack, progress = false) {
  if (!pack.total) return '';
  const gb = pack.total >= 1_000_000_000;
  const total = gb ? (pack.total / 1_000_000_000).toFixed(2) + ' GB' : Math.round(pack.total / 1_000_000) + ' MB';
  if (!progress) return '约 ' + total;
  const bytes = gb ? (pack.bytes / 1_000_000_000).toFixed(2) : Math.floor(pack.bytes / 1_000_000);
  return bytes + ' / ' + total;
}

export function packGuide(pack: MeetingPack) {
  const action = pack.status === 'outdated' ? '更新' : '安装';
  const size = packSize(pack);
  return {
    hint: '需' + action + '会议转写包',
    dismiss: '暂不' + action,
    message: pack.error || (size ? '模型' + size + '。' : '') + action + '后再点「录制」即可开始。'
  };
}

export function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, '0')).join(':');
}

export type MeetingOrigin = { meeting: Meeting; date: string };
export type RecordingContextValue = {
  state: MeetingState;
  command: (cmd: MeetingCommand) => Promise<void>;
  request: (meeting: Meeting) => void;
  settings: (meeting: Meeting) => void;
  history: () => void;
  back: (() => void) | null;
  focus: MeetingOrigin | null;
  focused: () => void;
  rowVisible?: boolean;
  notice?: ReactNode;
  showRow?: (visible: boolean) => void;
};

export const RecordingContext = createContext<RecordingContextValue>({
  state: initialState, command: async () => {}, request: () => {}, settings: () => {},
  history: () => {}, back: null, focus: null, focused: () => {}
});

export const useRecording = () => useContext(RecordingContext);
