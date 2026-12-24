/** Launches of the catalogue, places a pilot picks, and the search. */
import { SITE_SQUARES } from '@av/client/site-squares';
import { SITE_TILES } from '@av/client/site-version';
import { decodeIndex, eachRow, matchSites, validSection, type Site, type SiteIndex } from '@av/client/sites';
import {
  bareSpot,
  isBare,
  spotOn,
  spotReach,
  WORLD,
  xy,
  type Fit,
  type LatLon,
  type Listed,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import type { Box, Found } from '../feed.ts';
import { blank, LOADING, ready, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

/** Launch files cover the world in 64 by 64 squares. */
const SQUARES = 64;
const SQUARE = WORLD / SQUARES;
const MOST_SQUARES = 9;
const holds = (key: number): boolean => (SITE_SQUARES[key >> 5]! & (1 << (key & 31))) !== 0;
const FOUND = 24;
const TOWNS = 6;
/** Metres between heights: for the marks of a view, and for a single place. */
const COARSE = 110;
const FINE = 30;
interface Row extends Listed {
  readonly at: Pos;
}
const NONE = ready<readonly Row[]>([]);

const sectors = (wind: number): readonly Fit[] =>
  Array.from({ length: 8 }, (_, i) => Math.min(2, (wind >> (i * 2)) & 3) as Fit);
const idOf = (lat: number, lon: number): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;

export function createPlaces({
  asks,
  base,
  fetchImpl,
  relief
}: {
  readonly asks: Asks;
  readonly base: string;
  readonly fetchImpl: typeof fetch;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}) {
  const load = async <T>(file: string, signal: AbortSignal): Promise<T | null> => {
    const answer = await fetchImpl(`${base}/sites/${SITE_TILES.version}/${file}.json`, { signal });
    /* the pages of the site answer a missing file with their own start page */
    if (answer.status === 404 || !answer.headers.get('content-type')?.includes('json')) return null;
    if (!answer.ok) throw new Error(`launches ${answer.status}`);
    return (await answer.json()) as T;
  };
  const square = (key: number): Reading<readonly Row[]> =>
    !holds(key)
      ? NONE
      : asks.ask(
          'square',
          String(key),
          async signal => {
            const file = await load<Pick<SiteIndex, 'pge' | 'osm'>>(String(key), signal);
            const out: Row[] = [];
            for (const section of [file?.pge, file?.osm]) {
              if (!validSection(section)) continue;
              eachRow(section, (i, lat, lon) => {
                const at = xy(lat, lon);
                const wind = section.wind?.[i] ?? 0;
                const ref = section.ref?.[i];
                out.push({
                  id: idOf(lat, lon),
                  name: section.name[i]!.trim() || 'Launch',
                  area: '',
                  lat,
                  lon,
                  at,
                  kind: 'launch',
                  ...(wind ? { sectors: sectors(wind), guessed: section.est?.[i] === 1 } : {}),
                  ...(ref ? { page: `https://www.paraglidingearth.com/?site=${ref}` } : {})
                });
              });
            }
            return out;
          },
          { most: 24 }
        );

  /* A launch shows by its name until there is ground to stand it on, and keeps its spot until there is finer ground. */
  const spots = new Map<string, { readonly cell: number; readonly spot: Spot }>();
  const lists = new Map<string, readonly Spot[]>();
  const groundless = new WeakSet<readonly Spot[]>();
  const index = () =>
    asks.ask('index', '', async signal => {
      const file = await load<SiteIndex>('index', signal);
      return file ? decodeIndex(file) : blank('failed');
    });

  return {
    launches(view: Box): Reading<readonly Spot[]> {
      const [x0, y0, x1, y1] = view;
      const from = Math.floor(x0 / SQUARE);
      const to = Math.floor(x1 / SQUARE);
      const top = Math.max(0, Math.floor(y0 / SQUARE));
      const low = Math.min(SQUARES - 1, Math.floor(y1 / SQUARE));
      if ((to - from + 1) * (low - top + 1) > MOST_SQUARES) return ready([]);
      const rows: Row[] = [];
      let open = 0;
      let wrong: Reading<never> | null = null;
      for (let x = from; x <= to; x++)
        for (let y = top; y <= low; y++) {
          const one = square((((x % SQUARES) + SQUARES) % SQUARES) * SQUARES + y);
          if (one.state === 'loading') open++;
          else if (one.state === 'blank') wrong = one;
          else
            for (const row of one.value)
              if (row.at[0] >= x0 && row.at[0] <= x1 && row.at[1] >= y0 && row.at[1] <= y1) rows.push(row);
        }
      if (!rows.length) return open ? LOADING : (wrong ?? ready([]));
      const cell = Math.max(x1 - x0, y1 - y0) < 60 ? FINE : COARSE;
      const land = relief(cell === FINE ? around(view) : view, cell);
      const ground = land.state === 'ready' ? land.value : null;
      const list = rows.map(row => {
        const held = spots.get(row.id);
        if (held && held.cell <= cell) return held.spot;
        const spot = ground && spotOn(ground, row);
        if (spot) {
          if (spots.size > 4000) spots.clear();
          spots.set(row.id, { cell, spot });
        }
        return spot ?? held?.spot ?? bareSpot(row);
      });
      /* the same list for the same launches, so a screen can tell that nothing changed */
      const key = list.map(spot => `${spot.id}:${spot.alt}`).join();
      const same = lists.get(key);
      if (!same) {
        if (lists.size > 40) lists.clear();
        lists.set(key, list);
      }
      if (land.state === 'blank') groundless.add(same ?? list);
      else groundless.delete(same ?? list);
      return ready(same ?? list);
    },
    /** The launches of a list whose ground did not load: nothing can be said about them. */
    lost: (list: readonly Spot[]): readonly Spot[] => (groundless.has(list) ? list.filter(isBare) : []),
    spot(place: LatLon, name?: string): Reading<Spot> {
      const at = xy(place.lat, place.lon);
      const reach = spotReach(at);
      const land = relief([at[0] - reach, at[1] - reach, at[0] + reach, at[1] + reach], FINE);
      if (land.state !== 'ready') return land;
      const spot = spotOn(land.value, {
        ...place,
        id: idOf(place.lat, place.lon),
        name: name ?? '',
        area: '',
        kind: 'pin'
      });
      return spot ? ready(spot) : blank('outside');
    },
    find(text: string, near: LatLon): Reading<readonly Found[]> {
      const all = index();
      if (all.state !== 'ready') return all;
      const from = xy(near.lat, near.lon);
      const found = (kind: Found['kind'], { name, region, lat, lon }: Site): Found => ({
        kind,
        name,
        area: region ?? '',
        place: { lat, lon }
      });
      const far = ({ lat, lon }: LatLon): number => {
        const [x, y] = xy(lat, lon);
        return Math.hypot(x - from[0], y - from[1]);
      };
      const nearest = (sites: readonly Site[]) =>
        sites
          .map(site => ({ site, away: far(site) }))
          .sort((a, b) => a.away - b.away)
          .map(({ site }) => site);
      const { sites, places } = all.value;
      const match = matchSites(sites, places, text, { priority: far });
      if (!match)
        return ready(
          nearest(sites)
            .slice(0, FOUND)
            .map(site => found('launch', site))
        );
      const towns = match.towns.slice(0, TOWNS).map(({ place }) => found('town', place));
      return ready([
        ...match.ranked
          .flatMap(nearest)
          .slice(0, FOUND - towns.length)
          .map(site => found('launch', site)),
        ...towns
      ]);
    }
  };
}
const around = ([x0, y0, x1, y1]: Box): Box => {
  const at: Pos = [(x0 + x1) / 2, (y0 + y1) / 2];
  const reach = Math.max(spotReach(at), (x1 - x0) / 2, (y1 - y0) / 2);
  return [at[0] - reach, at[1] - reach, at[0] + reach, at[1] + reach];
};
