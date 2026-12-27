export type DesktopTarget = {
  pid: number;
  windowId: number;
  bundleId: string;
  title: string;
  app: string;
  instance: string;
};
export type DesktopElement = {
  token: string;
  role: string;
  label: string;
  value?: string;
  enabled?: boolean;
  secure?: boolean;
};
export interface DesktopDriver {
  observe(signal: AbortSignal): Promise<DesktopElement[]>;
  click(token: string, signal: AbortSignal): Promise<void>;
  scroll(direction: 'up' | 'down', signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
export type DesktopAction = {action: 'observe' | 'screenshot'} | {action: 'click'; ref: string}
  | {action: 'scroll'; direction: 'up' | 'down'};
export interface DesktopContext {
  conversationId: string;
  requestId: string;
  projectId: string | null;
  recipient: string;
  signal: AbortSignal;
}
export interface DesktopHost {
  execute(context: DesktopContext, action: DesktopAction): Promise<{result: Record<string, unknown>; image?: string}>;
  release(requestId: string): void;
  revoke(): void;
  active(requestId: string): boolean;
}
