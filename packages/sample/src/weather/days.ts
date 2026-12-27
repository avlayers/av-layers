/** The weather of each day, and its versions in earlier runs and in the global model. */
import { clamp, mix } from '@av/sky/math';

export const hourOfDay = (t: number): number => ((t % 24) + 24) % 24;
export const dayOf = (t: number): number => Math.floor(t / 24);

interface Day {
  /** Strength of the thermals, 1 on the best day. */
  readonly heat: number;
  /** Top of the lift and cumulus base over the Alps and over the plain, m. */
  readonly top: readonly [alps: number, plain: number];
  readonly base: readonly [alps: number, plain: number];
  /** Cover of cumulus and of high cloud, 0 to 1. */
  readonly cumulus: number;
  readonly high: number;
  /** Strength of the valley winds, about 1 on a clear day. */
  readonly valley: number;
  /** Temperature in the valley, its drop at night, °C, and dryness of the air above the thermals. */
  readonly warm: number;
  readonly night: number;
  readonly dry: number;
  /** An inversion: its height, m, and the increase in temperature, °C. */
  readonly inversion: readonly [height: number, warmer: number] | null;
  /** Lee waves and subsidence, m/s. */
  readonly wave: number;
  readonly sink: number;
  /** Energy for thunderstorms, J/kg, and visibility, km. */
  readonly cape: number;
  readonly sight: number;
}
const PLAIN = { inversion: null, wave: 0, sink: 0 } as const;
// prettier-ignore
const DAYS: readonly Day[] = [
  /* yesterday: a day with a shower */
  { ...PLAIN, heat: 0.55, top: [2400, 1900], base: [2250, 1800], cumulus: 0.55, high: 0.4, valley: 0.5, warm: 15, night: 3, dry: 6, cape: 500, sight: 38 },
  /* low cloud in the morning, then thermals */
  { ...PLAIN, heat: 0.74, top: [2800, 1950], base: [2750, 2050], cumulus: 0.3, high: 0.15, valley: 1, warm: 19, night: 4, dry: 5, cape: 320, sight: 45 },
  /* foehn */
  { heat: 0.32, top: [2300, 1700], base: [4300, 3900], cumulus: 0.12, high: 0.75, valley: 0.1, warm: 23, night: 1, dry: 14, inversion: [2600, 1.2], wave: 1.7, sink: 0, cape: 260, sight: 65 },
  /* the best day */
  { ...PLAIN, heat: 1, top: [3450, 2500], base: [3300, 2550], cumulus: 0.2, high: 0.1, valley: 1.08, warm: 22, night: 5, dry: 16, inversion: [3700, 2.4], cape: 480, sight: 60 },
  /* good until the thunderstorms */
  { ...PLAIN, heat: 0.88, top: [3100, 2300], base: [2700, 2100], cumulus: 0.4, high: 0.45, valley: 0.85, warm: 23, night: 3, dry: 3, cape: 1850, sight: 34 },
  /* rain */
  { ...PLAIN, heat: 0.06, top: [1500, 1150], base: [1350, 1150], cumulus: 1, high: 1, valley: 0.05, warm: 11, night: 0, dry: 9, cape: 150, sight: 12 },
  /* wind behind the front, below an inversion */
  { heat: 0.4, top: [2250, 1700], base: [2450, 1950], cumulus: 0.5, high: 0.35, valley: 0.45, warm: 15, night: 2, dry: 15, inversion: [2450, 3.2], wave: 0, sink: 0.5, cape: 200, sight: 38 },
  /* calm */
  { ...PLAIN, heat: 0.68, top: [2750, 2000], base: [2700, 2050], cumulus: 0.3, high: 0.2, valley: 0.85, warm: 18, night: 6, dry: 10, inversion: [3100, 1.4], cape: 260, sight: 50 }
];
export const dayAt = (t: number): Day => DAYS[clamp(dayOf(t) + 1, 0, DAYS.length - 1)]!;

/** Pressure at noon, starting yesterday, hPa. */
const PRESSURES = [1016, 1015, 1010, 1019, 1013, 1006, 1016, 1020, 1021];
export function pressureAt(t: number): number {
  const at = clamp((t - 12) / 24 + 1, 0, PRESSURES.length - 1.01);
  const i = Math.floor(at);
  return mix(PRESSURES[i]!, PRESSURES[i + 1]!, at - i);
}

/** Differences of another forecast: factors for thermals and wind, delay of the storms, h, and height of the cloud base, m. */
interface Twist {
  readonly heat: number;
  readonly wind: number;
  readonly later: number;
  readonly base: number;
}
const SAME: Twist = { heat: 1, wind: 1, later: 0, base: 0 };
/** By day; yesterday is −1. Runs count back from the newest. GFS differs only on the days that ICON-EU has too. */
const TWISTS = {
  run1: {
    2: { heat: 0.98, wind: 1.05 },
    3: { later: 0.6, base: 60 },
    4: { wind: 0.95 },
    6: { wind: 2.6, base: -200 }
  },
  run2: {
    1: { wind: 0.9 },
    2: { heat: 0.92, wind: 1.2, base: -100 },
    3: { wind: 0.9, later: 1.6, base: 100 },
    4: { wind: 0.9, base: 100 },
    5: { heat: 1.1, wind: 1.6 },
    6: { heat: 0.9, wind: 2.7, base: -300 }
  },
  run3: {
    1: { wind: 0.75 },
    2: { heat: 0.85, wind: 1.6, base: -200 },
    3: { wind: 0.8, later: 2.4, base: 150 },
    4: { wind: 0.7, base: 200 },
    5: { heat: 1.2, wind: 2, base: 100 },
    6: { heat: 1.1, wind: 1.2 }
  },
  run4: {
    1: { wind: 0.6 },
    2: { heat: 0.8, wind: 2.1, base: -300 },
    3: { heat: 1.05, wind: 0.8, later: 9, base: 200 },
    4: { heat: 1.2, wind: 0.6, base: 400 },
    5: { wind: 1.4, base: 100 }
  },
  gfs: {
    [-1]: { heat: 1.1, wind: 1.2, base: 100 },
    0: { heat: 0.9, wind: 1.35, base: -100 },
    1: { wind: 0.8 },
    2: { heat: 0.85, wind: 1.75, base: -200 }
  }
} satisfies Record<string, Record<number, Partial<Twist>>>;
type TwistId = keyof typeof TWISTS;
/** '' is the newest run of the finest model. An earlier run of GFS differs in both. */
export type Version = TwistId | '' | `gfs ${TwistId}`;
export function twistOn(version: Version, day: number): Twist {
  const ids = version.split(' ').filter(Boolean) as TwistId[];
  return ids.reduce((all, id): Twist => {
    const { heat, wind, later, base } = { ...SAME, ...(TWISTS[id] as Record<number, Partial<Twist>>)[day] };
    return { heat: all.heat * heat, wind: all.wind * wind, later: all.later + later, base: all.base + base };
  }, SAME);
}
