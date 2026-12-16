import type { Grid } from '@av/contracts/geometry';
import { WIND_FRAME_LIMIT, assertWindFrameLayout, decodeTileMask, parseWindFrame, parseFrameLayout, windLayout, type TileMask, type WindFrame, type FrameLayout } from '@av/contracts/wind-data';
import type { PreparationBudget } from './client-preparation-budget.ts';
import type { PinnedBuild } from './client-types.ts';
import type { CachedBytes, WindDataCache } from './client-wind-cache.ts';
import { WindTransport, type WindTransportOptions } from './client-wind-transport.ts';

/** A validated frame layout with its tile layouts and the cache entry that holds its bytes. */
interface WindFrameLayout {
  readonly entry: CachedBytes;
  readonly descriptor: FrameLayout;
  readonly windMask?: TileMask;
  readonly fineMask?: TileMask;
  readonly windBytes: number;
  readonly fineBytes: number;
}

/**
 * A frame descriptor this client cannot read: bad JSON, an unknown version or a layout that does not match the grids.
 * `wholeBuild` is true only for a version this client does not read, which every frame of the build shares; any other
 * fault is that frame's own.
 */
export class WindFormatError extends Error {
  readonly wholeBuild: boolean;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Invalid numeric frame', { cause });
    this.name = 'WindFormatError';
    const issues = (cause as { issues?: readonly { path?: readonly PropertyKey[] }[] } | null)?.issues;
    this.wholeBuild = Array.isArray(issues) && issues.some(issue => issue.path?.[0] === 'version');
  }
}

const validate = (bytes: Uint8Array, frame: string | null, grids: { native: Grid; fine: Grid }): FrameLayout => {
  try {
    const parsed = frame === null ? parseFrameLayout(bytes) : parseWindFrame(bytes);
    if (frame !== null && (parsed as WindFrame).frame !== frame) throw new Error('Numeric frame mismatch');
    assertWindFrameLayout(parsed, grids);
    return parsed;
  } catch (error) { throw new WindFormatError(error); }
};

type Read = { entry: CachedBytes; layout: FrameLayout } | 'product-unavailable' | null;

/** Read one JSON descriptor at `url` through the shared cache; `frame` null reads a build layout. */
async function readDescriptor(transport: WindTransport, cache: WindDataCache, url: string, frame: string | null, request: LoadRequest): Promise<Read> {
  const grids = { native: request.native, fine: request.fine };
  const entry = transport.hold(cache.take(url, WIND_FRAME_LIMIT, request.expiresAtMs, transport.foreground));
  const pending = entry.used === null ? entry.pending ?? cache.start([entry], async owner => {
    const used = await transport.read(url, 'application/json', [entry], owner);
    if (typeof used === 'number') {
      entry.layout = validate(entry.bytes.subarray(0, used), frame, grids);
      entry.used = used;
    }
    return used;
  }, cache.reserveResponse(WIND_FRAME_LIMIT, transport.foreground)) : undefined;
  try {
    const used = entry.used ?? await transport.wait(pending!, request.signal);
    if (used === 'product-unavailable') return used;
    if (typeof used !== 'number') { transport.release(entry); return null; }
    return { entry, layout: entry.layout ??= validate(entry.bytes.subarray(0, used), frame, grids) };
  } catch (error) { transport.release(entry); throw error; }
}

/** The URL of `frame`'s descriptor: every numeric load of the frame reads and caches it here. */
export const frameRoot = (baseUrl: string, manifest: { model: string; buildId: string }, frame: string): string =>
  `${baseUrl.replace(/\/+$/, '')}/v1/models/${encodeURIComponent(manifest.model)}/runs/${encodeURIComponent(manifest.buildId)}/data/${encodeURIComponent(frame)}`;

/**
 * Starts reading `frame`'s descriptor into `source.cache` so a later `loadWindFrame` of that frame joins it.
 * Background, so a failure leaves no cooldown for the load that follows. Settles when the read ends or `signal`
 * aborts; aborting cancels the read unless a load has joined it.
 */
