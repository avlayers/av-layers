import { readBoundedBody } from '@av/client';
import { decodeIndex, matchSites, type Site } from '@av/client/sites';
import { SITE_INDEX_SHA256, SITE_TILES } from '@av/client/site-version';
import { sha256Hex } from '@av/contracts';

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

const candidate = (kind: 'town' | 'launch', { name, lat, lon, region, country }: Site) => ({ kind, name, lat, lon, region, country });

/** Names only. Keep an exact town visible even when many launches share its name. */
export async function resolveName(appOrigin: string, args: { name: string; country?: string | undefined }, signal: AbortSignal) {
  const { sites, places } = await catalogue(appOrigin, signal).catch((error: unknown) => {
    throw new SiteIndexUnavailable('Site index unavailable', { cause: error });
  });
  const matches = matchSites(sites, places, args.name, { country: args.country?.toUpperCase() });
  const candidates: ReturnType<typeof candidate>[] = [];
  if (matches) {
    for (const { place, whole } of matches.towns) {
      if (!whole || candidates.length >= MAX_MATCHES) break;
      candidates.push(candidate('town', place));
    }
    for (const group of matches.ranked) {
      for (const site of group) {
        if (candidates.length >= MAX_MATCHES) break;
        candidates.push(candidate('launch', site));
      }
    }
    for (const { place, whole } of matches.towns) {
      if (candidates.length >= MAX_MATCHES) break;
      if (!whole) candidates.push(candidate('town', place));
    }
  }
  const count = matches?.ranked.reduce((sum, group) => sum + group.length, matches.towns.length) ?? 0;
  return { candidates, truncated: count > candidates.length, similar: !!matches?.similar && count > 0, attribution: ATTRIBUTION };
}
