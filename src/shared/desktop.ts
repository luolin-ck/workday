import type { AttachmentRef, ContextOwner } from './chat-context';
import type { Result } from './types';

export type WindowPrompt = {
  kind: 'select' | 'read' | 'click' | 'scroll' | 'screenshot' | 'reference' | 'permission';
  recipient?: string;
  window?: string;
  action?: string;
  image?: string;
};
export type WindowCrop = {x: number; y: number; width: number; height: number};
export type DesktopState = {id: string; prompt?: WindowPrompt; status: string};
export interface DesktopBridge {
  reference(owner: ContextOwner): Promise<Result<AttachmentRef[]>>;
  respond(id: string, allow: boolean, crop?: WindowCrop): Promise<void>;
  subscribe(listener: (state: DesktopState | null) => void): () => void;
}
