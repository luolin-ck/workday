import { ActionIcon, Button } from '@mantine/core';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CodexCliStatus } from '../../shared/local-codex-source';
import { Icon } from '../shared/icons';
import { Hint, useApp } from '../shared/ui';

// The editor and source details manage the same CLI, including while a dialog closes.
export function useCodexCli() {
  const { call } = useApp();
  const [status, setStatus] = useState<CodexCliStatus>();
  const [busy, setBusy] = useState<'check' | 'install'>();
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function run(task: 'check' | 'install') {
    if (pending.current) return;
    pending.current = true;
    setBusy(task);
    setError('');
    try {
      setStatus(await call(task === 'check' ? 'sources.codexStatus' : 'sources.codexInstall', {}));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法完成操作，请重试。');
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }
  return { status, busy, error, run };
}

export function CodexCliControls({ cli }: { cli: ReturnType<typeof useCodexCli> }) {
  const { status, busy, error, run } = cli;
  const check = useEffectEvent(() => { void run('check'); });
  useEffect(() => { check(); }, []);
  const install = status?.action === 'install';
  const actionable = install || status?.action === 'update';
  const label = status?.version ? 'Codex CLI ' + status.version :
    status ? (status.installed ? '已安装 Codex CLI' : '未安装 Codex CLI') :
    error ? 'Codex CLI' : '正在检测 Codex CLI…';
  const versionNote = status?.latest && !status.message ?
    status.version === status.latest ? '已是最新版' : '最新版 ' + status.latest : '';
  return <div className="codex-cli" role="group" aria-label="Codex CLI 版本">
    <div className="codex-cli-row">
      <div className="codex-cli-version" role="status" aria-live="polite">
        <strong>{label}</strong>
        <span className="muted">{busy === 'check' && status ? '正在检测…' : versionNote}</span>
      </div>
      <div className="actions">
        <Hint label="重新检测 Codex CLI">
          <ActionIcon type="button" variant="subtle" size="var(--size-settingsControl)" aria-label="重新检测 Codex CLI"
            disabled={!!busy} onClick={() => void run('check')}><Icon name="refresh-cw" size="sm" /></ActionIcon>
        </Hint>
        {actionable && <Button type="button" disabled={!!busy} onClick={() => void run('install')}>
          {busy === 'install' ? (install ? '正在安装…' : '正在更新…') : (install ? '一键安装最新版' : '更新至最新版')}
        </Button>}
      </div>
    </div>
    {actionable && <div className="muted">仅供 WorkDay 使用，不改动终端里的 CLI。</div>}
    {error ? <div role="alert" className="error">{error}</div> :
      status?.message && <div className="muted">{status.message}</div>}
  </div>;
}
