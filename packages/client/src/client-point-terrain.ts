import { frameChunkPath, framePath } from '@av/contracts/paths';
import { normalizeLon, prepareGridGeometry, withinGeographicBounds } from '@av/contracts/geometry';
import { runRoot } from './client-wind-descriptor.ts';
import { validFineCell } from './client-wind-sampling.ts';
import { planPreparedSample } from '@av/contracts/sample-reduction';
import { fineTerrainSlots, sampleFineTerrain } from '@av/forecast/sampler';
import { type TileMask, WIND_FINE_CELL_BYTES, WIND_FRAME_LIMIT, assertWindFrameLayout, decodeTileMask, interleaveBytePlanesInPlace, parseWindFrame, planarChunks, windLayout } from '@av/contracts/wind-data';
import type { GeoPoint, PinnedBuild, PointTerrain } from './client-types.ts';
import { readBoundedBody } from './client-body.ts';
import { lruSet } from './client-lru.ts';

function createFineCompanionView(stored: Uint8Array, expectedBytes: number, planar: boolean): DataView {
  if (stored.byteLength !== expectedBytes) throw new Error('Fine terrain chunk length mismatch');
  const bytes = planar ? interleaveBytePlanesInPlace(stored, WIND_FINE_CELL_BYTES) : stored;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function readBoundedBytes(
  fetchImpl: typeof fetch,
  url: string,
  expectedContentType: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array | 'unavailable'> {
  signal?.throwIfAborted();
  const res = await fetchImpl(url, { method: 'GET', redirect: 'error', signal });
  if (res.status === 404 || res.status === 409) {
    await res.body?.cancel().catch(() => {});
    return 'unavailable';
  }
  if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== expectedContentType) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Invalid fine terrain response (${res.status})`);
  }
  return (await readBoundedBody(res, maxBytes, signal)).bytes;
}

interface CachedDescriptor {
  readonly chunkBytes: number;
  readonly planar: boolean;
  readonly mask: TileMask | null;
}

const MAX_POINT_TERRAIN_ENTRIES = 64;
const MAX_CACHED_DESCRIPTORS = 16;
const MAX_CACHED_FINE_TILES = 16;
const DEFAULT_TERRAIN_DEADLINE_MS = 2_500;

interface PointTerrainReadOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

interface InFlightTask<T> {
  promise: Promise<T>;
  readonly controller: AbortController;
  waiters: number;
}

function coalescedFetch<T>(
  inFlight: Map<string, InFlightTask<T>>,
  key: string,
  run: (signal: AbortSignal) => Promise<T>,
  waiterSignal?: AbortSignal,
): Promise<T> {
  waiterSignal?.throwIfAborted();
  let task = inFlight.get(key);
  if (!task || task.controller.signal.aborted) {
    const controller = new AbortController();
    const created: InFlightTask<T> = {
      promise: undefined as unknown as Promise<T>,
      controller,
      waiters: 0,
    };
    created.promise = run(controller.signal).finally(() => {
      if (inFlight.get(key) === created) inFlight.delete(key);
    });
    void created.promise.catch(() => {});
    inFlight.set(key, created);
    task = created;
  }
  task.waiters += 1;
  const activeTask = task;
  if (!waiterSignal) {
    return activeTask.promise.finally(() => {
      activeTask.waiters = Math.max(0, activeTask.waiters - 1);
    });
  }
  return new Promise<T>((resolve, reject) => {
    let released = false;
    const release = (aborted: boolean) => {
      if (released) return;
      released = true;
      activeTask.waiters = Math.max(0, activeTask.waiters - 1);
      if (aborted && activeTask.waiters === 0) {
        if (inFlight.get(key) === activeTask) inFlight.delete(key);
        activeTask.controller.abort(waiterSignal.reason);
      }
    };
    const onAbort = () => {
      release(true);
      reject(waiterSignal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (waiterSignal.aborted) {
      onAbort();
      return;
    }
    waiterSignal.addEventListener('abort', onAbort, { once: true });
    activeTask.promise.then(
      value => {
        waiterSignal.removeEventListener('abort', onAbort);
        if (!released) {
          release(false);
          resolve(value);
        }
      },
      error => {
        waiterSignal.removeEventListener('abort', onAbort);
        if (!released) {
          release(false);
          reject(error);
        }
      },
    );
  });
}

/** Bounded cache for static fine-surface point terrain lookups across a client lifetime. */
export class PointTerrainCache {
  private readonly points = new Map<string, PointTerrain>();
  private readonly descriptors = new Map<string, CachedDescriptor | 'unavailable'>();
  private readonly tiles = new Map<string, DataView>();
  private readonly inFlightDescriptors = new Map<string, InFlightTask<CachedDescriptor | 'unavailable'>>();
  private readonly inFlightTiles = new Map<string, InFlightTask<DataView | 'unavailable'>>();

  async read(
    baseUrl: string,
    fetchImpl: typeof fetch,
    build: PinnedBuild,
    point: GeoPoint,
    signalOrOptions?: AbortSignal | PointTerrainReadOptions,
  ): Promise<PointTerrain | null> {
    const callerSignal = signalOrOptions instanceof AbortSignal ? signalOrOptions : signalOrOptions?.signal;
    const rawTimeoutMs = signalOrOptions instanceof AbortSignal ? undefined : signalOrOptions?.timeoutMs;
    const deadlineMs = rawTimeoutMs !== undefined && Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0
      ? rawTimeoutMs
      : DEFAULT_TERRAIN_DEADLINE_MS;
    callerSignal?.throwIfAborted();
    const fine = build.manifest.surfaces.find(s => s.kind === 'fine');
    const native = build.manifest.surfaces.find(s => s.kind === 'native');
    const firstFrame = build.manifest.frames[0]?.id;
    if (!fine || !native || !firstFrame) return null;

    const surface = fine.terrain?.surface ?? null;
    const verticalDatum = fine.terrain?.verticalDatum ?? null;
    const wrappedLon = fine.grid.wrapLongitude ? normalizeLon(point.lon) : point.lon;
    const pointKey = `${build.manifest.buildId}:${fine.id}:${point.lat}:${wrappedLon}`;
    const cachedPoint = this.points.get(pointKey);
    if (cachedPoint) return lruSet(this.points, pointKey, cachedPoint, MAX_POINT_TERRAIN_ENTRIES);

    const outside: PointTerrain = {
      elevationM: null,
      status: 'outside-domain',
      interpolated: false,
      surfaceId: fine.id,
      surface,
      verticalDatum,
    };
    if (!withinGeographicBounds(point.lat, point.lon, build.manifest.descriptors.bounds)) {
      return lruSet(this.points, pointKey, outside, MAX_POINT_TERRAIN_ENTRIES);
    }

    const plan = planPreparedSample(fine.grid, prepareGridGeometry(fine.grid), point.lat, point.lon);
    if (!plan) return lruSet(this.points, pointKey, outside, MAX_POINT_TERRAIN_ENTRIES);

    const deadlineController = new AbortController();
    const timer = setTimeout(
      () => deadlineController.abort(new DOMException('Fine terrain deadline exceeded', 'TimeoutError')),
      deadlineMs,
    );
    const signal = callerSignal ? AbortSignal.any([callerSignal, deadlineController.signal]) : deadlineController.signal;

    try {
      const root = framePath(runRoot(baseUrl, build), firstFrame);
      let descriptor = this.descriptors.get(build.manifest.buildId);
      if (!descriptor) {
        descriptor = await coalescedFetch(
          this.inFlightDescriptors,
          build.manifest.buildId,
          async sharedSignal => {
            const rawDesc = await readBoundedBytes(fetchImpl, root, 'application/json', WIND_FRAME_LIMIT, sharedSignal);
            if (rawDesc === 'unavailable') {
              return lruSet(this.descriptors, build.manifest.buildId, 'unavailable', MAX_CACHED_DESCRIPTORS);
            }
            const parsed = parseWindFrame(rawDesc);
            if (parsed.frame !== firstFrame) throw new Error('Fine terrain frame descriptor mismatch');
            assertWindFrameLayout(parsed, { native: native.grid, fine: fine.grid });
            const fineTotal = windLayout(fine.grid.width, fine.grid.height, parsed.fineTileSize);
            const mask = decodeTileMask(parsed.fineMask, fineTotal.count);
            return lruSet(
              this.descriptors,
              build.manifest.buildId,
              {
                chunkBytes: fineTotal.chunkBytes,
                planar: planarChunks(parsed),
                mask,
              },
              MAX_CACHED_DESCRIPTORS,
            );
          },
          signal,
        );
      }
      if (descriptor === 'unavailable') return null;

      const { chunkBytes, planar, mask } = descriptor;
      const neededSlots = fineTerrainSlots(fine.grid, plan, mask);
      const tileMap = new Map<number, DataView>();
      await Promise.all(
        neededSlots.map(async slot => {
          const tileKey = `${build.manifest.buildId}:${slot}`;
          let view: DataView | 'unavailable' | undefined = this.tiles.get(tileKey);
          if (!view) {
            view = await coalescedFetch(
              this.inFlightTiles,
              tileKey,
              async sharedSignal => {
                const bytes = await readBoundedBytes(fetchImpl, frameChunkPath(root, 'fine', slot), 'application/octet-stream', chunkBytes, sharedSignal);
                if (bytes === 'unavailable') return 'unavailable';
                return lruSet(this.tiles, tileKey, createFineCompanionView(bytes, chunkBytes, planar), MAX_CACHED_FINE_TILES);
              },
              signal,
            );
          }
          if (view !== 'unavailable') tileMap.set(slot, view);
        }),
      );
      signal.throwIfAborted();

      const terrain = sampleFineTerrain(fine.grid, plan, mask, tileMap, validFineCell);
      if (terrain === 'invalid') throw new Error('Invalid fine terrain companion chunk');
      const evaluated = { ...terrain, surfaceId: fine.id, surface, verticalDatum };
      if (evaluated.status === 'valid' || evaluated.status === 'outside-domain') {
        return lruSet(this.points, pointKey, evaluated, MAX_POINT_TERRAIN_ENTRIES);
      }
      return evaluated;
    } finally {
      clearTimeout(timer);
      if (!deadlineController.signal.aborted) deadlineController.abort();
    }
  }
}
