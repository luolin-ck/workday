import { useEffect, useRef, useState } from 'react';
import type { HarnessDefinition, HarnessNode } from '../../shared/cowork';
import { useApp } from '../shared/ui';
import { Icon } from '../shared/icons';
import { supportsAlignment } from '../../shared/goal-mode';
import { evidenceLoop, HarnessGraph, nodeTypeLabel } from './HarnessGraph';

const sourceLabel = (item: HarnessDefinition) => item.source === 'project' ? '项目文件' : item.source === 'global' ? '全局文件' : item.builtin ? '内置模板' : '自定义';

export function HarnessPage({ projectId: currentProjectId }: { projectId: string | null }) {
  const { state, call, report } = useApp();
  const latest = useRef({ call, report }); latest.current = { call, report };
  const projectId = state.projects.find(project => project.id === currentProjectId && !project.archived)?.id ?? null;
  const [catalog, setCatalog] = useState<{ scope: string | null; items: HarnessDefinition[] }>({ scope: null, items: state.harnesses ?? [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const revision = JSON.stringify(state.harnesses?.map(item => [item.id, item.version, item.archived]));
  useEffect(() => {
    let alive = true; setLoading(true);
    void latest.current.call('harness.list', { projectId }).then(items => {
      if (!alive) return;
      setCatalog({ scope: projectId, items });
      setSelectedId(previous => items.some(item => item.id === previous) ? previous : items[0]?.id ?? null);
    }).catch(error => { if (alive) { setCatalog({ scope: projectId, items: [] }); latest.current.report(error.message); } }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [projectId, revision]);
  const definitions = catalog.scope === projectId ? catalog.items : [];
  const catalogLabel = (item: HarnessDefinition) => {
    const version = item.versions.at(-1);
    const isDefault = version && state.defaultHarness?.id === item.id
      && state.defaultHarness.version === version.version && state.defaultHarness.hash === version.hash;
    const label = !version ? '草稿' : item.source === 'global' || item.source === 'project' ? '当前文件版本' : `v${version.version}`;
    return [sourceLabel(item), item.archived && '已归档', label, isDefault && '默认'].filter(Boolean).join(' · ');
  };
  const selected = definitions.find(item => item.id === selectedId) ?? definitions[0];
  const published = selected?.versions.at(-1);
  const graph = published?.graph ?? selected?.draft ?? undefined;
  const nodes = graph?.nodes.flatMap<HarnessNode>(node => node.type === 'loop' ? [node, ...node.body] : [node]) ?? [];
  const review = evidenceLoop(graph);
  const debate = graph?.nodes[0]?.type === 'debate';
  const conditional = graph?.nodes[0]?.type === 'decision';
  const alignment = selected && published && supportsAlignment({id:selected.id,version:published.version});
  const current = nodes.find(node => node.id === nodeId) ?? review ?? nodes[0];
  const heading = current && (conditional || review || debate ? current.label : `${nodeTypeLabel[current.type]} 详情`);
  const fileSource = selected?.source === 'global' || selected?.source === 'project';
  const versionLabel = !published ? '当前草稿' : fileSource ? '当前文件版本' : `已发布 v${published.version}`;
  const model = current && (current.type === 'agent' || current.type === 'review') ? current.model : null;
  const modelSource = model && state.sources.find(source => source.id === model.sourceId);
  const modelLabel = model ? `${modelSource?.models.find(item => item.id === model.modelId)?.name ?? model.modelId} · ${modelSource?.name ?? '模型源不可用'}` : '继承工作模型';
  return <section className="harness-page">

    <div className="harness-layout">
      <aside className="harness-catalog" aria-label="对话流程目录">
        {loading && !definitions.length && <p className="muted" role="status">正在读取…</p>}
        <div className="harness-catalog-items">{definitions.map(item => <button type="button" className={`harness-catalog-item ${selected?.id === item.id ? 'selected' : ''}`} key={item.id} onClick={() => { setSelectedId(item.id); setNodeId(null); }}>
          <Icon name="brain" /><span><strong>{item.name}</strong><small>{catalogLabel(item)}</small></span>
        </button>)}</div>
        {!loading && !definitions.length && <p className="muted">暂无对话流程</p>}
      </aside>
      {selected && graph && <div className="harness-detail">
        <div className="section-heading harness-detail-heading">
          <div className="harness-title">
            <h2 title={selected.name}>{selected.name}</h2>
            <small>{versionLabel}</small>
            {selected.archived && <small>已归档</small>}
          </div>
          {selected.description && <p>{selected.description}</p>}
        </div>
        <div className="harness-editor">
          <div className="harness-canvas"><HarnessGraph graph={graph} selectedId={current?.id} onSelect={setNodeId} /></div>
          <aside className="harness-properties" aria-label="节点详情">
            {current && <><h3>{current === review ? '评审规则' : heading}</h3><dl className="harness-facts">
              {!conditional && !review && !debate && <div><dt>节点名称</dt><dd>{current.label}</dd></div>}
              {current.type === 'decision' ? <>
                <div><dt>直接执行</dt><dd>简单任务交给 Agent，跳过规划。</dd></div>
                {alignment&&<div><dt>先确认目标</dt><dd>用「/对齐」开头，本次等你确认后再执行。</dd></div>}
                <div><dt>先规划</dt><dd>任务复杂或你明确要求拆解时，先列清单再逐项执行。定时任务始终先规划。</dd></div>
              </> : current.type === 'debate' ? <>
                <div><dt>选择模型</dt><dd>发送时，从已配置的对话模型中选出两个不同的模型。</dd></div>
                <div><dt>第 1 轮</dt><dd>根据你的要求生成提示词，两个模型同时独立作答。</dd></div>
                <div><dt>第 2 轮</dt><dd>双方交换初稿，检查对方的依据和遗漏，各自修订答案。</dd></div>
              </> : current.type === 'plan' ? <>
                <div><dt>规划方式</dt><dd>{conditional ? '需要拆解时列出待办清单。定时任务始终先规划。' : '根据你的要求列出待办清单。'}</dd></div>
                {alignment&&<div><dt>本次目标</dt><dd>查看目标、约束和验收条件。点击「纠正」可暂停并调整目标。</dd></div>}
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
