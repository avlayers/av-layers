/** `pnpm skies`: packs the example days of `@av/windgram` and further cases into one file for the guide of `apps/web`. */
import { HOUR_MS } from '@av/contracts/time';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hour } from '@av/air';
import { packHour, type Sky } from '../apps/web/src/guide/skies/packed.js';
import { EDGES } from '../packages/air/test/make.js';
import { EXAMPLES } from '../packages/air/test/skies.js';
import { REAL_DAYS } from '../packages/windgram/src/fixtures/real.js';
import { SCENARIOS } from '../packages/windgram/src/fixtures/scenarios.js';

export const SKIES = new URL('../apps/web/src/guide/skies/skies.json', import.meta.url);
/** The place of the further cases, and which of them the guide shows. The others are for tests only. */
const PLACE = { lat: 47.2, lon: 11.4 };
const CASES = {
  other: [
    'freezing-rain',
    'sleet',
    'snow-showers',
    'dry-lightning',
    'outflow',
    'spreading',
    'storming',
    'high-cloud',
    'high-pressure',
    'haze'
  ],
  gaps: ['levels-from-noon', 'far-ahead']
} as const satisfies Partial<Record<Sky['kind'], readonly (keyof typeof EDGES)[]>>;

const COUNTRIES: Readonly<Record<string, string>> = {
  AU: 'Australia',
  CO: 'Colombia',
  FR: 'France',
  NZ: 'New Zealand',
  US: 'USA'
};
/** `Annecy, FR · ICON-EU` with the name of the country. */
const spelled = (title: string): string => title.replace(/\b[A-Z]{2}(?= ·)/, code => COUNTRIES[code]!);

type Example = Omit<Sky, 'at' | 'hours'> & { readonly hours: readonly Hour[] };
function examples(): readonly Example[] {
  const titles = new Map([...SCENARIOS, ...REAL_DAYS].map(({ id, title }) => [id, title]));
  const recorded = new Set(REAL_DAYS.map(({ id }) => id));
  const days = EXAMPLES.map(({ id, lat, lon, hours }) => {
    const place = { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)) };
    return {
      id,
      name: spelled(titles.get(id)!),
      kind: recorded.has(id) ? 'recorded' : 'typical',
      ...place,
      hours
    } as const;
  });
  const casesOf = (kind: keyof typeof CASES): readonly Example[] =>
    CASES[kind].map(id => {
      const [name, hours] = EDGES[id];
      return { id, name, kind, ...PLACE, hours };
    });
  return [...days, ...casesOf('other'), ...casesOf('gaps')];
}
export function packSkies(): string {
  const skies = examples().map(({ hours, ...sky }): Sky => {
    const [first] = hours;
    return { ...sky, at: first!.at - first!.hour * HOUR_MS, hours: hours.map(packHour) };
  });
  return JSON.stringify(skies);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeFileSync(SKIES, packSkies());
