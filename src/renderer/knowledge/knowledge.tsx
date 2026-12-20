import { useMemo, useRef, useState } from 'react';
import { Button, Switch, Tabs, TextInput } from '@mantine/core';
import type { KnowledgeArticle } from '../../shared/handbook';
import { Icon } from '../shared/icons';
import { Empty, Hint, useAction, useApp } from '../shared/ui';
import { References, InsertReference, type ReferenceProps } from './References';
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
  const prompt = state.knowledgePending ? '有经验待归类，整理时会调用原模型' : '';
  function organize() {
    void run(async () => {
      setMessage('正在整理…');
      try {
        const { updated, failed, skipped } = await call('knowledge.organize', {});
        const summary = updated ? `已更新 ${updated} 篇` : '';
        const issue = failed ? '部分经验整理失败，可重试' : skipped ? '部分经验已跳过，请检查原模型' : '';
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
    <Hint label="调用原模型，把积累的经验按主题合并成文章">
      <Button type="button" disabled={!enabled || busy} onClick={organize}
        leftSection={<Icon name="sparkles" size="sm" />}>整理</Button>
    </Hint>
  </div>;
}

function KnowledgeTree({ articles, ...props }: ReferenceProps & { articles: KnowledgeArticle[] }) {
  const { state } = useApp();
  const [query, setQuery] = useState('');
  const groups = useMemo(() => knowledgeBranches(articles, query), [articles, query]);
  const [selected, setSelected] = useState(() => groups[0]?.[1][0].id);
  const [folded, setFolded] = useState(new Set<string>());
  const reader = useRef<HTMLElement>(null);
  const current = groups.flatMap(([, entries]) => entries).find(item => item.id === selected) ?? groups[0]?.[1][0];
  const doc = state.knowledge.find(item => item.id === current?.id);
  const projects = new Map(state.projects.map(project => [project.id, project.name]));
  const projectName = (entry: KnowledgeArticle) => entry.projectId ? projects.get(entry.projectId) : undefined;
  function search(value: string) {
    setQuery(value);
    setFolded(new Set());
  }
  function toggle(category: string) {
    const next = new Set(folded);
    if (next.has(category)) next.delete(category);
    else next.add(category);
    setFolded(next);
  }

  return <div className="knowledge-layout">
    <nav className="knowledge-tree" aria-label="知识树">
      <TextInput aria-label="搜索知识树" placeholder="搜索主题和正文" leftSection={<Icon name="search" size="sm" />}
        value={query} onChange={e => search(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Escape') search(''); }} />
      <ul className="knowledge-groups">
        {groups.map(([category, entries]) => <li key={category}>
          <button type="button" className="knowledge-branch" aria-expanded={!folded.has(category)}
            onClick={() => toggle(category)} title={category}>
            <Icon name="chevron-right" size="sidebar" />
            <span className="knowledge-label">{category}</span>
            <span className="muted">{entries.length}</span>
          </button>
          {!folded.has(category) && <ul className="knowledge-topics">
            {entries.map(item => {
              const active = item.id === current?.id;
              const ambiguous = entries.some(other => other.id !== item.id && other.topic === item.topic);
              const sameScope = ambiguous && entries.some(other => other.id !== item.id && other.topic === item.topic && other.projectId === item.projectId);
              return <li key={item.id}>
                <button type="button" className="knowledge-leaf" aria-current={active || undefined}
                  title={item.topic + ' · ' + item.title} onClick={() => {
                    setSelected(item.id);
                    reader.current?.scrollTo(0, 0);
                  }}>
                  <span className="knowledge-label">{item.topic}</span>
                  {ambiguous && <small>{sameScope ? item.title : projectName(item) ?? '不在项目中'}</small>}
                </button>
                {active && <ul className="knowledge-outline">
                  {item.sections.map(({ heading }, index) => <li key={index}>
                    <button type="button" title={heading} onClick={() => {
                      reader.current?.querySelectorAll('section')[index]?.scrollIntoView({ block: 'start' });
                    }}>{heading}</button>
                  </li>)}
                </ul>}
              </li>;
            })}
          </ul>}
        </li>)}
      </ul>
    </nav>
    {current ? <article className="knowledge-reader" ref={reader} key={current.id} tabIndex={0} aria-label={current.title}>
      <div className="knowledge-prose">
        <header className="knowledge-byline">
          <div>{current.category}<Icon name="chevron-right" size="xs" />{current.topic}
            {projectName(current) && <span> · {projectName(current)}</span>}
          </div>
          {doc && <InsertReference {...props} doc={doc} />}
        </header>
        <h2>{current.title}</h2>
        <p className="knowledge-lead">{current.lead}</p>
        {current.sections.map(({ heading, body }, index) => <section key={index}>
          <h3>{heading}</h3>
          {body.split(/\n+/).filter(part => part.trim()).map((part, i) => <p key={i}>{part}</p>)}
        </section>)}
      </div>
    </article> : <div className="knowledge-no-results" role="status">
      <p>没有匹配的主题</p>
      <Button variant="subtle" size="compact-sm" onClick={() => search('')}>清除搜索</Button>
    </div>}
  </div>;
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
      <div hidden={tab !== 'tree'}><Organize /></div>
    </div>
    <Tabs value={tab} onChange={setTab}>
      <Tabs.List className="tabs" aria-label="知识库分类">
        <Tabs.Tab value="tree">知识树<span className="muted">{articles.length}</span></Tabs.Tab>
        <Tabs.Tab value="references">我的资料<span className="muted">{docs.length}</span></Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="tree">
        {articles.length ? <KnowledgeTree {...props} articles={articles} /> :
          <Empty art="knowledge" compact title="知识树还没有内容">
            {state.autoMemoryEnabled === false ? '开启自动记忆后，Agent 会把值得复用的经验按主题整理成文章。' :
              state.knowledgePending ? '点击「整理」，让 Agent 把积累的经验按主题合并成文章。' :
              '有了值得复用的经验，Agent 会把相近的做法和判断写进同一篇文章。'}
          </Empty>}
      </Tabs.Panel>
      <Tabs.Panel value="references"><References {...props} docs={docs} /></Tabs.Panel>
    </Tabs>
  </section>;
}
