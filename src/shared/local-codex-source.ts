export const LOCAL_CODEX_DEFAULT_MODEL = {id:'codex-default',name:'CLI 默认模型',supportsTools:false} as const;

export type CodexCliStatus = {
  installed: boolean;
  version?: string;
  latest?: string;
  action: 'install' | 'update' | 'none';
  message?: string;
};
