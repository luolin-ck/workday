import { useMemo, useState } from 'react';
import { Button, Switch, Tabs } from '@mantine/core';
import type { KnowledgeArticle } from '../../shared/handbook';
import { Icon } from '../shared/icons';
import { Empty, Hint, useAction, useApp } from '../shared/ui';
import { References, InsertReference, type ReferenceProps } from './References';
import { ReadingLayout } from './ReadingLayout';
import './knowledge.css';

export function knowledgeBranches(entries: KnowledgeArticle[], query: string) {
  const term = query.trim().toLowerCase();
  const matches = entries.filter(({ category, topic, title, lead, sections }) =>
    !term || [category, topic, title, lead, ...sections.flatMap(({ heading, body }) => [heading, body])]
      .some(text => text.toLowerCase().includes(term)));
  matches.sort((a, b) => a.category.localeCompare(b.category, 'zh-CN') ||
    a.topic.localeCompare(b.topic, 'zh-CN') || a.title.localeCompare(b.title, 'zh-CN'));
  const groups = new Map<string, KnowledgeArticle[]>();
  for (const article of matches) {
    const branch = groups.get(article.category);
    if (branch) branch.push(article);
    else groups.set(article.category, [article]);
  }
  return [...groups];
}

function Organize() {
  const { state, call } = useApp();
  const { busy, run } = useAction();
  const [message, setMessage] = useState('');
  const enabled = state.autoMemoryEnabled !== false;
  const prompt = state.knowledgePending ? '有经验待归类，原模型会整理工作方法和项目理解' : '';
  function organize() {
    void run(async () => {
      setMessage('正在整理…');
      try {
        const { updated, failed, skipped } = await call('knowledge.organize', {});
        const summary = updated ? `已更新 ${updated} 篇` : '';
        const issue = failed ? '部分内容整理失败，可重试' : skipped ? '部分内容已跳过，请检查原模型' : '';
        setMessage([summary, issue].filter(Boolean).join('，') || '没有需要更新的内容');
      } catch (error) {
        setMessage(error instanceof Error ? error.message : '整理失败，请重试');
      }
    });
  }
  return <div className="knowledge-actions">
    <span className="knowledge-progress muted" role="status">{enabled ? message || prompt : '自动记忆已关闭'}</span>
    <Switch size="xs" color="var(--accent)" label="自动记忆" labelPosition="left" disabled={busy}
      checked={enabled} onChange={() => void run(async () => {
        await call('knowledge.setAutoMemory', { enabled: !enabled });
        setMessage('');
      })} />
    <Hint label="调用原模型，将工作方法和工作流程写入知识树，将项目理解保存到我的资料">
      <Button type="button" disabled={!enabled || busy} onClick={organize}
        leftSection={<Icon name="sparkles" size="sm" />}>整理</Button>
    </Hint>
  </div>;
}

function KnowledgeTree({ articles, ...props }: ReferenceProps & { articles: KnowledgeArticle[] }) {
  const { state } = useApp();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const groups = useMemo(() => knowledgeBranches(articles, query), [articles, query]);
  const projects = new Map(state.projects.map(project => [project.id, project.name]));
  const documents = new Map(state.knowledge.map(doc => [doc.id, doc]));
  const menu = groups.map(([category, entries]) => ({
    id: category, label: category,
    entries: entries.map(item => {
      const ambiguous = entries.some(other => other.id !== item.id && other.topic === item.topic);
      const sameScope = ambiguous && entries.some(other => other.id !== item.id && other.topic === item.topic && other.projectId === item.projectId);
      const project = item.projectId ? projects.get(item.projectId) : undefined;
      const doc = documents.get(item.id);
      return {
        id: item.id, label: item.topic, title: item.title, article: item,
        detail: ambiguous ? (sameScope ? item.title : project ?? '不在项目中') : undefined,
        byline: <>{category}<Icon name="chevron-right" size="xs" />{item.topic}{project && <span> · {project}</span>}</>,
        actions: doc && <InsertReference {...props} doc={doc} />
      };
    })
  }));
  return <ReadingLayout label="知识树" groups={menu} selected={selected} onSelect={setSelected}
    search={{ label: '搜索知识树', placeholder: '搜索主题和正文', value: query, onChange: setQuery }}
    empty="没有匹配的主题" />;
}

export function KnowledgePage(props: ReferenceProps) {
  const { state } = useApp();
  const [tab, setTab] = useState<string | null>('tree');
  const articles = state.distillations ?? [];
  const automated = new Set(articles.map(entry => entry.id));
  const docs = state.knowledge.filter(doc => !doc.removed && !automated.has(doc.id));
  return <section className="page knowledge-page">
    <div className="section-heading">
      <h1>知识库</h1>
      <Organize />
    </div>
    <Tabs value={tab} onChange={setTab}>
      <Tabs.List className="tabs" aria-label="知识库分类">
        <Tabs.Tab value="tree">知识树<span className="muted">{articles.length}</span></Tabs.Tab>
        <Tabs.Tab value="references">我的资料<span className="muted">{docs.length}</span></Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="tree">
        {articles.length ? <KnowledgeTree {...props} articles={articles} /> :
          <Empty art="knowledge" compact title="知识树还没有内容">
            {state.autoMemoryEnabled === false ? '开启自动记忆后，Agent 会按主题整理工作方法和工作流程。' :
              state.knowledgePending ? '点击「整理」，让 Agent 把常用的工作方法和工作流程写成文章。' :
              'Agent 会把对话中可复用的工作方法和工作流程整理成文章。'}
          </Empty>}
      </Tabs.Panel>
      <Tabs.Panel value="references"><References {...props} docs={docs} /></Tabs.Panel>
    </Tabs>
  </section>;
}
