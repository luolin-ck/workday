import { useMantineColorScheme } from '@mantine/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { greetingDuration } from '../holiday-greeting';
import './particle-greeting.css';

type Props = {
  still: boolean;
  label: string;
  year?: string;
  createScene: (ctx: CanvasRenderingContext2D, dark: boolean, year: string) => (ms: number) => void;
};

export function ParticleCanvas({ still, label, createScene, year = '' }: Props) {
  const [unavailable, setUnavailable] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const started = useRef<number | null>(null);
  const { colorScheme } = useMantineColorScheme();
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const ctx = node.getContext('2d');
    if (!ctx) { setUnavailable(true); return; }
    const paint = createScene(ctx, colorScheme === 'dark', year);
    // A system appearance change repaints the same instant, including in still mode.
    const start = started.current ?? performance.now();
    started.current = still ? null : start;
    let frame = 0;
    let last = -Infinity;
    const draw = (now: number) => {
      const elapsed = Math.max(0, now - start);
      // Leave only a quiet glimmer during the countdown.
      if (now - last >= (elapsed < greetingDuration.particles ? 15 : 40)) {
        paint(elapsed);
        last = now;
      }
      frame = requestAnimationFrame(draw);
    };
    const resize = () => {
      const ratio = Math.min(2, devicePixelRatio, 2400 / node.clientWidth, 1800 / node.clientHeight);
      const width = Math.max(1, Math.round(node.clientWidth * ratio));
      const height = Math.max(1, Math.round(node.clientHeight * ratio));
      if (node.width === width && node.height === height && last !== -Infinity) return;
      node.width = width;
      node.height = height;
      last = performance.now();
      paint(still ? greetingDuration.particles : last - start);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    if (!still) frame = requestAnimationFrame(draw);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [still, colorScheme, createScene, year]);

  if (unavailable) return <p className="particle-wish">{label}</p>;
  return <canvas ref={canvas} className="holiday-particles" role="img" aria-label={label}>{label}</canvas>;
}
