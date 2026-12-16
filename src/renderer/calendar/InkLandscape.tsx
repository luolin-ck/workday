export function InkLandscape() {
  return <>
    {/* The pale foothills span the paper. Keep the focal scene at its natural aspect ratio. */}
    <svg className="yi-horizon" viewBox="0 0 376 56" preserveAspectRatio="none" fill="currentColor"
      aria-hidden="true" focusable="false">
      <path opacity=".06" d="M0 44q15 3 36 2t33-6q12-3 15-7l6 1q11-4 15-9l5 2 7-4q11 10 25 12l14 9-76 5-80 5ZM224 43q24-4 36-15l7 3 5-1q9 8 27 10t34 4q24 0 43-8v13Z" />
      <path opacity=".1" d="M0 52q12 4 30 2l35-3q15-2 27-9l10 1 11-5q13 10 37 11l-39 2-39 5H0Zm218 4q19-3 27-7l13 1q10-6 14-6l16 4q25 8 46 5t42-10v13Z" />
    </svg>
    <MountainView />
  </>;
}

function Flock() {
  // Close the loop on the same tangent. Each bird keeps its own place on the route at rest.
  const route = 'path("M46 13C61 10 79 21 97 17C113 13.45 109 4.5 95 5.5C81 6.5 74 9 54 7C35 5.1 18 6 14 15C9 26.25 31 16 46 13Z")';
  return <g className="yi-birds" fill="none" stroke="currentColor" strokeWidth="1.2">
    {[0, .075, .14].map(phase =>
      <g key={phase} className="yi-bird" style={{ offsetPath: route, offsetDistance: `${phase * 100}%`,
        animationDelay: `calc(-${phase} * var(--yi-lap))` }}>
        <path d="M-5 -2C-3 -2.6 -1.5 -1.4 0 0C1.2 -2 3 -3 5 -2.8" />
      </g>)}
  </g>;
}

function MountainView() {
  return <svg className="activity-scene" viewBox="0 0 172 56" preserveAspectRatio="xMidYMax meet"
    fill="currentColor" aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
    <circle className="yi-sun" cx="93" cy="18" r="10" fill="var(--yi-gold)" />

    {/* Distant peaks and banks of mist */}
    <path opacity=".14" d="M4 36q11-1 19-8l5-1 8-6 3 1 7-5 5 2q8 9 19 10l15 5 11-5 6-1q9-5 14-13l4 1 5-6 4 1q3 1 6 7l9 7 6 2 6 5 14 5Z" />
    <path opacity=".23" d="M61 39q20-1 37-9l4-3q7 0 13-9l3 1 4-5 3 2 3 6 7 7 4 1 7 6 13 3Z" />
    <path opacity=".24" d="M0 42q12-3 18-7l8-1 5-5 6 3 4 4 13 1q8-2 14-9l3 1 4-4 3 1q6 6 13 8l7 5 17 2Z" />
    <path fill="var(--banner-paper)" opacity=".82" d="M30 23h26l-15 1zm76-1q13-1 23 0l21 1-24 1zm-40 9h26l-21 1zm-7 7 63 1-55 2z" />
    <Flock />

    {/* Shoreline and reflections */}
    <path opacity=".42" d="M81 45q10-2 21-8l8-1 7-5 4 1 9-7 4 1 9 7 5 1 7 5 16 5Z" />
    <path opacity=".57" d="M104 47q16-3 23-8l7-1 6-3 4 2 6 1 6 5 10 3Z" />
    <path opacity=".3" d="M86 49h45l-32 1zm-13 2h22l-14 1zm-8-6h29l-17 1zm44 8h34l-21 1Z" />
    <path fill="var(--yi-gold)" d="M86 43h16l-11 1zm3 4h9l-6 1zm0 6h6l-4 1Z" />

    {/* A small open pavilion among the pines */}
    <path opacity=".48" d="M0 51q9-1 19-7l6-1 9-6 6 1 4-3 8 2 9 5 6 1 12 7Z" />
    <path fill="var(--yi-window)" d="M44 32h16v9H44z" />
    <g stroke="currentColor" fill="currentColor" color="var(--yi-near)">
      <path d="M40 29q7 3 11-5l1-3 1 3q4 8 11 5l-3 3H43Z" strokeWidth=".8" />
      <path d="M44 32v9m5-9v9m6-9v9m5-9v10m-16-4h16m-18 3h20" strokeWidth="1.2" />
      <path d="M31 46q4-9 0-15m2 9 7-6m-7 5-10-5m12 9 3-4" fill="none" strokeWidth="1.4" />
      <path strokeWidth=".7" d="M24 31q1-3 4-3 2-5 7-2 4 0 5 4l-6 1-4-1Zm-9 4q2-3 4-2 4-5 8 0l3 2-6 1Zm19 0q2-4 5-3 4-1 5 3l-4 1Z" />
    </g>
    <path fill="none" stroke="var(--yi-rim, none)" strokeWidth=".9" opacity=".8"
      d="M24 31q1-3 4-3 2-5 7-2 4 0 5 4m0-1q7 3 11-5l1-3 1 3q4 8 11 5M16 35q1-3 4-2 4-5 8 0" />
    <path fill="var(--yi-near)" d="M6 56q12-4 16-9l6-1 6-5 5 1 5-2 9 1 5 1 5 2 6 5 8 3 10 4Z" />
    <path fill="var(--yi-window)" opacity=".52" d="m43 42 13 2-5 1 12 4-16-4 5-1zm-24 13 10-6 4 1 8-5-8 7-4-1Z" />
  </svg>;
}
