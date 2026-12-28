import { readBoundedBody } from '@av/client';
import { decodeIndex } from '@av/client/sites';
import { SITE_INDEX_SHA256, SITE_TILES } from '@av/client/site-version';
import { sha256Hex } from '@av/contracts';

export class SiteIndexUnavailable extends Error {}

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
