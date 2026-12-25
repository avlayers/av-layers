/** Colours by role, for the light and the dark look. `pnpm tokens` writes them to tokens.css; canvas code reads them from here. */
type Pair = readonly [light: string, dark: string];
const both = (color: string): Pair => [color, color];

const NAVY = '#15304f';
const WHITE = '#ffffff';

/** Text, surfaces and lines. */
const surface = {
  ink: [NAVY, '#eaf1f8'],
  'ink-soft': ['#4b5c70', '#a9b9ca'],
  line: ['#d3dbe4', '#2c425b'],
  tile: ['#e9eff5', '#1f344d'],
  paper: [WHITE, '#101e30'],
  /** Text and outlines on fills that stay light, and on fills that stay strong, in both looks. */
  outline: both(NAVY),
  'on-strong': both(WHITE),
  /** Notes that float over everything, and warnings on them. */
  strap: [NAVY, '#2c4866'],
  'strap-care': both('#ffda80'),
  'strap-no': both('#ff9a90'),
  veil: ['rgb(21 48 79 / .38)', 'rgb(0 0 0 / .5)'],
  halo: ['rgb(255 255 255 / .94)', 'rgb(16 30 48 / .9)']
} as const satisfies Record<string, Pair>;

/** The call: within limits, care, no. Each has a strong fill, a darker edge that also reads as a line on white, text for paper and a tint. */
const verdict = {
  ok: both('#0b6b3a'),
  'ok-edge': both('#06492a'),
  'ok-text': ['#0b6b3a', '#66d19a'],
  'ok-tint': ['#e2f1e8', '#113b29'],
  care: both('#f5b324'),
  'care-edge': both('#a86c00'),
  'care-text': ['#7d4c00', '#ffc94d'],
  'care-tint': ['#fff2d2', '#3d2f0b'],
  no: both('#b3261e'),
  'no-edge': both('#7e1510'),
  'no-text': ['#b3261e', '#ff9a90'],
  'no-tint': ['#fbe8e6', '#451c1a']
} as const satisfies Record<string, Pair>;

/** One colour, one meaning. */
const meaning = {
  time: both('#f97316'),
  'on-time': both('#101e30'),
  /** Lines the pilot draws: routes, glides, areas to save. */
  plan: both('#1d5bd6'),
  'plan-edge': both('#0f3e9e'),
  /** Also links and the focus ring. */
  'plan-text': ['#1d5bd6', '#8fb4ff'],
  airspace: both('#5a3e9b'),
  notam: both('#2b7a78'),
  convergence: both('#b5397f'),
  here: ['#2f6fe4', '#8fb4ff'],
  'here-glow': ['rgb(47 111 228 / .22)', 'rgb(143 180 255 / .25)']
} as const satisfies Record<string, Pair>;

/** Lift in the five steps of its scale: fills, and text on paper. */
const lift = {
  'lift-1': both('#ffda80'),
  'lift-2': both('#fbae5c'),
  'lift-3': both('#f07a56'),
  'lift-4': both('#d64654'),
  'lift-5': both('#8a1644'),
  'lift-text-1': ['#8a5a00', '#ffd470'],
  'lift-text-2': ['#ac4a0c', '#ffb274'],
  'lift-text-3': ['#bc4214', '#ff9682'],
  'lift-text-4': ['#b81e44', '#ff8c98'],
  'lift-text-5': ['#8a1644', '#ff96b6'],
  'lift-edge': both('#7a2638'),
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
  'sky-night-top': both('#0b1826'),
  'sky-night-low': both('#24405e'),
  night: ['#1b3049', '#0b1826'],
  moon: both('#f3e6b3'),
  sun: both('#ffd54a'),
  ground: ['#476659', '#5e8172'],
  'ground-edge': both('#2f4a40'),
  'ridge-far': both('#7e9cb8'),
  bar: ['#9db0c4', '#4a6382'],
  'bar-strong': ['#4a6484', '#a9c0da'],
  map: ['#e6ebdf', '#22303c'],
  'map-line': ['#9db3a2', '#4f6a72']
} as const satisfies Record<string, Pair>;

/** Clouds, what falls out of them, and the air between. */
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
  lightning: both('#ffd54a'),
  rain: both('#2f7ec0'),
  /** In front of storm clouds and at night. */
  'rain-pale': both('#c6d8ea'),
  ice: ['#2b6cb0', '#cfe3f5'],
  fog: both('#dce5ed'),
  haze: both('#c9c2b4'),
  smog: both('#8c7b6b'),
  inversion: both('#7a4423'),
  'inversion-glow': both('#ebc9a4'),
  'cold-air': both('#5e7fa6'),
  'sinking-air': both('#5f7891'),
  wave: both('#8e3b9e'),
  front: both('#1d5bd6'),
  breeze: both('#0b7f93'),
  'no-data': both('#7d8fa3')
} as const satisfies Record<string, Pair>;

const shadow = {
  'shadow-up': [
    '0 -1px 0 rgb(21 48 79 / .14), 0 -5px 18px rgb(21 48 79 / .12)',
    '0 -1px 0 rgb(0 0 0 / .5), 0 -5px 18px rgb(0 0 0 / .4)'
  ],
  shadow: [
    '0 1px 2px rgb(21 48 79 / .32), 0 3px 10px rgb(21 48 79 / .14)',
    '0 1px 2px rgb(0 0 0 / .6), 0 3px 12px rgb(0 0 0 / .4)'
  ],
  /** Of marks on the map and of small parts. */
  'shadow-mark': ['0 1px 4px rgb(21 48 79 / .38)', '0 1px 4px rgb(0 0 0 / .5)']
} as const satisfies Record<string, Pair>;

const theme = { ...surface, ...verdict, ...meaning, ...lift, ...scene, ...weather, ...shadow } as const;
export type ColorName = keyof typeof theme;
type Look = Readonly<Record<ColorName, string>>;
const lookOf = (at: 0 | 1): Look =>
  Object.fromEntries(Object.entries(theme).map(([name, pair]) => [name, pair[at]])) as Look;
export const light: Look = /* @__PURE__ */ lookOf(0);
export const dark: Look = /* @__PURE__ */ lookOf(1);
