/**
 * Precomputed 4-polar XC reach tiles (`0/0/0` overview + `5/x/y` detail) over `@av/client/xc`:
 * - Zero HTTP requests when scrubbing hours or toggling `Open / Triangle`, `Hour / Day`, or `Club / Sport / Comp / HG`.
 * - Progressive coarse-to-fine compositing bounded to 6 detail tiles under `PreparationBudget`, with 30 s `xc-not-ready` retry.
 */
import {
  ApiError,
  ForecastCapacityError,
  type ForecastRequestHandle,
  type ForecastRequestSpec,
  type PinnedBuild,
  type PreparationBudget,
  type PreparationLease
} from '@av/client';
import { fetchXcTile } from '@av/client/xc';
import { sampleXc, xcTileBytes } from '@av/client/xc-sample';
import { normalizeLon } from '@av/contracts/geometry';
import { XC_DETAIL_ZOOM, XC_OVERVIEW_ZOOM, xcTileAddr, xcTileBounds } from '@av/contracts/xc-file';
import { latLon, WORLD, type Box, type LatLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { clamp, HOUR_MS } from '@av/sky/math';
import type { Clock } from '../../clock.ts';
import type { Choice, Field, Run, XcOptions } from '../../feed.ts';
import { blank, preparing, ready, worstLack, type Blank, type Reading } from '../../reading.ts';
import { createFrameResolver, EVICTABLE_KINDS } from '../mapframe.ts';
import { isNoResponse } from '../network.ts';
import type { RequestCache } from '../requests.ts';
import type { Runs } from '../runs/index.ts';
import { prepareTile, solarDayIndices, type PreparedTile } from './eval.ts';

const MAX_OVERVIEW_TILES = 1;
const MAX_DETAIL_TILES = 6;
const MAX_DETAIL_CONCURRENCY = 2;
/** Mercator viewport span (deg) at or below which `z=5` detail tiles load (~zoom 5.5+). */
const DETAIL_MAX_SPAN_DEG = 45;
const DETAIL_SIDE = 1 << XC_DETAIL_ZOOM;

export interface XcServer {
  readonly baseUrl: string;
  readonly request: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  readonly budget: PreparationBudget;
  readonly now: () => number;
  readonly requestTimeoutMs: number;
  readonly evictCache?: () => void;
}
export interface XcTilesOptions {
  readonly server: XcServer;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly isOnline: () => boolean;
  readonly fetchTile?: typeof fetchXcTile;
}

/** Detail tile addresses (`(x << 8) | y` at `z=5`) overlapping Mercator `box`, closest to viewport center first. */
function visibleDetailAddrs(
  box: Box,
  available: ReadonlySet<number>
): { readonly wanted: readonly number[]; readonly truncated: boolean } {
  if (!available.size) return { wanted: [], truncated: false };
  const [x0, y0, x1, y1] = box;
  if (Math.min(x1 - x0, y1 - y0) / 1024 > DETAIL_MAX_SPAN_DEG) return { wanted: [], truncated: false };
  const tileUnits = WORLD / DETAIL_SIDE;
  const ty0 = clamp(Math.floor(y0 / tileUnits), 0, DETAIL_SIDE - 1);
  const ty1 = clamp(Math.floor(y1 / tileUnits), 0, DETAIL_SIDE - 1);
  const txStart = Math.floor(x0 / tileUnits);
  const txEnd = Math.min(txStart + DETAIL_SIDE - 1, Math.floor(x1 / tileUnits));
  const mid = latLon([(x0 + x1) / 2, (y0 + y1) / 2]);
  const cosLat = Math.max(0.15, Math.cos((mid.lat * Math.PI) / 180));
  const found: [number, number][] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let txRaw = txStart; txRaw <= txEnd; txRaw++) {
      const tx = ((txRaw % DETAIL_SIDE) + DETAIL_SIDE) % DETAIL_SIDE;
      const addr = (tx << 8) | ty;
      if (!available.has(addr)) continue;
      const [w, s, e, n] = xcTileBounds(XC_DETAIL_ZOOM, tx, ty);
      let dLon = normalizeLon((w + e) * 0.5 - mid.lon);
      if (dLon > 180) dLon -= 360;
      const dx = dLon * cosLat;
      const dy = (s + n) * 0.5 - mid.lat;
      found.push([addr, dx * dx + dy * dy]);
    }
  }
  const wanted = found
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, MAX_DETAIL_TILES)
    .map(([addr]) => addr);
  return { wanted, truncated: found.length > MAX_DETAIL_TILES };
}

interface FieldSpec {
  readonly from: Run;
  readonly overview: PreparedTile;
  readonly details: ReadonlyMap<number, PreparedTile>;
  readonly approximate: boolean;
  readonly frameId: string;
  readonly ms: number;
  readonly options: XcOptions;
}

