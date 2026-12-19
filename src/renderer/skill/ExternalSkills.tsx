import { ActionIcon, Button, Divider, Group, NativeSelect, TextInput } from '@mantine/core';
import { useEffect, useId, useState } from 'react';
import { componentDescription } from '../../shared/component-description';
import type { ExternalSkillItem, ExternalSkillList, ExternalSkillPreview } from '../../shared/external-skills';
import type { ComponentKind, Skill } from '../../shared/types';
import { featuredReferences, type FeaturedReference } from '../plugin/featured/references';
import { CatalogListItem } from '../shared/CatalogListItem';
import { ComponentIcon, componentNames } from '../shared/ComponentIcon';
import { Icon } from '../shared/icons';
import { Empty, Hint, InputError, Modal, useApp } from '../shared/ui';
import { SkillMarkdown } from './SkillDetail';

const sourceName = 'huggingface/skills';

type FeaturedItem = (ExternalSkillItem & { kind: 'skill' }) | FeaturedReference;

export function FeaturedResults({ items, query, filter, pending, loading, onOpen }: {
  items: FeaturedItem[]; query: string; filter: string; pending?: string; loading?: boolean; onOpen: (item: FeaturedItem) => void;
}) {
  const id = useId();
  const match = query.trim().toLowerCase();
  const results = items.filter(item => {
    if (filter !== 'all' && filter !== item.kind) return false;
    const extra = item.kind === 'skill' ? item.descriptionZh : item.identifier;
    return [item.name, componentNames[item.kind], item.description, extra]
      .some(text => text?.toLowerCase().includes(match));
  });
  const row = (item: FeaturedItem) => <CatalogListItem key={item.kind + '/' + item.name} name={item.name} description={componentDescription(item)}
      typeLabel={componentNames[item.kind]} icon={<ComponentIcon kind={item.kind} />} onOpen={() => onOpen(item)}
      status={item.kind !== 'skill' ? { icon: 'eye', label: '仅供查看', iconOnly: true }
        : pending === item.name ? { icon: 'loader-circle', label: '正在读取', iconOnly: true }
        : item.installed ? { icon: 'circle-check', label: '已加入', iconOnly: true }
        : item.conflict ? { icon: 'triangle-alert', label: '同名', iconOnly: true }
        : { icon: 'chevron-right', label: '查看详情', iconOnly: true }} />;
  const grouped = filter === 'all';
  return <section className="market-results" aria-label="插件市场列表">
    {!results.length && !loading && <div role="status">
      <Empty art="plugins" compact title={match ? '没有匹配的结果' : '当前分类没有可用条目'} />
    </div>}
    {(['skill', 'mcp', 'plugin'] as const).map(kind => {
      const group = results.filter(item => item.kind === kind);
      if (!group.length) return null;
      const heading = id + '-' + kind;
      return <div key={kind} data-market-kind={kind}>
        {grouped && <h2 className="market-heading" id={heading}>{componentNames[kind]} <span>{group.length}</span></h2>}
        <div className="plugin-list skill-list" role="list" aria-labelledby={grouped ? heading : undefined}
          aria-label={grouped ? undefined : componentNames[kind] + ' 列表'}>
          {group.map(row)}
        </div>
      </div>;
    })}
  </section>;
}

function titleFor(kind: ComponentKind, name: string) {
  return <span className="component-title">
    <ComponentIcon kind={kind} /><span>{name}</span><span className="component-type">{componentNames[kind]}</span>
  </span>;
}

export function ReferenceDialog({ item, onClose }: { item: FeaturedReference; onClose: () => void }) {
  const [raw, setRaw] = useState(false);
  const url = `https://github.com/${item.repository}/blob/${item.revision}/${item.manifest}`;
  return <Modal title={titleFor(item.kind, item.name)} wide onClose={onClose}>
    <Group justify="space-between" align="flex-start" gap="sm">
      <details className="break">
        <summary>许可与归属 · {item.license}</summary>
        <p>{item.author} · {item.identifier}</p>
        <code>{url}</code>
        <details>
          <summary>许可原文</summary>
          <div className="skill-source">{item.licenseText}</div>
        </details>
      </details>
      <Button type="button" onClick={() => setRaw(v => !v)}>{raw ? '查看说明' : '查看原文'}</Button>
    </Group>
    {raw ? <pre className="skill-source">{item.original}</pre> : <>
      <p className="break">{componentDescription(item)}</p>
      <p className="notice">仅供查看。{item.requirement}</p>
    </>}
  </Modal>;
}

