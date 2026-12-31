import type { paneIcons } from './pane-icons.ts';

/** The icons of @av/charts, on their own so that an app with those charts loads no other icon of this app. */
export const chartIcons = {
  storm: '<path d="M7 13.5a4 4 0 0 1-.4-8 5.6 5.6 0 0 1 10.8 1.2 3.5 3.5 0 0 1 .2 6.8M12.8 10.5l-3.3 5.2h4.2l-2.2 5"/>',
  lift: '<path d="M6 19l6-5 6 5M6 13l6-5 6 5M8.5 6L12 3l3.5 3"/>',
  shear: '<path d="M3 6.5h17M15.5 2l4.5 4.5-4.5 4.5M3 17.5h8M8 14.5l3 3-3 3"/>',
  thermo: '<path d="M9.5 14.2V5a2.5 2.5 0 0 1 5 0v9.2a4.3 4.3 0 1 1-5 0zM12 9v8"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.5a2.4 2.4 0 1 1 3.3 2.3c-.7.3-1 .8-1 1.6M12 16.6h.01"/>'
} as const;
/**
 * The icons that the first paint may draw, by name: strokes on a grid of 24 units, drawn with `stroke="currentColor"`.
 * Each icon has one meaning. Icons that only panes and pages draw are in `paneIcons` (pane-icons.ts).
 */