function buildField({ from, overview, details, approximate, frameId, ms, options }: FieldSpec): Field {
  const sample = (x: number, y: number, needMeta: boolean) => {
    const point = latLon([x, y]);
    const lon = normalizeLon(point.lon);
    const src = details.get(xcTileAddr(point.lat, lon)) ?? overview;
    const time = options.window === 'day' ? solarDayIndices(src, lon, ms) : src.byFrame.get(frameId);
    return sampleXc(src, point.lat, lon, time, options.shape, src.tile.polars.indexOf(options.polar), needMeta);
  };
  return {
    from,
    approximate,
    approximateAt(x, y) {
      if (!approximate) return false;
      const { lat, lon } = latLon([x, y]);
      const addr = xcTileAddr(lat, normalizeLon(lon));
      return overview.detailSet.has(addr) && !details.has(addr);
    },
    at(x, y) {
      const s = sample(x, y, false);
      if (s.status === 'outside' || s.status === 'unavailable') return undefined;
      if (s.status !== 'valid' || s.km <= 0) return null;
      return s.km * 1000;
    },
    hazardAt: (x, y) => sample(x, y, false).status === 'hazard',
    bearingAt(x, y) {
      const s = sample(x, y, true);
      return s.status === 'valid' ? s.bearingDeg : null;
    },
    peakAt(x, y) {
      if (options.window !== 'day') return null;
      const s = sample(x, y, true);
      return s.status === 'valid' ? s.peakMs : null;
    }
  };
}

interface TileReq {
  readonly build: PinnedBuild;
  readonly isStored: boolean;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly kind: 'xc-overview' | 'xc-detail';
  readonly key: string;
  readonly max: number;
  readonly atOnce?: number;
  readonly repeat: () => unknown;
}

/** Minimum budget headroom needed to admit a scheduler request without stalling (`client-request-scheduler` reserves 16 KiB). */
const ADMIT_BYTES = 64 * 1024;
const isCapacity = (error: unknown): boolean => error instanceof ForecastCapacityError && error.code === 'capacity';
function evictXcRoom(server: XcServer, requests: RequestCache): void {
  requests.clearHidden(EVICTABLE_KINDS);
  server.evictCache?.();
}
/** Evicts unreferenced wind/request entries before scheduler admission and once on mid-stream capacity exhaustion. */
export async function withXcRoom<T>(
  server: XcServer,
  requests: RequestCache,
  priority: 'foreground' | 'background',
  signal: AbortSignal,
  load: () => Promise<T>
): Promise<T> {
  signal.throwIfAborted();
  if (!server.budget.canReserve(ADMIT_BYTES, priority)) evictXcRoom(server, requests);
  try {
    return await load();
  } catch (error) {
    if (signal.aborted || !isCapacity(error)) throw error;
    evictXcRoom(server, requests);
    signal.throwIfAborted();
    return load();
  }
}

function reserveTile(
  server: XcServer,
  requests: RequestCache,
  bytes: number,
  priority: 'foreground' | 'background'
): PreparationLease | null {
  const first = server.budget.reserve('xc-tiles', bytes, priority);
  if (first) return first;
  evictXcRoom(server, requests);
  return server.budget.reserve('xc-tiles', bytes, priority);
}

function tileFieldKey(
  buildId: string,
  details: ReadonlyMap<number, PreparedTile>,
  approximate: boolean,
  options: XcOptions,
  frameId: string,
  ms: number
): string {
  const timeKey = options.window === 'day' ? `d:${Math.floor(ms / HOUR_MS)}` : `h:${frameId}`;
  const keys = [...details.keys()].sort((a, b) => a - b).join(',');
  return [buildId, keys, approximate ? 1 : 0, options.shape, options.window, options.polar, timeKey].join('|');
}

interface TileLoader {
  readonly server: XcServer;
  readonly requests: RequestCache;
  readonly isOnline: () => boolean;
  readonly fetchTile: typeof fetchXcTile;
  readonly clientOpts: Pick<XcServer, 'baseUrl' | 'request' | 'now' | 'requestTimeoutMs'>;
  /** Minimum detail tile size that failed memory reservation per `buildId`, to skip redundant sibling fetches/inflates. */
  readonly cappedBytes: Map<string, number>;
}

function hasDetailRoom(
  { server, requests, cappedBytes }: Pick<TileLoader, 'server' | 'requests' | 'cappedBytes'>,
  buildId: string
): boolean {
  const minBytes = cappedBytes.get(buildId);
  if (minBytes === undefined || server.budget.canReserve(minBytes, 'background')) return true;
  evictXcRoom(server, requests);
  return server.budget.canReserve(minBytes, 'background');
}

function recordDetailCap(cappedBytes: Map<string, number>, buildId: string, bytes: number): void {
  if (cappedBytes.size >= 4 && !cappedBytes.has(buildId)) cappedBytes.clear();
  const prev = cappedBytes.get(buildId);
  if (prev === undefined || bytes < prev) cappedBytes.set(buildId, bytes);
}

