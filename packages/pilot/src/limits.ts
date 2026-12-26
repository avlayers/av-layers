/** The limits of a pilot, the wing, and the ranges of all values that a pilot can set. Speeds and climbs in m/s, heights in m. */
import { KMH } from '@av/sky/math';
import type { Wing } from './glide/search.ts';

/** From km/h to m/s, and back. */
export const kmh = (value: number): number => value / KMH;
export const toKmh = (value: number): number => value * KMH;

export interface Limits {
  /** Mean wind and gusts at launch, and wind at the landing field. */
  readonly wind: number;
  readonly gust: number;
  readonly land: number;
  /** Greatest mean climb. */
  readonly climb: number;
  /** Least height of the cloud base above launch. */
  readonly gap: number;
  /** The steps in which speeds and climbs are displayed, m/s. Values are judged as displayed. */
  readonly steps?: Steps;
}
export type LimitId = Exclude<keyof Limits, 'steps'>;
export interface Steps {
  readonly wind: number;
  readonly climb: number;
}

/** The limits until the pilot changes one. */
export const DEFAULT_LIMITS: Limits = { wind: kmh(25), gust: kmh(32), land: kmh(25), climb: 3, gap: 150 };
/** The stricter one of each limit: the lower one, or the greater room below the cloud. */
export const strictest = (a: Limits, b: Limits): Limits =>
  Object.fromEntries(LIMIT_IDS.map(key => [key, (key === 'gap' ? Math.max : Math.min)(a[key], b[key])])) as Record<
    LimitId,
    number
  >;

/** The wing until the pilot changes it. */
export const DEFAULT_WING: Wing = { ratio: 8, speed: kmh(36), sink: 0 };

/** Least and greatest value. */
export type ValueRange = readonly [min: number, max: number];
export const LIMIT_RANGES = {
  wind: [kmh(5), kmh(40)],
  gust: [kmh(8), kmh(50)],
  land: [kmh(5), kmh(40)],
  climb: [0.5, 6],
  gap: [0, 600]
} as const satisfies Record<LimitId, ValueRange>;
export const LIMIT_IDS = Object.keys(LIMIT_RANGES) as readonly LimitId[];
/** Limits for easy, demanding and hard conditions: the green, amber and red of a slider. */
export const LIMIT_COLOURS = {
  wind: [kmh(15), kmh(28), kmh(36)],
  gust: [kmh(20), kmh(36), kmh(46)],
  land: [kmh(15), kmh(28), kmh(36)],
  climb: [1.5, 3.5, 5.5],
  gap: [300, 120, 0]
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
