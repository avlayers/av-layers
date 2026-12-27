/** Colour scales of the map layers: thresholds in SI units, and one colour for each step at or above them. */
import { between, fade } from './color.ts';
import { light } from './theme.ts';

export interface Scale {
  /** Lower limit of each step, ascending. Lower values have no colour. */
  readonly steps: readonly number[];
  readonly colors: readonly string[];
  /** Of each colour, 0 to 1. Without it they are opaque. */
  readonly opacities?: readonly number[];
  /** The steps with a number in the legend. Without it all have one. */
  readonly numbered?: readonly number[];
}
/** The colour of a step as it is on the map. */
export const colorAt = ({ colors, opacities }: Scale, step: number): string =>
  opacities ? fade(colors[step]!, opacities[step]!) : colors[step]!;

/** The climb rates of the windgram, as pilots know them from v1. */
const CLIMB = ([1, 2, 3, 4, 5, 6] as const).map(step => light[`lift-${step}`]);
/** Pale for little, dark red for much. The luminance decreases with every step, so the scale does not depend on colour vision. */
const WARM = ['#ffda80', '#fbae5c', '#f07a56', '#d64654', '#8a1644'] as const;
/** The same way in more steps, for heights above the sea, which differ more between flat land and high mountains. */
const HOT = ['#f8efb5', '#fbde83', '#fcc35d', '#f9a349', '#f17f3e', '#dd503f', '#b12b4c', '#771743'] as const;
/** On from there, for the deep thermals over deserts. */
const DEEP = ['#651a51', '#4f1b55', '#371848'] as const;
/** Dark for a low cloud base, pale for a high one. */
const CLOUD = ['#394863', '#445f82', '#50789f', '#5d93b8', '#6faece', '#89c5dd', '#a8dbe8', '#ceeff3'] as const;
/** The most opaque a pale colour of a low height is, so most of the map stays visible there. */
const FAINT = 0.25;
/** With more steps than this the legend has room for a number at every eighth one, else at every fourth. */
const MANY = 20;
/** Heights in even steps, in fine shades: `count` usual ones, and some more for deep thermals. */
function shades(from: number, step: number, count: number, deep: number): Scale {
  const steps = Array.from({ length: count + deep }, (_, i) => from + i * step);
  return {
    steps,
    colors: [...between(HOT, count), ...between(DEEP, deep)],
    opacities: steps.map((_, i) => Math.min(1, FAINT + (1.3 * i) / count)),
    numbered: steps.filter(height => Math.round(height / step) % (steps.length > MANY ? 8 : 4) === 0)
  };
}
/** Heights above the sea in round numbers of each unit, m. */
const METRES = [500, 1000, 1500, 2000, 2500, 3000, 3500, 4500] as const;
const FOOT = 0.3048;
const FEET = [2000, 4000, 6000, 8000, 10_000, 12_000, 14_000, 16_000].map(feet => feet * FOOT);
/** Blue within the limit of the pilot. */
const WITHIN = ['#d7e4ec', '#b5cddc', '#8cafc7', '#6590b0'] as const;
/** Pale for a small height, dark for a large one. */
const REACH = ['#adc8f6', '#7ba4ee', '#487ee0', '#2258c4', '#123a8c'] as const;

export const scales = {
  /** Climb rate of a glider, m/s. */
  climb: { steps: [0.35, 0.75, 1.5, 2.5, 3.5, 4.5], colors: CLIMB },
  /** Top of lift above the sea, and above the ground. */
  topMetres: shades(500, 250, 17, 5),
  topFeet: shades(2000 * FOOT, 1000 * FOOT, 15, 3),
  riseMetres: shades(250, 250, 12, 6),
  riseFeet: shades(1000 * FOOT, 1000 * FOOT, 10, 5),
  /** Soaring rating, stars. */
  stars: { steps: [1, 2, 3, 4], colors: WARM.slice(0, 4) },
  /** Ridge lift, m/s. */
  ridge: { steps: [0.4, 0.8, 1.3, 1.9, 2.6], colors: WARM },
  /** Rising and sinking air relative to the strongest mean motion that the grid of the model can show. */
  rising: { steps: [1 / 15, 0.2, 0.4, 2 / 3, 1], colors: WARM },
  sinking: { steps: [1 / 15, 0.2], colors: ['#dcc5ae', '#a67a51'] },
  /** Storm energy, J/kg. */
  cape: { steps: [250, 500, 1000, 1500], colors: ['#f1d3e4', '#dda0c3', '#bd6296', '#8c2f68'] },
  /** Cloud base. */
  baseMetres: { steps: METRES, colors: CLOUD },
  baseFeet: { steps: FEET, colors: CLOUD },
  /** Cloud cover, 0 to 1. */
  cover: { steps: [0.15, 0.35, 0.55, 0.75, 0.9], colors: ['#f4f7fa', '#d3dce6', '#afbcca', '#8696a9', '#5d6f85'] },
  /** Wind and gusts relative to the limit of the pilot. */
  wind: { steps: [0.2, 0.4, 0.6, 0.8], colors: WITHIN },
  gust: { steps: [0.3, 0.5, 0.7, 0.85], colors: WITHIN },
  /** Haze: difference between the visibility and 10 km, m. */
  haze: { steps: [0, 2000, 5000, 8500], colors: ['#b4c0ce', '#8796a9', '#5c6d83', '#394a60'] },
  /** Height above the ground on a glide, in round numbers of each unit. */
  reachMetres: { steps: [0, 100, 300, 600, 1000], colors: REACH },
  reachFeet: { steps: [0, 300, 1000, 2000, 3000], colors: REACH }
} as const satisfies Record<string, Scale>;

/** Colours over the limit: of a care, and of a no. */
export const overLimit = { care: light.care, no: '#c5463b' } as const;

/** Number of the step a value has reached, from 1. 0 below the scale. */
export function stepOf({ steps }: Scale, value: number): number {
  let step = 0;
  while (step < steps.length && value >= steps[step]!) step++;
  return step;
}
/** The step of a climb rate, `1` to `6`, for `data-lift`: of the rounded value, so equal numbers have equal colours. */
export const liftStep = (climb: number): string =>
  String(Math.max(1, stepOf(scales.climb, Math.round(climb * 10) / 10)));
/** The number of arrows of a climb: one for each m/s, as far as there is room. */
export const liftArrows = (climb: number, most: number): number => Math.min(most, Math.max(1, Math.round(climb)));
/** The climb rate in the middle of each step, m/s. The last one is open, and counts as 2 m/s wide. */
const MIDDLES = scales.climb.steps.map((from, i, all) => (from + (all[i + 1] ?? from + 2)) / 2);
/** The colour of a climb rate in a gradient: a step, and the share of the next step in percent. */
export function liftBlend(climb: number): { readonly lift: string; readonly blend: number } {
  const next = MIDDLES.findIndex(middle => climb < middle);
  if (next < 0) return { lift: String(MIDDLES.length), blend: 0 };
  if (next === 0) return { lift: '1', blend: 0 };
  const [from, to] = [MIDDLES[next - 1]!, MIDDLES[next]!];
  return { lift: String(next), blend: Math.round((100 * (climb - from)) / (to - from)) };
}
export const liftColor = (climb: number): string => CLIMB[Number(liftStep(climb)) - 1]!;
