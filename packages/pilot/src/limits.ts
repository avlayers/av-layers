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

export const PILOTS = {
  student: { wind: kmh(15), gust: kmh(20), land: kmh(15), climb: 1.2, gap: 300 },
  tandem: { wind: kmh(22), gust: kmh(28), land: kmh(22), climb: 2, gap: 200 },
  local: { wind: kmh(25), gust: kmh(32), land: kmh(25), climb: 3, gap: 150 },
  xc: { wind: kmh(28), gust: kmh(38), land: kmh(30), climb: 5, gap: 100 }
} as const satisfies Record<string, Limits>;
export type PilotId = keyof typeof PILOTS;
export const PILOT_IDS = Object.keys(PILOTS) as readonly PilotId[];
/** The pilot type with these limits. Null if one of them was changed. */
export const pilotOf = (limits: Limits): PilotId | null =>
  PILOT_IDS.find(id => LIMIT_IDS.every(key => Math.abs(PILOTS[id][key] - limits[key]) < 0.01)) ?? null;
/** The stricter one of each limit: the lower one, or the greater room below the cloud. */
export const strictest = (a: Limits, b: Limits): Limits =>
  Object.fromEntries(LIMIT_IDS.map(key => [key, (key === 'gap' ? Math.max : Math.min)(a[key], b[key])])) as Record<
    LimitId,
    number
  >;

export const WINGS = {
  school: { ratio: 7.5, speed: kmh(35), sink: 0 },
  std: { ratio: 8, speed: kmh(36), sink: 0 },
  light: { ratio: 6, speed: kmh(34), sink: 0 },
  xc: { ratio: 10, speed: kmh(39), sink: 0 },
  hang: { ratio: 13, speed: kmh(48), sink: 0 }
} as const satisfies Record<string, Wing>;
export type WingId = keyof typeof WINGS;
export const WING_IDS = Object.keys(WINGS) as readonly WingId[];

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
export const WING_RANGES = {
  ratio: [4, 20],
  speed: [kmh(20), kmh(80)],
  sink: [0, 5]
} as const satisfies Record<keyof Wing, ValueRange>;
/** Heights above the ground at the start and at the goal of a glide. */
export const GLIDE_RANGES = { start: [0, 3000], goal: [0, 1000] } as const satisfies Record<string, ValueRange>;
export const ROUTE_SPEEDS: ValueRange = [kmh(5), kmh(80)];
export const isWithin = (value: number, [min, max]: ValueRange): boolean => value >= min && value <= max;