export const icons = {
  ...chartIcons,
  haze: '<path d="M3.5 8.2h17M6 12h12M3.5 15.8h17M8.5 19.6h7M9 4.4h6"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.2"/><path d="M15.2 15.2L20.5 20.5"/>',
  near: '<path d="M20.5 3.5L3.8 10.3l7.2 2.7 2.7 7.2z"/>',
  layers: '<path d="M12 4l9 4.8-9 4.8-9-4.8zM3.5 13.2L12 17.7l8.5-4.5"/>',
  list: '<path d="M9 6h11.5M9 12h11.5M9 18h11.5M4 6h.01M4 12h.01M4 18h.01"/>',
  star: '<path d="M12 3.2l2.7 5.7 6.2.8-4.5 4.3 1.1 6.2L12 17.2l-5.5 3 1.1-6.2-4.5-4.3 6.2-.8z"/>',
  route:
    '<circle cx="5.5" cy="18.5" r="2.3"/><circle cx="18.5" cy="5.5" r="2.3"/><path d="M7.8 18c7.7-.6 2-11.4 8.4-12.3"/>',
  sock: '<path d="M5 21V3.5M5 5l14 2.7v4.2L5 14.5zM10 6v7.5M14.5 6.9v5.9"/>',
  cloud: '<path d="M7 18.5a4.3 4.3 0 0 1-.5-8.6 5.8 5.8 0 0 1 11.2 1.2A3.8 3.8 0 0 1 17.2 18.5z"/>',
  rain: '<path d="M7 14.5a4 4 0 0 1-.4-8 5.6 5.6 0 0 1 10.8 1.2 3.5 3.5 0 0 1-.3 6.8zM8.5 17.5l-1 3M12.5 17.5l-1 3M16.5 17.5l-1 3"/>',
  sector: '<path d="M12 20.5L4.2 8.6a10.6 10.6 0 0 1 15.6 0z"/>',
  guessed: '<path stroke-dasharray="2.6 4.2" d="M12 20.5L4.2 8.6a10.6 10.6 0 0 1 15.6 0z"/>',
  lee: '<path d="M2 20.5l6.5-8.5 6 8.5M2.5 7.5c4.5-4.5 11-4.5 15.3-1.2 3.6 2.8 3.7 8 .6 9.2-2.4.9-4.3-1.8-2.4-3.7M12.8 14.3l3.2-2.7 2.3 3.3"/>',
  cross: '<path d="M3.5 10C7 3.5 17 3.5 20.5 10M3.5 17h16M15.5 13l4 4-4 4"/>',
  behind: '<path d="M3.5 10C7 3.5 17 3.5 20.5 10M12 21.5v-10M7.8 15.7L12 11.5l4.2 4.2"/>',
  moon: '<path d="M19.5 14.5A8.2 8.2 0 0 1 9.5 4.5a8.2 8.2 0 1 0 10 10z"/>',
  top: '<path d="M4 4h16M12 20.5V8M7 12.5L12 8l5 4.5"/>',
  ridge: '<path d="M2.5 20.5L14 8l7.5 12.5M3 11.5l6-6.5M9.5 9V4.5H5"/>',
  conv: '<path d="M2.5 12h7M6.5 8.5L10 12l-3.5 3.5M21.5 12h-7M17.5 8.5L14 12l3.5 3.5M12 4.5v3M12 16.5v3"/>',
  iso: '<path d="M3 8c4-4 7-4 10-1s6 2 8-1M3 13.5c4-4 7-4 10-1s6 2 8-1M3 19c4-4 7-4 10-1s6 2 8-1"/>',
  sink: '<path d="M12 4v15M6.5 13.5L12 19l5.5-5.5"/>',
  gust: '<path d="M4 21V3.5M4 5l10.5 2.2v4L4 14.5zM8 6v7.2M19.5 4v7M19.5 15h.01"/>',
  aloft: '<path d="M3 8h11.5a2.6 2.6 0 1 0-2.5-3.4M3 20.5l6-7.5 4.2 5 2.3-2.5 5.5 5"/>',
  models: '<path d="M4 18.5l4-8 4 5 4-9 4 5M4 13.5l4-3.5 4 .5 4-5"/>',
  pin: '<path d="M12 21c4.5-5 6.8-8.4 6.8-11.2a6.8 6.8 0 0 0-13.6 0C5.2 12.6 7.5 16 12 21z"/><circle cx="12" cy="9.8" r="2.3"/>',
  settings:
    '<path d="M10.4 5.3L10.6 2.8L13.4 2.8L13.6 5.3L15.6 6.1L17.5 4.5L19.5 6.5L17.9 8.4L18.7 10.4L21.2 10.6L21.2 13.4L18.7 13.6L17.9 15.6L19.5 17.5L17.5 19.5L15.6 17.9L13.6 18.7L13.4 21.2L10.6 21.2L10.4 18.7L8.4 17.9L6.5 19.5L4.5 17.5L6.1 15.6L5.3 13.6L2.8 13.4L2.8 10.6L5.3 10.4L6.1 8.4L4.5 6.5L6.5 4.5L8.4 6.1z"/><circle cx="12" cy="12" r="2.7"/>',
  loop: '<path d="M17 3.5l3.5 3.5L17 10.5M4 11V9.5A2.5 2.5 0 0 1 6.5 7h14M7 20.5L3.5 17 7 13.5M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5h-14"/>',
  refresh: '<path d="M19.6 12a7.6 7.6 0 1 1-2.4-5.5M19.8 3.4v4.1h-4.1"/>',
  off: '<path d="M4 4l16 16M7 18.5a4.3 4.3 0 0 1-.5-8.6M9 6.7a5.8 5.8 0 0 1 8.7 4.4 3.8 3.8 0 0 1 1.8 6.2"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3.2"/>',
  play: '<path d="M7.5 5l11 7-11 7z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c5 5 5 12 0 17M12 3.5c-5 5-5 12 0 17"/>',
  lock: '<path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  camera: '<path d="M4 7.5h4l1.5-2.5h5L16 7.5h4v11H4z"/><circle cx="12" cy="13" r="3.2"/>',
  file: '<path d="M6 3.5h8l4 4v13H6zM14 3.5V8h4"/>',
  eye: '<path d="M2 12c3-5 6.5-7 10-7s7 2 10 7c-3 5-6.5 7-10 7s-7-2-10-7z"/><circle cx="12" cy="12" r="3.2" fill="currentColor"/>',
  slope:
    '<path d="M2.5 6.8C5 3.6 9.6 3.4 12.2 6.4c-1.6-.1-2.7.3-3.5 1.3-1.5-1-3.5-1.4-6.2-.9z" fill="currentColor"/><path d="M8.6 9.8L19 19" stroke-dasharray="2.6 3.2"/><path d="M2.5 21h19M19 19v-6.2l-4 1.5 4 1.7"/>',
  glide:
    '<path d="M3 6.5c4.5-3 13.5-3 18 0-2.2.5-3.6 1.3-4.5 2.6-2.8-1-6.2-1-9 0C6.6 7.8 5.2 7 3 6.5z"/><path d="M7.5 9.1L12 17l4.5-7.9M12 17v3"/>',
  wind: '<path d="M3 9h11.5a2.7 2.7 0 1 0-2.6-3.5M3 13.5h15.3a2.7 2.7 0 1 1-2.6 3.5M3 18h7"/>',
  cube: '<path d="M12 3.2l8 4.3v9L12 20.8l-8-4.3v-9zM4 7.5l8 4.4 8-4.4M12 11.9v8.9"/>',
  clock: '<circle cx="12" cy="12" r="8.3"/><path d="M12 7.2V12l3.3 2.2"/>',
  save: '<path d="M12 4v10.5M7.5 10.5L12 15l4.5-4.5M4.5 19.5h15"/>',
  nosignal: '<path d="M4 18v-2M9 18v-5M14 18v-4M19 18V9.5M4 4l16 16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M8.5 5L4 9.5 8.5 14M4.5 9.5H14a5 5 0 0 1 0 10h-3"/>',
  trash: '<path d="M4.5 7h15M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
  air: '<path d="M4 7l8-3.5L20 7v6c0 4-3.5 6.5-8 7.7C7.5 19.5 4 17 4 13z"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4.5v4h4M12 7.5V12l3 2"/>',
  phone: '<path d="M7.5 3.5h9v17h-9zM11 17.7h2"/>',
  copy: '<path d="M8.5 8.5h11v11h-11zM5 15.5V4.5h11"/>'
} as const;
export type IconName = keyof typeof icons;
/** An icon by its name, or by its art for one that only a pane draws. */
export type IconRef = IconName | (typeof paneIcons)[keyof typeof paneIcons];
