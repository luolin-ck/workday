import type { ReactElement } from 'react';

export type EmptyArtKind = 'plugins' | 'knowledge' | 'schedules' | 'skills' | 'mcp' | 'models' | 'runHistory' | 'chat' | 'tasks';

const scenes = {
  plugins: <>
    <path className="art-plane" d="M20 27h30v12h35v34a6 6 0 0 1-6 6H54v-9H26a6 6 0 0 1-6-6Z" />
    <path className="art-face" d="M21 21h19a5 5 0 0 1 5 5v13h4a7 7 0 0 1 0 14h-4v10H21a6 6 0 0 1-6-6V27a6 6 0 0 1 6-6Z" />
    <path className="art-face" d="M50 35v-3h25a6 6 0 0 1 6 6v30a6 6 0 0 1-6 6H56a6 6 0 0 1-6-6V57a11 11 0 0 0 0-22Z" />
    <path className="art-ink" d="M24 32h11" />
    <path className="art-line" d="M24 39h6m34 25h8" />
    <circle className="art-accent" cx="49" cy="46" r="3.5" />
  </>,
  knowledge: <>
    <path className="art-plane" d="M11 28q19-4 37 5 18-9 37-5v45q-20-4-37 4-17-8-37-4Z" />
    <path className="art-face" d="M15 23q19-3 33 5 14-8 33-5v44q-19-3-33 5-14-8-33-5Z" />
    <path className="art-line" d="M48 28v44M23 43q9-1 17 3m-17 6q8-1 12 1m21-7q7-3 16-3m-16 12q5-2 10-2" />
    <path className="art-ink" d="M23 34q8-1 15 2" />
    <path className="art-accent" d="M62 23l8-1v17l-4-3-4 4Z" />
  </>,
  schedules: <>
    <path className="art-plane" d="M25 25h43l10 47H15Z" />
    <rect className="art-face" x="17" y="22" width="54" height="46" rx="6" />
    <path className="art-line" d="M17 35h54M27 44h5m6 0h5m-16 9h5m6 0h5" />
    <path className="art-ink" d="M30 17v10m28-10v10" />
    <circle className="art-face" cx="64" cy="61" r="16" />
    <path className="art-accent" fill="none" d="M64 52v9l6 4" />
  </>,
  skills: <>
    <rect className="art-plane" x="25" y="20" width="56" height="45" rx="6" />
    <rect className="art-face" x="20" y="25" width="56" height="45" rx="6" />
    <rect className="art-face" x="15" y="30" width="56" height="45" rx="6" />
    <path className="art-ink" d="M25 43h16" />
    <path className="art-line" d="M25 54h2m5 0h28M25 63h2m5 0h18" />
    <path className="art-accent" d="M52 30h9v17l-4.5-3-4.5 3Z" />
  </>,
  mcp: <>
    <path className="art-plane" d="M17 27h24v22H17ZM55 57h24v22H55Z" />
    <path className="art-ink" fill="none" d="M36 33h7c19 0-9 30 10 30h7" />
    <rect className="art-face" x="12" y="22" width="24" height="22" rx="6" />
    <rect className="art-face" x="60" y="52" width="24" height="22" rx="6" />
    <path className="art-line" d="M21 30v6m6-6v6m42 24v6m6-6v6" />
    <circle className="art-accent" cx="48" cy="48" r="4" />
  </>,
  models: <>
    <rect className="art-plane" x="29" y="29" width="48" height="48" rx="8" />
    <path className="art-line" d="M34 16v8m9-8v8m10-8v8m9-8v8M34 72v8m9-8v8m10-8v8m9-8v8M16 34h8m-8 9h8m-8 10h8m-8 9h8M72 34h8m-8 9h8m-8 10h8m-8 9h8" />
    <rect className="art-face" x="24" y="24" width="48" height="48" rx="8" />
    <rect className="art-ink" fill="none" x="35" y="35" width="26" height="26" rx="4" />
    <rect className="art-accent-soft" x="37" y="37" width="22" height="22" rx="3" />
    <rect className="art-accent" x="43" y="43" width="10" height="10" rx="2" />
  </>,
  runHistory: <>
    <rect className="art-plane" x="39" y="24" width="43" height="31" rx="6" />
    <path className="art-line" d="M20 30v15m0 8v13m15-4h31m-31 9h20" />
    <path className="art-face" d="M40 19h31a6 6 0 0 1 6 6v19a6 6 0 0 1-6 6H40a6 6 0 0 1-6-6V25a6 6 0 0 1 6-6ZM16 49a4 4 0 1 0 8 0 4 4 0 1 0-8 0Zm0 21a4 4 0 1 0 8 0 4 4 0 1 0-8 0Z" />
    <path className="art-ink" d="M43 30h13" />
    <path className="art-line" d="M43 39h24" />
    <circle className="art-accent" cx="20" cy="26" r="4" />
  </>,
  chat: <>
    <path className="art-plane" d="M20 26h46v20h20v26H75v10L62 72H40V58H20Z" />
    <path className="art-face" d="M21 20h34a7 7 0 0 1 7 7v20a7 7 0 0 1-7 7H32L20 64V54a7 7 0 0 1-6-7V27a7 7 0 0 1 7-7Z" />
    <path className="art-ink" d="M25 32h21" />
    <path className="art-line" d="M25 41h10" />
    <path className="art-face" d="M46 40h29a7 7 0 0 1 7 7v15a7 7 0 0 1-7 7h-2v9L62 69H46a7 7 0 0 1-7-7V47a7 7 0 0 1 7-7Z" />
    <path className="art-accent" strokeWidth="5" d="M51 55h.01m9 0h.01m9 0h.01" />
  </>,
  tasks: <>
    <rect className="art-plane" x="29" y="21" width="48" height="61" rx="6" />
    <rect className="art-face" x="24" y="16" width="48" height="61" rx="6" />
    <path className="art-ink" d="M34 27h17" />
    <path className="art-line" d="M48 39h14m-14 13h14M48 65h10M34 49h6v6h-6Zm0 13h6v6h-6Z" />
    <circle className="art-accent-soft" cx="37" cy="39" r="7" />
    <path className="art-accent" fill="none" d="m33 39 3 3 6-7" />
  </>
} satisfies Record<EmptyArtKind, ReactElement>;

export function EmptyArt({ kind, className }: { kind: EmptyArtKind; className?: string }) {
  return <svg className={className ? `empty-art ${className}` : 'empty-art'} data-empty-art={kind}
    viewBox="0 0 96 96" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {scenes[kind]}
  </svg>;
}
