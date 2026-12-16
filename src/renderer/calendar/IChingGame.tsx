import { ActionIcon, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../shared/icons';
import { Hint } from '../shared/ui';
import { cast, readHexagram } from './iching';
import './iching.css';

const lineNames = ['老阴', '少阳', '少阴', '老阳'];

function Coin({ face }: { face: string }) {
  return <svg className="yi-coin" viewBox="0 0 88 88" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
    <circle cx="44" cy="46" r="40" fill="currentColor" />
    <circle cx="44" cy="43" r="40" fill="var(--yi-brass)" />
    <circle cx="44" cy="43" r="36" fill="var(--work-background)" />
    <circle cx="44" cy="43" r="33.5" strokeWidth=".7" />
    <rect x="33" y="32" width="22" height="22" rx="2" fill="var(--yi-brass)" />
    <rect x="36" y="35" width="16" height="16" rx="1" fill="var(--surface)" />
    {face === '字' ? <>
      <g stroke="none" fill="currentColor" textAnchor="middle" fontSize="16" fontWeight="700">
        <text x="44" y="27">周</text><text x="44" y="71">易</text>
      </g>
      <path strokeWidth="2.2" d="M15 38h13m-13 5h13m-13 5h13m32-10h5m3 0h5m-13 5h5m3 0h5m-13 5h5m3 0h5" />
    </> : <>
      {[0, 90, 180, 270].map(angle => <g key={angle} transform={`rotate(${angle} 44 43)`}>
        <path d="M33 24q6 0 11-10 5 10 11 10-6 0-11 5-5-5-11-5Z" fill="var(--yi-brass)" />
        <circle cx="44" cy="23" r="2" fill="currentColor" stroke="none" />
        <path d="M57 30l7-7m-3 9 6-5m-12 0 5-7" strokeLinecap="round" />
      </g>)}
    </>}
  </svg>;
}

function Compass({ progress = 0 }: { progress?: number }) {
  // 先天八卦，从乾起顺时针。最低位对应初爻，朝向圆心。
  return <svg className="yi-compass" viewBox="-200 -200 400 400" fill="none" stroke="currentColor" aria-hidden="true">
    <circle r="194" opacity=".35" />
    <circle r="188" opacity=".45" pathLength="128" strokeDasharray=".12 .88" strokeWidth="4" />
    <circle r="151" opacity=".36" />
    <circle className="yi-arc" r="151" pathLength="6" strokeDasharray="6" strokeDashoffset={6 - progress}
      transform="rotate(-90)" strokeWidth="2.5" />
    {[7, 6, 2, 4, 0, 1, 5, 3].map((bits, i) =>
      <g key={bits} transform={`rotate(${45 * i})`}>
        {[1, 2, 4].map((bit, line) => <path key={bit} transform={`translate(0 ${-163 - 5 * line})`}
          d={bits & bit ? 'M-10 0h20' : 'M-10 0h8m4 0h8'} strokeWidth="2.5" />)}
        <path transform="rotate(22.5)" d="M0-173l3 5-3 5-3-5Z" stroke="none" fill="currentColor" />
      </g>)}
  </svg>;
}

function Diagram({ lines }: { lines: number[] }) {
  return <svg className="yi-lines" viewBox="-12 0 76 60" aria-hidden="true" fill="currentColor">
    {Array.from({length: 6}, (_, i) => {
      const n = lines[i];
      return <g key={i} transform={`translate(0 ${52 - 10 * i})`}>
        {!n ? <rect y="2" width="52" height="2" fill="var(--border-strong)" /> :
          n % 2 ? <rect width="52" height="6"/> : <path d="M0 0h22v6H0zM30 0h22v6H30z"/>}
        {(n === 6 || n === 9) && <circle cx="60" cy="3" r="3" fill="var(--work-text)"/>}
      </g>;
    })}
  </svg>;
}


function Reading({ hex, label }: { hex: ReturnType<typeof readHexagram>['original']; label: string }) {
  return <div className="yi-reading">
    <div className="yi-emblem"><Compass /><Diagram lines={hex.lines} /></div>
    <span>{label} · 第 {hex.number} 卦</span>
    <strong>{hex.name}卦</strong>
    <p>{hex.tip}</p>
  </div>;
}

export function IChingGame({ date, dayLabel, title, children }: { date: string; dayLabel: string; title: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [throws, setThrows] = useState<ReturnType<typeof cast>[]>([]);
  const [rolling, setRolling] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const settled = throws.slice(0, throws.length - rolling);
  const lines = settled.map(t => t.value);
  const last = settled.at(-1);
  const finished = lines.length === 6;
  const result = finished ? readHexagram(lines) : null;
  const entryLabel = result ? `查看${result.original.name}卦` : last ? `继续摇 ${lines.length}/6` : '掷铜钱';

  // A new day starts a new reading without remounting the animated artwork.
  useLayoutEffect(() => {
    setOpened(false);
    setShowRules(false);
    setThrows(previous => previous.length ? [] : previous);
    setRolling(0);
  }, [date]);

  useLayoutEffect(() => {
    if (!opened || showRules) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    action.current?.focus();
  }, [opened, finished, showRules]);

  // Wait for the last coin to land, including on the sixth throw. No delay with reduced motion.
  useLayoutEffect(() => {
    if (!rolling) return;
    const flips = action.current?.getAnimations({ subtree: true }).filter(animation => animation instanceof CSSAnimation) ?? [];
    void Promise.allSettled(flips.map(flip => flip.finished)).then(() => setRolling(0));
  }, [rolling]);

  function toss(finish: boolean) {
    if (rolling) return;
    const count = finish ? 6 - throws.length : 1;
    setThrows([...throws, ...Array.from({ length: count }, () => cast())]);
    setRolling(count);
    setShowRules(false);
    action.current?.focus();
  }

  return <>
    <Hint label="摇一挂" position="bottom">
      <UnstyledButton ref={trigger} className="activity-entry" onClick={() => setOpened(true)}
        aria-expanded={opened} aria-haspopup="dialog" aria-description="周易三钱小游戏">
        <span className="activity-copy">
          <strong className="activity-title">{title}</strong>
          <span className="activity-action">{entryLabel}<Icon name="arrow-right" size="sm" /></span>
        </span>
        {children}
      </UnstyledButton>
    </Hint>
    {opened && <dialog ref={dialog} className="yi-game" role="dialog" aria-modal="true" aria-label={title}
      onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      onClose={() => { setOpened(false); setShowRules(false); trigger.current?.focus(); }}>
      <ActionIcon className="yi-close" aria-label={`关闭${title}`} title="关闭（Esc）" onClick={() => dialog.current?.close()}>
        <Icon name="x" size="md" />
      </ActionIcon>
      <div className="yi-play">
        <header>
          <span>{dayLabel}</span>
          <strong>{title}</strong>
        </header>
        {result ? <>
          <div className="yi-result" role="status">
            <Reading label="本卦" hex={result.original} />
            {result.changed ? <>
              <div className="yi-change">第 {result.moving.join('、')} 爻变<Icon name="arrow-right" /></div>
              <Reading label="之卦" hex={result.changed} />
            </> : <span className="yi-static">六爻皆静，卦象不变</span>}
          </div>
          <UnstyledButton className="yi-next" ref={action} onClick={() => setThrows([])}>
            <Icon name="refresh-cw" size="sm" />再来一卦
          </UnstyledButton>
        </> : <>
          <UnstyledButton ref={action} className="yi-coins" aria-label="摇铜钱"
            aria-disabled={!!rolling} onClick={() => toss(false)}>
            <Compass progress={lines.length} />
            <span className="yi-trio">
              {(throws.at(-1)?.faces ?? ['字', '背', '字']).map((face, i) => <Coin key={i} face={face} />)}
            </span>
            <span className="yi-progress"><Diagram lines={lines} />{lines.length} / 6</span>
          </UnstyledButton>
          {showRules ? <div className="yi-rules">
            <div>字面算 2，背面算 3。三钱相加，奇数为阳，偶数为阴。</div>
            <div>从下往上画六爻。遇到 6 或 9，阴阳互换得到之卦。</div>
          </div> : <div className="yi-message" role="status" aria-atomic="true">
            <VisuallyHidden>已摇 {lines.length} 次，共 6 次。</VisuallyHidden>
            {last ? <span>{last.faces.join(' · ')}　{last.value} {lineNames[last.value - 6]}{[6, 9].includes(last.value) && '（动爻）'}</span> :
              <span>心里想一件事，摇六次成卦</span>}
            <span>点击铜钱或按回车{last && '继续'}</span>
          </div>}
          <div className="yi-actions">
            <UnstyledButton aria-expanded={showRules} onClick={() => setShowRules(!showRules)}>{showRules ? '收起玩法' : '玩法'}</UnstyledButton>
            {lines.length < 5 && <UnstyledButton aria-disabled={!!rolling} onClick={() => toss(true)}>一键成卦<Icon name="arrow-right" size="sm" /></UnstyledButton>}
          </div>
        </>}
      </div>
      <small>仅供娱乐</small>
    </dialog>}
  </>;
}
