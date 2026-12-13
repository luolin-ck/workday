import { customThemeFields, defaultCustomTheme, parseCustomTheme } from '../shared/theme';
import { ActionIcon, Button, Checkbox, Group, NativeSelect, SegmentedControl, Tabs, TextInput, UnstyledButton } from '@mantine/core';
import { Icon } from '../shared/icons';
import { useEffect, useRef, useState } from 'react';
import type { Model, ModelRef, Source, WeatherPreference } from '../../shared/types';
import type { ModelProtocol } from '../../shared/cowork';
import { isOfficialOpenAI, OPENAI_API_KEYS_URL, OPENAI_BASE_URL, OPENAI_DEFAULT_MODEL_ID } from '../../shared/openai-source';
import { InputError, Dropdown, Empty, Field, Hint, Modal, ModelPicker, modelValue, parseModel, stamp, useAction, useApp } from '../shared/ui';
import { readBackground, themes, type Appearance, type AppearancePatch } from '../shared/appearance';
import { WeatherSettings } from '../weather/weather';
import { ExecutionPolicies } from './ExecutionPolicies';
import { GitLinks } from './git-links';
import { SourceActivity } from './SourceActivity';
import backgroundPlaceholderArt from '../../../assets/illustrations/empty-states/background.png';
const officialModel: Model = { id: OPENAI_DEFAULT_MODEL_ID, name: OPENAI_DEFAULT_MODEL_ID, supportsTools: false };

function availableSourceName(sources: Source[], baseName: string) {
  const names = new Set(sources.map(s => s.name));
  let name = baseName;
  for (let n = 2; names.has(name); n++) name = `${baseName} ${n}`;
  return name;
}

