/** `pnpm skies`: packs the example days of v1 and the rare cases into one file for the guide of `apps/web`. A test compares the file with its sources. */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hour } from '@av/sky';
import { packHour, type Sky } from '../apps/web/src/guide/skies/packed.js';
import { EDGES } from '../packages/sky/test/make.js';
import { EXAMPLES } from '../packages/sky/test/skies.js';
import { REAL_DAYS } from '../packages/windgram/src/fixtures/real.js';
import { SCENARIOS } from '../packages/windgram/src/fixtures/scenarios.js';

export const SKIES = new URL('../apps/web/src/guide/skies/skies.json', import.meta.url);
const HOUR_MS = 3_600_000;
/** Place of the rare cases. */
const PLACE = { lat: 47.2, lon: 11.4 };
/** Shorter ones are only for the tests. */
const MIN_HOURS = 4;

type Example = Omit<Sky, 'at' | 'hours'> & { readonly hours: readonly Hour[] };
function examples(): readonly Example[] {
  const titles = new Map([...SCENARIOS, ...REAL_DAYS].map(({ id, title }) => [id, title]));
  const recorded = new Set(REAL_DAYS.map(({ id }) => id));
  const days = EXAMPLES.map(({ id, lat, lon, hours }) => {
    const place = { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)) };
    return { id, name: titles.get(id)!, kind: recorded.has(id) ? 'recorded' : 'typical', ...place, hours } as const;
  });
  const rare = Object.entries(EDGES)
    .filter(([, [, hours]]) => hours.length >= MIN_HOURS)
    .map(([id, [name, hours]]) => ({ id, name, kind: 'rare', ...PLACE, hours }) as const);
  return [...days, ...rare];
}
export function packSkies(): string {
  const skies = examples().map(({ hours, ...sky }): Sky => {
    const [first] = hours;
    return { ...sky, at: first!.at - first!.hour * HOUR_MS, hours: hours.map(packHour) };
  });
  return JSON.stringify(skies);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeFileSync(SKIES, packSkies());