function releaseCappedDetails(
  { server, requests, cappedBytes }: Pick<TileLoader, 'server' | 'requests' | 'cappedBytes'>,
  buildId: string
): void {
  const minBytes = cappedBytes.get(buildId);
  if (minBytes === undefined || !server.budget.canReserve(minBytes, 'background')) return;
  cappedBytes.delete(buildId);
  for (const [key, tile] of requests.held<PreparedTile | null>('xc-detail')) {
    if (tile === null && key.startsWith(`${buildId}|`)) requests.forget('xc-detail', key);
  }
}

function xcLoadFailure(error: unknown, isStored: boolean): Blank | null {
  if (error instanceof ApiError && error.status === 404) {
    if (error.code === 'xc-not-ready') return preparing();
    if (error.code === 'no-xc') return blank('outside');
    if (error.code === 'device-miss') return blank('offline');
  }
  return isStored && isNoResponse(error) ? blank('offline') : null;
}

async function loadXcTile(
  loader: TileLoader,
  { build, isStored, z, x, y, kind }: Pick<TileReq, 'build' | 'isStored' | 'z' | 'x' | 'y' | 'kind'>,
  signal: AbortSignal
): Promise<PreparedTile | null | Blank> {
  const { server, requests, isOnline, fetchTile, clientOpts, cappedBytes } = loader;
  if (!isStored && !isOnline()) return blank('offline');
  const priority = kind === 'xc-overview' ? 'foreground' : 'background';
  const { buildId } = build.manifest;
  if (kind === 'xc-detail' && !hasDetailRoom(loader, buildId)) return null;
  try {
    const tile = await withXcRoom(server, requests, priority, signal, () =>
      fetchTile(clientOpts, build, { z, x, y, priority, signal })
    );
    signal.throwIfAborted();
    const bytes = xcTileBytes(tile);
    const lease = reserveTile(server, requests, bytes, priority);
    if (lease) return prepareTile(tile, build, lease);
    if (kind === 'xc-detail') {
      recordDetailCap(cappedBytes, buildId, bytes);
      return null;
    }
    return blank('failed');
  } catch (error) {
    if (signal.aborted) throw error;
    const mapped = xcLoadFailure(error, isStored);
    if (mapped) return mapped;
    throw error;
  }
}

export function createXcTiles({ server, requests, runs, clockOf, isOnline, fetchTile = fetchXcTile }: XcTilesOptions) {
  const { viewAt } = createFrameResolver({ runs, clockOf });
  const clientOpts = {
    baseUrl: server.baseUrl,
    request: server.request,
    now: server.now,
    requestTimeoutMs: server.requestTimeoutMs
  };
  const loader: TileLoader = { server, requests, isOnline, fetchTile, clientOpts, cappedBytes: new Map() };
  const fields = new Cache<string, Field>(24);

  const readTile = (req: TileReq): Reading<PreparedTile | null> =>
    requests.read<PreparedTile | null>(req.kind, req.key, signal => loadXcTile(loader, req, signal), {
      max: req.max,
      ...(req.atOnce !== undefined ? { atOnce: req.atOnce } : {}),
      repeat: req.repeat,
      release: tile => {
        tile?.lease.release();
        fields.clear();
      }
    });

  const read = (options: XcOptions, ms: number, box: Box, choice: Choice): Reading<Field> => {
    const seen = viewAt(box, ms, choice);
    if (seen.state !== 'ready') return seen;
    const { frame } = seen.value;
    const { build, isStored } = frame.run;
    const { buildId } = build.manifest;
    const repeat = () => read(options, ms, box, choice);

    const ovReading = readTile({
      build,
      isStored,
      z: XC_OVERVIEW_ZOOM,
      x: 0,
      y: 0,
      kind: 'xc-overview',
      key: buildId,
      max: MAX_OVERVIEW_TILES,
      repeat
    });
    if (ovReading.state !== 'ready') return ovReading;
    const overview = ovReading.value;
    if (!overview) return blank('failed');

    const { wanted, truncated } = visibleDetailAddrs(box, overview.detailSet);
    releaseCappedDetails(loader, buildId);
    const details = new Map<number, PreparedTile>();
    const lacks: (Reading<never> | null)[] = [];
    for (const addr of wanted) {
      const r = readTile({
        build,
        isStored,
        z: XC_DETAIL_ZOOM,
        x: addr >> 8,
        y: addr & 255,
        kind: 'xc-detail',
        key: `${buildId}|${addr}`,
        max: MAX_DETAIL_TILES,
        atOnce: MAX_DETAIL_CONCURRENCY,
        repeat
      });
      if (r.state === 'ready') {
        if (r.value) details.set(addr, r.value);
      } else lacks.push(r);
    }
    const approximate = truncated || (wanted.length > 0 && details.size < wanted.length);
    const frameId = frame.moment.now.id;
    const fieldKey = tileFieldKey(buildId, details, approximate, options, frameId, ms);
    const field = fields.of(fieldKey, () =>
      buildField({ from: frame.run, overview, details, approximate, frameId, ms, options })
    );
    return ready(field, worstLack(lacks));
  };
  return read;
}
