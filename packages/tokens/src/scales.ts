/** Colour scales of the map layers: thresholds in SI units, and one colour for each step at or above them. */
import {
  CLIMB_THRESHOLDS,
  MARGINAL_CLIMB_MPS,
  METRES_PER_FOOT as FOOT,
  METRES_PER_MILE as MILE
} from '@av/contracts/units';
import { LIFT_COLORS, LIFT_EDGES } from '@av/contracts/lift-palette';
import { between, fade } from './color.ts';
import { CLIMB, paint } from './palette.ts';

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
const FEET = [2000, 4000, 6000, 8000, 10_000, 12_000, 14_000, 16_000].map(feet => feet * FOOT);
/** Pale for one star, dark for four. Red is for what is over a limit. */
const GOLD = ['#fcf1c5', '#f8db7e', '#f0b92f', '#db8a06'] as const;
/** Blue within the limit of the pilot. */
const WITHIN = ['#d7e4ec', '#b5cddc', '#8cafc7', '#6590b0'] as const;
/** Pale for a small height, dark for a large one. */
const REACH = ['#adc8f6', '#7ba4ee', '#487ee0', '#2258c4', '#123a8c'] as const;
/** XC reach on light maps (multiply): monotonically decreasing cool luminance, CVD-safe against red hazard. */
const XC_LIGHT = {
  colors: ['#9ef0e1', '#52d9dc', '#2cb5f0', '#2979e8', '#3742b8', '#241470'],
  opacities: [0.65, 0.78, 0.88, 0.94, 0.98, 1]
} as const;
/** XC reach on dark/satellite maps (normal): monotonically increasing cool luminance, CVD-safe against red hazard. */
const XC_DARK = {
  colors: ['#155e75', '#0e8a9c', '#06b6d4', '#38bdf8', '#93c5fd', '#e0f2fe'],
  opacities: [0.68, 0.78, 0.86, 0.92, 0.96, 1]
} as const;
const XC_METRES = [10_000, 35_000, 65_000, 105_000, 155_000, 220_000] as const;
const XC_MILES = [10_000, 20 * MILE, 40 * MILE, 65 * MILE, 95 * MILE, 140 * MILE] as const;

/** The published top-of-lift palette from its second edge, 300 m: its first colour is dark and would read as strong lift. */
const CLASSIC_STEPS = LIFT_EDGES.slice(1, LIFT_COLORS.length);

export const scales = {
  /** Climb rate of a glider, m/s. */
  climb: {
    steps: [
      MARGINAL_CLIMB_MPS,
      CLIMB_THRESHOLDS.light,
      CLIMB_THRESHOLDS.moderate,
      CLIMB_THRESHOLDS.good,
      CLIMB_THRESHOLDS.strong,
      CLIMB_THRESHOLDS.booming
    ],
    colors: CLIMB
  },
  /** Top of lift above the sea, and above the ground. */
  topMetres: shades(500, 250, 17, 5),
  topFeet: shades(2000 * FOOT, 1000 * FOOT, 15, 3),
  riseMetres: shades(250, 250, 12, 6),
  riseFeet: shades(1000 * FOOT, 1000 * FOOT, 10, 5),
  /**
   * Top of lift on the classic style, above the sea and above the ground alike. Half opaque at full layer opacity (`drawn.layer.opacity`
   * 0.8). Its edges are about 1000 ft apart: the numbered ones read 5k to 20k in feet.
   */
  classicTop: {
    steps: CLASSIC_STEPS,
    colors: LIFT_COLORS.slice(1),
    opacities: CLASSIC_STEPS.map(() => 0.625),
    numbered: [1500, 3050, 4550, 6100]
  },
  /** Soaring rating, stars. */
  stars: { steps: [1, 2, 3, 4], colors: GOLD },
  /** Ridge lift, m/s. */
  ridge: { steps: [0.4, 0.8, 1.3, 1.9, 2.6], colors: WARM },
  /** XC reach distance, m, on light and dark/satellite maps. */
  xcMetresLight: { steps: XC_METRES, ...XC_LIGHT },
  xcMetresDark: { steps: XC_METRES, ...XC_DARK },
  xcMilesLight: { steps: XC_MILES, ...XC_LIGHT },
  xcMilesDark: { steps: XC_MILES, ...XC_DARK },
  /** Rising and sinking air relative to the strongest mean motion that the grid of the model can show. */
  rising: { steps: [1 / 15, 0.2, 0.4, 2 / 3, 1], colors: WARM },
  sinking: { steps: [1 / 15, 0.2], colors: ['#dcc5ae', '#a67a51'] },
  /** Storm energy, J/kg. */
  cape: { steps: [250, 500, 1000, 1500], colors: ['#f1d3e4', '#dda0c3', '#bd6296', '#8c2f68'] },
  /** Cloud base. */
  baseMetres: { steps: METRES, colors: CLOUD, numbered: [1000, 2000, 3000] },
  baseFeet: { steps: FEET, colors: CLOUD, numbered: [FEET[1]!, FEET[3]!, FEET[5]!] },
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
export const overLimit = { care: paint.care, no: '#c5463b' } as const;

/** Number of the step a value has reached, from 1. 0 below the scale. */
export function stepOf({ steps }: Scale, value: number): number {
  let step = 0;
  while (step < steps.length && value >= steps[step]!) step++;
  return step;
}
/** The step of a climb rate, `1` to `6`, for `data-lift`: of the rounded value, so equal numbers have equal colours. */
export const liftStep = (climb: number): string =>
  String(Math.max(1, stepOf(scales.climb, Math.round(climb * 10) / 10)));
/** The least climb rate with the colour of a step: the one that is rounded to the first tenth at or above it. */
export const liftFrom = (step: number): number => (Math.ceil(step * 10) - 0.5) / 10;
/** The number of arrows of a climb: one for each m/s, as far as there is room. */
export const liftArrows = (climb: number, most: number): number => Math.min(most, Math.max(1, Math.round(climb)));
