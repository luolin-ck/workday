import type { HarnessGraph as Graph, HarnessNode } from '../../shared/cowork';
import { Icon, type IconName } from '../shared/icons';

export const nodeTypeLabel = { plan: '规划', agent: 'Agent', review: 'Review', loop: 'Loop', verify: '验收' };
const nodeIcon: Record<HarnessNode['type'], IconName> = { plan: 'list-checks', agent: 'sparkles', review: 'check', loop: 'refresh-cw', verify: 'check' };

/** Edges come only from the ordered saved nodes and explicit Loop body. */
export function HarnessGraph({ graph, selectedId, onSelect, currentNodeId, iteration, compact = false }: {
  graph: Graph; selectedId?: string | null; onSelect?: (id: string) => void; currentNodeId?: string; iteration?: number; compact?: boolean;
}) {
  function node(item: HarnessNode) {
    return <li key={item.id} className={`harness-graph-item ${item.type === 'loop' ? 'harness-loop' : ''}`} data-node-id={item.id}>
      <button type="button" className={`harness-node ${selectedId === item.id ? 'selected' : ''} ${currentNodeId === item.id ? 'current' : ''}`}
        aria-label={`${nodeTypeLabel[item.type]} 节点 ${item.label}`} aria-pressed={onSelect ? selectedId === item.id : undefined}
        aria-current={currentNodeId === item.id ? 'step' : undefined} onClick={() => onSelect?.(item.id)}>
        <Icon name={nodeIcon[item.type]} /><span><strong>{item.label}</strong><small>{nodeTypeLabel[item.type]}{item.type === 'loop' ? ` · ${item.mode === 'exact' ? '固定' : '最多'} ${item.iterations} 轮` : ''}</small></span>
        {currentNodeId === item.id && <span className="tag">{iteration ? `第 ${iteration} 轮` : '当前'}</span>}
      </button>
      {item.type === 'loop' && <ol className="harness-loop-body" aria-label={`${item.label}循环体`}>{item.body.map(node)}</ol>}
    </li>;
  }
  return <div className={`harness-graph ${compact ? 'compact' : ''}`} aria-label="对话流程节点图">
    <div className="harness-input"><Icon name="messages-square" size="sm" />工作输入</div>
    <ol className="harness-sequence">{graph.nodes.map(node)}</ol>
  </div>;
}
