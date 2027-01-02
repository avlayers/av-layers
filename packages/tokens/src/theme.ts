/** Colours by purpose, for the light and the dark look. `pnpm tokens` writes them to tokens.css. */
import { fade } from './color.ts';
import { CLIMB, lines, MIDNIGHT, NAVY, paint, WHITE } from './palette.ts';

type Pair = readonly [light: string, dark: string];
const both = (color: string): Pair => [color, color];

const NIGHT = '#101e30';
const BLACK = '#000000';
const BLUE = '#2f6fe4';
const PALE_BLUE = '#8fb4ff';

/** Text, surfaces and lines. */
const surface = {
  ink: [NAVY, '#eaf1f8'],
  'ink-soft': ['#4b5c70', '#a9b9ca'],
  line: ['#d3dbe4', '#2c425b'],
  tile: ['#e9eff5', '#1f344d'],
  paper: [WHITE, NIGHT],
  /** The chosen one of several on a tile: lighter than the others in both looks. */
  raised: [WHITE, '#3a5876'],
  /** Text and outlines on fills that are bright, and on fills that are strong, in both looks. */
  outline: both(NAVY),
  'on-strong': both(WHITE),
  /** Notes above the page, and warnings on them. */
  strap: [NAVY, '#2c4866'],
  'strap-care': both('#ffda80'),
  'strap-no': both('#ff9a90'),
  veil: [fade(NAVY, 0.38), fade(BLACK, 0.5)],
  halo: [fade(WHITE, 0.94), fade(NIGHT, 0.9)]
} as const satisfies Record<string, Pair>;

/** The verdicts: in limits, care, no. Each has a strong fill, a darker edge for lines on white, a text colour for paper, and a tint. The text colours of `ok` and `no` are also those of lines. */
const verdict = {
  ok: both('#0b6b3a'),
  'ok-edge': both('#06492a'),
  'ok-text': ['#0b6b3a', '#66d19a'],
  care: both(paint.care),
  'care-edge': both('#a86c00'),
  'care-text': ['#7d4c00', '#ffc94d'],
  'care-line': ['#a86c00', '#ffc94d'],
  no: both(paint.no),
  'no-edge': both('#7e1510'),
  'no-text': lines['no-text']
} as const satisfies Record<string, Pair>;

/** Colours with a fixed meaning. */
const meaning = {
  time: both('#f97316'),
  'on-time': both(NIGHT),
  /** Lines of the pilot: routes, glides, and areas to save. */
  plan: both(paint.plan),
  'plan-edge': both(paint['plan-edge']),
  /** Also links and the focus ring. */
  'plan-text': [paint.plan, PALE_BLUE],
  /** Fills with white text, and lines. */
  airspace: both(lines['airspace-line'][0]),
  'airspace-line': lines['airspace-line'],
  notam: both(lines['notam-line'][0]),
  'notam-line': lines['notam-line'],
  convergence: both(paint.convergence),
  here: [BLUE, PALE_BLUE],
  'here-glow': [fade(BLUE, 0.22), fade(PALE_BLUE, 0.25)]
} as const satisfies Record<string, Pair>;

/**
 * The steps of a climb rate, from zero sink to strong: fills, text on them, fills under text (`lift-chip`: the fill, a shade darker where
 * white text needs it for 4.5:1), and text on paper.
 */
const lift = {
  'lift-1': both(CLIMB[0]),
  'lift-2': both(CLIMB[1]),
  'lift-3': both(CLIMB[2]),
  'lift-4': both(CLIMB[3]),
  'lift-5': both(CLIMB[4]),
  'lift-6': both(CLIMB[5]),
  'on-lift-1': both(WHITE),
  'on-lift-2': both(NAVY),
  'on-lift-3': both(NAVY),
  'on-lift-4': both(NAVY),
  'on-lift-5': both(WHITE),
  'on-lift-6': both(WHITE),
  'lift-chip-1': both('#377ab8'),
  'lift-chip-2': both(CLIMB[1]),
  'lift-chip-3': both(CLIMB[2]),
  'lift-chip-4': both(CLIMB[3]),
  'lift-chip-5': both('#d34247'),
  'lift-chip-6': both(CLIMB[5]),
  'lift-text-1': ['#2a68a3', '#8cc0ef'],
  'lift-text-2': ['#0f7545', '#68d8a1'],
  'lift-text-3': ['#856000', '#f5cf58'],
  'lift-text-4': ['#a84f0a', '#ffab68'],
  'lift-text-5': ['#bd262d', '#ff9698'],
  'lift-text-6': ['#a11650', '#ff9cc0'],
  /** The line at the top of the lift. */
  'lift-top': both(NAVY),
  sink: both('#8a5a34')
} as const satisfies Record<string, Pair>;

