export type DesktopTarget = {
  pid: number;
  windowId: number;
  bundleId: string;
  title: string;
  app: string;
  instance: string;
};
/** Top-left origin, fractions of the selected content. Never screen coordinates. */
export type WindowRect = {x: number; y: number; width: number; height: number};
export type DesktopElement = {
  token: string;
  role: string;
  label: string;
  value?: string;
  enabled?: boolean;
  secure?: boolean;
  bounds?: WindowRect;
};
export interface DesktopDriver {
  observe(signal: AbortSignal): Promise<DesktopElement[]>;
  click(token: string, signal: AbortSignal): Promise<void>;
  scroll(direction: 'up' | 'down', signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
export type DesktopAction = {action: 'observe' | 'screenshot' | 'readText'} | {action: 'click'; ref: string}
  | {action:'guide'; ref:string}
  | ({action:'guide'; frame:string} & WindowRect)
  | {action:'locate'; frame:string; x:number; y:number; label:string}
  | {action:'search'; ref:string; text:string}
  | {action: 'scroll'; direction: 'up' | 'down'};
export interface DesktopContext {
  conversationId: string;
  requestId: string;
  projectId: string | null;
  recipient: string;
  guideOnly?: boolean;
  signal: AbortSignal;
}
export interface DesktopHost {
  execute(context: DesktopContext, action: DesktopAction): Promise<{result: Record<string, unknown>; image?: string}>;
  release(requestId: string): void;
  revoke(): void;
  active(requestId: string): boolean;
}