export function ExternalSkillDialog({ preview, onClose, onAdded }: {
  preview: ExternalSkillPreview; onClose: () => void; onAdded: (skill: Skill) => void;
}) {
  const { call } = useApp();
  const [raw, setRaw] = useState(false);
  const { token } = preview;
  const title = titleFor('skill', preview.name);
  return <Modal title={title} wide confirmation onClose={onClose} submit="确认加入"
    onSubmit={token ? async () => {
      const skill = await call('skills.externalConfirm', { token }).catch(() => {
        throw new InputError('未能加入，请重新打开详情后再试。');
      });
      onAdded(skill);
    } : undefined}>
    <div className="section-heading">
      <details className="break">
        <summary>许可与归属 · {preview.license}</summary>
        <Button type="button" variant="subtle" size="compact-sm" aria-label={`查看归属 ${sourceName}`}
          rightSection={<Icon name="arrow-up-right" size="sm" />}
          onClick={() => void call('skills.externalOpen', {}).catch(() => {})}>{sourceName}</Button>
        <code>{preview.revision.slice(0, 8)}</code>
      </details>
      <Button type="button" onClick={() => setRaw(v => !v)}>{raw ? '查看说明' : '查看原文'}</Button>
    </div>
    {!raw && <p className="break">{componentDescription(preview)}</p>}
    <p className="notice">{token ? '加入后默认停用，不会运行脚本或安装依赖。刷新列表不会更新已加入的技能。' : preview.reason}</p>
    <details className="break">
      <summary>包含 {preview.files.length} 个文件</summary>
      {preview.files.map(path => <div key={path}><code>{path}</code></div>)}
    </details>
    <Divider />
    {raw ? <pre className="skill-source">{preview.original}</pre> : <SkillMarkdown content={preview.content} />}
  </Modal>;
}

export function ExternalSkills({ onBack, onAdded }: { onBack: () => void; onAdded: (skill: Skill) => void }) {
  const { call } = useApp();
  const [catalog, setCatalog] = useState<ExternalSkillList | null>(null);
  const [manualRefresh, setManualRefresh] = useState<{ previous: string | null } | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [reference, setReference] = useState<FeaturedReference | null>(null);
  const [pending, setPending] = useState('');
  const [preview, setPreview] = useState<ExternalSkillPreview | null>(null);
  const revision = catalog?.revision;
  const items: FeaturedItem[] = [
    ...featuredReferences, ...(catalog?.items ?? []).map(item => ({ ...item, kind: 'skill' as const })),
  ];

  useEffect(() => {
    let active = true;
    async function load() {
      if (!manualRefresh) {
        const cache = await call('skills.externalList', { refresh: false }).catch(() => null);
        if (!active) return;
        if (cache) setCatalog(cache);
      }
      const latest = await call('skills.externalList', { refresh: true }).catch(() => null);
      if (!active) return;
      if (latest?.syncedAt) setCatalog(latest);
      // A failed download returns the last good snapshot with its original sync time.
      if (manualRefresh && (!latest?.syncedAt || latest.syncedAt === manualRefresh.previous)) {
        setRefreshError(manualRefresh.previous
          ? 'Skill 列表刷新失败，已保留上次的结果。'
          : 'Skill 列表刷新失败，请稍后重试。');
      }
      setRefreshing(false);
    }
    void load();
    return () => { active = false; };
  }, [call, manualRefresh]);

  // A click on the cached list may overlap a new revision or another selection.
  useEffect(() => {
    if (!pending || !revision) return;
    let active = true;
    void call('skills.externalPreview', { name: pending, revision }).catch(() => null).then(result => {
      if (!active) return;
      setPending('');
      if (result?.name === pending && result.revision === revision) setPreview(result);
    });
    return () => { active = false; };
  }, [call, pending, revision]);

  return <>
    <div className="section-heading">
      <h1>插件市场</h1>
      <Button type="button" leftSection={<Icon name="arrow-left" size="sm" />} onClick={onBack}>返回插件</Button>
    </div>
    <Group wrap="nowrap" gap="sm" mb="var(--space-16)">
      <NativeSelect aria-label="筛选类型" value={filter}
        onChange={event => { setFilter(event.currentTarget.value); setPending(''); }}>
        <option value="all">全部类型</option>
        <option value="skill">Skill</option>
        <option value="mcp">MCP</option>
        <option value="plugin">Plugin</option>
      </NativeSelect>
      <TextInput flex={1} miw={0} aria-label="搜索插件市场" placeholder="搜索名称或说明" value={query}
        leftSection={<Icon name="search" size="sm" />} onChange={event => { setQuery(event.currentTarget.value); setPending(''); }} />
      <Hint label="仅刷新 Skill 列表，不更新已加入的技能">
        <ActionIcon type="button" aria-label="仅刷新 Skill 列表" loading={refreshing} disabled={refreshing}
          onClick={() => {
            setRefreshError('');
            setRefreshing(true);
            setManualRefresh({ previous: catalog?.syncedAt ?? null });
          }}>
          <Icon name="refresh-cw" size="md" />
        </ActionIcon>
      </Hint>
    </Group>
    {refreshError && <p className="error" role="status">{refreshError}</p>}
    <FeaturedResults items={items} loading={refreshing} query={query} filter={filter} pending={pending} onOpen={item => {
      if (item.kind === 'skill') setPending(item.name);
      else { setPending(''); setReference(item); }
    }} />
    {reference && <ReferenceDialog item={reference} onClose={() => setReference(null)} />}
    {preview && <ExternalSkillDialog onClose={() => setPreview(null)} onAdded={onAdded}
      preview={preview.revision === revision ? preview : { ...preview, token: null, reason: '技能内容已更新，请重新打开详情。' }} />}
  </>;
}
