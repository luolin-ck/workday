import { useRef, useState, type ReactNode } from 'react';
import { Button, TextInput } from '@mantine/core';
import type { KnowledgeArticle } from '../../shared/handbook';
import { Icon } from '../shared/icons';

interface ReadingItem {
  id: string;
  label: string;
  detail?: string;
  title: string;
  article?: Pick<KnowledgeArticle, 'lead' | 'sections'>;
  text?: string;
  byline: ReactNode;
  actions: ReactNode;
}
export interface ReadingGroup { id: string; label: string; entries: ReadingItem[] }

function Contents({ groups, selected, select, jump }: {
  groups: ReadingGroup[];
  selected?: string;
  select: (id: string) => void;
  jump: (index: number) => void;
}) {
  const [folded, setFolded] = useState(new Set<string>());
  function toggle(id: string) {
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  }
  return <ul className="knowledge-groups">
    {groups.map(({ id, label, entries }) => <li key={id}>
      <button type="button" className="knowledge-branch" aria-expanded={!folded.has(id)}
        onClick={() => toggle(id)} title={label}>
        <Icon name="chevron-right" size="sidebar" />
        <span className="knowledge-label">{label}</span>
        <span className="muted">{entries.length}</span>
      </button>
      {!folded.has(id) && <ul className="knowledge-topics">
        {entries.map(item => {
          const active = item.id === selected;
          return <li key={item.id}>
            <button type="button" className="knowledge-leaf" aria-current={active || undefined}
              title={item.label === item.title ? item.title : item.label + ' · ' + item.title}
              onClick={() => select(item.id)}>
              <span className="knowledge-label">{item.label}</span>
              {item.detail && <small>{item.detail}</small>}
            </button>
            {active && item.article && <ul className="knowledge-outline">
              {item.article.sections.map(({ heading }, index) => <li key={index}>
                <button type="button" title={heading} onClick={() => jump(index)}>{heading}</button>
              </li>)}
            </ul>}
          </li>;
        })}
      </ul>}
    </li>)}
  </ul>;
}

export function ReadingLayout({ label, groups, search, empty, selected, onSelect }: {
  label: string;
  groups: ReadingGroup[];
  search: { label: string; placeholder: string; value: string; onChange: (value: string) => void };
  empty: string;
  selected?: string;
  onSelect: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const reader = useRef<HTMLElement>(null);
  function clearSearch() {
    search.onChange('');
    input.current?.focus();
  }
  const current = groups.flatMap(group => group.entries).find(item => item.id === selected) ?? groups[0]?.entries[0];
  return <div className="knowledge-layout">
    <nav className="knowledge-tree" aria-label={label}>
      <TextInput ref={input} aria-label={search.label} placeholder={search.placeholder} leftSection={<Icon name="search" size="sm" />}
        value={search.value} onChange={e => search.onChange(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) clearSearch(); }} />
      <Contents key={search.value} groups={groups} selected={current?.id} select={id => {
        onSelect(id);
        reader.current?.scrollTo(0, 0);
      }} jump={index => reader.current?.querySelectorAll('section')[index]?.scrollIntoView({ block: 'start' })} />
    </nav>
    {current ? <article className="knowledge-reader" ref={reader} key={current.id} tabIndex={0} aria-label={current.title}>
      <div className="knowledge-prose">
        <header className="knowledge-byline">
          <div>{current.byline}</div>
          {current.actions}
        </header>
        <h2>{current.title}</h2>
        {current.article ? <>
          <p className="knowledge-lead">{current.article.lead}</p>
          {current.article.sections.map(({ heading, body }, index) => <section key={index}>
            <h3>{heading}</h3>
            {body.split(/\n+/).filter(part => part.trim()).map((part, i) => <p key={i}>{part}</p>)}
          </section>)}
        </> : <p className="reference-text">{current.text}</p>}
      </div>
    </article> : <div className="knowledge-no-results" role="status">
      <p>{empty}</p>
      {search.value.trim() && <Button variant="subtle" size="compact-sm" onClick={clearSearch}>清除搜索</Button>}
    </div>}
  </div>;
}
