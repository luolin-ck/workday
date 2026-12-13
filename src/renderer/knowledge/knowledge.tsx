import {References,InsertReference,type ReferenceProps} from './References';
import { Button, Tabs } from '@mantine/core';
import type { KnowledgeDistillation } from '../../shared/handbook';
import { Empty, useApp } from '../shared/ui';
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
  { kind: 'projectExperience', title: '项目经验', emptyTitle: '暂无项目经验', empty: '对话中有依据的项目结论、做法和适用条件会整理在这里。' },
  { kind: 'workflow', title: '我的工作链路', emptyTitle: '暂无工作链路', empty: '你在对话中采用的步骤、判断和例外会整理在这里。' }
] as const;

export function KnowledgePage(props:ReferenceProps) {
  const { state } = useApp();
  const automated = new Set(state.distillations?.map(entry => entry.id));
  const docs = state.knowledge.filter(doc => !doc.removed && !automated.has(doc.id));
  const groups = collections.map(collection => ({
    ...collection,
    items: (state.distillations ?? []).filter(entry => entry.kind === collection.kind)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }));
  return <section className="page knowledge-page">
    <h1>知识库</h1>
    <Tabs defaultValue="references">
      <Tabs.List className="tabs" aria-label="知识库分类">
        <Tabs.Tab value="references">我的资料<span className="muted">{docs.length}</span></Tabs.Tab>
        {groups.map(({ kind, title, items }) => <Tabs.Tab key={kind} value={kind}>
          {title}<span className="muted">{items.length}</span>
        </Tabs.Tab>)}
      </Tabs.List>
      <Tabs.Panel value="references"><References {...props} docs={docs}/></Tabs.Panel>
      {groups.map(({ kind, emptyTitle, empty, items }) => <Tabs.Panel key={kind} value={kind} className="knowledge-collection">
        {items.length ? items.map(entry => <Entry key={entry.id} entry={entry} {...props} />) :
          <Empty art="knowledge" compact title={emptyTitle}>{empty}</Empty>}
      </Tabs.Panel>)}
    </Tabs>
  </section>;
}
