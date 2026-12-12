import { useCallback, useEffect, useState } from 'react';
import type { SourceUsage } from '../../shared/types';
import { useApp } from './ui';

// Load only while a usage surface is mounted. Streaming deltas never trigger a history scan.
export function useSourceUsage() {
  const { call, state } = useApp();
  const [usage, setUsage] = useState<SourceUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const sources = state.sources.map(source => source.id).join(',');
  useEffect(() => window.workday.subscribe(event => {
    if (event.type === 'chatDone' || event.type === 'chatFailed' || event.type === 'chatCancelled') refresh();
  }), [refresh]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void call('sources.usage', {}).then(result => {
      if (active) setUsage(result);
    }).catch(() => {
      if (active) setError('用量读取失败，请重试');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [call, revision, sources]);
  return { usage, loading, error, refresh };
}
