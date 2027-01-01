import { withinGeographicBounds } from '@av/contracts/geometry';
import { decodeLaunchTile, LAUNCH_TILE_BYTES, launchTileAt } from '@av/contracts/launch-file';
import { launchTilePath, launchTileRow, readBoundedBody } from '@av/client';
import { eachRow, validSection, type SiteIndex } from '@av/client/sites';
import { SITE_TILES } from '@av/client/site-version';
import { siteKeys, siteUrl } from './assets';
import type { OptionalSync } from './optional';
import { pool } from './pool';

/** A tile inflates to up to 16 MiB: two at once stay beside the forecasts' own memory, and well inside the Worker's response budget. */
const LAUNCH_LANES = 2;

/**
 * Best-effort sync of the run's launch tiles (`launches/8/{x}/{y}`, `@av/contracts/launch-file`) for the named launches of the area
 * into `buildCache(buildId)`, so lists of launches read them offline. Runs once the area's site tiles are stored: their launches
 * inside the area and the model name the tiles. Returns `false` while any is still due: a missing site tile, `launches-not-ready`
 * (which stops the rest at once, as the file comes with the whole build), or a failed read. Throws only the caller's abort.
 */
export const syncBuildLaunches: OptionalSync = async (ctx, signal) => {
  const assets = await ctx.assets(), wanted = new Set<number>();
  for (const key of siteKeys(ctx.bounds)) {
    const body = await (await assets.match(siteUrl(ctx.origin, key)))?.json().catch(() => null) as SiteIndex | null | undefined;
    if (!body) return false;
    for (const section of [body.pge, body.osm].filter(validSection)) eachRow(section, (_, lat, lon) => {
      if (!withinGeographicBounds(lat, lon, ctx.bounds) || !withinGeographicBounds(lat, lon, ctx.modelBounds)) return;
      const { x, y } = launchTileAt(lat, lon);
      wanted.add(x << 8 | y);
    });
  }
  const urlOf = (a: number) => launchTilePath(ctx.root, a >> 8, a & 255);
  const due = [];
  for (const a of wanted) if (!await ctx.cache.match(urlOf(a))) due.push(a);
  const stop = new AbortController();
  let done = true;
  const later = () => { done = false; stop.abort(); };
  const run = pool(due, LAUNCH_LANES, AbortSignal.any([signal, stop.signal]), async (a, lane) => {
    const url = urlOf(a);
    try {
      const res = await ctx.ask(url, lane);
      if (res.status === 404) {
        const title = (await res.json().catch(() => 0) as { title?: unknown })?.title;
        // A tile without launches inside the model, or a run no longer kept, holds nothing to store.
        if (title === 'launches-not-ready') later();
        else if (title !== 'no-launches' && title !== 'not-kept') done = false;
        return;
      }
      if (!res.ok) { void res.body?.cancel().catch(() => {}); done = false; return; }
      const { bytes } = await readBoundedBody(res, LAUNCH_TILE_BYTES, lane);
      if (!await belongs(bytes, a, ctx.manifest, lane)) return;
      lane.throwIfAborted();
      // A full device stops the rest, and the tiles stay due.
      await ctx.cache.put(url, new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream' } })).catch(later);
    } catch {
      if (signal.aborted || stop.signal.aborted) return;
      done = false;
    }
  });
  // Stopping early ends the pool with an abort of its own.
  await run.catch((error: unknown) => { if (!stop.signal.aborted) throw error; });
  signal.throwIfAborted();
  return done;
};

/**
 * Whether `bytes` are tile `a` of this run, to store: its site catalogue, model, build and frames, and every launch inside the tile.
 * A tile that decodes but does not match is left unstored and counts as done: the answer does not change within a run, and the
 * next run, or the next app shell for a new catalogue, matches again. Bytes that do not decode throw, so the tile stays due.
 */
async function belongs(bytes: Uint8Array, a: number, manifest: Parameters<typeof launchTileRow>[2]['manifest'], signal: AbortSignal): Promise<boolean> {
  const tile = await decodeLaunchTile(bytes, signal);
  try { launchTileRow(tile, 0, { manifest }); } catch { return false; }
  for (let i = 0; i < tile.latE5.length; i++) {
    const { x, y } = launchTileAt(tile.latE5[i]! / 1e5, tile.lonE5[i]! / 1e5);
    if ((x << 8 | y) !== a) return false;
  }
  return tile.sites === SITE_TILES.version;
}
