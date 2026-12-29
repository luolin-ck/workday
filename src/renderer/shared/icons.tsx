import { createElement, type CSSProperties } from 'react';
import { componentGlyphs } from './ComponentIcon';
import type { ThemeTokens } from './theme';

// Lucide SVG geometry and custom controls on the same 24px grid: https://github.com/lucide-icons/lucide/tree/main/icons
// ISC / MIT notices are included in the bundled lucide-LICENSE.txt.
// Use the same framing marks at the screenshot entry and while scrolling.
const captureFrame = ["path",{"d":"M8 3H6a3 3 0 0 0-3 3v2m13-5h2a3 3 0 0 1 3 3v2M3 16v2a3 3 0 0 0 3 3h2m8 0h2a3 3 0 0 0 3-3v-2"}] as const;

const iconNodes = {
  "record": [["circle",{"cx":12,"cy":12,"r":9.5}],["circle",{"cx":12,"cy":12,"r":4,"fill":"currentColor","stroke":"none"}]],
  "capture": [captureFrame,["circle",{"cx":12,"cy":12,"r":3.75}]],
  "capture-scroll": [captureFrame,["path",{"d":"M12 6v12m-4.5-4.5L12 18l4.5-4.5"}]],
  "rectangle-horizontal": [["rect",{"x":2.75,"y":5,"width":18.5,"height":14,"rx":3}]],
  "ellipse": [["ellipse",{"cx":12,"cy":12,"rx":9.5,"ry":7.5}]],
  "draw-arrow": [["path",{"d":"M4.5 19.5l15-15m-11 0h11v11"}]],
  "pixelate": [
    ["rect",{"x":3,"y":3,"width":7,"height":7,"rx":1.5}],
    ["rect",{"x":3,"y":14,"width":7,"height":7,"rx":1.5}],
    ["rect",{"x":14,"y":14,"width":7,"height":7,"rx":1.5}],
    ["path",{"d":"M14.75 3.75h.5m4.5 0h.5m-5.5 5.5h.5m4.5 0h.5"}]
  ],
  "type": [["path",{"d":"M4 8V5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5V8M12 4v16m-4 0h8"}]],
  "undo": [["path",{"d":"m8.5 4.5-5.5 5.5 5.5 5.5M3 10h10a8 8 0 0 1 8 8v1.5"}]],
  "redo": [["path",{"d":"m15.5 4.5 5.5 5.5-5.5 5.5M21 10H11a8 8 0 0 0-8 8v1.5"}]],
  "download": [["path",{"d":"M12 3v12m-5-5 5 5 5-5M3 15v3a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-3"}]],
  "minus": [["path",{"d":"M5 12h14"}]],
  "star": [["path",{"d":"m12 2.5 3 6.1 6.7 1-4.85 4.7L18 21l-6-3.15L6 21l1.15-6.7-4.85-4.7 6.7-1Z"}]],
  "file-diff": [["path",{"d":"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v5a1 1 0 0 0 1 1h5M8 11h5m-2.5-2.5v5M8 17h7"}]],
  "eye": [["path",{"d":"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"}],["circle",{"cx":12,"cy":12,"r":3}]],
  // WorkDay chat controls. Keep only the strokes that read at 14–16 px.
  "message-round": [["path",{"d":"M12 3.5c-5.4 0-9.5 3.4-9.5 8 0 2.3 1 4.2 2.8 5.7L4 21l5.2-1.9c.9.3 1.8.4 2.8.4 5.4 0 9.5-3.4 9.5-8s-4.1-8-9.5-8Z"}],["path",{"d":"M8.5 11.5h7"}]],
  "square-check": [["rect",{"x":3.5,"y":3.5,"width":17,"height":17,"rx":4.5}],["path",{"d":"m8 12 2.8 2.8 5.5-5.6"}]],
  "sparkle": [["path",{"d":"M10 4.5c1.2 6 2.8 7.6 8.5 8.8-5.7 1.2-7.3 2.8-8.5 8.7-1.2-5.9-2.8-7.5-8.5-8.7C7.2 12.1 8.8 10.5 10 4.5Z"}],["path",{"d":"M18.5 2v6m-3-3h6"}]],
  "pen-line": [["path",{"d":"M3 20.8l1-4.6L16.7 3.5a2.4 2.4 0 0 1 3.4 3.4L7.4 19.6 3 20.8ZM14.5 20.5h6.4"}]],
  "move-right": [["path",{"d":"M3.5 18.5v-3a6 6 0 0 1 6-6h11m-5.5-5.5 5.5 5.5L15 15"}]],
  "archive": [["rect",{"x":2.5,"y":3.75,"width":19,"height":4.75,"rx":1.5}],["path",{"d":"M4.25 8.5v9.25a2.5 2.5 0 0 0 2.5 2.5h10.5a2.5 2.5 0 0 0 2.5-2.5V8.5M10 13h4"}]],
  "browser-window": [["rect",{"x":2.5,"y":4,"width":19,"height":16,"rx":3.5}],["path",{"d":"M3 9h18"}],["circle",{"cx":6,"cy":6.5,"r":1,"fill":"currentColor","stroke":"none"}]],
  "folder-open": [["path",{"d":"M2.5 17.5V6A2.5 2.5 0 0 1 5 3.5h3.2c1.8 0 2.4 2.8 4.2 2.8H17a2.5 2.5 0 0 1 2.5 2.5V10"}],["path",{"d":"M2.6 17.1 4.5 12A2.9 2.9 0 0 1 7.3 10h13a1.5 1.5 0 0 1 1.4 2l-2.1 6.3a2.8 2.8 0 0 1-2.7 1.9H4.8a2.3 2.3 0 0 1-2.2-3.1Z"}]],
  "process": [["circle",{"cx":5,"cy":6,"r":2.25}],["circle",{"cx":5,"cy":18,"r":2.25}],["path",{"d":"M5 9v6M11 6h10M11 18h7"}]],
  "list-checks": [["path",{"d":"m3 6 2 2 4-4m-6 13 2 2 4-4M13 6h8M13 17h8"}]],
  "sliders": [["path",{"d":"M3 7h4m5 0h9M3 17h9m5 0h4"}],["circle",{"cx":9.5,"cy":7,"r":2.5}],["circle",{"cx":14.5,"cy":17,"r":2.5}]],
  "layers": [["path",{"d":"m3 7 9-4.5L21 7l-9 4.5L3 7Zm0 5 9 4.5 9-4.5M3 17l9 4.5 9-4.5"}]],
  "usage": [["path",{"d":"M4 19v-6m5.33 6V5m5.34 14V9M20 19v-8","strokeWidth":2.5}]],
  "activity": [["path",{"d":"M12 2v4m7.07-1.07-2.83 2.83","strokeWidth":3}],["path",{"d":"M22 12h-4m1.07 7.07-2.83-2.83","strokeWidth":3,"opacity":.3}],["path",{"d":"M12 22v-4m-7.07 1.07 2.83-2.83","strokeWidth":3,"opacity":.5}],["path",{"d":"M2 12h4M4.93 4.93l2.83 2.83","strokeWidth":3,"opacity":.75}]],
  "file-code": [["path",{"d":"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M10 12l-2.5 2.5L10 17m4-5 2.5 2.5L14 17"}]],
  "camera": [["path",{"d":"M3 6h3l2-3h8l2 3h3a1 1 0 0 1 1 1v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a1 1 0 0 1 1-1Z"}],["circle",{"cx":"12","cy":"13","r":"4"}]],
  "search": [["circle",{"cx":"11","cy":"11","r":"8"}],["path",{"d":"m21 21-4.35-4.35"}]],
  "globe": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M2 12h20M12 2a16 16 0 0 0 0 20 16 16 0 0 0 0-20"}]],
  "panel-right": [["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"2"}],["path",{"d":"M15 3v18"}]],
  "panel-left-close": [["rect",{"x":2.5,"y":3.5,"width":19,"height":17,"rx":3}],["path",{"d":"M8.5 4v16m8-11-3 3 3 3"}]],
  "panel-left-open": [["rect",{"x":2.5,"y":3.5,"width":19,"height":17,"rx":3}],["path",{"d":"M8.5 4v16m5-11 3 3-3 3"}]],
  "file": [["path",{"d":"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6"}]],
  "arrow-left": [["path",{"d":"M19 12H5m7 7-7-7 7-7"}]],
  "hand": [["path",{"d":"M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7h-1a7 7 0 0 1-5.5-2.7L2.8 14a1.7 1.7 0 0 1 2.6-2.2L8 14z"}]],
  "terminal": [["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"4"}],["path",{"d":"m7 8 3 3-3 3m5 1h4"}]],
  "image": [["rect",{"x":"3","y":"3","width":"18","height":"18","rx":"3"}],["circle",{"cx":"8.5","cy":"8.5","r":"1.5"}],["path",{"d":"m21 15-5-5L5 21"}]],
  "workflow": [["rect",{"x":"3","y":"3","width":"8","height":"8","rx":"2"}],["path",{"d":"M7 11v4a2 2 0 0 0 2 2h4"}],["rect",{"x":"13","y":"13","width":"8","height":"8","rx":"2"}]],
  "grip-vertical": [["circle",{"cx":"9","cy":"5","r":"1"}],["circle",{"cx":"9","cy":"12","r":"1"}],["circle",{"cx":"9","cy":"19","r":"1"}],["circle",{"cx":"15","cy":"5","r":"1"}],["circle",{"cx":"15","cy":"12","r":"1"}],["circle",{"cx":"15","cy":"19","r":"1"}]],
  "brain": [["path",{"d":"M12 18V5a3 3 0 0 0-5.8-1A4 4 0 0 0 3 10a4 4 0 0 0 1 7.6A4 4 0 0 0 12 18Zm0 0V5a3 3 0 0 1 5.8-1A4 4 0 0 1 21 10a4 4 0 0 1-1 7.6A4 4 0 0 1 12 18ZM8 7c0 2-1 3-3 3m14 0c-2 0-3-1-3-3M7 15c2 0 3 1 3 3m4 0c0-2 1-3 3-3"}]],
  "copy": [["rect",{"width":"14","height":"14","x":"8","y":"8","rx":"2"}],["path",{"d":"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"}]],
  "info": [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M12 16v-4M12 8h.01"}]],
  "paperclip": [["path",{"d":"m19.8 11.4-7.5 7.5a5.5 5.5 0 0 1-7.8-7.8l7.7-7.7a3.6 3.6 0 0 1 5.1 5.1l-7.7 7.7a1.7 1.7 0 0 1-2.4-2.4l7-7"}]],
  "messages-square": [["path",{"d":"M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"}]],
  // Custom alarm geometry using the same 24px, round-stroke style.
  "alarm-clock": [["circle",{"cx":"12","cy":"13","r":"8"}],["path",{"d":"M12 9v4l3 2M3 5l3-3M18 2l3 3M6 20l-1 2M18 20l1 2"}]],
  "presentation": [["path",{"d":"M2 3h20M3 3v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V3M12 16v5m-5 0 5-5 5 5"}]],
  "arrow-right": [["path",{"d":"M5 12h14"}],["path",{"d":"m12 5 7 7-7 7"}]],
  "arrow-up-right": [["path",{"d":"M7 17 17 7M7 7h10v10"}]],
  "arrow-up": [["path",{"d":"m5 12 7-7 7 7"}],["path",{"d":"M12 19V5"}]],
  "arrow-down": [["path",{"d":"M12 5v14"}],["path",{"d":"m19 12-7 7-7-7"}]],
  "calendar-clock": [["path",{"d":"M16 14v2.2l1.6 1"}],["path",{"d":"M16 2v3"}],["path",{"d":"M21 7.338V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h2.338"}],["path",{"d":"M3 9h5.859"}],["path",{"d":"M8 2v3"}],["circle",{"cx":"16","cy":"16","r":"6"}]],
  "check": [["path",{"d":"M20 6 9 17l-5-5"}]],
  "circle-check": [["circle",{"cx":12,"cy":12,"r":9.5}],["path",{"d":"m7.8 12 2.8 2.8 5.7-5.7"}]],
  "circle-pause": [["circle",{"cx":12,"cy":12,"r":9.5}],["path",{"d":"M10 9v6m4-6v6"}]],
  "chevron-left": [["path",{"d":"m15 18-6-6 6-6"}]],
  "chevron-right": [["path",{"d":"m9 18 6-6-6-6"}]],
  "circle": [["circle",{"cx":"12","cy":"12","r":"10"}]],
  "ellipsis": [["circle",{"cx":"5","cy":"12","r":"1"}],["circle",{"cx":"12","cy":"12","r":"1"}],["circle",{"cx":"19","cy":"12","r":"1"}]],
  "folder-input": [["path",{"d":"M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"}],["path",{"d":"M2 13h10"}],["path",{"d":"m9 16 3-3-3-3"}]],
  "folder": [["path",{"d":"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"}]],
  "folders": [["path",{"d":"M20 5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h2.5a1.5 1.5 0 0 1 1.2.6l.6.8a1.5 1.5 0 0 0 1.2.6z"}],["path",{"d":"M3 8.268a2 2 0 0 0-1 1.738V19a2 2 0 0 0 2 2h11a2 2 0 0 0 1.732-1"}]],
  "house": [["path",{"d":"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"}],["path",{"d":"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"}]],
  "library-big": [["rect",{"width":"8","height":"18","x":"3","y":"3","rx":"1"}],["path",{"d":"M7 3v18"}],["path",{"d":"M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z"}]],
  "loader-circle": [["path",{"d":"M21 12a9 9 0 1 1-6.219-8.56"}]],
  "maximize-2": [["path",{"d":"M15 3h6v6"}],["path",{"d":"m21 3-7 7"}],["path",{"d":"m3 21 7-7"}],["path",{"d":"M9 21H3v-6"}]],
  "minimize-2": [["path",{"d":"m14 10 7-7"}],["path",{"d":"M20 10h-6V4"}],["path",{"d":"m3 21 7-7"}],["path",{"d":"M4 14h6v6"}]],
  "pause": [["path",{"d":"M9 4v16M15 4v16"}]],
  "play": [["polygon",{"points":"6 3 21 12 6 21 6 3"}]],
  "toggle-left": [["rect",{"x":"2","y":"6","width":"20","height":"12","rx":"6"}],["circle",{"cx":"8","cy":"12","r":"2"}]],
  "toggle-right": [["rect",{"x":"2","y":"6","width":"20","height":"12","rx":"6"}],["circle",{"cx":"16","cy":"12","r":"2"}]],
  "history": [["path",{"d":"M3 12a9 9 0 1 0 2.64-6.36L3 8"}],["path",{"d":"M3 3v5h5M12 7v5l4 2"}]],
  "pencil": [["path",{"d":"M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"}],["path",{"d":"m15 5 4 4"}]],
  "plus": [["path",{"d":"M5 12h14"}],["path",{"d":"M12 5v14"}]],
  "puzzle": [["path",{"d":"M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"}]],
  "refresh-cw": [["path",{"d":"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"}],["path",{"d":"M21 3v5h-5"}],["path",{"d":"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"}],["path",{"d":"M8 16H3v5"}]],
  "settings": [["path",{"d":"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"}],["circle",{"cx":"12","cy":"12","r":"3"}]],
  "sparkles": [["path",{"d":"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"}],["path",{"d":"M20 2v4"}],["path",{"d":"M22 4h-4"}],["circle",{"cx":"4","cy":"20","r":"2"}]],
  "square": [["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2"}]],
  "square-pen": [["path",{"d":"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"}],["path",{"d":"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"}]],
  "trash": [["path",{"d":"M10 11v6"}],["path",{"d":"M14 11v6"}],["path",{"d":"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"}],["path",{"d":"M3 6h18"}],["path",{"d":"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"}]],
  "triangle-alert": [["path",{"d":"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"}],["path",{"d":"M12 9v4"}],["path",{"d":"M12 17h.01"}]],
  "x": [["path",{"d":"M18 6 6 18"}],["path",{"d":"m6 6 12 12"}]],
} as const;

export type IconName = keyof typeof iconNodes | keyof typeof componentGlyphs;

function isComponentIcon(name: IconName): name is keyof typeof componentGlyphs {
  return Object.hasOwn(componentGlyphs, name);
}

export function Icon({ name, size = 'default', className = '' }: {
  name: IconName;
  size?: keyof ThemeTokens['iconSize'];
  className?: string;
}) {
  return <svg className={`icon lucide lucide-${name} ${className}`} viewBox="0 0 24 24"
    style={{ '--icon-size': `var(--icon-${size})` } as CSSProperties} fill="none" stroke="currentColor" strokeWidth={2}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {isComponentIcon(name) ? componentGlyphs[name] : iconNodes[name].map(([tag, attributes], index) => createElement(tag, { ...attributes, key: index }))}
  </svg>;
}
