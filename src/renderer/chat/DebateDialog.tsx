import { Textarea } from '@mantine/core';
import { useState } from 'react';
import type { AttachmentRef } from '../../shared/chat-context';
import type { ModelRef } from '../../shared/types';
import { DebateModels, validDebateModels } from '../harness/DebateModels';
import { Field, Modal, useApp } from '../shared/ui';

export type DebatePair = { model: ModelRef; opponent: ModelRef };

export function DebateDialog({ text, attachments, initialModel, onClose, onSend }: {
  text: string;
  attachments?: AttachmentRef[];
  initialModel: ModelRef | null;
  onClose: () => void;
  onSend: (pair: DebatePair) => void;
}) {
  const { state, go } = useApp();
  const [model, setModel] = useState(initialModel);
  const [opponent, setOpponent] = useState<ModelRef | null>(null);
  const valid = validDebateModels(state.sources, model, opponent);
  return <Modal title="双模型对抗" onClose={onClose} submit="开始对抗" submitDisabled={!valid}
    onSubmit={async () => {
      if (valid && model && opponent) onSend({ model, opponent });
    }}>
    <Field label="本次需求" hint={attachments?.length ? '附件 · ' + attachments.map(item => item.name).join('、') : undefined}>
      <Textarea readOnly tabIndex={-1} autosize minRows={1} maxRows={4} value={text} placeholder="仅发送附件" />
    </Field>
    <DebateModels model={model} opponent={opponent} onModel={setModel} onOpponent={setOpponent}
      onConfigure={() => { onClose(); go('设置', 'models'); }} />
    <p className="muted">双方先独立作答，再交换初稿、各自修订，由模型 A 汇总交付。本次输入、附件、补充说明和排队消息都会发给双方。</p>
  </Modal>;
}
