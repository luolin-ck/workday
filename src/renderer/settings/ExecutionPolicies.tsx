import { Button, Checkbox, NativeSelect } from '@mantine/core';
import { useEffect, useState } from 'react';
import type { ExecutionPolicy, ExecutionRule, ExecutionScope } from '../../shared/cowork';
import type { ModelRef, Source } from '../../shared/types';
import { useAction, useApp } from '../shared/ui';

const features = [
  ['compactCatalog', '精简工具说明'],
  ['discovery', '按需发现 MCP 工具'],
  ['feedback', '反馈每轮用量与预算'],
  ['memory', '折叠工作记忆与分页读取'],
] as const;

function PolicyCheckboxes({ policy, onChange }: {
  policy: ExecutionPolicy;
  onChange: (policy: ExecutionPolicy) => void;
}) {
  return features.map(([key, label]) => <Checkbox key={key} label={label} checked={policy[key]}
    onChange={event => onChange({ ...policy, version: 2, [key]: event.currentTarget.checked })} />);
}

function ModelPolicy({ sources, defaults, rules, busy, onChange }: {
  sources: Source[];
  defaults: ExecutionPolicy;
  rules: ExecutionRule[];
  busy: boolean;
  onChange: (model: ModelRef, scope: ExecutionScope, policy: ExecutionPolicy | null) => void;
}) {
  const [selection, setSelection] = useState<ModelRef | null>(null);
  const [scope, setScope] = useState<ExecutionScope>('project');
  const source = sources.find(item => item.id === selection?.sourceId) ?? sources[0];
  if (!source) return null;
  const models = source.models.filter(model => model.supportsChat !== false);
  const preferred = selection?.sourceId === source.id ? selection.modelId : source.chatModelIds?.[0];
  const modelId = models.find(model => model.id === preferred)?.id ?? models[0]?.id;
  const rule = rules.find(rule => rule.model.sourceId === source.id && rule.model.modelId === modelId && rule.scope === scope);
  if (!modelId) return null;
  const update = (policy: ExecutionPolicy | null) => onChange({ sourceId: source.id, modelId }, scope, policy);
  return <details className="model-execution-policy">
    <summary>模型执行策略</summary>
    <fieldset aria-label="模型执行策略" className="execution-settings" disabled={busy}>
      <div className="execution-model-selection">
        <NativeSelect label="模型源" value={source.id} data={sources.map(item => ({ value: item.id, label: item.name }))}
          onChange={event => {
            const next = sources.find(item => item.id === event.currentTarget.value);
            if (next) setSelection({ sourceId: next.id, modelId: next.chatModelIds?.[0] ?? '' });
          }} />
        <NativeSelect label="聊天模型" data={models.map(model => ({ value: model.id, label: model.name }))}
          value={modelId} onChange={event => setSelection({ sourceId: source.id, modelId: event.currentTarget.value })} />
        <NativeSelect label="工作范围" value={scope}
          data={[{ value: 'project', label: '项目聊天' }, { value: 'personal', label: '个人聊天' }, { value: 'schedule', label: '定时任务' }]}
          onChange={event => setScope(event.currentTarget.value as ExecutionScope)} />
      </div>
      <div className="execution-rule-status">
        <span className="muted">{rule ? '已自定义' : '继承全局默认'}</span>
        {rule && <Button variant="subtle" size="compact-sm" onClick={() => update(null)}>恢复继承</Button>}
      </div>
      <PolicyCheckboxes policy={rule?.policy ?? defaults} onChange={update} />
    </fieldset>
  </details>;
}

export function ExecutionPolicies() {
  const { call, state } = useApp();
  const { busy, run } = useAction();
  const [defaults, setDefaults] = useState<ExecutionPolicy | null>(null);
  const [rules, setRules] = useState<ExecutionRule[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    void Promise.all([call('settings.executionDefaults', {}), call('settings.executionPolicies', {})]).then(
      ([defaults, rules]) => { if (mounted) { setDefaults(defaults); setRules(rules); } },
      reason => { if (mounted) setError(String(reason?.message ?? reason)); },
    );
    return () => { mounted = false; };
  }, [call]);
  return <section className="execution-policies">
    <h2>默认执行策略</h2>
    <p className="muted">应用于新启动的聊天和定时任务。可按模型和工作范围单独调整。</p>
    {error && <p role="alert">{error}</p>}
    {defaults && <>
      <fieldset aria-label="默认执行策略" className="execution-settings" disabled={busy}>
        <PolicyCheckboxes policy={defaults} onChange={policy => void run(async () => {
          setDefaults(await call('settings.setExecutionDefaults', { policy }));
        })} />
      </fieldset>
      <ModelPolicy sources={state.sources.filter(source => source.models.some(model => model.supportsChat !== false))} defaults={defaults} rules={rules} busy={busy}
        onChange={(model, scope, policy) => void run(async () => {
          setRules(await call('settings.executionPolicy', { model, scope, policy }));
        })} />
    </>}
  </section>;
}
