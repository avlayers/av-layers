import type { Grid } from '@av/contracts/geometry';
import { WIND_FRAME_LIMIT, assertWindFrameLayout, decodeTileMask, parseWindFrame, parseWindLayout, windLayout, type TileMask, type WindFrame, type WindLayout } from '@av/contracts/wind-data';
import type { CachedBytes, WindDataCache } from './client-wind-cache.ts';
import type { WindTransport } from './client-wind-transport.ts';

/** A validated frame layout with its tile layouts and the cache entry that holds its bytes. */
interface WindFrameLayout {
  readonly entry: CachedBytes;
  readonly descriptor: WindLayout;
  readonly windMask?: TileMask;
  readonly fineMask?: TileMask;
  readonly windBytes: number;
  readonly fineBytes: number;
}

/** A frame descriptor this client cannot read: bad JSON, an unknown version or a layout that does not match the grids. */
export class WindFormatError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Invalid numeric frame', { cause });
    this.name = 'WindFormatError';
  }
}

const validate = (bytes: Uint8Array, frame: string | null, grids: { native: Grid; fine: Grid }): WindLayout => {
  try {
    const parsed = frame === null ? parseWindLayout(bytes) : parseWindFrame(bytes);
    if (frame !== null && (parsed as WindFrame).frame !== frame) throw new Error('Numeric frame mismatch');
    assertWindFrameLayout(parsed, grids);
    return parsed;
  } catch (error) { throw new WindFormatError(error); }
};

type Read = { entry: CachedBytes; layout: WindLayout } | 'product-unavailable' | null;

/** Read one JSON descriptor at `url` through the shared cache; `frame` null reads a build layout. */
async function readDescriptor(transport: WindTransport, cache: WindDataCache, url: string, frame: string | null, request: LoadRequest): Promise<Read> {
  const grids = { native: request.native, fine: request.fine };
  const entry = transport.hold(cache.take(url, WIND_FRAME_LIMIT, request.expiresAtMs, transport.foreground));
  const pending = entry.used === null ? entry.pending ?? cache.start([entry], async owner => {
    const used = await transport.read(url, 'application/json', [entry], owner);
    if (typeof used === 'number') {
      validate(entry.bytes.subarray(0, used), frame, grids);
      entry.used = used;
    }
    return used;
  }, cache.reserveResponse(WIND_FRAME_LIMIT, transport.foreground)) : undefined;
  const used = entry.used ?? await transport.wait(pending!, request.signal);
  if (used === 'product-unavailable') return used;
  if (typeof used !== 'number') { transport.release(entry); return null; }
  const layout = validate(entry.bytes.subarray(0, used), frame, grids);
  entry.used = used;
  return { entry, layout };
}

interface LoadRequest { root: string; frame: string; buildId: string; expiresAtMs: number; native: Grid; fine: Grid; signal: AbortSignal }

/**
 * Load the layout for the frame at `root` through the shared cache and check it against the
 * manifest grids. Every frame of a build normally shares one layout, served once per build. A
 * loaded layout wins; otherwise a loaded frame descriptor; otherwise background loads wait for the
 * layout and foreground loads read the frame's own descriptor rather than wait on a larger cold
 * response. A build without a shared layout falls back to frame descriptors.
 * Returns `null` when the frame is missing or the build's product is unavailable, which it records.
 */
export async function loadWindFrame(transport: WindTransport, cache: WindDataCache, request: LoadRequest): Promise<WindFrameLayout | null> {
  const { native, fine } = request, layoutUrl = request.root.replace(/\/data\/[^/]+$/, '/data-layout');
  let read: Read = null;
  if (cache.hasReady(layoutUrl, WIND_FRAME_LIMIT) || (!transport.foreground && !cache.isLayoutMissing(request.buildId) && !cache.hasReady(request.root, WIND_FRAME_LIMIT))) {
    try {
      read = await readDescriptor(transport, cache, layoutUrl, null, request);
      if (read === null) cache.markLayoutMissing(request.buildId);
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof WindFormatError) cache.markLayoutMissing(request.buildId);
      read = null;
    }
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
