/**
 * `pnpm live:marks [--url <site>] [--place <name>]…`: compares the launches of the map with their pages, with the forecasts of the API in
 * `AV_API_BASE`. A mark has the verdict and the wind of the page. The marks of a wide view are read from averages: another verdict is only
 * counted. Fails if another mark differs, and for a mark, a page or a place without data.
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { valueOf, type Reading } from '@av/feed';
import { createLiveFeed } from '@av/feed/live';
import { call, DEFAULT_LIMITS, facts, isOnlyNamed, WORLD, xy, type Box, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { by, KMH } from '@av/sky/math';
import { openSite, sunTime } from './built-site.js';

interface Place {
  readonly lat: number;
  readonly lon: number;
  /** Zoom of the map. */
  readonly z: number;
}
const PLACES: Readonly<Record<string, Place>> = {
  'Stubai, close': { lat: 47.12, lon: 11.33, z: 10.6 },
  Stubai: { lat: 47.12, lon: 11.33, z: 9.6 },
  Annecy: { lat: 45.8, lon: 6.25, z: 9.6 },
  'Annecy, wide': { lat: 45.8, lon: 6.25, z: 8.4 },
  'Alps, wide': { lat: 46.8, lon: 10.5, z: 7 },
  Utah: { lat: 40.48, lon: -111.9, z: 9.6 },
  Valle: { lat: 19.1, lon: -100.1, z: 9.6 }
};
/** Half of a phone, and the distance of two samples of the map on it, px. */
const HALF = { across: 195, down: 422 };
const SAMPLES = 12;
/** Hours of tomorrow, in the time of the sun. */
const HOURS = [9, 12, 15];
/** Greatest number of launches at a place, and of lines about it. */
const MOST = 24;
const LINES = 10;
const TIMEOUT_MS = 60_000;
const BEST = { model: null };

/** Reads until the answer is complete. */
async function complete<T>(read: () => Reading<T>): Promise<T | null> {
  const end = Date.now() + TIMEOUT_MS;
  for (;;) {
    const answer = read();
    const isLoading = answer.state === 'loading' || (answer.state === 'ready' && answer.rest?.state === 'loading');
    if (!isLoading || Date.now() > end) return valueOf(answer);
    await new Promise(done => setTimeout(done, 20));
  }
}
const perPixel = ({ z }: Place): number => WORLD / (512 * 2 ** z);
function boxOf(place: Place): Box {
  const [x, y] = xy(place.lat, place.lon);
  const [across, down] = [HALF.across * perPixel(place), HALF.down * perPixel(place)];
  return [x - across, y - down, x + across, y + down];
}
const NO_DATA = 'no data';
/** What a mark shows, and the wind at the launch, km/h. */
function shownIn(hour: Hour | null | undefined, spot: Spot): string {
  if (!hour) return NO_DATA;
  const values = facts(hour, spot);
  const { verdict, reason } = call(values, spot, DEFAULT_LIMITS, { airspace: null });
  return `${verdict} ${reason ?? ''} ${((values.wind?.speed ?? NaN) * KMH).toFixed(1)}`;
}
const verdictIn = (shown: string): string => shown.split(' ')[0]!;
/** Whether an hour is from the tiles of the map, which have no temperature. */
const isAveraged = (hour: Hour | null | undefined): boolean => hour?.temp === null;

const { values: options } = parseArgs({
  options: { url: { type: 'string' }, place: { type: 'string', multiple: true, default: Object.keys(PLACES) } }
});
const site = await openSite(options.url);
/** Duration of the requests for the current hour, ms. */
let took: number[] = [];
const feed = createLiveFeed({
  api: process.env['AV_API_BASE'] ?? '',
  files: site.url,
  /* Node has no reader for WebP: marks and pages both go without the ground */
  readHeights: () => Promise.resolve(null),
  async fetch(...how) {
    const start = performance.now();
    try {
      return await fetch(...how);
    } finally {
      took.push(performance.now() - start);
    }
  }
});
const middleOf = (values: readonly number[]): number => values.toSorted(by(value => value))[values.length >> 1] ?? 0;
const lines: string[] = [];
const say = (line: string): void => {
  lines.push(line);
  console.log(line);
};
let faults = 0;
async function compare(name: string): Promise<void> {
  const place = PLACES[name]!;
  const view = boxOf(place);
  const [x, y] = xy(place.lat, place.lon);
  const listed = ((await complete(() => feed.launches(view))) ?? []).filter(spot => !isOnlyNamed(spot));
  const spots = listed.toSorted(by(({ at }) => Math.hypot(at[0] - x, at[1] - y))).slice(0, MOST);
  const times: string[] = [];
  const count = { exact: 0, averaged: 0 };
  const wrong = { exact: [] as string[], averaged: [] as string[] };
  if (!spots.length) wrong.exact.push('no launches');
  for (const ms of HOURS.map(hour => sunTime(place.lon, 1, hour))) {
    const start = performance.now();
    took = [];
    const hours = await complete(() => feed.launchHours(view, ms, BEST, SAMPLES * perPixel(place)));
    times.push(`${Math.round(performance.now() - start)} ms, ${took.length} requests of ${Math.round(middleOf(took))} ms`);
    for (const spot of spots) {
      const page = (await complete(() => feed.week(spot, BEST, ms)))?.at(ms);
      const hour = hours?.get(spot.id);
      const [mark, own] = [shownIn(hour, spot), shownIn(page, spot)];
      const kind = isAveraged(hour) && own !== NO_DATA ? 'averaged' : 'exact';
      count[kind]++;
      const isSame = kind === 'averaged' ? verdictIn(mark) === verdictIn(own) : mark === own && own !== NO_DATA;
      if (!isSame) wrong[kind].push(`${new Date(ms).toISOString().slice(5, 16)} ${spot.name}: ${mark}, page ${own}`);
    }
  }
  const counted = (['exact', 'averaged'] as const).map(kind => `${wrong[kind].length} of ${count[kind]} ${kind}`);
  say(`${name}: ${listed.length} launches; differ from the page: ${counted.join(', ')}; an hour: ${times.join('; ')}`);
  for (const one of [...wrong.exact, ...wrong.averaged].slice(0, LINES)) say(`  ${one}`);
  faults += wrong.exact.length;
}
for (const name of options.place) await compare(name);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['', '```', ...lines, '```', ''].join('\n'));
await site.close();
/* the feed keeps timers */
process.exit(faults ? 1 : 0);
