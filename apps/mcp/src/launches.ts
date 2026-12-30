import type { LaunchTile } from '@av/contracts/launch-file';
import { readBoundedBody } from '@av/client';
import { eachRow, isShut, validSection, type Site, type SiteIndex } from '@av/client/sites';
import { ALL_GOOD, sectorLevel } from '@av/client/launch-fit';
import { SITE_TILES } from '@av/client/site-version';
import { closedSiteName, paraglidingExcludedName } from '@av/contracts/site-name';
import { distanceM } from '@av/contracts/geometry';
import { launchTileAt } from '@av/contracts/launch-file';
import { windHeightUncertain, type LaunchSite, type Rules } from './hours.ts';
import type { Place } from './runs.ts';
import { catalogue, SiteIndexUnavailable } from './site-catalogue.ts';

/** A named launch near a place, with its wind sectors where the catalogue has them. */
export interface NearLaunch extends Site {
  readonly distanceKm: number;
  readonly restriction?: 'closed' | 'no_paragliding' | 'unspecified' | 'unknown';
}

const titleRestriction = (name: string) => closedSiteName(name) ? 'closed' : paraglidingExcludedName(name) ? 'no_paragliding' : undefined;
export const launchName = ({ name, restriction }: Pick<NearLaunch, 'name' | 'restriction'>) => ({ name, restriction: restriction ?? titleRestriction(name) });

export const distanceKm = (a: Place, b: Place): number => distanceM(a, b) / 1000;
/** One key for a launch in the site index, its site tile and the launch file. */
export const spot = (latE5: number, lonE5: number) => `${latE5},${lonE5}`;
export const spotOf = ({ lat, lon }: Place) => spot(Math.round(lat * 1e5), Math.round(lon * 1e5));

type Facing = Pick<NearLaunch, 'wind' | 'windEstimated' | 'restriction'>;
type Winds = ReadonlyMap<string, Facing>;
// Restrictions belong to the named launch even when another shares its coordinates.
const siteKey = (site: Site) => spotOf(site) + ':' + site.name;
function facing(site: Site, winds?: Winds): Facing | undefined {
  const restriction = titleRestriction(site.name);
  return restriction ? { restriction } : winds?.get(siteKey(site));
}
/** Site tiles of this release already read: a few regions stay warm. */
const tiles = new Map<string, Winds>(), MAX_TILES = 16;

/** The wind sectors of a z6 site tile's launches. Closed and paragliding-excluded launches have none. */
async function sectors(appOrigin: string, key: number, caller: AbortSignal): Promise<Winds> {
  const url = new URL(`/sites/${SITE_TILES.version}/${key}.json`, appOrigin).href, known = tiles.get(url);
  if (known) return known;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]), response = await fetch(url, { signal, redirect: 'manual' });
  if (response.status !== 200) { await response.body?.cancel(); throw new Error('Site tile unavailable'); }
  const body = JSON.parse(new TextDecoder().decode((await readBoundedBody(response, 1024 * 1024, signal)).bytes)) as SiteIndex, winds = new Map<string, Facing>();
  const sections = [body.osm, body.pge].filter(validSection);
  if (!sections.length) throw new Error('Site tile invalid');
  // ParaglidingEarth last: its surveyed sectors win over an OpenStreetMap launch at the same spot.
  for (const section of sections) eachRow(section, (i, lat, lon) => {
    const key = siteKey({ name: section.name[i]!, lat, lon }), shut = isShut(section, i), wind = section.wind?.[i];
    if (shut) winds.set(key, { restriction: 'unspecified' });
    else if (wind && winds.get(key)?.restriction !== 'unspecified') winds.set(key, { wind, ...(section.est?.[i] ? { windEstimated: true as const } : {}) });
    else if (shut === null && !winds.has(key)) winds.set(key, { restriction: 'unknown' });
  });
  if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value!);
  tiles.set(url, winds);
  return winds;
}

const keyOf = (site: Site) => { const { x, y } = launchTileAt(site.lat, site.lon); return (x >> 2) * 64 + (y >> 2); };

/** Concurrent site-tile fetches: stays within the Worker's 6-connection pool. */
const TILE_READS = 4;

