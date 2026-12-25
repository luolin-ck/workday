export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'error';
  currentVersion: string;
  version?: string;
  notes?: string;
  progress?: number;
  packageType?: 'delta' | 'full';
  error?: string;
}

export interface UpdateBridge {
  state(): Promise<UpdateState>;
  checkOnEntry(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  install(): Promise<UpdateState>;
  subscribe(listener: (state: UpdateState) => void): () => void;
}