function SourceEditor({ source, onSaved, onClose }: {
  source?: Source;
  onSaved: (id: string) => void;
  onClose: () => void;
}) {
  const { state, call } = useApp();
  const { run } = useAction();
  const [type, setType] = useState(() => source?.protocol === 'codex-cli' ? 'codex-cli' :
    !source || isOfficialOpenAI(source.baseUrl) ? 'official' : 'custom');
  const official = type === 'official';
  const local = type === 'codex-cli';
  const [name, setName] = useState(() => source?.name ?? availableSourceName(state.sources, 'OpenAI 官方'));
  const [baseUrl, setBaseUrl] = useState(source?.baseUrl ?? '');
  const [protocol, setProtocol] = useState<ModelProtocol>(source?.protocol ?? 'responses');
  const [secret, setSecret] = useState('');
  const [models, setModels] = useState<Model[]>(source?.models ?? [officialModel]);
  function changeType(type: string) {
    setType(type);
    setName(type === 'custom' ? '' : availableSourceName(state.sources, type === 'codex-cli' ? '本地 Codex CLI' : 'OpenAI 官方'));
    setBaseUrl('');
    setSecret('');
    setModels(type === 'official' ? [officialModel] : []);
  }
  const patch = (i: number, value: Partial<Model>) => setModels(models.map((m, n) => i === n ? { ...m, ...value } : m));
  return <Modal title={source ? '编辑模型源' : '添加模型源'} wide onClose={onClose} onSubmit={async () => {
    if (type === 'custom' && isOfficialOpenAI(baseUrl.trim()))
      throw new InputError(source ? '请新建 OpenAI 官方 API 模型源并单独填写密钥。' : '请选择「OpenAI 官方 API」并重新填写密钥。');
    const settings = local ? { protocol: 'codex-cli' as const, baseUrl: '', models: [] } :
      { protocol, baseUrl: official ? OPENAI_BASE_URL : baseUrl.trim(), models, ...(secret ? { secret } : {}) };
    const saved = await call('sources.save', { ...(source ? { id: source.id, expectedVersion: source.version } : {}), name: name.trim(), ...settings });
    setSecret('');
    onSaved(saved.id);
  }}>
    {!source && <div className="field">
      <SegmentedControl fullWidth aria-label="模型源类型" value={type} onChange={changeType}
        data={[{ value: 'official', label: 'OpenAI 官方 API' }, { value: 'custom', label: '自定义兼容源' }, { value: 'codex-cli', label: '本地 Codex CLI' }]} />
    </div>}
    <div className="form-row">
      <Field label="源名称" hint={local ? '沿用本机 Codex CLI 的登录和模型配置。CLI 会将全局 AGENTS.md（如有）一并发送给模型服务。' : undefined}>
        <TextInput required data-autofocus={!!source || undefined} maxLength={100} value={name} onChange={e => setName(e.target.value)} />
      </Field>
      {!local && <Field label="协议">
        <Dropdown value={protocol} allowDeselect={false} data={[{ value: 'responses', label: 'Responses' }, { value: 'chat-completions', label: 'Chat Completions' }]} onChange={value => setProtocol(value === 'chat-completions' ? 'chat-completions' : 'responses')} />
      </Field>}
    </div>
    {!local && <><Field label="Base URL" hint={official ? '官方请求仅发送到此地址。' : '支持 HTTP / HTTPS。HTTP 会明文传输 API Key 和对话，请使用可信网络或 HTTPS。'}>
      <TextInput required readOnly={official} type="url" value={official ? OPENAI_BASE_URL : baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://gateway.example.com/v1" autoComplete="off" />
    </Field>
    <Field label="API Key" labelAction={official &&
      <a href={OPENAI_API_KEYS_URL} onClick={event => {
        event.preventDefault();
        void run(() => call('sources.openApiKeys', {}));
      }}>创建 API Key<Icon name="arrow-up-right" size="sm" /></a>}
      hint={[official && '测试和聊天按此 Key 所属 OpenAI API 项目的用量计费。', source?.credentialConfigured ? '留空保留已配置的密钥。' : !official && '不需要鉴权的模型源可以留空。'].filter(Boolean).join('')}>
      <TextInput type="password" required={official && !source?.credentialConfigured} pattern={official ? '.*\\S.*' : undefined} data-autofocus={!source && official || undefined} value={secret} onChange={e => setSecret(e.target.value)} autoComplete="new-password" placeholder={source?.credentialConfigured ? '已配置 · 输入新密钥更新' : '输入 API Key'} />
    </Field>
    <div className="section-heading">
      <h3>
        模型列表
      </h3>
      <Button type="button" onClick={() => setModels([...models, { id: '', name: '', supportsTools: false }])}>
        <Icon name="plus" className="icon-inline" />手动添加
      </Button>
    </div>
    <p className="muted">
      自动检测会在首次使用时通过实际工具调用验证；停用后不发送工具请求。
    </p>
    <div className="model-list">
      {models.map((m, i) => <div className="model-edit-row" key={i}>
        <Field label="模型名称">
          <TextInput required aria-label={`模型 ${i + 1} 名称`} value={m.name} onChange={e => patch(i, { name: e.target.value })} />
        </Field>
        <Field label="模型 ID">
          <TextInput required aria-label={`模型 ${i + 1} ID`} value={m.id} onChange={e => patch(i, { id: e.target.value })} />
        </Field>
        <Field label="工具调用"><NativeSelect aria-label={`模型 ${i + 1} 工具调用`} value={m.toolPolicy??'auto'} onChange={e => patch(i, { toolPolicy: e.target.value as 'auto'|'disabled' })}><option value="auto">自动检测</option><option value="disabled">停用</option></NativeSelect></Field>
        <ActionIcon type="button" aria-label={`移除模型 ${i + 1}`} onClick={() => setModels(models.filter((_, n) => n !== i))}>
          <Icon name="x" />
        </ActionIcon>
      </div>)}
    </div>
    {!models.length && <p className="muted">
      可以先保存源，再尝试获取模型，或手动添加一个模型。
    </p>}</>}
  </Modal>;
}
function SourceDelete({ source, onClose }: { source: Source; onClose: () => void }) {
  const { call } = useApp();
  const [step, setStep] = useState(1);
  const advance = useRef(false);
  return step === 1 ? <Modal key="first" title="删除模型源？" submit="继续删除" confirmation onSubmit={async () => { advance.current = true; }} onClose={() => { if (advance.current) setStep(2); else onClose(); }}>
    <p className="break">将删除模型源「{source.name}」{source.protocol === 'codex-cli' ? '。' : '及其保存的 API Key。'}</p>
    <p className="muted">继续后还需要再次确认。</p>
  </Modal> : <Modal key="second" title="再次确认删除" submit="确认删除" confirmation onClose={onClose} onSubmit={async () => {
    await call('sources.delete', { id: source.id, expectedVersion: source.version });
  }}>
    <p className="break">确认删除「{source.name}」？此操作无法撤销。</p>
    <p>关联的默认模型将清空，使用此模型源的定时任务将暂停。历史对话和生成内容保留，继续对话时需要选择其他模型。</p>
  </Modal>;
}
function SourceConnectionTest({ source, disabled }: { source: Source; disabled: boolean }) {
  const { call } = useApp();
  const chatModels = source.models.filter(model => model.supportsChat !== false);
  const [modelId, setModelId] = useState(chatModels[0]?.id ?? '');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ modelId: string; status: string; testedAt: string | null } | null>(null);
  const { busy, run } = useAction(setError);
  const status = busy ? '正在测试…' : error ? `测试失败：${error}` : result?.status || source.testStatus || '尚未测试';
  const failed = !busy && (!!error || status.startsWith('测试失败'));
  const testedAt = busy || error ? null : result ? result.testedAt : source.testedAt;
  const testHint = source.protocol === 'codex-cli'
    ? 'CLI 会向模型服务发送固定短消息和全局 AGENTS.md（如有），可能消耗模型额度。'
    : '发送固定短消息，可能产生服务费用，不携带聊天或知识库内容。';
  return <>
    <div className="test-connection">
      <Field label="选择测试模型">
        <NativeSelect value={modelId} disabled={busy || disabled} onChange={e => setModelId(e.target.value)}>
          <option value="" disabled>选择模型</option>
          {chatModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
      </Field>
      <Hint label={testHint}>
        <Button type="button" aria-description={testHint} loading={busy} disabled={busy || disabled || !source.enabled || !modelId} onClick={() => void run(async () => {
          setResult({ modelId, status: '', testedAt: null });
          try {
            const tested = await call('sources.test', { id: source.id, modelId });
            setResult({ modelId, status: tested.testStatus ?? '测试完成', testedAt: tested.testedAt });
          } catch(error) {
            if (source.protocol === 'codex-cli' && error instanceof Error) {
              setResult({ modelId, status: `测试失败：${error.message}`, testedAt: null });
            } else {
              setResult({modelId,status:'测试失败，请重试。',testedAt:null});throw error;
            }
          }
        })}>
          {busy ? '测试中…' : '测试连接'}
        </Button>
      </Hint>
    </div>
    <div className={`connection-result${failed ? ' failed' : ''}`} role={failed ? 'alert' : 'status'} aria-live="polite" aria-busy={busy}>
      <Icon name={busy ? 'loader-circle' : failed ? 'triangle-alert' : testedAt ? 'check' : 'circle'} size="md" />
      <span>{!busy && !error && !result && testedAt ? '上次测试：' : ''}{status}{result && <small> · {result.modelId}</small>}{testedAt && <small> · {stamp(testedAt)}</small>}</span>
    </div>
  </>;
}
const modelKinds = ['chat', 'image', 'video', 'audio'] as const;
const modelLabels = { chat: '对话模型', image: '生图模型', video: '视频模型', audio: '音频模型' };

function SourceSelectedModels({ source, busy, run, kind }: {
  source: Source;
  busy: boolean;
  run: ReturnType<typeof useAction>['run'];
  kind: typeof modelKinds[number];
}) {
  const { call } = useApp();
  const label = modelLabels[kind];
  const modelIds = source[`${kind}ModelIds`] ?? [];
  const models = source.models.filter(model => kind !== 'chat' || model.supportsChat !== false);
  const selected = models.filter(model => modelIds.includes(model.id));
  const available = models.filter(model => !modelIds.includes(model.id));
  const save = (ids: string[]) => run(() => {
    const target = { id: source.id, expectedVersion: source.version };
    switch (kind) {
      case 'chat': return call('sources.chatModels', { ...target, chatModelIds: ids });
      case 'image': return call('sources.imageModels', { ...target, imageModelIds: ids });
      case 'video': return call('sources.videoModels', { ...target, videoModelIds: ids });
      case 'audio': return call('sources.audioModels', { ...target, audioModelIds: ids });
    }
  });
  return <section className={`source-selected-models source-${kind}-models`} aria-label={label} aria-busy={busy}>
    <div className="section-heading model-heading">
      <h3>{label} <span>{selected.length}</span></h3>
      <Dropdown className="image-model-add" width="content" aria-label={`添加${label}`} value={null}
        disabled={busy || !available.length} allowDeselect={false}
        placeholder={!models.length ? '暂无可选模型' : !available.length ? '已添加全部模型' : `添加${label}`}
        data={available.map(model => ({ value: model.id, label: model.name }))}
        maxDropdownHeight="var(--size-modelMenuMaxHeight)" comboboxProps={{ width: 'var(--size-modelMenu)', position: 'bottom-end' }}
        onChange={modelId => { if (modelId) void save([...selected.map(model => model.id), modelId]); }} />
    </div>
    <ul className="model-catalog" aria-label={`${label}列表`}>
      {selected.map(model => <li className="model-card image-model-card" key={model.id}>
        <div className="image-model-name">
          <span className="model-name" title={model.name}>{model.name}</span>
          {model.name !== model.id && <small className="model-id" title={model.id}>{model.id}</small>}
        </div>
        <Hint label={`移除${label}`}><ActionIcon type="button" variant="subtle" size="var(--size-actionSmall)"
          aria-label={`移除${label} ${model.name}`} disabled={busy}
          onClick={() => void save(selected.filter(item => item.id !== model.id).map(item => item.id))}>
          <Icon name="x" size="sm" />
        </ActionIcon></Hint>
      </li>)}
    </ul>
  </section>;
}

function ImageGenerationSettings() {
  const { state, call } = useApp();
  const policy = state.imageGeneration ?? { primary: null, fallback: null };
  const { busy, run } = useAction();
  const [showFallback, setShowFallback] = useState(!!policy.fallback);
  useEffect(() => { if (!policy.primary) setShowFallback(false); else if (policy.fallback) setShowFallback(true); }, [policy.primary, policy.fallback]);
  const sources = state.sources.filter(source => source.enabled && source.models.some(model => source.imageModelIds?.includes(model.id)));
  const same = (a: ModelRef | null, b: ModelRef | null) => !!a && !!b && a.sourceId === b.sourceId && a.modelId === b.modelId;
  const available = (ref: ModelRef) => sources.some(source => source.id === ref.sourceId && source.imageModelIds?.includes(ref.modelId) && source.models.some(model => model.id === ref.modelId));
  const options = (value: ModelRef | null, exclude: ModelRef | null = null) => [
    ...(value && !available(value) ? [{ value: modelValue(value), label: `${value.modelId}（不可用）`, disabled: true }] : []),
    ...sources.map(source => ({ group: <span className="model-source-name" title={source.name}>{source.name}</span>,
      items: source.models.filter(model => source.imageModelIds?.includes(model.id) && !same({ sourceId: source.id, modelId: model.id }, exclude))
        .map(model => ({ value: modelValue({ sourceId: source.id, modelId: model.id }), label: model.name }))
    })).filter(group => group.items.length)
  ];
  const save = (primary: ModelRef | null, fallback: ModelRef | null) => call('settings.imageGeneration', { primary, fallback: primary ? fallback : null });
  const pickerProps = {
    disabled: busy, allowDeselect: false, checkIconPosition: 'right' as const,
    classNames: { dropdown: 'dropdown-menu model-picker-dropdown' },
    maxDropdownHeight: 'var(--size-modelMenuMaxHeight)', nothingFoundMessage: '暂无可用生图模型'
  };
  return <div className="image-settings" aria-busy={busy}>
    <Field label="默认生图模型">
      <Dropdown {...pickerProps} aria-label="默认生图模型" value={modelValue(policy.primary) || null}
        placeholder="选择生图模型" clearable clearButtonProps={{ 'aria-label': '清空默认生图模型', 'aria-hidden': false, tabIndex: 0 }} data={options(policy.primary)}
        onChange={value => void run(async () => { const primary = parseModel(value ?? ''); await save(primary, same(primary, policy.fallback) ? null : policy.fallback); })} />
    </Field>
    {showFallback ? <div className="image-fallback-row">
      <Field label="备选模型">
        <Dropdown {...pickerProps} aria-label="备选生图模型" value={modelValue(policy.fallback) || null}
          placeholder="选择备选模型" data={options(policy.fallback, policy.primary)}
          onChange={value => void run(() => save(policy.primary, parseModel(value ?? '')))} />
      </Field>
      <Hint label="移除备选模型"><ActionIcon type="button" variant="subtle" aria-label="移除备选模型" disabled={busy}
        onClick={() => void run(async () => { await save(policy.primary, null); setShowFallback(false); })}><Icon name="x" size="sm" /></ActionIcon></Hint>
    </div> : <Button type="button" className="image-fallback-add" variant="subtle" disabled={busy || !policy.primary} onClick={() => setShowFallback(true)}>
      <Icon name="plus" size="sm" className="icon-inline" />添加备选模型
    </Button>}
    <p className="muted">主模型明确失败后，备选最多再尝试一次。</p>
    {!sources.length && <p className="muted">先在模型源中添加生图模型。</p>}
  </div>;
}
function AppearanceSettings({ appearance, backgroundUrl, disabled, onChange }: { appearance: Appearance; backgroundUrl: string | null; disabled: boolean; onChange: (patch: AppearancePatch) => Promise<void> }) {
  const [error,setError]=useState('');
  const { busy, run } = useAction(setError);
  const mounted = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Record<string, string | number>>({ ...appearance.custom });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => setDraft({ ...appearance.custom }), [appearance.custom]);
  const locked = disabled || busy;
  async function applyCustom(reset = false) {
    const custom = reset ? { ...defaultCustomTheme } : parseCustomTheme(draft);
    if (!custom) throw new InputError('自定义主题变量无效，请检查颜色或数值范围');
    await onChange({ custom });
    if (mounted.current) setDraft({ ...custom });
  }
  return <div className="appearance-settings" aria-busy={locked}>
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="system-appearance-controls">
      <NativeSelect label="主题" value={appearance.theme} disabled={locked}
        data={themes.map(theme => ({ value: theme.id, label: theme.name }))}
        onChange={event => {
          const theme = event.currentTarget.value as Appearance['theme'];
          void run(() => onChange({ theme }));
        }} />
      <div className="density-setting">
        <strong>界面密度</strong>
        <div role="group" aria-label="界面密度">
          {(['compact', 'standard'] as const).map(density => <UnstyledButton key={density} type="button"
            aria-pressed={appearance.density === density} disabled={locked}
            onClick={() => { if (appearance.density !== density) void run(() => onChange({density})); }}>
            {density === 'compact' ? '紧凑' : '标准'}
          </UnstyledButton>)}
        </div>
      </div>
    </div>
    <details className="appearance-details">
      <summary>更多外观设置</summary>
      {appearance.theme === 'custom' && <form className="custom-theme-editor" onSubmit={event => { event.preventDefault(); void run(() => applyCustom()); }}>
        <h3>公共变量</h3>
        <div className="custom-theme-fields">
          {customThemeFields.map(field => <div className={`custom-theme-field ${field.type}`} key={field.key}>
            <label htmlFor={`theme-${field.key}`}>{field.label}</label>
            <div className="custom-theme-value">
              {field.type === 'color' && <input type="color" aria-label={`${field.label}取色`} disabled={locked} value={/^#[0-9a-f]{6}$/i.test(String(draft[field.key])) ? String(draft[field.key]) : field.default} onChange={event => setDraft({ ...draft, [field.key]: event.currentTarget.value })} />}
              <TextInput id={`theme-${field.key}`} aria-label={field.label} type={field.type === 'number' ? 'number' : 'text'} disabled={locked} value={draft[field.key]} {...(field.type === 'number' ? { min: field.min, max: field.max, step: field.step } : { maxLength: 7, spellCheck: false })} onChange={event => setDraft({ ...draft, [field.key]: field.type === 'number' && event.currentTarget.value !== '' ? Number(event.currentTarget.value) : event.currentTarget.value })} />
            </div>
          </div>)}
        </div>
        <div className="actions"><Button type="submit" disabled={locked}>应用</Button><Button type="button" disabled={locked} onClick={() => void run(() => applyCustom(true))}>恢复默认</Button></div>
      </form>}
      <div className="background-settings">
        {backgroundUrl ? <img className="background-preview" src={backgroundUrl} alt="当前背景图片预览" /> : <img className="background-placeholder" src={backgroundPlaceholderArt} alt="" aria-hidden="true" draggable={false} />}
        <span className="background-title">背景图片</span>
        <input ref={input} type="file" hidden aria-label="上传背景图片" accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run(async () => {
            const background = await readBackground(file);
            if (mounted.current) await onChange({ background });
          });
        }} />
        <Button type="button" disabled={locked} onClick={() => input.current?.click()}>{appearance.background ? '更换图片' : '上传图片'}</Button>
        {appearance.background && <Hint label="移除背景图片"><ActionIcon type="button" aria-label="移除背景图片" disabled={locked} onClick={() => void run(() => onChange({ background: null }))}><Icon name="x" /></ActionIcon></Hint>}
      </div>
    </details>
  </div>;
}
function CredentialImport() {
 const {call,state,report}=useApp();
 const [pending,setPending]=useState(0);
 const [recovery,setRecovery]=useState<string>();
 const {busy,run}=useAction();
 useEffect(()=>{let active=true;void call('credentials.status',{}).then(value=>{if(active){setPending(value.pending);setRecovery(value.recovery);}}).catch(()=>report('无法读取凭证状态，请稍后重试。'));return()=>{active=false;};},[call,state.sources,state.mcpServers,state.gitAccount]);
 if(recovery)return <section className="credential-import" role="status">
  <div><strong>本机凭证需要恢复</strong><p className="muted">{recovery}</p></div>
  <Button disabled={busy} onClick={()=>void run(()=>call('data.openDirectory',{}))}>打开数据文件夹</Button>
 </section>;
 if(!pending)return null;
 return <section className="credential-import" aria-label="导入已有密钥" aria-busy={busy}>
  <div><strong>{pending} 项已有凭证待导入</strong><p className="muted">重新填写凭证即可在本机保存。仅导入旧密钥时会请求钥匙串授权。</p></div>
  <Button disabled={busy||!pending} onClick={()=>void run(async()=>{const result=await call('credentials.importLegacy',{});setPending(result.pending);report('密钥已导入。');})}>{busy?'等待系统授权…':'导入已有密钥'}</Button>
 </section>;
}

