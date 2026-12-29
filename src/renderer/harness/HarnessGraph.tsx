import type { HarnessGraph as Graph, HarnessNode } from '../../shared/cowork';
import { Icon, type IconName } from '../shared/icons';

export const nodeTypeLabel = { decision: '判断', debate: '对抗', plan: '规划', agent: 'Agent', review: 'Review', loop: 'Loop', verify: '验收' };
const nodeIcon: Record<HarnessNode['type'], IconName> = {
  decision: 'workflow', debate: 'message-round', plan: 'list-checks', agent: 'sparkle', review: 'search', loop: 'refresh-cw', verify: 'circle-check'
};

export function evidenceLoop(graph?: Graph) {
  const [plan, loop, verify] = graph?.nodes ?? [];
  if (plan?.type !== 'plan' || loop?.type !== 'loop' || verify?.type !== 'verify') return;
  if (loop.mode !== 'at_most' || loop.body.length !== 2) return;
  const [author, reviewer] = loop.body;
  if (author.type === 'agent' && reviewer.type === 'review' && reviewer.rubric === 'evidence') return loop;
}

/** Nest the optional plan under its decision so the main path goes straight to the author. */
export function HarnessGraph({ graph, selectedId, onSelect, currentNodeId, iteration, compact = false }: {
  graph: Graph; selectedId?: string | null; onSelect?: (id: string) => void; currentNodeId?: string; iteration?: number; compact?: boolean;
}) {
  const review = evidenceLoop(graph);
  const debate = graph.nodes[0]?.type === 'debate';
  const optionalPlan = graph.nodes[0]?.type === 'decision' && graph.nodes[1]?.type === 'plan' ? graph.nodes[1] : undefined;
  const hints: Partial<Record<HarnessNode['type'], string>> | undefined = optionalPlan ? {
    decision: '简单任务由 Agent 直接执行', plan: '复杂任务或要求拆解时先列清单',
    agent: '直接处理或按清单逐项执行', verify: '检查答复和所需文件'
  } : debate ? {
    debate: '首轮并行作答，次轮互评修订', agent: '模型 A 核对分歧，整合结果', verify: '检查答复和所需文件'
  } : review && {
    plan: '把要求拆成待办清单', loop: `最多 ${review.iterations} 轮，通过即结束`,
    agent: '逐项完成，按反馈修正', review: '核对需求、证据和反例', verify: '评审和交付检查均通过才完成'
  };
  function node(item: HarnessNode) {
    const hint = hints?.[item.type] ?? (item.type === 'loop'
      ? `${nodeTypeLabel.loop} · ${item.mode === 'exact' ? '固定' : '最多'} ${item.iterations} 轮` : nodeTypeLabel[item.type]);
    return <li key={item.id} className={`harness-graph-item ${item.type === 'loop' ? 'harness-loop' : ''}`} data-node-id={item.id}>
      <button type="button" className={`harness-node ${selectedId === item.id ? 'selected' : ''} ${currentNodeId === item.id ? 'current' : ''}`}
        aria-label={hints ? undefined : `${nodeTypeLabel[item.type]} 节点 ${item.label}`} aria-pressed={onSelect ? selectedId === item.id : undefined}
        aria-current={currentNodeId === item.id ? 'step' : undefined} onClick={() => onSelect?.(item.id)}>
        <Icon name={nodeIcon[item.type]} size="md" /><span><strong>{item.label}</strong><small>{hint}</small></span>
        {currentNodeId === item.id && <span className="tag">{iteration && !optionalPlan && (!debate || item.type === 'debate') ? `第 ${iteration} 轮` : '当前'}</span>}
      </button>
      {item.type === 'decision' && optionalPlan && <ol className="harness-loop-body" aria-label="按需规划">
        {node(optionalPlan)}
      </ol>}
      {item.type === 'loop' && <ol className="harness-loop-body" aria-label={`${item.label}循环体`}>
        {item.body.map(node)}
        {item === review && <li role="presentation" className="harness-feedback"><Icon name={nodeIcon.loop} size="sm" />发现问题时附上证据，退回作者修改</li>}
      </ol>}
    </li>;
  }
  return <div className={`harness-graph ${compact ? 'compact' : ''}`} aria-label="对话流程节点图">
    <div className="harness-input"><Icon name="square-pen" size="md" />工作输入</div>
    <ol className="harness-sequence">{graph.nodes.map(item => item === optionalPlan ? null : node(item))}</ol>
  </div>;
}
