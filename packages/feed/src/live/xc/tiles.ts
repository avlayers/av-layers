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
  type PreparationBudget,
  type PreparationLease
} from '@av/client';
import { fetchXcTile, XcTileCapacityError } from '@av/client/xc';
import { sampleXc, xcDaySpanKey, xcTileBytes } from '@av/client/xc-sample';
import { normalizeLon } from '@av/contracts/geometry';
import { solarDayAt, xcDayIndex, type XcDay } from '@av/contracts/xc-day';
import { XC_DETAIL_ZOOM, XC_OVERVIEW_ZOOM } from '@av/contracts/xc-file';
import { UNITS_PER_DEGREE, latLon, WORLD, type Box, type LatLon } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { clamp } from '@av/air/math';
import type { Clock } from '../../clock.ts';
import type { Choice, Field, Run, XcOptions } from '../../feed.ts';
import { blank, preparing, ready, worstLack, type Blank, type Reading } from '../../reading.ts';
import { createFrameResolver, EVICTABLE_KINDS } from '../mapframe.ts';
import { isNoResponse } from '../network.ts';
import type { RequestCache } from '../requests.ts';
import type { LiveRun, Runs } from '../runs/index.ts';
import { prepareTile, solarDayIndices, type PreparedTile } from './eval.ts';

const MAX_OVERVIEW_TILES = 1;
const MAX_DETAIL_TILES = 6;
const MAX_DETAIL_CONCURRENCY = 2;
/** Mercator viewport span (deg) at or below which `z=5` detail tiles load (~zoom 5.5+). */
const DETAIL_MAX_SPAN_DEG = 45;
const DETAIL_SIDE = 1 << XC_DETAIL_ZOOM;
const DETAIL_MASK = DETAIL_SIDE - 1;
const DETAIL_UNIT = WORLD / DETAIL_SIDE;
const rowAt = (y: number) => clamp(Math.floor(y / DETAIL_UNIT), 0, DETAIL_MASK);
const addrAt = (x: number, y: number): number => ((Math.floor(x / DETAIL_UNIT) & DETAIL_MASK) << 8) | rowAt(y);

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
  [x0, y0, x1, y1]: Box,
  available: ReadonlySet<number>
): readonly [addr: number, distanceSquared: number][] {
  if (!available.size || Math.min(x1 - x0, y1 - y0) / UNITS_PER_DEGREE > DETAIL_MAX_SPAN_DEG) return [];
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const ty0 = rowAt(y0);
  const ty1 = rowAt(y1);
  const tx0 = Math.floor(x0 / DETAIL_UNIT);
  const tx1 = Math.min(tx0 + DETAIL_MASK, Math.floor(x1 / DETAIL_UNIT));
  const found: [number, number][] = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let txRaw = tx0; txRaw <= tx1; txRaw++) {
      const addr = ((txRaw & DETAIL_MASK) << 8) | ty;
      if (available.has(addr))
        found.push([addr, ((txRaw + 0.5) * DETAIL_UNIT - mx) ** 2 + ((ty + 0.5) * DETAIL_UNIT - my) ** 2]);
    }
  }
  return found.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

interface FieldSpec {
  readonly from: Run;
  readonly overview: PreparedTile;
  readonly details: ReadonlyMap<number, PreparedTile>;
  readonly approximate: boolean;
  readonly frameId: string;
  readonly day: XcDay;
  readonly options: XcOptions;
}

