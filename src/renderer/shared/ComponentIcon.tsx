import type { ReactElement } from 'react';
import type { ComponentKind } from '../../shared/types';

export const componentNames: Record<ComponentKind, string> = { skill: 'Skill', mcp: 'MCP', plugin: 'Plugin' };

// Inline icons of 15px or less use a slightly heavier stroke on the same 24-unit grid.
// ComponentIcon has no --icon-size, so badges retain the full-size stroke.
const line = (width: number) => `calc(${width}px + clamp(0px, 16px - var(--icon-size, 24px), 0.51px))`;

export const componentGlyphs = {
  skill: <>
    <path className="art-accent" strokeWidth={0}
      d="M9.6 13.75Q11.7 3 22.2 1.3Q22.05 7.7 17.9 11.3l-3.2.6 1.48.95Q13.5 15.13 10 15.2Z" />
    <path strokeWidth={line(1.65)} d="M7.65 17.15 17.25 6.95" />
    <path strokeWidth={line(1.65)}
      d="M7.8 8.9c-2.5-.95-5.8.48-5.42 2.7.43 2.47 6.15 2.61 5.36 5.55-.74 2.8-4.82 2.45-5.4 3.18Q6.94 22.13 11 20.05c4.7-2.3 6.7.87 9.8-.99" />
  </>,
  mcp: <>
    <path strokeWidth={line(1.97)} d="M3.6 15.55V8a3.5 3.5 0 0 1 7 0v4.35c0 2.6 2.8 2.6 2.8 0V8a3.5 3.5 0 0 1 7 0v7.55" />
    <g className="art-accent" strokeWidth={line(1.65)}>
      <circle cx="3.6" cy="17.3" r="2.28" fill="var(--surface)" />
      <circle cx="20.4" cy="17.3" r="2.28" fill="var(--surface)" />
    </g>
  </>,
  plugin: <>
    <path className="art-accent" fill="none" strokeWidth={line(2)} d="M8.3 2v4.4m6.6-4.4v4.4" />
    <path strokeWidth={line(1.87)} d="M5.4 6.6v8.8a5.9 5.9 0 0 0 5.9 5.9H18M4.5 6.6h10.1a4.4 4.4 0 0 1 0 8.8H5.4" />
    <path stroke="var(--art-accent)" strokeWidth={line(1.87)} d="M18 21.3h2.7" />
  </>
} satisfies Record<ComponentKind, ReactElement>;

export function ComponentIcon({ kind }: { kind: ComponentKind }) {
  return <span className="component-badge" data-kind={kind} aria-hidden="true">
    <svg className="component-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {componentGlyphs[kind]}
    </svg>
  </span>;
}
