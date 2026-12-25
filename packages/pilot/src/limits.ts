/** What this pilot allows, and the wing they fly. Speeds and climbs in m/s, heights in metres. */
import { KMH } from '@av/sky/math';
import type { Wing } from './glide.ts';

/** Kilometres an hour to metres a second, and back. */
export const kmh = (value: number): number => value / KMH;
export const toKmh = (value: number): number => value * KMH;

export interface Limits {
  /** Mean wind and gusts on launch, and wind on the landing field. */
  readonly wind: number;
  readonly gust: number;
  readonly land: number;
  /** Strongest average climb that is still fun. */
  readonly climb: number;
  /** Least height of cloud above launch. */
  readonly gap: number;
  /** The steps in which the pilot reads speeds and climbs, m/s: numbers are judged as they stand on the screen. */
  readonly steps?: Steps;
}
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

export const WINGS = {
  school: { ratio: 7.5, speed: kmh(35), sink: 0 },
  std: { ratio: 8, speed: kmh(36), sink: 0 },
  light: { ratio: 6, speed: kmh(34), sink: 0 },
  xc: { ratio: 10, speed: kmh(39), sink: 0 },
  hang: { ratio: 13, speed: kmh(48), sink: 0 }
} as const satisfies Record<string, Wing>;
export type WingId = keyof typeof WINGS;
export const WING_IDS = Object.keys(WINGS) as readonly WingId[];