/** Runs `work` over `keys` with at most `TILE_READS` in flight; a thrown error stops further dequeues and rejects fail-fast. */
async function readTiles(keys: readonly number[], work: (key: number) => Promise<void>): Promise<void> {
  const queue = [...keys];
  let stopped = false;
  await Promise.all(Array.from({ length: Math.min(TILE_READS, queue.length) }, async () => {
    while (!stopped) {
      const key = queue.shift();
      if (key === undefined) break;
      try { await work(key); }
      catch (error) { stopped = true; throw error; }
    }
  }));
}

/** Best effort for point and name lookups. Keep a failed tile distinct from a launch without wind directions. */
export async function launchWinds(appOrigin: string, sites: readonly Site[], signal: AbortSignal) {
  const keys = [...new Set(sites.map(keyOf))], loaded = new Map<number, Winds>();
  await readTiles(keys, async key => {
    try { loaded.set(key, await sectors(appOrigin, key, signal)); }
    catch (error) {
      if (!signal.aborted) console.error('site tile', key, String(error));
    }
  });
  return {
    get: (site: Site) => facing(site, loaded.get(keyOf(site))),
    read: (site: Site) => loaded.has(keyOf(site))
  };
}

/** Site tiles opened to name the nearest launch when the radius holds none. */
const NEAREST_TILES = 3;

/** Named launches within `radiusKm`, nearest first; when there are none, the nearest with a known direction (a closed launch has none). */
export async function nearbyLaunches(appOrigin: string, place: Place, radiusKm: number, country: string | undefined, signal: AbortSignal): Promise<{ launches: NearLaunch[]; nearest: NearLaunch | null }> {
  try {
    const { sites } = await catalogue(appOrigin, signal);
    const eligible = country ? sites.filter(site => site.country === country) : sites;
    const distances = eligible.map(site => ({ site, km: distanceKm(place, site) }));
    const near = distances.filter(({ km }) => km <= radiusKm);
    const ordered = near.length ? near : distances;
    ordered.sort((a, b) => a.km - b.km);
    if (near.length) {
      // A radius search needs every tile to know which launches it could recommend.
      const keys = [...new Set(ordered.map(({ site }) => keyOf(site)))], winds = new Map<number, Winds>();
      const abort = new AbortController(), tileSignal = AbortSignal.any([signal, abort.signal]);
      try {
        await readTiles(keys, async key => { winds.set(key, await sectors(appOrigin, key, tileSignal)); });
      } catch (error) {
        abort.abort(error);
        throw error;
      }
      return { nearest: null, launches: ordered.map(({ site, km }) => ({ ...site, distanceKm: km, ...facing(site, winds.get(keyOf(site))) })) };
    }
    const winds = new Map<number, Winds>();
    for (const { site, km } of ordered) {
      const key = keyOf(site);
      if (!winds.has(key) && winds.size === NEAREST_TILES) break;
      const known = winds.get(key) ?? await sectors(appOrigin, key, signal);
      winds.set(key, known);
      const wind = facing(site, known);
      if (wind?.wind) return { nearest: { ...site, distanceKm: km, ...wind }, launches: [] };
    }
    return { nearest: null, launches: [] };
  } catch (error) {
    throw new SiteIndexUnavailable('Site catalogue unavailable', { cause: error });
  }
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** The winds a launch faces, by name. */
export const directions = ({ wind = 0, windEstimated }: Pick<Site, 'wind' | 'windEstimated'>) => {
  const level = (wanted: number) => COMPASS.filter((_, sector) => sectorLevel(wind, sector) === wanted);
  return { good: level(2), possible: level(1), ...(windEstimated ? { estimated_from_terrain: true } : {}) };
};

/** Coordinates this near a catalogued launch are that launch: `point` and the tools built on it read its height and facing. */
const SAME_LAUNCH_KM = 0.1;
export interface LaunchAt {
  /** The launch at the place: the one with these very coordinates, or the nearest. */
  readonly launch: NearLaunch | null;
  /** The launch's facing could not be read, which is not the same as having none. */
  readonly facingUnread: boolean;
  /** Others as near, which may face elsewhere. */
  readonly also: readonly NearLaunch[];
  /** The nearest named launch when none is at the place. */
  readonly nearest: NearLaunch | null;
}
/** The catalogued launch at a place, if any. */
export async function launchAt(appOrigin: string, place: Place, signal: AbortSignal): Promise<LaunchAt> {
  let nearest: NearLaunch | null = null;
  const at: NearLaunch[] = [];
  for (const site of (await catalogue(appOrigin, signal)).sites) {
    const km = distanceKm(place, site);
    if (km <= SAME_LAUNCH_KM) at.push({ ...site, distanceKm: km });
    if (!nearest || km < nearest.distanceKm) nearest = { ...site, distanceKm: km };
  }
  if (!at.length) return { launch: null, facingUnread: false, also: [], nearest };
  at.sort((a, b) => a.distanceKm - b.distanceKm);
  const winds = await launchWinds(appOrigin, at, signal), key = spotOf(place);
  const own = at.find(site => spotOf(site) === key) ?? at[0]!;
  const faced = (site: NearLaunch) => ({ ...site, ...winds.get(site) });
  return { launch: faced(own), facingUnread: !winds.read(own), also: at.filter(site => site !== own).map(faced), nearest: null };
}

/** The site catalogue is static and usually warm: once the forecast is in hand, an answer waits this long for it. */
const LOOKUP_MS = 1_500;
export async function launchByDeadline(lookup: Promise<LaunchAt | null>): Promise<LaunchAt | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([lookup, new Promise<null>(done => { timer = setTimeout(done, LOOKUP_MS, null); })]); }
  finally { clearTimeout(timer); }
}

