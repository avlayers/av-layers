import { readBoundedBody } from '@av/client';
import { eachRow, validSection, type Site, type SiteIndex } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { launchTileAt } from '@av/contracts/launch-weeks';
import { catalogue, SiteIndexUnavailable } from './resolve.ts';

/** A named launch near a place, with its wind sectors where the catalogue has them. */
export interface NearLaunch extends Site { readonly distanceKm: number }

const RAD = Math.PI / 180;
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h = Math.sin((b.lat - a.lat) * RAD / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}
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
  // ParaglidingEarth last: its surveyed sectors win over an OpenStreetMap launch at the same spot.
  for (const section of [body.osm, body.pge].filter(validSection)) eachRow(section, (i, lat, lon) => {
    const wind = section.wind?.[i];
    if (wind) winds.set(spotOf({ lat, lon }), { wind, ...(section.est?.[i] ? { windEstimated: true as const } : {}) });
  });
  if (tiles.size >= MAX_TILES) tiles.delete(tiles.keys().next().value!);
  tiles.set(url, winds);
  return winds;
}

/** Named launches within `radiusKm`, nearest first, and the nearest one of all. */
export async function nearbyLaunches(appOrigin: string, place: { lat: number; lon: number }, radiusKm: number, country: string | undefined, signal: AbortSignal): Promise<{ launches: NearLaunch[]; nearest: NearLaunch | null }> {
  try {
    const { sites } = await catalogue(appOrigin, signal), near: NearLaunch[] = [];
    let nearest: NearLaunch | null = null;
    for (const site of sites) {
      if (country && site.country !== country) continue;
      const away = distanceKm(place, site);
      if (away <= radiusKm) near.push({ ...site, distanceKm: away });
      if (!nearest || away < nearest.distanceKm) nearest = { ...site, distanceKm: away };
    }
    // Every launch of the index is in the z6 tile its place falls in.
    const keyOf = (site: Site) => { const { x, y } = launchTileAt(site.lat, site.lon); return (x >> 2) * 64 + (y >> 2); };
    const winds = new Map(await Promise.all([...new Set(near.map(keyOf))].map(async key => [key, await sectors(appOrigin, key, signal)] as const)));
    return { nearest, launches: near.map(site => ({ ...site, ...winds.get(keyOf(site))!.get(spotOf(site)) })).sort((a, b) => a.distanceKm - b.distanceKm) };
  } catch (error) {
    throw new SiteIndexUnavailable('Site catalogue unavailable', { cause: error });
  }
}
