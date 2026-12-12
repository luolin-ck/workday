import { useEffect, useRef, useState } from 'react';
import type { HarnessDefinition, HarnessNode } from '../../shared/cowork';
import { Dropdown, ProjectPicker, useApp } from '../shared/ui';
import { Icon } from '../shared/icons';
import { HarnessGraph, nodeTypeLabel } from './HarnessGraph';

const sourceLabel = (item: HarnessDefinition) => item.source === 'project' ? '项目文件' : item.source === 'global' ? '全局文件' : item.builtin ? '内置模板' : '自定义';

export function HarnessPage() {
  const { state, call, report } = useApp();
  const latest = useRef({ call, report }); latest.current = { call, report };
  const [projectId, setProjectId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<{ scope: string | null; items: HarnessDefinition[] }>({ scope: null, items: [] });
  const [selection, setSelection] = useState<{ id: string; view: string } | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const revision = JSON.stringify(state.harnesses?.map(item => [item.id, item.version, item.archived]));
  useEffect(() => {
    let alive = true; setLoading(true);
    void latest.current.call('harness.list', { projectId }).then(items => {
      if (!alive) return;
      setCatalog({ scope: projectId, items });
      setSelection(previous => {
        const item = items.find(item => item.id === previous?.id) ?? items[0];
        if (!item) return null;
        const view = previous?.id === item.id && (previous.view === 'current' || item.versions.some(v => String(v.version) === previous.view)) ? previous.view : 'current';
        return { id: item.id, view };
      });
    }).catch(error => { if (alive) { setCatalog({ scope: projectId, items: [] }); latest.current.report(error.message); } }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [projectId, revision]);
  const definitions = catalog.scope === projectId ? catalog.items : [];
  const selected = definitions.find(item => item.id === selection?.id);
  const currentView = selection?.view === 'current';
  const published = currentView ? selected?.versions.at(-1) : selected?.versions.find(v => String(v.version) === selection?.view);
  const graph = currentView && selected?.draft ? selected.draft : published?.graph;
  const nodes = graph?.nodes.flatMap<HarnessNode>(node => node.type === 'loop' ? [node, ...node.body] : [node]) ?? [];
  const current = nodes.find(node => node.id === nodeId) ?? nodes[0];
  const fileSource = selected?.source === 'global' || selected?.source === 'project';
  const versionLabel = currentView && selected?.draft ? '当前草稿' : fileSource ? '当前文件版本' : published ? `已发布 v${published.version}` : '';
  const model = current && (current.type === 'agent' || current.type === 'review') ? current.model : null;
  const modelSource = model && state.sources.find(source => source.id === model.sourceId);
  const modelLabel = model ? `${modelSource?.models.find(item => item.id === model.modelId)?.name ?? model.modelId} · ${modelSource?.name ?? '模型源不可用'}` : '继承工作模型';
  return <section className="page harness-page">
    <div className="section-heading"><div><h1>Harness</h1><p className="muted">查看 Agent 的协作流程</p></div></div>
    <div className="harness-layout">
      <aside className="harness-catalog" aria-label="Harness 目录">
        <ProjectPicker value={projectId} onChange={setProjectId} />
        {loading && <p className="muted" role="status">正在读取…</p>}
        <div className="harness-catalog-items">{definitions.map(item => <button type="button" className={`harness-catalog-item ${selected?.id === item.id ? 'selected' : ''}`} key={item.id} onClick={() => { setSelection({ id: item.id, view: 'current' }); setNodeId(null); }}>
          <Icon name="brain" /><span><strong>{item.name}</strong><small>{sourceLabel(item)}{item.archived ? ' · 已归档' : ''}{item.versions.length ? item.source === 'global' || item.source === 'project' ? ' · 当前文件版本' : ` · v${item.versions.at(-1)!.version}` : ' · 草稿'}{state.defaultHarness?.id === item.id ? ' · 默认' : ''}</small></span>
        </button>)}</div>
        {!loading && !definitions.length && <p className="muted">暂无 Harness</p>}
      </aside>
      {selected && graph && <div className="harness-detail">
        <div className="section-heading harness-detail-heading"><div><h2>{selected.name}</h2><span className="muted">{versionLabel}{selected.archived ? ' · 已归档' : ''}</span>{selected.description && <p className="muted">{selected.description}</p>}</div></div>
        {selected.versions.length + Number(!!selected.draft) > 1 && <div className="harness-version-row"><Dropdown aria-label="Harness 版本" value={selection!.view} allowDeselect={false}
          data={[{ value: 'current', label: selected.draft ? '当前草稿' : `最新版本 · v${selected.versions.at(-1)!.version}` }, ...selected.versions.filter((_, index) => !!selected.draft || index < selected.versions.length - 1).map(item => ({ value: String(item.version), label: `已发布 v${item.version}` }))]}
          onChange={value => { if (value) { setSelection({ id: selected.id, view: value }); setNodeId(null); } }} /></div>}
        <div className="harness-editor">
          <div className="harness-canvas"><HarnessGraph graph={graph} selectedId={current?.id} onSelect={setNodeId} /></div>
          <aside className="harness-properties" aria-label="节点详情">
            {current && <><h3>{nodeTypeLabel[current.type]} 详情</h3><dl className="harness-facts">
              <div><dt>节点名称</dt><dd>{current.label}</dd></div>
              {current.type === 'loop' ? <><div><dt>循环方式</dt><dd>{current.mode === 'exact' ? '固定轮数' : '通过即结束'}</dd></div><div><dt>轮数</dt><dd>{current.mode === 'exact' ? '固定' : '最多'} {current.iterations} 轮</dd></div></> : current.type === 'verify' ? <div><dt>验收方式</dt><dd>检查工作结果及所需交付物。</dd></div> : <><div><dt>角色指令</dt><dd>{current.instructions || '沿用工作要求'}</dd></div><div><dt>角色模型</dt><dd>{modelLabel}</dd></div>{current.type === 'review' && <div><dt>评审方式</dt><dd>独立会话，仅使用只读工具。</dd></div>}</>}
            </dl></>}
          </aside>
        </div>
        <details className="harness-budget"><summary>工作预算</summary><dl className="harness-facts harness-budget-fields">
          <div><dt>模型调用上限</dt><dd>{graph.budget.maxModelCalls} 次</dd></div><div><dt>工具调用上限</dt><dd>{graph.budget.maxToolCalls} 次</dd></div><div><dt>单节点往返上限</dt><dd>{graph.budget.maxAgentRounds} 轮</dd></div><div><dt>总时限</dt><dd>{graph.budget.maxDurationMs / 60000} 分钟</dd></div>
        </dl></details>
      </div>}
    </div>
  </section>;
}
