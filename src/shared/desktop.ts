import type { AttachmentRef, ContextOwner } from './chat-context';
import type { Result } from './types';

export type WindowPrompt = {
  kind: 'select' | 'read' | 'click' | 'scroll' | 'search' | 'readText' | 'screenshot' | 'reference' | 'permission';
  guideOnly?: boolean;
  recipient?: string;
  window?: string;
  action?: string;
  image?: string;
};
export type WindowCrop = {x: number; y: number; width: number; height: number};
export type WindowMode = 'guide' | 'step' | 'navigate';
export type DesktopOwner = {conversationId: string; projectId: string | null};
export type DesktopState = {id: string; prompt?: WindowPrompt; status: string};
export interface DesktopBridge {
  setOwner(owner: DesktopOwner | null): Promise<void>;
  reference(owner: ContextOwner): Promise<Result<AttachmentRef[]>>;
  respond(id: string, allow: boolean, crop?: WindowCrop, mode?: WindowMode): Promise<void>;
  subscribe(listener: (state: DesktopState | null) => void): () => void;
}
