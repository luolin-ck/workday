import type { ContextOwner } from './chat-context';
export type BrowserScope = ContextOwner;
export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  kind: 'web' | 'file';
  /** A generated output or draft verified by the host for this conversation. */
  internal?: boolean;
  loading: boolean;
  back: boolean;
  forward: boolean;
  granted: boolean;
  busy: boolean;
  error?: string;
  output?: { messageId: string; artifactId: string } | { workId: string; artifactId: string };
}
export type BrowserState = { scope: BrowserScope; tabs: BrowserTab[]; activeId: string | null; quote?: string; reveal?: boolean };
export type BrowserTarget =
  | { kind: 'link'; url: string }
  | { kind: 'attachment' | 'media'; messageId: string; index: number }
  | { kind: 'artifact'; workId: string; artifactId: string; fragment?: string }
  | { kind: 'fileDraft'; draftId: string; version: number }
  | { kind: 'taskDraft'; draftId: string; version: number };
export type BrowserCommand =
  | { type: 'state' | 'new' | 'pick' | 'hide' | 'obscure' | 'leave' }
  | { type: 'open'; target: BrowserTarget }
  | {
      type: 'select' | 'close' | 'back' | 'forward' | 'reload' | 'stop' | 'release' | 'grant' | 'quote';
      id: string;
    }
  | { type: 'navigate'; id: string; url: string }
  | { type: 'bounds'; id: string; x: number; y: number; width: number; height: number };