export async function prefetchWindFrame(source: WindTransportOptions & { baseUrl: string; cache: WindDataCache; budget?: PreparationBudget }, build: PinnedBuild, frame: string, signal: AbortSignal): Promise<void> {
  const { manifest } = build, native = manifest.surfaces.find(s => s.kind === 'native'), fine = manifest.surfaces.find(s => s.kind === 'fine');
  if (!manifest.mapData || !native || !fine || build.expiresAtMs <= Date.now()) return;
  const transport = new WindTransport(source.cache, source.budget, source, 'background'), root = frameRoot(source.baseUrl, manifest, frame);
  try { await readDescriptor(transport, source.cache, root, frame, { root, frame, buildId: manifest.buildId, expiresAtMs: build.expiresAtMs, native: native.grid, fine: fine.grid, signal }); }
  catch { /* the joining load reads again */ }
  finally { transport.releaseAll(); }
}

interface LoadRequest { root: string; frame: string; buildId: string; expiresAtMs: number; native: Grid; fine: Grid; signal: AbortSignal }

/**
 * Load the layout for the frame at `root` through the shared cache and check it against the
 * manifest grids. Every frame of a build normally shares one layout, served once per build. A
 * loaded layout wins; otherwise a loaded frame descriptor; otherwise background loads wait for the
 * layout and foreground loads, or background loads promoted while waiting, read the frame's own
 * descriptor rather than wait on a cold layout. A build without a shared layout falls back to frame
 * descriptors.
 * Returns `null` when the frame is missing or the build's product is unavailable, which it records.
 */
export async function loadWindFrame(transport: WindTransport, cache: WindDataCache, request: LoadRequest): Promise<WindFrameLayout | null> {
  const { native, fine } = request, layoutUrl = request.root.replace(/\/data\/[^/]+$/, '/data-layout');
  let read: Read = null;
  if (cache.hasReady(layoutUrl, WIND_FRAME_LIMIT) || (!transport.foreground && !cache.isLayoutMissing(request.buildId) && !cache.hasReady(request.root, WIND_FRAME_LIMIT))) {
    let unsubscribe = () => {};
    try {
      const layout = readDescriptor(transport, cache, layoutUrl, null, request);
      const promoted = cache.hasReady(layoutUrl, WIND_FRAME_LIMIT) ? null : new Promise<'promoted'>(resolve => { unsubscribe = transport.onPromote(() => resolve('promoted')); });
      const first = promoted ? await Promise.race([layout, promoted]) : await layout;
      if (first === 'promoted') {
        // The layout keeps loading for later frames; the transport holds it until its next releaseAll.
        void layout.then(result => { if (result === null) cache.markLayoutMissing(request.buildId); }, error => { if (error instanceof WindFormatError) cache.markLayoutMissing(request.buildId); });
        read = null;
      } else {
        read = first;
        if (read === null) cache.markLayoutMissing(request.buildId);
      }
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof WindFormatError) cache.markLayoutMissing(request.buildId);
      read = null;
    } finally { unsubscribe(); }
  }
  read ??= await readDescriptor(transport, cache, request.root, request.frame, request);
  if (read === 'product-unavailable') { cache.markBuildUnavailable(request.buildId); return null; }
  if (!read) return null;
  const { entry, layout: descriptor } = read;
  const windTotal = windLayout(native.width, native.height, descriptor.tileSize, descriptor.levels);
  const fineTotal = windLayout(fine.width, fine.height, descriptor.fineTileSize);
  return {
    entry, descriptor,
    windMask: decodeTileMask(descriptor.windMask, windTotal.count) ?? undefined,
    fineMask: decodeTileMask(descriptor.fineMask, fineTotal.count) ?? undefined,
    windBytes: windTotal.chunkBytes, fineBytes: fineTotal.chunkBytes
  };
}
