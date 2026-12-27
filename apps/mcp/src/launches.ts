import { readBoundedBody } from '@av/client';
import { eachRow, paraglidingExcludedName, validSection, type Site, type SiteIndex } from '@av/client/sites';
import { sectorLevel } from '@av/client/launch-fit';
import { SITE_TILES } from '@av/client/site-version';
import { distanceM } from '@av/contracts/geometry';
import { launchTileAt } from '@av/contracts/launch-file';
import { catalogue, SiteIndexUnavailable } from './resolve.ts';

/** A named launch near a place, with its wind sectors where the catalogue has them. */
export interface NearLaunch extends Site { readonly distanceKm: number }

export const distanceKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => distanceM(a, b) / 1000;
/** One key for a launch in the site index, its site tile and the launch file. */
export const spot = (latE5: number, lonE5: number) => `${latE5},${lonE5}`;
export const spotOf = ({ lat, lon }: { lat: number; lon: number }) => spot(Math.round(lat * 1e5), Math.round(lon * 1e5));

type Winds = ReadonlyMap<string, Pick<Site, 'wind' | 'windEstimated'>>;
/** Site tiles of this release already read: a few regions stay warm. */
const tiles = new Map<string, Winds>(), MAX_TILES = 16;

/** The wind sectors of a z6 site tile's launches. Closed and paragliding-excluded launches have none. */
async function sectors(appOrigin: string, key: number, caller: AbortSignal): Promise<Winds> {
  const url = new URL(`/sites/${SITE_TILES.version}/${key}.json`, appOrigin).href, known = tiles.get(url);
  if (known) return known;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]), response = await fetch(url, { signal, redirect: 'manual' });
  if (response.status !== 200) { await response.body?.cancel(); throw new Error('Site tile unavailable'); }
  const body = JSON.parse(new TextDecoder().decode((await readBoundedBody(response, 1024 * 1024, signal)).bytes)) as SiteIndex, winds = new Map<string, Pick<Site, 'wind' | 'windEstimated'>>();
  const sections = [body.osm, body.pge].filter(validSection);
  if (!sections.length) throw new Error('Site tile invalid');
  // ParaglidingEarth last: its surveyed sectors win over an OpenStreetMap launch at the same spot.
  for (const section of sections) eachRow(section, (i, lat, lon) => {
    const wind = section.wind?.[i];
    if (wind && !paraglidingExcludedName(section.name[i]!)) winds.set(spotOf({ lat, lon }), { wind, ...(section.est?.[i] ? { windEstimated: true as const } : {}) });
  });
  if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value!);
  tiles.set(url, winds);
  return winds;
}

/**
 * Each launch's wind sectors by `spotOf`, from the site tiles they are in, four tiles at a time; a tile that fails or is
 * cut off by `signal` leaves its launches out of `read`. Never throws: the caller checks its own abort.
 */
export async function launchWinds(appOrigin: string, sites: readonly Site[], signal: AbortSignal) {
  const keys = [...new Set(sites.map(keyOf))], read = new Set<number>(), winds = new Map<string, Pick<Site, 'wind' | 'windEstimated'>>();
  // Four at a time, as find reads them: a full tile takes megabytes to unpack.
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let key = keys.shift(); key !== undefined; key = keys.shift()) {
      try {
        const tile = await sectors(appOrigin, key, signal);
        read.add(key);
        for (const site of sites) if (keyOf(site) === key) { const wind = tile.get(spotOf(site)); if (wind) winds.set(spotOf(site), wind); }
      } catch (error) {
        // Its launches answer not_read; a deadline cut is expected, anything else is worth a log line.
        if (!signal.aborted) console.error('site tile', key, String(error));
      }
    }
  }));
  return { winds, read: (site: Site) => read.has(keyOf(site)) };
}

/** The z6 site tile a launch is in: every launch of the index is in the one its place falls in. */
const keyOf = (site: Site) => { const { x, y } = launchTileAt(site.lat, site.lon); return (x >> 2) * 64 + (y >> 2); };
/** Site tiles opened to name the nearest launch when the radius holds none. */
const NEAREST_TILES = 3;

/** Named launches within `radiusKm`, nearest first; when there are none, the nearest with a known direction (a closed launch has none). */
export async function nearbyLaunches(appOrigin: string, place: { lat: number; lon: number }, radiusKm: number, country: string | undefined, signal: AbortSignal): Promise<{ launches: NearLaunch[]; nearest: NearLaunch | null }> {
  try {
    const sites = (await catalogue(appOrigin, signal)).sites.filter(site => !country || site.country === country).map(site => ({ ...site, distanceKm: distanceKm(place, site) })).sort((a, b) => a.distanceKm - b.distanceKm);
    const near = sites.filter(site => site.distanceKm <= radiusKm), winds = new Map(await Promise.all([...new Set(near.map(keyOf))].map(async key => [key, await sectors(appOrigin, key, signal)] as const)));
    if (near.length) return { nearest: null, launches: near.map(site => ({ ...site, ...winds.get(keyOf(site))!.get(spotOf(site)) })) };
    for (const site of sites) {
      const key = keyOf(site);
      if (!winds.has(key) && winds.size === NEAREST_TILES) break;
      const known = winds.get(key) ?? await sectors(appOrigin, key, signal);
      winds.set(key, known);
      const wind = known.get(spotOf(site));
      if (wind) return { nearest: { ...site, ...wind }, launches: [] };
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
export async function launchAt(appOrigin: string, place: { lat: number; lon: number }, signal: AbortSignal): Promise<LaunchAt> {
  let nearest: NearLaunch | null = null;
  const at: NearLaunch[] = [];
  for (const site of (await catalogue(appOrigin, signal)).sites) {
    const km = distanceKm(place, site);
    if (km <= SAME_LAUNCH_KM) at.push({ ...site, distanceKm: km });
    if (!nearest || km < nearest.distanceKm) nearest = { ...site, distanceKm: km };
  }
  const faced = await Promise.all(at.sort((a, b) => a.distanceKm - b.distanceKm).map(async site => {
    const winds = await sectors(appOrigin, keyOf(site), signal).catch(() => null);
    return { launch: { ...site, ...winds?.get(spotOf(site)) }, facingUnread: !winds };
  }));
  const own = faced.find(({ launch }) => spotOf(launch) === spotOf(place)) ?? faced[0];
  return own ? { ...own, also: faced.flatMap(item => item === own ? [] : item.launch), nearest: null } : { launch: null, facingUnread: false, also: [], nearest };
}
