import { UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { holidayGreetingFor } from '../../shared/dates';
import { Icon } from '../shared/icons';
import { localDate } from '../shared/ui';
import { createGreetingHistory, scheduleGreeting } from './holiday-greeting';
import { useLocalDay } from './use-local-day';
import './holiday-greeting.css';

const history = createGreetingHistory(() => window.localStorage);
const scenes = {
  eve: () => import('./holiday-art/eve.svg?raw'),
  day: () => import('./holiday-art/day.svg?raw'),
};

function busy() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && (active.isContentEditable ||
    active.matches('textarea, input:not([type=button],[type=checkbox],[type=radio],[type=submit]), [role=textbox]'))) return true;
  const overlays = document.querySelectorAll(
    'dialog[open], [role=dialog], [role=alertdialog], [role=menu], [role=listbox], .mantine-Popover-dropdown, .composer-suggestions, .update-card'
  );
  return Array.from(overlays).some(node => node.checkVisibility({ visibilityProperty: true }));
}

export function HolidayGreeting() {
  const today = useLocalDay();
  const scene = holidayGreetingFor(today);
  return scene && <GreetingForDay key={today} date={today} scene={scene} />;
}

function GreetingForDay({ date, scene }: { date: string; scene: keyof typeof scenes }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useCallback(() => dialog.current?.close(), []);
  const [art, setArt] = useState<string>();
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || history.seen(date)) return;
    const pending = new AbortController();
    let retry: number;
    // Only a bundled illustration is loaded, and only for its own holiday.
    void scenes[scene]().then(({ default: svg }) => {
      if (pending.signal.aborted) return;
      const offer = () => {
        clearTimeout(retry);
        if (document.hidden || !document.hasFocus() || date !== localDate() || history.seen(date)) return;
        if (busy()) {
          // Menus and update cards can close without changing focus.
          retry = window.setTimeout(offer, 1000);
          return;
        }
        node.showModal();
        pending.abort();
        history.mark(date);
        setArt(svg);
      };
      window.addEventListener('focus', offer, { signal: pending.signal });
      document.addEventListener('visibilitychange', offer, { signal: pending.signal });
      retry = window.setTimeout(offer, 400);
    }).catch(() => { /* Leave the workspace usable if the optional artwork is unavailable. */ });
    return () => {
      pending.abort();
      clearTimeout(retry);
      node.close();
    };
  }, [date, scene]);

  return <dialog ref={dialog} className="holiday-greeting" role={art ? 'dialog' : undefined}
    aria-label="节日祝福" aria-modal="true" onClose={() => setArt(undefined)}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    {art && <Playback svg={art} close={close} />}
  </dialog>;
}

// These are two fixed, local SVGs. Keep the illustration mounted between countdown ticks.
const Illustration = memo(function Illustration({ svg, still }: { svg: string; still: boolean }) {
  return <div className="holiday-art" data-still={still || undefined} dangerouslySetInnerHTML={{ __html: svg }} />;
});

function Playback({ svg, close }: { svg: string; close: () => void }) {
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)', false, { getInitialValueInEffect: false });
  const [replay, setReplay] = useState(0);
  const [seconds, setSeconds] = useState<number | null>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const still = reduced && replay === 0;
  useLayoutEffect(() => {
    // Native dialog focus is sufficient on entry. Replay disables the focused button.
    if (replay) dismiss.current?.focus({ preventScroll: true });
    setSeconds(null);
    return scheduleGreeting(still, setSeconds, close);
  }, [still, replay, close]);

  return <>
    <Illustration key={replay} svg={svg} still={still} />
    <div className="holiday-actions">
      <UnstyledButton type="button" disabled={seconds === null} onClick={() => setReplay(value => value + 1)}>
        <Icon name="refresh-cw" size="sm" />{still ? '播放动画' : '重播'}
      </UnstyledButton>
      <UnstyledButton type="button" ref={dismiss} onClick={close}>
        <Icon name="x" size="sm" />关闭
        {seconds !== null && <span className="holiday-countdown" aria-label={seconds + ' 秒后自动关闭'}>
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor">
            <circle cx="10" cy="10" r="9" opacity=".16" />
            <circle cx="10" cy="10" r="9" pathLength="5" strokeDasharray="5" strokeDashoffset={5 - seconds} transform="rotate(-90 10 10)" />
          </svg>
          {seconds}
        </span>}
      </UnstyledButton>
    </div>
  </>;
}
