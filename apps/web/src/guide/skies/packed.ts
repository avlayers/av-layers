/** The compact file format of the example skies: rows of integers. `scripts/skies.ts` writes it, the guide reads it. */
import type { Hour, Level, Mixed } from '@av/sky';
import { HOUR_MS } from '@av/sky/math';

/** The columns of a row, with the factor applied before rounding. */
type Scales = Readonly<Record<string, number>>;
type Row = readonly (number | null)[];
const AIR = { temp: 10, dew: 10, u: 10, v: 10, gust: 10, rain: 10, cape: 0.1, sight: 0.01 } as const;
const COVER = { all: 100, low: 100, mid: 100, high: 100 } as const;
const LIFT = { top: 1, climb: 100, base: 1, cloudTop: 1 } as const;
const MIXED = { foot: 1, depth: 1, velocity: 100 } as const;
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
  readonly rough: Hour['rough'];
  readonly storm: Hour['storm'];
  readonly clouds: Hour['lift']['clouds'];
  /** Whether the forecast has sheared lift. */
  readonly torn?: boolean;
  readonly air: Row;
  readonly cover: Row;
  /** Tops of low and medium cloud, m above the ground. */
  readonly bands: readonly [low: number, mid: number];
  readonly lift: Row;
  /** Of the thermals; null without them. */
  readonly mixed: Row | null;
  /** Height above the ground, m, and values of each level. */
  readonly levels: readonly (readonly [up: number, ...Row])[];
}
/** Higher levels are not drawn, m above the ground. */
const HIGHEST = 9000;
export function packHour(of: Hour): PackedHour {
  const { hour, ground, rough, storm, bands, cover, lift, levels } = of;
  const over = (z: number): number => Math.round(z - ground);
  return {
    hour,
    ground: Math.round(ground),
    rough,
    storm,
    clouds: lift.clouds,
    ...(lift.torn !== undefined && { torn: lift.torn }),
    air: pack(of, AIR),
    cover: pack(cover, COVER),
    bands: [over(bands.low), over(bands.mid)],
    lift: pack(lift, LIFT),
    mixed: lift.mixed ? pack(lift.mixed, MIXED) : null,
    levels: levels.filter(({ z }) => z < ground + HIGHEST).map(level => [over(level.z), ...pack(level, LEVEL)])
  };
}
/** `midnight` is that of the day, epoch ms. */
export function openHour(packed: PackedHour, midnight: number): Hour {
  const { hour, ground, rough, storm, clouds, torn, air, cover, bands, lift, mixed, levels } = packed;
  const at = midnight + hour * HOUR_MS;
  return {
    at,
    hour,
    validAt: at,
    rough,
    ground,
    storm,
    risks: null,
    stars: null,
    pressure: null,
    ...open(air, AIR),
    cover: open(cover, COVER),
    bands: { low: ground + bands[0], mid: ground + bands[1] },
    lift: {
      ...open(lift, LIFT),
      clouds,
      ...(torn !== undefined && { torn }),
      ...(mixed && { mixed: open(mixed, MIXED) as Mixed })
    },
    levels: levels.map(([up, ...values]): Level => ({ z: ground + up, ...open(values, LEVEL) }))
  };
}
export interface Sky {
  readonly id: string;
  readonly name: string;
  /** `gaps`: a forecast with missing data. */
  readonly kind: 'recorded' | 'typical' | 'other' | 'gaps';
  readonly lat: number;
  readonly lon: number;
  /** Midnight, epoch ms. */
  readonly at: number;
  readonly hours: readonly PackedHour[];
}
