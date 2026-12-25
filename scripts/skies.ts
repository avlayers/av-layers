/**
 * `pnpm skies`: packs the example days of the old charts and the rare cases into one small file for the guide of `apps/web`. A test fails while the
 * file is out of date.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packHour, type Sky } from '../apps/web/src/guide/skies/packed.js';
import { EDGES } from '../packages/sky/test/make.js';
import { EXAMPLES } from '../packages/sky/test/skies.js';
import { REAL_DAYS } from '../packages/windgram/src/fixtures/real.js';
import { SCENARIOS } from '../packages/windgram/src/fixtures/scenarios.js';

export const SKIES = new URL('../apps/web/src/guide/skies/skies.json', import.meta.url);
const HOUR_MS = 3_600_000;
/** Rare cases have no place of their own; shorter ones are only for the tests. */
const ANYWHERE = { lat: 47.2, lon: 11.4 };
const LEAST_HOURS = 4;

type Example = Omit<Sky, 'at' | 'hours'> & { readonly hours: Parameters<typeof packHour>[0][] };
function examples(): readonly Example[] {
  const titles = new Map([...SCENARIOS, ...REAL_DAYS].map(({ id, title }) => [id, title]));
  const real = new Set(REAL_DAYS.map(({ id }) => id));
  const days = EXAMPLES.map(({ id, lat, lon, hours }) => {
    const place = { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)) };
    return { id, name: titles.get(id)!, real: real.has(id), ...place, hours: [...hours] };
  });
  const rare = Object.entries(EDGES)
    .filter(([, [, hours]]) => hours.length >= LEAST_HOURS)
    .map(([id, [name, hours]]) => ({ id, name, real: false, ...ANYWHERE, hours: [...hours] }));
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
