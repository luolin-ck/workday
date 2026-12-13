import type { ReactElement } from 'react';
import type { ComponentKind } from '../../shared/types';

const glyphs = {
  skill: <>
    <path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6M8 11h3m-3 4h6" />
    <path className="art-accent" d="M17 2q.6 3.4 4 4-3.4.6-4 4-.6-3.4-4-4 3.4-.6 4-4Z" />
  </>,
  mcp: <>
    <path d="M6 3v4m5-4v4M3 7h11M4 7v3a4.5 4.5 0 0 0 9 0V7M8.5 14.5v1.25a4.75 4.75 0 0 0 9.5 0V13" />
    <circle className="art-accent" cx="18" cy="11" r="1.8" />
  </>,
  plugin: <>
    <rect x="4" y="5" width="6" height="6" rx="1.5" />
    <rect x="4" y="14" width="6" height="6" rx="1.5" />
    <rect x="13" y="14" width="6" height="6" rx="1.5" />
    <rect className="art-accent" x="15" y="3" width="6" height="6" rx="1.5" />
  </>
} satisfies Record<ComponentKind, ReactElement>;

export function ComponentIcon({ kind }: { kind: ComponentKind }) {
  return <span className="component-badge" data-kind={kind} aria-hidden="true">
    <svg className="component-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {glyphs[kind]}
    </svg>
  </span>;
}