export function Settings({ appearance, backgroundUrl, appearanceDisabled, onAppearanceChange, weatherPreference, onWeatherChange, initialTab = 'models' }: {
  appearance: Appearance;
  backgroundUrl: string | null;
  appearanceDisabled: boolean;
  onAppearanceChange: (patch: AppearancePatch) => Promise<void>;
  weatherPreference: WeatherPreference;
  onWeatherChange: (value: WeatherPreference) => void;
  initialTab?: 'models' | 'system' | 'links';
}) {
  const { state, call, report } = useApp();
  const [tab, setTab] = useState<'models' | 'images' | 'system' | 'data' | 'links'>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);
  const [selected, setSelected] = useState<string | null>(null);
  const [edit, setEdit] = useState<Source | true | null>(null);
  const [deleting, setDeleting] = useState<Source | null>(null);
  const [catalogFailure, setCatalogFailure] = useState<{ sourceId: string; message: string } | null>(null);
  const [restored,setRestored]=useState<{path:string;summary:string}|null>(null);
  const [restore, setRestore] = useState<{
    token: string;
    summary: string;
  } | null>(null);
  const { busy, run } = useAction();
  const source = state.sources.find(s => s.id === selected) ?? state.sources[0];
  const local = source?.protocol === 'codex-cli';
  return <section className="page settings-page">
    <Tabs value={tab} onChange={value => { if (value) setTab(value as typeof tab); }} keepMounted={false}>
      <header className="settings-topbar">
        <Group justify="space-between" gap="sm">
          <h1>设置</h1>
          <div className="actions" role="group" aria-label="更新应用">
            <small>WorkDay {state.appVersion}</small>
            <Button type="button" aria-label="检查更新" onClick={() => window.dispatchEvent(new CustomEvent('workday:check-updates'))}>
              检查更新
            </Button>
          </div>
        </Group>
      <Tabs.List className="tabs" aria-label="设置分类">
        <Tabs.Tab type="button" value="models">模型源</Tabs.Tab>
        <Tabs.Tab type="button" value="images">生图</Tabs.Tab>
        <Tabs.Tab type="button" value="system">系统</Tabs.Tab>
        <Tabs.Tab type="button" value="data">数据与备份</Tabs.Tab>
        <Tabs.Tab type="button" value="links">关联</Tabs.Tab>
      </Tabs.List>
      </header>
      <Tabs.Panel value="models"><CredentialImport /><div className="settings-layout">
        <aside className="source-list" aria-label="模型源">
          <div className="section-heading">
            <h2>模型源</h2>
            <Hint label="添加模型源"><ActionIcon type="button" aria-label="添加模型源" size="var(--size-settingsControl)" onClick={() => setEdit(true)}>
              <Icon name="plus" size="md" />
            </ActionIcon></Hint>
          </div>
          {state.sources.map(s => <div className={`source-card ${source?.id === s.id ? 'selected' : ''}`} key={s.id}>
            <UnstyledButton type="button" className="source-select" aria-pressed={source?.id === s.id} onClick={() => setSelected(s.id)}>
              <strong><i className={s.enabled ? 'status-dot' : 'status-dot disabled'} /><span title={s.name}>{s.name}</span></strong>
              <span className="source-meta" title={s.testStatus ?? '未测试'}>{s.models.length} 个模型 · {s.enabled ? s.testStatus ?? '未测试' : '已停用'}</span>
            </UnstyledButton>
            <Hint label="删除模型源"><ActionIcon type="button" className="source-delete" variant="subtle" size="var(--size-settingsControl)" aria-label={`删除模型源 ${s.name}`} onClick={() => setDeleting(s)}><Icon name="trash" size="sm" /></ActionIcon></Hint>
          </div>)}
          {!state.sources.length && <Empty art="models" compact title="添加模型源">连接本地 Codex CLI、OpenAI 官方 API 或自定义兼容源。</Empty>}
        </aside>
        <div className="source-detail">
          {source ? <>
            <div className="section-heading source-heading">
              <div className="source-heading-name"><h2 title={source.name}>{source.name}</h2><span>{local ? '本地 Codex CLI' : isOfficialOpenAI(source.baseUrl) ? 'OpenAI 官方 API' : 'OpenAI 兼容'}</span></div>
              <div className="actions">
                <Hint label={`${local ? '编辑名称' : '编辑配置 / 手动模型'} · 配置版本 v${source.configVersion}`}><Button type="button" onClick={() => setEdit(source)}>编辑配置</Button></Hint>
                <Button type="button" disabled={busy} onClick={() => void run(async () => {
                  await call('sources.toggle', { id: source.id, expectedVersion: source.version, enabled: !source.enabled });
                })}>{source.enabled ? '停用' : '启用'}</Button>
              </div>
            </div>
            <dl className="facts source-facts">
              {local ? <div><dt>身份验证</dt><dd>使用本机 Codex CLI 的认证配置</dd></div> : <>
                <div><dt>Base URL</dt><dd title={source.baseUrl}>{source.baseUrl}</dd></div>
                <div><dt>API Key</dt><dd>{source.credentialConfigured ? '已配置' : '未配置'}</dd></div>
              </>}
            </dl>
            <div className="section-heading model-heading">
              <h3>可选模型 <span>{source.models.length}</span></h3>
              <Button type="button" disabled={busy || !source.enabled} onClick={() => void run(async () => {
                setCatalogFailure(null);
                try { await call('sources.models', { id: source.id }); }
                catch (error) {
                  if (!local || !(error instanceof Error)) throw error;
                  setCatalogFailure({ sourceId: source.id, message: error.message });
                }
              })}><Icon name="refresh-cw" size="sm" className="icon-inline" />获取模型</Button>
            </div>
            {catalogFailure?.sourceId === source.id && <p className="error" role="alert">{catalogFailure.message}</p>}
            <ul className="model-catalog" tabIndex={0} aria-label="可选模型列表">
              {source.models.map(m => <li className="model-card" key={m.id}>
                <span className="model-name" title={m.name}>{m.name}</span>
                {m.name !== m.id && <small className="model-id" title={m.id}>{m.id}</small>}
              </li>)}
            </ul>
            {!source.models.length && <p className="muted model-empty">{local ? '暂无模型，请获取模型。' : '暂无模型，获取模型或在编辑配置中添加。'}</p>}
            {modelKinds.filter(kind => !local || kind === 'chat').map(kind => <SourceSelectedModels key={source.id + ':' + kind} source={source} busy={busy} run={run} kind={kind} />)}
          </> : <Empty art="models" title="还没有模型源">点击「模型源」旁的加号添加。</Empty>}
          <div className="source-preferences">
            {source && <div className="source-test"><SourceConnectionTest key={`${source.id}:${source.configVersion}`} source={source} disabled={busy} /></div>}
            <div className="default-model">
              <Field label="新聊天默认模型">
                <ModelPicker value={state.defaultModel} disabled={busy} onChange={model => void run(async () => {
                  await call('settings.defaultModel', { model });
                })} />
              </Field>
              <p className="muted">仅用于新聊天，已有对话保持原模型。</p>
            </div>
          </div>
          {source && <SourceActivity sourceId={source.id} />}
        </div>
      </div></Tabs.Panel>
      <Tabs.Panel value="images"><ImageGenerationSettings /></Tabs.Panel>
      <Tabs.Panel value="system"><div className="system-settings">
        <AppearanceSettings appearance={appearance} backgroundUrl={backgroundUrl} disabled={appearanceDisabled} onChange={onAppearanceChange} />
        <section className="system-weather">
          <h2>天气位置</h2>
          <WeatherSettings preference={weatherPreference} onChange={onWeatherChange} />
        </section>
        <ExecutionPolicies />
      </div></Tabs.Panel>
      <Tabs.Panel value="data"><div className="data-settings">
      <article className="entry-card">
        <h2>
          本地业务数据
        </h2>
        <p className="break muted">
          {state.dataDirectory}
        </p>
        <p>
          版本
          {state.appVersion}
          · 数据保存在本机。
        </p>
        <Button type="button" disabled={busy} onClick={() => void run(() => call('data.openDirectory', {}))}>
          打开
        </Button>
      </article>
      <article className="entry-card">
        <h2>
          创建非敏感备份
        </h2>
        <p>
          导出已提交的业务数据和组件配置。凭证与授权不会导出。
        </p>
        <Button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
          const backup = await call('data.backup', {});
          if (backup)
            report('备份已保存。');
        })}>
          创建备份
        </Button>
      </article>
      <article className="entry-card">
        <h2>
          验证并恢复到副本
        </h2>
        <p>
          先选择并验证备份，再创建独立副本。原数据保留，副本需重新配置凭证、授权与启用计划。
        </p>
        <Button type="button" disabled={busy} onClick={() => void run(async () => {
          const result = await call('data.validate', {});
          if (result)
            setRestore(result);
        })}>
          选择并验证备份
        </Button>
        {restored&&<div className="backup-result" role="status">
          <p className="break">{restored.summary}</p>
          <p className="break">{restored.path}</p>
          <Button type="button" disabled={busy} onClick={()=>void run(()=>call('data.openDirectory',{}))}>打开数据文件夹</Button>
        </div>}
      </article>
    </div></Tabs.Panel>
      <Tabs.Panel value="links"><GitLinks /></Tabs.Panel>
    </Tabs>
    {deleting && <SourceDelete source={deleting} onClose={() => setDeleting(null)} />}
    {edit && <SourceEditor source={edit === true ? undefined : edit} onSaved={setSelected} onClose={() => setEdit(null)} />}

    {restore && <Modal title="备份验证通过" onClose={() => setRestore(null)} submit="恢复到新副本" onSubmit={async () => {
      const result = await call('data.restoreCopy', { token: restore.token });
      setRestored(result);
      report('恢复副本已创建。');
    }}>
      <p className="break">
        {restore.summary}
      </p>
      <p className="notice">
        仅创建副本，原业务数据保留。模型与 MCP 凭证需重新配置。
      </p>
    </Modal>}
  </section>;
}
