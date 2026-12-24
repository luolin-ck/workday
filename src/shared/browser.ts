import type { ContextOwner } from './chat-context';

// Only classify text entered in the address bar. Links and AI navigation are always URLs.
export function addressBarIntent(input: string): 'url' | 'search' | 'invalid' {
  const text = input.trim();
  if (!text || /^[./~]/.test(text) || /[\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text)) return 'invalid';
  // Never turn a rejected URL or local address into a search.
  if (/[/@]|https?:/i.test(text) || /^(?:localhost\b|\[|\d+(?:\.\d+){3}\b)/i.test(text)) return 'url';
  const siteQuery = /^site:\S+/i.test(text);
  const schemeOrPort = /^[a-z][\w+.-]*:/i.test(text);
  const [first] = text.split(/\s/, 1);
  const domain = /[.。．｡]/.test(first) && (first === text || /[?#]/.test(first));
  if (!siteQuery && (schemeOrPort || domain)) return 'url';
  const sensitive = /(?:api[_ -]?key|password|token|secret|cookie|授权码|密码|密钥)\s*[:=：]|^bearer\s+|[\w-]{32,}|\d{11,}/i;
  if (sensitive.test(text)) return 'invalid';
  return 'search';
}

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
