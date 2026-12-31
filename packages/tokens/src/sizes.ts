/** Type, spacing, radii, layers and motion. They are the same in both looks. */
export const fontFamily = "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** Type sizes in drawings, px (`--wm-drawn-md`). Their geometry is in px, and the width of a label is computed from them. */
export const drawnScale = {
  '2xs': 11,
  xs: 12,
  sm: 13,
  md: 14,
  base: 15,
  lg: 16,
  xl: 18,
  '2xl': 20
} as const;
export type DrawnSize = keyof typeof drawnScale;
/** Type sizes of pages, in rem (`--wm-text-md`), so they follow the text size set on the device. */
export const typeScale = { ...drawnScale, '3xl': 28 } as const;

export const weights = { body: 500, text: 640, strong: 740, heavy: 800 } as const;

/** Icons, px. Strokes get relatively heavier as icons get smaller. */
export const iconSizes = { xs: 14, sm: 18, md: 22, lg: 26, xl: 34 } as const;
export type IconSize = keyof typeof iconSizes;
/** Marks of a call, px. */
export const markSizes = { xs: 14, sm: 18, md: 24, lg: 32, xl: 92 } as const;
export type MarkSize = keyof typeof markSizes;

/** Space inside of elements and between them, px. */
export const spaces = { '2xs': 2, xs: 4, sm: 6, md: 8, lg: 10, xl: 12, '2xl': 16, '3xl': 24 } as const;

/** Free space left and right of the hours in every chart, px: for icons and heights, and for the thumb. */
export const chart = { gutter: 44, edge: 8 } as const;

/** Heights that also the layout of a pane needs, px. `rim`: from the edge of the map to its buttons. */
export const heights = { hit: 44, head: 50, values: 32, picture: 132, rim: 10 } as const;
export const sizes = {
  font: fontFamily,
  tracking: '-.015em',
  'tracking-tight': '-.03em',
  /** The smallest touch target, the head of a pane, the line of values above a chart, and the picture of an hour. */
  hit: `${heights.hit}px`,
  head: `${heights.head}px`,
  values: `${heights.values}px`,
  picture: `${heights.picture}px`,
  rim: `${heights.rim}px`,
  /** The same at the top, where a notch can be. */
  'rim-top': `max(${heights.rim}px, env(safe-area-inset-top))`,
  'radius-xs': '3px',
  'radius-sm': '6px',
  'radius-md': '10px',
  'radius-lg': '12px',
  'radius-xl': '16px',
  'radius-2xl': '22px',
  'radius-round': '999px'
} as const;

/** Stacking order, from the bottom up. */
export const layers = ['buttons', 'pane', 'page', 'toast', 'tip'] as const;

/** Durations of movements, ms. */
export const durations = {
  /** The response to a touch. */
  quick: 120,
  /** Parts that open and close, and the settling after a drag. */
  move: 260,
  /** A layer of the map into the next one. */
  fade: 300,
  /** To another day on a bar or in a picture, and more for each day on the way. */
  day: 300,
  perDay: 60,
  /** To another page, and the growth of a day that has loaded. */
  page: 340,
  /** The map to a place, and to all points of a line. */
  fly: 380,
  fit: 460,
  /** The 3D view: into it, to a place, closer, and to the north. */
  tilt: 700,
  orbit: 620,
  closer: 420,
  north: 320
} as const;
/** The part of the stylesheets. `loop` is for repeated movements while loading. */
export const motion = {
  quick: `${durations.quick}ms`,
  move: `${durations.move}ms`,
  loop: '1.1s',
  ease: 'cubic-bezier(.2, .8, .2, 1)'
} as const;
