import type { ReactElement } from 'react';
import type { WeatherArtKind } from './weather-preference';

// Keep the cloud outline fixed above the precipitation. Only the details move.
const cloud = <path className="weather-cloud" d="M6.3 14a4 4 0 1 1 .5-8 5.7 5.7 0 0 1 10.9.9 3.6 3.6 0 1 1 .3 7.1Z" />;

function Sun() {
  return <g className="weather-sun" stroke="var(--art-accent)">
    <circle className="art-accent-soft" r="4.5" />
    <path d="M0-7.6v-2.2M0 7.6v2.2M-7.6 0h-2.2M7.6 0h2.2M-5.4-5.4-7-7m12.4 1.6L7-7M-5.4 5.4-7 7M5.4 5.4 7 7" />
  </g>;
}

const lowCloud = <g transform="translate(0 6)"><g className="weather-drift">{cloud}</g></g>;

function Flake({ x }: { x: number }) {
  return <g transform={`translate(${x} 19.3)`}>
    <path className="weather-flake" d="M0-2.3v4.6m-2-3.45 4 2.3m-4 0 4-2.3" strokeWidth="1.15" />
  </g>;
}

const scenes = {
  clear: <g transform="translate(12 12)"><Sun /></g>,
  'partly-cloudy': <>
    <g transform="translate(15.7 8.4) scale(.7)" strokeWidth="2"><Sun /></g>
    {lowCloud}
  </>,
  overcast: <>
    <path className="weather-far" d="M10.5 14a3.3 3.3 0 0 1 0-6.6 4.6 4.6 0 0 1 8.8.3 3.2 3.2 0 0 1 .2 6.3Z"
      stroke="var(--art-accent)" fill="var(--art-accent-soft)" />
    {lowCloud}
  </>,
  fog: <>
    {cloud}
    <g className="weather-marks">
      <path className="weather-mist" d="M3.5 17.5H14m3 0h3" />
      <path className="weather-mist" d="M6 21h2m3 0h7" />
    </g>
  </>,
  drizzle: <>
    {cloud}
    <g className="weather-marks weather-drizzle">
      <path d="M7.5 17.5l-.3.65" />
      <path d="M11 17.5l-.3.65" transform="translate(-.5 2.5)" />
      <path d="M14.5 17.5l-.3.65" />
      <path d="M18 17.5l-.3.65" transform="translate(-.5 2.5)" />
    </g>
  </>,
  rain: <>
    {cloud}
    <g className="weather-marks">
      <path className="weather-drop" d="M7.8 17.4l-1.5 3" />
      <path className="weather-drop" d="M13 17.4l-2.2 4.4" />
      <path className="weather-drop" d="M18.2 17.4l-1.5 3" />
    </g>
  </>,
  snow: <>
    {cloud}
    <g className="weather-marks"><Flake x={8} /><Flake x={16} /></g>
  </>,
  sleet: <>
    {cloud}
    <g className="weather-marks">
      <path className="weather-drop" d="M8.9 17.4l-1.8 3.7" />
      <Flake x={16} />
    </g>
  </>,
  thunderstorm: <>
    {cloud}
    <path className="weather-bolt art-accent" d="M12 11h3l-2.5 4.1h3.2L10 22l1.5-5H8Z" strokeWidth="1" />
  </>
} satisfies Record<WeatherArtKind, ReactElement>;

export function WeatherArt({ kind }: { kind: WeatherArtKind }) {
  return <svg className="weather-art" data-weather-art={kind} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {scenes[kind]}
  </svg>;
}