function buildField({ from, overview, details, approximate, frameId, day, options }: FieldSpec): Field {
  const sample = (x: number, y: number, needMeta: boolean) => {
    const point = latLon([x, y]);
    const lon = normalizeLon(point.lon);
    const src = details.get(addrAt(x, y)) ?? overview;
    const time = options.window === 'day' ? solarDayIndices(src, lon, day) : src.byFrame.get(frameId);
    return sampleXc(src, point.lat, lon, time, options.shape, src.tile.polars.indexOf(options.polar), needMeta);
  };
  return {
    from,
    approximate,
    approximateAt(x, y) {
      if (!approximate) return false;
      const addr = addrAt(x, y);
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

/** Minimum budget headroom needed to admit a scheduler request without stalling (`client-request-scheduler` reserves 16 KiB). */
const ADMIT_BYTES = 64 * 1024;
const isCapacity = (error: unknown): boolean => error instanceof ForecastCapacityError && error.code === 'capacity';
function evictXcRoom(server: XcServer, requests: RequestCache, keepDetails = false): void {
  requests.clearHidden(keepDetails ? EVICTABLE_KINDS.filter(kind => kind !== 'xc-detail') : EVICTABLE_KINDS);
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

/**
 * Moments to pick the run by, best first: one in the chosen day at the middle of the box, so that the run has this day there, then one that
 * a run can have when it starts or ends within that day.
 */
function momentsOf(day: XcDay, ms: number, [x0, y0, x1, y1]: Box): readonly [number, number] {
  const zone = Math.round(normalizeLon(latLon([(x0 + x1) / 2, (y0 + y1) / 2]).lon) / 15);
  const { startMs, noonMs, endMs } = solarDayAt(zone * 15, xcDayIndex(zone, day));
  return ms >= startMs && ms < endMs ? [ms, noonMs] : [noonMs, ms];
}

function tileFieldKey(buildId: string, { details, approximate, options, frameId, day }: FieldSpec, box: Box): string {
  const timeKey =
    options.window === 'day'
      ? xcDaySpanKey(box[0] / UNITS_PER_DEGREE - 180, box[2] / UNITS_PER_DEGREE - 180, day)
      : `h:${frameId}`;
  return [buildId, [...details.keys()].sort(), approximate, options.shape, options.window, options.polar, timeKey].join(
    '|'
  );
}

/** A refused detail records its own size. Zero denotes a sibling whose fetch was skipped. */
type TileAnswer = PreparedTile | number;

function release(requests: RequestCache, lease: PreparationLease | null) {
  if (!lease) return;
  lease.release();
  // An aborted decode has no answer to notify the map that a refused detail now fits.
  requests.notify();
}

/** Reclaim only what a known refusal needs, and only if enough can be freed. */
function makeDetailRoom({ server: { budget }, requests }: XcTilesOptions, bytes: number) {
  let missing = budget.used + bytes - budget.backgroundLimit;
  if (missing <= 0) return;
  const victims = [];
  for (const [key, tile] of requests.held<TileAnswer>('xc-detail', true)) {
    if (typeof tile === 'number') continue;
    victims.push(key);
    missing -= tile.lease.bytes;
    if (missing <= 0) {
      for (const victim of victims) requests.forget('xc-detail', victim);
      return;
    }
  }
}

async function loadXcTile(
  config: XcTilesOptions,
  { build, isStored }: LiveRun,
  addr: number | undefined,
  signal: AbortSignal
): Promise<TileAnswer | Blank> {
  const { server, requests, isOnline, fetchTile = fetchXcTile } = config;
  const { budget } = server;
  if (!isStored && !isOnline()) return blank('offline');
  const detail = addr !== undefined;
  const priority = detail ? 'background' : 'foreground';
  const z = detail ? XC_DETAIL_ZOOM : XC_OVERVIEW_ZOOM;
  const packed = addr ?? 0;
  let held: PreparationLease | null = null;
  const reserve = (bytes: number) => {
    if (!budget.canReserve(bytes, priority)) {
      evictXcRoom(server, requests, detail);
      if (detail) makeDetailRoom(config, bytes);
    }
    held = budget.reserve('xc-tiles', bytes, priority);
    return !!held;
  };
  try {
    const tile = await withXcRoom(server, requests, priority, signal, () =>
      fetchTile(server, build, { z, x: packed >> 8, y: packed & 255, priority, signal, reserve })
    );
    signal.throwIfAborted();
    /* A caller can also supply already decoded tiles. */
    if (!held) {
      const bytes = xcTileBytes(tile);
      if (!reserve(bytes)) throw new XcTileCapacityError(bytes);
    }
    return prepareTile(tile, build, held!);
  } catch (error) {
    release(requests, held);
    if (signal.aborted) throw error;
    if (error instanceof XcTileCapacityError) return detail ? error.bytes : blank('failed');
    if (error instanceof ApiError && error.status === 404) {
      if (error.code === 'xc-not-ready') return preparing();
      if (error.code === 'no-xc') return blank('outside');
      if (error.code === 'device-miss') return blank('offline');
    }
    if (isStored && isNoResponse(error)) return blank('offline');
    throw error;
  }
}

export function createXcTiles(config: XcTilesOptions) {
  const { requests, isOnline } = config;
  const fits = (bytes: number) => config.server.budget.canReserve(bytes, 'background');
  const { viewAt } = createFrameResolver(config);
  const fields = new Cache<string, Field>(24);
  // A queued retry can outlive the draw that requested it. Another sibling's refusal must not silence it.
  const retries = new Cache<string, boolean>(MAX_DETAIL_TILES);

  const read = (options: XcOptions, ms: number, box: Box, choice: Choice, day: XcDay): Reading<Field> => {
    const [first, second] = options.window === 'day' ? momentsOf(day, ms, box) : [ms, ms];
    let seen = viewAt(box, first, choice);
    if (second !== first && seen.state === 'blank' && seen.why === 'outside') seen = viewAt(box, second, choice);
    if (seen.state !== 'ready') return seen;
    const { frame } = seen.value;
    const { buildId } = frame.run.build.manifest;
    const repeat = () => read(options, ms, box, choice, day);
    const readTile = (key: string, addr?: number): Reading<TileAnswer> => {
      const detail = addr !== undefined;
      return requests.read<TileAnswer>(
        detail ? 'xc-detail' : 'xc-overview',
        key,
        async signal => {
          if (detail && !retries.get(key) && blocked()) return 0;
          return loadXcTile(config, frame.run, addr, signal);
        },
        {
          max: detail ? MAX_DETAIL_TILES : MAX_OVERVIEW_TILES,
          atOnce: detail ? MAX_DETAIL_CONCURRENCY : 0,
          repeat,
          release: tile => {
            if (typeof tile !== 'number') release(requests, tile.lease);
            fields.clear();
          }
        }
      );
    };
    const ovReading = readTile(buildId);
    if (ovReading.state !== 'ready') return ovReading;
    const overview = ovReading.value;
    if (typeof overview === 'number') return blank('failed');

    const visible = visibleDetailAddrs(box, overview.detailSet);
    const wanted = visible.slice(0, MAX_DETAIL_TILES);
    const keys = wanted.map(([addr]) => `${buildId}|${addr}`);
    const blocked = () =>
      requests
        .held<TileAnswer>('xc-detail')
        .some(([key, tile]) => typeof tile === 'number' && tile && keys.includes(key));
    let refused = Infinity;
    const details = new Map<number, PreparedTile>();
    const lacks: (Reading<never> | null)[] = [];
    for (const [i, [addr]] of wanted.entries()) {
      const key = keys[i]!;
      const r = readTile(key, addr);
      if (r.state !== 'ready') lacks.push(r);
      else if (typeof r.value !== 'number') details.set(addr, r.value);
      else if (!requests.isVisible) continue;
      else if (r.value && !fits(r.value)) refused = Math.min(refused, r.value);
      else if (r.value || (!blocked() && fits(ADMIT_BYTES))) {
        retries.put(key, true);
        requests.forget('xc-detail', key);
      }
    }
    if (refused < Infinity)
      requests.afterDraw(() => {
        if (frame.run.isStored || isOnline()) makeDetailRoom(config, refused);
      });
    const approximate = details.size < visible.length;
    const frameId = frame.moment.now.id;
    const spec: FieldSpec = { from: frame.run, overview, details, approximate, frameId, day, options };
    // Keep evicted tiles out of the lexical scope retained by repeat and load.
    const field = fields.of(tileFieldKey(buildId, spec, box), buildField.bind(null, spec));
    return ready(field, worstLack(lacks));
  };
  return read;
}