/** The launch check's facts at a place: a catalogued launch, or the place itself on the model's ground. */
export function siteAt(found: LaunchAt | null, { launch_altitude_msl_m: given, limits }: { readonly launch_altitude_msl_m?: number; readonly limits?: Rules['limits'] }, groundM: number | null) {
  const launch = found?.launch ?? null, altitude = given ?? (launch ? launch.altitude : found ? groundM ?? undefined : undefined);
  // Asked about one launch, the pilot's own directions outrank its facing guessed from the terrain, or none at all where it takes any wind. Over find's many launches they are only a filter.
  const wind = (launch?.windEstimated || launch?.wind === ALL_GOOD) && limits?.wind_from_deg !== undefined ? undefined : launch?.wind;
  const site: LaunchSite = { ...(wind ? { wind, ...(launch!.windEstimated ? { windEstimated: true } : {}) } : {}), ...(altitude === undefined ? {} : { altitude }) };
  // At a place of no known launch the model's ground is the place: what a higher launch would have is not known, and said.
  return { site, uncertain: windHeightUncertain(groundM, altitude),
    height: given !== undefined ? 'given' : altitude === undefined ? 'not_checked' : launch ? 'catalogue' : 'model_ground',
    direction: wind ? launch!.windEstimated ? 'estimated_from_terrain' : 'checked' : limits?.wind_from_deg !== undefined ? 'your_directions' : 'not_checked' };
}

/** The row of an older catalogue's tile at `launch`, as the catalogue tells one launch from the next (`SAME_LAUNCH_KM`): the nearest; undefined when none is. */
export function nearRow(tile: Pick<LaunchTile, 'latE5' | 'lonE5'>, launch: { lat: number; lon: number }): number | undefined {
  let best: number | undefined, bestKm = SAME_LAUNCH_KM;
  for (let i = 0; i < tile.latE5.length; i++) { const km = distanceKm(launch, { lat: tile.latE5[i]! / 1e5, lon: tile.lonE5[i]! / 1e5 }); if (km <= bestKm) { best = i; bestKm = km; } }
  return best;
}

/** Launch-file tiles a call unpacks at once: a full tile takes megabytes. */
export const LAUNCH_TILE_READS = 4;
/** Runs `work` over `items`, `LAUNCH_TILE_READS` at a time. */
export async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>, at = LAUNCH_TILE_READS): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: at }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
}
/** Launches this close share their weather: `find` lists the best one of them, and a past `point` reads the one this near the place. */
export const SAME_PLACE_KM = 3;
