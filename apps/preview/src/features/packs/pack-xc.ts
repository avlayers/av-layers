import { boundsOverlap, type GeographicBounds } from '@av/contracts/geometry';
import type { projectClientManifest } from '@av/contracts/manifest-client';
import { xcTileBounds } from '@av/contracts/xc-file';
import { decodeValidatedXcTile } from '@av/client/xc';
import { pool } from './pack-pool';

/** Serialized to 1 lane: keeps peak transient memory to one 32 MiB raw inflate on iOS Jetsam and stays inside Worker 16 MiB response budget. */
const XC_LANES = 1;

interface XcSyncContext {
  readonly cache: Cache;
  readonly root: string;
  readonly manifest: ReturnType<typeof projectClientManifest>['manifest'];
  readonly bounds: GeographicBounds;
  readonly ask: (url: string, signal: AbortSignal) => Promise<Response>;
}

/** Returns `true` once XC tiles are synced or confirmed absent (`no-xc`), or `false` when a later online top-up is needed. */
export type XcSync = (context: XcSyncContext, signal: AbortSignal) => Promise<boolean>;

/**
 * Best-effort sync of precomputed XC Reach tiles (`xc/0/0/0` overview and intersecting listed `xc/5/{x}/{y}` detail tiles)
 * into `buildCache(buildId)`. Serialized to 1 lane, validates every tile with `validateXcTile`, stops immediately on
 * `404 xc-not-ready` or `404 no-xc`, and never throws non-abort errors so core forecast sync and promotion stay unblocked.
 */
export async function syncBuildXc(ctx: XcSyncContext, signal: AbortSignal): Promise<boolean> {
  const urlOf = (z: number, x: number, y: number) => `${ctx.root}/xc/${z}/${x}/${y}`;
  const load = async (z: number, x: number, y: number, lane: AbortSignal, cached?: Response): Promise<readonly number[] | boolean> => {
    const url = urlOf(z, x, y);
    try {
      const res = cached ?? await ctx.ask(url, lane);
      if (res.status === 404) return (await res.json().catch(() => 0) as { title?: unknown })?.title !== 'xc-not-ready';
      if (!res.ok) { void res.body?.cancel().catch(() => {}); return false; }
      const bytes = new Uint8Array(await res.arrayBuffer());
      lane.throwIfAborted();
      // Drop the decoded XcTile before awaiting Cache API storage so 20-32 MiB raw buffers stay GC-eligible.
      const detailTiles = await decodeValidatedXcTile(bytes, ctx.manifest, { z, x, y, signal: lane })
        .then(tile => (z === 0 ? [...new Set(tile.detailTiles)] : true));
      lane.throwIfAborted();
      if (!cached) await ctx.cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
      return detailTiles;
    } catch {
      lane.throwIfAborted();
      return false;
    }
  };
  const hit = await ctx.cache.match(urlOf(0, 0, 0));
  let detailTiles = hit?.ok ? await load(0, 0, 0, signal, hit) : false;
  if (typeof detailTiles === 'boolean') {
    detailTiles = await load(0, 0, 0, signal);
    if (typeof detailTiles === 'boolean') return detailTiles;
  }
  let done = true;
  await pool(
    detailTiles.filter(a => boundsOverlap(ctx.bounds, xcTileBounds(5, a >> 8, a & 255))),
    XC_LANES,
    signal,
    async (a, lane) => {
      const x = a >> 8, y = a & 255;
      if (!await ctx.cache.match(urlOf(5, x, y)) && await load(5, x, y, lane) === false) done = false;
    }
  );
  signal.throwIfAborted();
  return done;
}
