import { Button } from '@mantine/core';
import { toolsAllowed } from '../../shared/model-capability';
import type { ModelRef, Source } from '../../shared/types';
import { Dropdown, Field, modelValue, parseModel, useApp } from '../shared/ui';

function debateOptions(sources: Source[]) {
  return sources.filter(source => source.enabled).flatMap(source => source.models
    .filter(model => model.supportsChat !== false && source.chatModelIds?.includes(model.id))
    .map(model => ({
      value: modelValue({ sourceId: source.id, modelId: model.id }),
      label: model.name + ' · ' + source.name,
      canDeliver: toolsAllowed(model, source.configVersion)
    })));
}

export function validDebateModels(sources: Source[], model: ModelRef | null, opponent: ModelRef | null): boolean {
  const a = modelValue(model), b = modelValue(opponent);
  const options = debateOptions(sources);
  return a !== b && options.some(item => item.value === a && item.canDeliver) && options.some(item => item.value === b);
}

export function DebateModels({ model, opponent, onModel, onOpponent, onConfigure }: {
  model: ModelRef | null;
  opponent: ModelRef | null;
  onModel: (value: ModelRef | null) => void;
  onOpponent: (value: ModelRef | null) => void;
  onConfigure?: () => void;
}) {
  const { state } = useApp();
  const options = debateOptions(state.sources);
  const a = modelValue(model), b = modelValue(opponent);
  const authors = options.filter(option => option.canDeliver);
  const available = options.length >= 2 && authors.length > 0;
  const selectedA = authors.some(option => option.value === a) ? a : null;
  const selectedB = options.some(option => option.value === b && selectedA !== b) ? b : null;
  return <>
    <Field label="模型 A · 汇总交付">
      <Dropdown aria-label="模型 A" placeholder="选择支持工具的对话模型"
        data={authors.map(({ value, label }) => ({ value, label }))} value={selectedA}
        disabled={!authors.length} allowDeselect={false} checkIconPosition="right"
        onChange={next => {
          onModel(parseModel(next ?? ''));
          if (next === b) onOpponent(null);
        }} />
    </Field>
    <Field label="模型 B · 独立提案">
      <Dropdown aria-label="模型 B" placeholder="选择另一个对话模型"
        data={options.map(({ value, label }) => ({ value, label, disabled: value === selectedA }))} value={selectedB}
        disabled={!available} allowDeselect={false} checkIconPosition="right"
        onChange={next => onOpponent(parseModel(next ?? ''))} />
    </Field>
    {!available && <p role="status" className="notice">
      请在设置中添加两个可用的对话模型，其中至少一个支持工具调用。
      {onConfigure && <Button type="button" variant="subtle" size="compact-sm" onClick={onConfigure}>配置模型源</Button>}
    </p>}
  </>;
}
