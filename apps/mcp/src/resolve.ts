import { readBoundedBody } from '@av/client';
import { decodeIndex, matchSites, type Site } from '@av/client/sites';
import { SITE_INDEX_SHA256, SITE_TILES } from '@av/client/site-version';
import { sha256Hex } from '@av/contracts';
import { launchWinds, nearbyLaunches, spotOf, windDirections, type NearLaunch } from './launches.ts';

export class SiteIndexUnavailable extends Error {}

const MAX_MATCHES = 8;
export const ATTRIBUTION = 'ParaglidingEarth (https://www.paragliding.earth/, CC BY-SA 3.0 https://creativecommons.org/licenses/by-sa/3.0/), © OpenStreetMap contributors (ODbL 1.0 https://www.openstreetmap.org/copyright), Natural Earth (public domain)';

// Only plain, verified data survives a request. Each caller owns its abort signal and stream.
let cached: { url: string; index: ReturnType<typeof decodeIndex> } | undefined;

/** The site index: every named launch, and the towns near them. */
export async function catalogue(appOrigin: string, caller: AbortSignal) {
  const url = new URL(`/sites/${SITE_TILES.version}/index.json`, appOrigin).href;
  caller.throwIfAborted();
  if (cached?.url === url) return cached.index;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]);
  const response = await fetch(url, { signal, redirect: 'manual' });
  if (response.status !== 200 || response.redirected) {
    await response.body?.cancel();
    throw new Error('Site index unavailable');
  }
  const { bytes } = await readBoundedBody(response, 1024 * 1024, signal);
  if (await sha256Hex(bytes) !== SITE_INDEX_SHA256) throw new Error('Site index version mismatch');
  signal.throwIfAborted();
  // Another cold request may already have decoded the same release.
  if (cached?.url !== url) cached = { url, index: decodeIndex(JSON.parse(new TextDecoder().decode(bytes))) };
  return cached.index;
}

/** How long a lookup waits for site tiles before it answers without their wind directions. */
const TILE_DEADLINE_MS = 1500;
const MAX_NEAR = 8;

type Facing = ReturnType<typeof windDirections> | 'not_available' | 'not_read';
const facing = (site: Site, winds: Awaited<ReturnType<typeof launchWinds>>): Facing => {
  const wind = winds.winds.get(spotOf(site));
  return wind ? windDirections(wind) : winds.read(site) ? 'not_available' : 'not_read';
};
const town = ({ name, lat, lon, region, country }: Site) => ({ kind: 'town' as const, name, lat, lon, region, country });
const launch = (site: Site, wind: Facing) => ({ kind: 'launch' as const, name: site.name, lat: site.lat, lon: site.lon, region: site.region, country: site.country, altitude_msl_m: site.altitude ?? null, wind_directions: wind });

async function index(appOrigin: string, signal: AbortSignal) {
  return catalogue(appOrigin, signal).catch((error: unknown) => {
    throw new SiteIndexUnavailable('Site index unavailable', { cause: error });
  });
}

/** Names, with each launch's height and wind directions. Keep an exact town visible even when many launches share its name. */
export async function resolveName(appOrigin: string, args: { name: string; country?: string | undefined }, signal: AbortSignal) {
  const { sites, places } = await index(appOrigin, signal);
  const matches = matchSites(sites, places, args.name, { country: args.country?.toUpperCase() });
  const picked: { kind: 'town' | 'launch'; site: Site }[] = [];
  if (matches) {
    for (const { place, whole } of matches.towns) {
      if (!whole || picked.length >= MAX_MATCHES) break;
      picked.push({ kind: 'town', site: place });
    }
    for (const group of matches.ranked) {
      for (const site of group) {
        if (picked.length >= MAX_MATCHES) break;
        picked.push({ kind: 'launch', site });
      }
    }
    for (const { place, whole } of matches.towns) {
      if (picked.length >= MAX_MATCHES) break;
      if (!whole) picked.push({ kind: 'town', site: place });
    }
  }
  const winds = await launchWinds(appOrigin, picked.filter(p => p.kind === 'launch').map(p => p.site), AbortSignal.any([signal, AbortSignal.timeout(TILE_DEADLINE_MS)]));
  signal.throwIfAborted();
  const count = matches?.ranked.reduce((sum, group) => sum + group.length, matches.towns.length) ?? 0;
  return {
    candidates: picked.map(({ kind, site }) => kind === 'town' ? town(site) : launch(site, facing(site, winds))),
    truncated: count > picked.length, similar: !!matches?.similar && count > 0, attribution: ATTRIBUTION
  };
}

/** Named launches within `radius_km` of a point, nearest first, with height and wind directions; the nearest beyond it when none. */
export async function resolveNear(appOrigin: string, args: { lat: number; lon: number; radius_km?: number | undefined; country?: string | undefined }, signal: AbortSignal) {
  const radius = args.radius_km ?? 10;
  // The index under the caller's signal, as a name lookup reads it: the deadline is for the tiles.
  await index(appOrigin, signal);
  const { launches, nearest } = await nearbyLaunches(appOrigin, args, radius, args.country?.toUpperCase(), AbortSignal.any([signal, AbortSignal.timeout(TILE_DEADLINE_MS)]));
  const shown = (site: NearLaunch) => ({ ...launch(site, site.wind ? windDirections(site) : 'not_available'), distance_km: Math.round(site.distanceKm * 10) / 10 });
  return {
    radius_km: radius, launches_in_radius: launches.length, candidates: launches.slice(0, MAX_NEAR).map(shown), truncated: launches.length > MAX_NEAR,
    ...(nearest ? { nearest_launch: shown(nearest) } : {}), attribution: ATTRIBUTION
  };
}
