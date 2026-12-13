import {References,InsertReference,type ReferenceProps} from './References';
import { Button } from '@mantine/core';
import type { KnowledgeDistillation } from '../../shared/handbook';
import { useApp } from '../shared/ui';
import './knowledge.css';

function Entry({ entry, ...props }: { entry: KnowledgeDistillation } & ReferenceProps) {
  const { state, openChat } = useApp();
  const doc = state.knowledge.find(k=>k.id===entry.id);
  const chat = state.conversations.find(c => c.id === entry.conversationId && !c.archived && c.projectId === entry.projectId);
  const project = state.projects.find(p => p.id === entry.projectId);
  const List = entry.kind === 'workflow' ? 'ol' : 'ul';
  const quotes = entry.steps.flatMap(step => step.evidence).filter((ref, index, all) =>
    all.findIndex(other => other.messageId === ref.messageId && other.quote === ref.quote) === index);
  return <article className="distillation-entry">
    <header><h3>{entry.title}</h3>{project && <span className="muted">{project.name}</span>}</header>
    <List>{entry.steps.map((step, index) => <li key={index}>{step.text}</li>)}</List>
    {chat && quotes.length > 0 && <details className="distillation-sources">
      <summary>查看来源 · {chat.title}</summary>
      {quotes.map(({ messageId, quote, anchorMessageId }) => <div key={JSON.stringify([messageId, quote])}>
        <blockquote>{quote}</blockquote>
        <Button variant="subtle" size="compact-sm" onClick={() => openChat(chat.id, chat.projectId, anchorMessageId ?? messageId)}>定位原话</Button>
      </div>)}
    </details>}
    {doc && <InsertReference {...props} doc={doc}/>}
  </article>;
}

const collections = [
  { kind: 'projectExperience', title: '项目经验', empty: '对话中有依据的项目结论、做法和适用条件会整理在这里。' },
  { kind: 'workflow', title: '我的工作链路', empty: '你在对话中采用的步骤、判断和例外会整理在这里。' }
] as const;

export function KnowledgePage(props:ReferenceProps) {
  const { state } = useApp();
  return <section className="page knowledge-page">
    <h1>知识库</h1>
    <References {...props}/>
    <div className="knowledge-collections">
      {collections.map(({ kind, title, empty }) => {
        const items = (state.distillations ?? [])
          .filter(entry => entry.kind === kind)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return <section key={kind} className="knowledge-collection" aria-labelledby={'collection-' + kind}>
          <h2 id={'collection-' + kind}>{title}</h2>
          {items.length ? items.map(entry => <Entry key={entry.id} entry={entry} {...props} />) :
            <p className="muted">{empty}</p>}
        </section>;
      })}
    </div>
  </section>;
}
