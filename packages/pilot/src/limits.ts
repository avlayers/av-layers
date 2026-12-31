/** The limits of a pilot, the wing, and the ranges of all values that a pilot can set. Speeds and climbs in m/s, heights in m. */
import { KMH } from '@av/air/math';
import type { Wing } from './glide/search.ts';

/** From km/h to m/s, and back. */
export const kmh = (value: number): number => value / KMH;
export const toKmh = (value: number): number => value * KMH;

export interface Limits {
  /** Mean wind and gusts at launch. */
  readonly wind: number;
  readonly gust: number;
  /** The step in which speeds are displayed, m/s. Values are judged as displayed. */
  readonly step?: number;
}
export type LimitId = Exclude<keyof Limits, 'step'>;

/** The limits until the pilot changes one. */
export const DEFAULT_LIMITS: Limits = { wind: kmh(25), gust: kmh(32) };
/** The lower one of each limit. */
export function strictest(a: Limits, b: Limits): Limits {
  const step = a.step !== undefined && b.step !== undefined ? Math.min(a.step, b.step) : (a.step ?? b.step);
  return {
    wind: Math.min(a.wind, b.wind),
    gust: Math.min(a.gust, b.gust),
    ...(step !== undefined ? { step } : {})
  };
}

/** The wing until the pilot changes it. */
export const DEFAULT_WING: Wing = { ratio: 8, speed: kmh(36), sink: 0 };

/** Least and greatest value. */
export type ValueRange = readonly [min: number, max: number];
export const LIMIT_RANGES = {
  wind: [kmh(5), kmh(40)],
  gust: [kmh(8), kmh(50)]
} as const satisfies Record<LimitId, ValueRange>;
export const LIMIT_IDS = Object.keys(LIMIT_RANGES) as readonly LimitId[];
/** Limits for easy, demanding and hard conditions: the green, amber and red of a slider. */
export const LIMIT_COLOURS = {
  wind: [kmh(15), kmh(28), kmh(36)],
  gust: [kmh(20), kmh(36), kmh(46)]
} as const satisfies Record<LimitId, readonly [easy: number, demanding: number, hard: number]>;
export const WING_RANGES = {
  ratio: [4, 20],
  speed: [kmh(20), kmh(80)],
  sink: [0, 5]
} as const satisfies Record<keyof Wing, ValueRange>;
/** Heights above the ground at the start and at the goal of a glide. */
export const GLIDE_RANGES = { start: [0, 3000], goal: [0, 1000] } as const satisfies Record<string, ValueRange>;
export const ROUTE_SPEEDS: ValueRange = [kmh(5), kmh(80)];
export const isWithin = (value: number, [min, max]: ValueRange): boolean => value >= min && value <= max;
