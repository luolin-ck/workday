import { useEffect, useRef, useState } from 'react';
import { BUILTIN_HARNESS_IDS, type HarnessDefinition, type HarnessNode, type HarnessVersion } from '../../shared/cowork';
import { Dropdown, ProjectPicker, useApp } from '../shared/ui';
import { Icon } from '../shared/icons';
import { evidenceLoop, HarnessGraph, nodeTypeLabel } from './HarnessGraph';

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
  const isDefault = (item: HarnessDefinition, version?: HarnessVersion) => state.defaultHarness?.id === item.id
    && !!version && state.defaultHarness.version === version.version && state.defaultHarness.hash === version.hash;
  const selected = definitions.find(item => item.id === selection?.id);
  const currentView = selection?.view === 'current';
  const published = currentView ? selected?.versions.at(-1) : selected?.versions.find(v => String(v.version) === selection?.view);
  const graph = currentView && selected?.draft ? selected.draft : published?.graph;
  const nodes = graph?.nodes.flatMap<HarnessNode>(node => node.type === 'loop' ? [node, ...node.body] : [node]) ?? [];
  const review = evidenceLoop(graph);
  const debate = graph?.nodes[0]?.type === 'debate';
  const current = nodes.find(node => node.id === nodeId) ?? review ?? nodes[0];
  const heading = current && (review || debate ? current.label : `${nodeTypeLabel[current.type]} 详情`);
  const fileSource = selected?.source === 'global' || selected?.source === 'project';
  const historicalVersions = !selected || selected.id === BUILTIN_HARNESS_IDS.adversarial ? []
    : selected.draft ? selected.versions : selected.versions.slice(0, -1);
  const versionLabel = currentView && selected?.draft ? '当前草稿' : fileSource ? '当前文件版本' : published ? `已发布 v${published.version}` : '';
  const model = current && (current.type === 'agent' || current.type === 'review') ? current.model : null;
  const modelSource = model && state.sources.find(source => source.id === model.sourceId);
  const modelLabel = model ? `${modelSource?.models.find(item => item.id === model.modelId)?.name ?? model.modelId} · ${modelSource?.name ?? '模型源不可用'}` : '继承工作模型';
  return <section className="harness-page">

    <div className="harness-layout">
      <aside className="harness-catalog" aria-label="对话流程目录">
        <ProjectPicker value={projectId} onChange={setProjectId} />
        {loading && <p className="muted" role="status">正在读取…</p>}
        <div className="harness-catalog-items">{definitions.map(item => <button type="button" className={`harness-catalog-item ${selected?.id === item.id ? 'selected' : ''}`} key={item.id} onClick={() => { setSelection({ id: item.id, view: 'current' }); setNodeId(null); }}>
          <Icon name="brain" /><span><strong>{item.name}</strong><small>{sourceLabel(item)}{item.archived ? ' · 已归档' : ''}{item.versions.length ? item.source === 'global' || item.source === 'project' ? ' · 当前文件版本' : ` · v${item.versions.at(-1)!.version}` : ' · 草稿'}{isDefault(item, item.versions.at(-1)) ? ' · 默认' : ''}</small></span>
        </button>)}</div>
        {!loading && !definitions.length && <p className="muted">暂无对话流程</p>}
      </aside>
      {selected && graph && <div className="harness-detail">
        <div className="section-heading harness-detail-heading">
          <div className="harness-title">
            <h2 title={selected.name}>{selected.name}</h2>
            {historicalVersions.length ? <Dropdown aria-label="对话流程版本" width="content" value={selection?.view} allowDeselect={false}
              comboboxProps={{ width: 'max-content', position: 'bottom-start' }} checkIconPosition="right"
              data={[
                { value: 'current', label: selected.draft ? '当前草稿' : `最新版本 · v${selected.versions.at(-1)!.version}` },
                ...historicalVersions.map(item => ({ value: String(item.version), label: `已发布 v${item.version}${isDefault(selected, item) ? ' · 默认' : ''}` }))
              ]}
              onChange={value => { if (value) { setSelection({ id: selected.id, view: value }); setNodeId(null); } }} />
              : <small>{versionLabel}</small>}
            {selected.archived && <small>已归档</small>}
          </div>
          {currentView && selected.description && <p>{selected.description}</p>}
        </div>
        <div className="harness-editor">
          <div className="harness-canvas"><HarnessGraph graph={graph} selectedId={current?.id} onSelect={setNodeId} /></div>
          <aside className="harness-properties" aria-label="节点详情">
            {current && <><h3>{current === review ? '评审规则' : heading}</h3><dl className="harness-facts">
              {!review && !debate && <div><dt>节点名称</dt><dd>{current.label}</dd></div>}
              {current.type === 'debate' ? <>
                <div><dt>选择模型</dt><dd>发送时，从已配置的对话模型中选出两个不同的模型。</dd></div>
                <div><dt>第 1 轮</dt><dd>根据你的要求生成提示词，两个模型同时独立作答。</dd></div>
                <div><dt>第 2 轮</dt><dd>双方交换初稿，检查对方的依据和遗漏，各自修订答案。</dd></div>
              </> : current.type === 'plan' ? <>
                <div><dt>规划方式</dt><dd>根据你的要求列出待办清单。</dd></div>
                <div><dt>执行方式</dt><dd>按顺序逐项执行，在对话中更新进度。最后一项通过验收后才会勾选。</dd></div>
              </> : current === review ? <>
                <div><dt>退回修改</dt><dd>评审给出证据和建议，作者修正后再审。</dd></div>
                <div><dt>完成条件</dt><dd>独立评审和交付检查均通过即可结束。</dd></div>
                <div><dt>轮数上限</dt><dd><span>最多 {current.iterations} 轮</span>。到达上限仍未通过时暂停，等你确认下一步。</dd></div>
              </> : current.type === 'loop' ? <>
                <div><dt>循环方式</dt><dd>{current.mode === 'exact' ? '固定轮数' : '通过即结束'}</dd></div>
                <div><dt>轮数</dt><dd>{current.mode === 'exact' ? '固定' : '最多'} {current.iterations} 轮</dd></div>
              </> : current.type === 'verify' ? <div><dt>验收方式</dt><dd>检查工作结果及所需交付物。</dd></div> : <>
                {current.type === 'review' && current.rubric === 'evidence' && <div><dt>检查内容</dt><dd>需求覆盖、事实与证据、边界与反例。</dd></div>}
                <div><dt>角色指令</dt><dd>{current.instructions || '沿用工作要求'}</dd></div>
                <div><dt>角色模型</dt><dd>{debate ? '模型 A' : modelLabel}</dd></div>
                {current.type === 'review' && <div><dt>评审方式</dt><dd>独立会话，仅使用只读工具。</dd></div>}
              </>}
            </dl></>}
          </aside>
        </div>
      </div>}
    </div>
  </section>;
}
