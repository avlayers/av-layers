/**
 * Example skies as a small file: whole numbers in rows, so a day takes a few hundred bytes. `scripts/skies.ts` writes them with `packHour`, the
 * guide reads them with `openHour`; the tables here are the one place that knows what a row holds.
 */
import type { Hour, Level } from '@av/sky';

/** What a value is multiplied with before it is rounded. */
type Scales = Readonly<Record<string, number>>;
type Row = readonly (number | null)[];
const AIR = { temp: 10, dew: 10, u: 10, v: 10, gust: 10, rain: 10, cape: 0.1, sight: 0.01 } as const;
const COVER = { all: 100, low: 100, mid: 100, high: 100 } as const;
const LIFT = { top: 1, climb: 100, base: 1, cloudTop: 1 } as const;
const LEVEL = { temp: 10, dew: 10, u: 10, v: 10, up: 100 } as const;

const pack = (values: object, scales: Scales): Row =>
  Object.entries(scales).map(([key, scale]) => {
    const value = (values as Readonly<Record<string, number | null>>)[key] ?? null;
    return value === null || !Number.isFinite(value) ? null : Math.round(value * scale);
  });
const open = <T extends Scales>(row: Row, scales: T) =>
  Object.fromEntries(
    Object.entries(scales).map(([key, scale], i) => [key, row[i] == null ? null : row[i]! / scale])
  ) as Record<keyof T, number | null>;

interface PackedHour {
  readonly hour: number;
  readonly ground: number;
  readonly span: number;
  readonly outlook: boolean;
  readonly storm: Hour['storm'];
  readonly clouds: Hour['lift']['clouds'];
  readonly air: Row;
  readonly cover: Row;
  /** Tops of the low and the middle band over the ground, m. */
  readonly bands: readonly [low: number, mid: number];
  readonly lift: Row;
  /** Height over the ground, m, and the values of each level. */
  readonly levels: readonly (readonly [up: number, ...Row])[];
}
/** Higher levels are never drawn, m over the ground. */
const HIGHEST = 9000;
export function packHour(of: Hour): PackedHour {
  const { hour, ground, span, outlook, storm, bands, cover, lift, levels } = of;
  const over = (z: number): number => Math.round(z - ground);
  return {
    hour,
    ground: Math.round(ground),
    span,
    outlook,
    storm,
    clouds: lift.clouds,
    air: pack(of, AIR),
    cover: pack(cover, COVER),
    bands: [over(bands.low), over(bands.mid)],
    lift: pack(lift, LIFT),
    levels: levels.filter(({ z }) => z < ground + HIGHEST).map(level => [over(level.z), ...pack(level, LEVEL)])
  };
}
const HOUR_MS = 3_600_000;
/** `midnight` is that of the day, epoch ms. */
export function openHour(packed: PackedHour, midnight: number): Hour {
  const { hour, ground, span, outlook, storm, clouds, air, cover, bands, lift, levels } = packed;
  return {
    at: midnight + hour * HOUR_MS,
    hour,
    span,
    outlook,
    ground,
    storm,
    risks: null,
    pressure: null,
    ...open(air, AIR),
    cover: open(cover, COVER),
    bands: { low: ground + bands[0], mid: ground + bands[1] },
    lift: { ...open(lift, LIFT), clouds },
    levels: levels.map(([up, ...values]): Level => ({ z: ground + up, ...open(values, LEVEL) }))
  };
}
export interface Sky {
  readonly id: string;
  readonly name: string;
  /** A day that was, not one from a textbook. */
  readonly real: boolean;
  readonly lat: number;
  readonly lon: number;
  /** Midnight, epoch ms. */
  readonly at: number;
  readonly hours: readonly PackedHour[];
}