/** Sky and ground. */
const scene = {
  'sky-top': ['#d3e2f0', '#1b3049'],
  'sky-low': ['#f3f8fc', '#29425f'],
  'sky-grey': both('#9db0c4'),
  'sky-storm-top': both('#3d4a5c'),
  'sky-storm-low': both('#8996a6'),
  'sky-dawn': both('#f2b27c'),
  'sky-dusk': both('#f3d3b4'),
  'sky-night-top': both(MIDNIGHT),
  'sky-night-low': both('#24405e'),
  night: ['#1b3049', MIDNIGHT],
  moon: both('#f3e6b3'),
  sun: both('#ffd54a'),
  ground: ['#476659', '#5e8172'],
  'ground-edge': both('#2f4a40'),
  'ridge-far': both('#7e9cb8'),
  bar: ['#9db0c4', '#4a6382'],
  'bar-strong': ['#4a6484', '#a9c0da'],
  map: ['#e6ebdf', '#22303c'],
  /* below the colours of a layer, on the map and in the legend */
  'under-layer': both(paint['under-layer'])
} as const satisfies Record<string, Pair>;

/** Clouds, precipitation, and the air. */
const weather = {
  cloud: both(WHITE),
  'cloud-edge': both('#8fa5bc'),
  'cloud-shade': both('#d3dee9'),
  overcast: both('#c4d0dc'),
  'overcast-low': both('#8696a9'),
  'overcast-edge': both('#64768b'),
  storm: both('#33404f'),
  'storm-top': both('#66788d'),
  'storm-edge': both('#1e2833'),
  lightning: both(paint.lightning),
  rain: both(paint.rain),
  /** In front of storm clouds and at night. */
  'rain-pale': both('#c6d8ea'),
  /** The dew point as text: rain blue at text contrast. */
  'rain-text': ['#2b72af', '#4b8fc8'],
  ice: ['#2b6cb0', '#cfe3f5'],
  fog: both('#dce5ed'),
  haze: both('#c9c2b4'),
  smog: both('#8c7b6b'),
  inversion: ['#7a4423', '#e0996c'],
  'inversion-glow': both('#ebc9a4'),
  'cold-air': both('#5e7fa6'),
  'sinking-air': both('#5f7891'),
  wave: ['#8e3b9e', '#d892e6'],
  front: ['#1d5bd6', PALE_BLUE],
  breeze: ['#0b7f93', '#5cc4d6'],
  'no-data': both(paint['no-data'])
} as const satisfies Record<string, Pair>;

const shadow = {
  'shadow-up': [
    `0 -1px 0 ${fade(NAVY, 0.14)}, 0 -5px 18px ${fade(NAVY, 0.12)}`,
    `0 -1px 0 ${fade(BLACK, 0.5)}, 0 -5px 18px ${fade(BLACK, 0.4)}`
  ],
  shadow: [
    `0 1px 2px ${fade(NAVY, 0.32)}, 0 3px 10px ${fade(NAVY, 0.14)}`,
    `0 1px 2px ${fade(BLACK, 0.6)}, 0 3px 12px ${fade(BLACK, 0.4)}`
  ],
  /** Of marks on the map and of small parts. */
  'shadow-mark': [`0 1px 4px ${fade(NAVY, 0.38)}`, `0 1px 4px ${fade(BLACK, 0.5)}`]
} as const satisfies Record<string, Pair>;

const theme = { ...surface, ...verdict, ...meaning, ...lift, ...scene, ...weather, ...shadow } as const;
export type ColorName = keyof typeof theme;
type Look = Readonly<Record<ColorName, string>>;
const lookOf = (at: 0 | 1): Look =>
  Object.fromEntries(Object.entries(theme).map(([name, pair]) => [name, pair[at]])) as Look;
export const light: Look = lookOf(0);
export const dark: Look = lookOf(1);
