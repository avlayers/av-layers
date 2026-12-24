/** Colour scales of the map layers and drawings: thresholds in SI units and one colour for each step at or above them. */
export interface Scale {
  /** Lower edge of each step, ascending. Values under the first one stay clear. */
  readonly steps: readonly number[];
  readonly colors: readonly string[];
}

/** Lift by strength: pale when weak, deep red when strong. Darkens all the way, so it reads without colour vision. */
const LIFT = ['#ffda80', '#fbae5c', '#f07a56', '#d64654', '#8a1644'] as const;
const BLUES = ['#94c2e6', '#4f97d1', '#2469ae', '#123f7a'] as const;
/** Calm air in blues, then amber and red once a value passes the pilot's own limit. */
const LIMIT = ['#d7e4ec', '#b5cddc', '#8cafc7', '#6590b0', '#f5b324', '#c5463b'] as const;

export const scales = {
  /** Climb a glider keeps, m/s. */
  climb: { steps: [0.5, 1.2, 2, 2.8, 3.4], colors: LIFT },
  /** Top of lift, m above sea level. */
  top: { steps: [1600, 2100, 2600, 3000, 3400], colors: LIFT },
  /** Soaring rating, stars. */
  stars: { steps: [1, 2, 3, 4], colors: LIFT.slice(0, 4) },
  /** Air pushed up a slope, m/s. */
  ridge: { steps: [0.4, 0.8, 1.3, 1.9, 2.6], colors: LIFT },
  /** Air that sinks, m/s downwards. */
  sink: { steps: [0.3, 0.8, 1.5], colors: ['#dcc5ae', '#b48a63', '#7c532f'] },
  /** Storm energy, J/kg. */
  cape: { steps: [250, 500, 1000, 1500], colors: ['#f1d3e4', '#dda0c3', '#bd6296', '#8c2f68'] },
  /** Rain, mm/h. */
  rain: { steps: [0.3, 1, 2.5, 5], colors: BLUES },
  /** Cloud base, m above sea level. */
  base: { steps: [1000, 1500, 2000, 2500, 3000], colors: ['#51657f', '#6b8fb0', '#83b2cf', '#a3d0e2', '#cdebf0'] },
  /** Sky covered, 0 to 1. */
  cover: { steps: [0.15, 0.35, 0.55, 0.75, 0.9], colors: ['#f4f7fa', '#d3dce6', '#afbcca', '#8696a9', '#5d6f85'] },
  /** Wind and gusts as a share of the pilot's limit. */
  wind: { steps: [0.2, 0.4, 0.6, 0.8, 1, 1.4], colors: LIMIT },
  gust: { steps: [0.3, 0.5, 0.7, 0.85, 1, 1.3], colors: LIMIT },
  /** Haze: how far one cannot see, m short of 140 km. */
  haze: { steps: [100_000, 120_000, 130_000, 135_000], colors: ['#b4c0ce', '#8796a9', '#5c6d83', '#394a60'] }
} as const satisfies Record<string, Scale>;

/** The colour of `value`, or null below the first step. @internal */
export function colorAt(scale: Scale, value: number): string | null {
  let color: string | null = null;
  for (let i = 0; i < scale.steps.length && value >= scale.steps[i]!; i++) color = scale.colors[i]!;
  return color;
}

/** `#rrggbb` as three bytes, for canvases and shaders. */
export const rgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
