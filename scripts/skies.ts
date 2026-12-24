/**
 * `pnpm skies`: packs the example days of the old charts and the rare cases into one small file for the guide of `apps/web`. A test fails while the
 * file is out of date.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hour } from '@av/sky';
import { EDGES } from '../packages/sky/test/make.js';
import { EXAMPLES } from '../packages/sky/test/skies.js';
import { REAL_DAYS } from '../packages/windgram/src/fixtures/real.js';
import { SCENARIOS } from '../packages/windgram/src/fixtures/scenarios.js';

export const SKIES = new URL('../apps/web/src/guide/skies.json', import.meta.url);
const HOUR_MS = 3_600_000;
const HIGHEST = 9000;
const n = (value: number | null, by: number): number | null =>
  value === null || !Number.isFinite(value) ? null : Math.round(value * by);
/** The order is the contract with `Packed` in apps/web/src/guide/skies.ts. */
const pack = ({
  hour,
  ground,
  span,
  outlook,
  temp,
  dew,
  u,
  v,
  gust,
  rain,
  storm,
  cape,
  sight,
  cover,
  bands,
  lift,
  levels
}: Hour) => [
  hour,
  Math.round(ground),
  span,
  outlook ? 1 : 0,
  n(temp, 10),
  n(dew, 10),
  n(u, 10),
  n(v, 10),
  n(gust, 10),
  n(rain, 10),
  storm,
  n(cape, 0.1),
  n(sight, 0.01),
  n(cover.all, 100),
  n(cover.low, 100),
  n(cover.mid, 100),
  n(cover.high, 100),
  Math.round(bands.low - ground),
  Math.round(bands.mid - ground),
  n(lift.top, 1),
  n(lift.climb, 100),
  n(lift.base, 1),
  n(lift.cloudTop, 1),
  lift.clouds,
  levels
    .filter(({ z }) => z < ground + HIGHEST)
    .flatMap(level => [
      Math.round(level.z - ground),
      n(level.temp, 10),
      n(level.dew, 10),
      n(level.u, 10),
      n(level.v, 10),
      level.up ? n(level.up, 100) : 0
    ])
];
export function packSkies(): string {
  const titles = new Map([...SCENARIOS, ...REAL_DAYS].map(({ id, title }) => [id, title]));
  const real = new Set(REAL_DAYS.map(({ id }) => id));
  const days = [
    ...EXAMPLES.map(({ id, lat, lon, hours }) => ({ id, name: titles.get(id)!, real: real.has(id), lat, lon, hours })),
    ...Object.entries(EDGES)
      .filter(([, [, hours]]) => hours.length > 3)
      .map(([id, [name, hours]]) => ({ id, name, real: false, lat: 47.2, lon: 11.4, hours }))
  ];
  return JSON.stringify(
    days.map(({ id, name, real: seen, lat, lon, hours }) => ({
      id,
      name,
      real: seen,
      lat: Number(lat.toFixed(2)),
      lon: Number(lon.toFixed(2)),
      at: hours[0]!.at - hours[0]!.hour * HOUR_MS,
      hours: hours.map(pack)
    }))
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeFileSync(SKIES, packSkies());
