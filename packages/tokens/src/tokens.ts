/**
 * Every colour, size and duration of the new web app, once. `pnpm tokens` writes `tokens.css` from this file, so a
 * stylesheet reads `var(--wm-ink)` and a painter or a shader reads `light.ink`, and both change together.
 */

/** Text, surfaces and lines. */
const surface = {
  ink: ['#15304f', '#eaf1f8'],
  'ink-soft': ['#4b5c70', '#a9b9ca'],
  line: ['#d3dbe4', '#2c425b'],
  tile: ['#e9eff5', '#1f344d'],
  paper: ['#ffffff', '#101e30'],
  'on-strong': ['#ffffff', '#ffffff'],
  /** Text on the amber of `care`, and on anything white in both looks. */
  'on-care': ['#15304f', '#15304f'],
  /** Straps and notes that float over everything, dark in both looks, with their red and yellow. */
  strap: ['#15304f', '#2c4866'],
  'no-on-dark': ['#ff9a90', '#ff9a90'],
  bright: ['#ffda80', '#ffda80'],
  veil: ['rgb(21 48 79 / .38)', 'rgb(0 0 0 / .5)'],
  halo: ['rgb(255 255 255 / .94)', 'rgb(16 30 48 / .9)']
} as const;

/** The call: in limits, care, no. A strong fill, a text colour that reads on paper, and a tint to lie under text. */
const call = {
  ok: ['#0b6b3a', '#0b6b3a'],
  'ok-text': ['#0b6b3a', '#66d19a'],
  'ok-tint': ['#e2f1e8', '#113b29'],
  care: ['#f5b324', '#f5b324'],
  'care-edge': ['#a86c00', '#ffc94d'],
  'care-text': ['#7d4c00', '#ffc94d'],
  'care-tint': ['#fff2d2', '#3d2f0b'],
  no: ['#b3261e', '#b3261e'],
  'no-text': ['#b3261e', '#ff9a90'],
  'no-tint': ['#fbe8e6', '#451c1a']
} as const;

/** One colour, one meaning: orange is the time, blue is what the pilot draws, magenta is lift, purple is airspace. */
const meaning = {
  time: ['#f97316', '#f97316'],
  'on-time': ['#101e30', '#101e30'],
  plan: ['#1d5bd6', '#1d5bd6'],
  'plan-text': ['#1d5bd6', '#8fb4ff'],
  'plan-tint': ['#e6eefc', '#1a2f56'],
  lift: ['#8b2c86', '#eba9e0'],
  airspace: ['#5a3e9b', '#b9a4f0'],
  /** Under white text, in both looks. */
  'airspace-strong': ['#5a3e9b', '#5a3e9b'],
  here: ['#2f6fe4', '#8fb4ff'],
  'here-glow': ['rgb(47 111 228 / .22)', 'rgb(143 180 255 / .25)']
} as const;

/** Ground, water and sky in drawings, and the bars of a chart. */
const scene = {
  'sky-top': ['#d3e2f0', '#1b3049'],
  'sky-low': ['#f3f8fc', '#29425f'],
  ground: ['#476659', '#5e8172'],
  water: ['#7fb0d0', '#3d6e92'],
  bar: ['#9db0c4', '#4a6382'],
  'bar-strong': ['#4a6484', '#a9c0da'],
  map: ['#e3e7df', '#22303c'],
  night: ['#1b3049', '#0b1826'],
  moon: ['#f3e6b3', '#f3e6b3']
} as const;

const shadow = {
  'shadow-up': [
    '0 -1px 0 rgb(21 48 79 / .14), 0 -5px 18px rgb(21 48 79 / .12)',
    '0 -1px 0 rgb(0 0 0 / .5), 0 -5px 18px rgb(0 0 0 / .4)'
  ],
  shadow: [
    '0 1px 2px rgb(21 48 79 / .32), 0 3px 10px rgb(21 48 79 / .14)',
    '0 1px 2px rgb(0 0 0 / .6), 0 3px 12px rgb(0 0 0 / .4)'
  ]
} as const;

const looks = { ...surface, ...call, ...meaning, ...scene, ...shadow } as const;
export type ColorName = keyof typeof looks;
type Look = Readonly<Record<ColorName, string>>;
const pick = (at: 0 | 1): Look =>
  Object.fromEntries(Object.entries(looks).map(([name, pair]) => [name, pair[at]])) as Look;
export const light: Look = /* @__PURE__ */ pick(0);
export const dark: Look = /* @__PURE__ */ pick(1);

/** Sizes that hold in both looks. Type is in rem, so it follows the text size a pilot set on the phone. */
export const sizes = {
  font: "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  'text-2xs': '.6875rem',
  'text-xs': '.75rem',
  'text-sm': '.8125rem',
  'text-md': '.875rem',
  'text-base': '.9375rem',
  'text-lg': '1.0625rem',
  'text-xl': '1.25rem',
  'text-2xl': '1.6875rem',
  'text-3xl': '2.125rem',
  'weight-text': '600',
  'weight-strong': '700',
  'weight-heavy': '800',
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '24px',
  /** The smallest thing a finger has to hit. */
  hit: '44px',
  /** Left column of every chart: signs and heights. */
  gutter: '44px',
  /** Right margin of every chart. */
  edge: '8px',
  'radius-xs': '3px',
  'radius-sm': '6px',
  'radius-md': '10px',
  'radius-lg': '14px',
  'radius-xl': '20px',
  'radius-round': '999px'
} as const;

/** What lies over what, from the map up. */
export const layers = ['map', 'marks', 'buttons', 'pane', 'page', 'dialog', 'toast'] as const;

/** Milliseconds. `quick` answers a touch, `move` carries a view to the next one, `slow` flies the map. */
export const motion = { quick: 120, move: 260, slow: 420, ease: 'cubic-bezier(.2, .8, .2, 1)' } as const;
