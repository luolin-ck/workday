import type { ReactElement } from 'react';
import type { WeatherArtKind } from './weather-preference';

const cloud = <path className="weather-cloud" d="M6 14a4 4 0 0 1 .5-8 5.8 5.8 0 0 1 11 1h1a3.5 3.5 0 0 1 0 7Z" />;
const lowCloud = <g transform="translate(0 6)">{cloud}</g>;

function Drop({ x, y }: { x: number; y: number }) {
  return <path transform={`translate(${x} ${y})`} d="M0-2.4Q1.5-.3 1.5.6a1.5 1.5 0 0 1-3 0Q-1.5-.3 0-2.4Z" />;
}

function Flake({ x, y }: { x: number; y: number }) {
  return <path transform={`translate(${x} ${y})`} d="M-.5-2.3h1v1.43L1.75-1.6l.5.87L1 0l1.25.73-.5.87L.5.87V2.3h-1V.87l-1.25.73-.5-.87L-1 0l-1.25-.73.5-.87L-.5-.87Z" />;
}

const scenes = {
  clear: <g className="art-accent">
    <circle className="art-accent-soft" cx="12" cy="12" r="5" />
    <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
  </g>,
  'partly-cloudy': <>
    <g className="art-accent">
      <circle className="art-accent-soft" cx="15" cy="9" r="3.5" />
      <path d="M15 2v1.5M22 9h-1.5M10 4l1.1 1.1M20 4l-1.1 1.1" />
    </g>
    {lowCloud}
  </>,
  overcast: <>
    <path className="weather-cloud" d="M6 14a3.5 3.5 0 0 1 0-7 5 5 0 0 1 9.6.5 3.25 3.25 0 0 1 0 6.5Z" />
    {lowCloud}
  </>,
  fog: <>
    {cloud}
    <path className="weather-mist" d="M4 17.5h16m-14 3.5h12" strokeDasharray="4 3" />
  </>,
  drizzle: <>
    {cloud}
    <path className="weather-marks" d="M8.5 17h2l-1.4 2.8h-2Zm6 0h2l-1.4 2.8h-2Z" />
  </>,
  rain: <>
    {cloud}
    <g className="weather-marks"><Drop x={6} y={18.5} /><Drop x={12} y={20} /><Drop x={18} y={18.5} /></g>
  </>,
  snow: <>
    {cloud}
    <g className="weather-marks"><Flake x={6} y={18.5} /><Flake x={12} y={20} /><Flake x={18} y={18.5} /></g>
  </>,
  sleet: <>
    {cloud}
    <g className="weather-marks"><Drop x={8.5} y={19} /><Flake x={15.5} y={19} /></g>
  </>,
  thunderstorm: <>
    {cloud}
    <path className="art-accent" d="M12 11h3l-2.5 4h3.2L10 22l1.5-5H8Z" />
  </>
} satisfies Record<WeatherArtKind, ReactElement>;

export function WeatherArt({ kind }: { kind: WeatherArtKind }) {
  return <svg className="weather-art" data-weather-art={kind} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {scenes[kind]}
  </svg>;
}
