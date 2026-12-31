import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { MIN_LAUNCH_ALT_M, MAX_LAUNCH_ALT_M } from '@av/contracts/route-limits';
import { MIN_SOLVER_SPEED_KMH, MAX_SOLVER_SPEED_KMH } from '@av/contracts/xc-polars';
import { sha256Hex, type ForecastSurfaceV5, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import { ESTIMATE_DEADLINE_MS } from '@av/contracts/format';
import { prepareGridGeometry, withinGeographicBounds } from '@av/contracts/geometry';
import { renderedFrames } from '@av/contracts/publication';
import { InvalidRouteWeather } from '@av/contracts/route-weather';
import { WIND_SPAN_MAX_BYTES } from '@av/contracts/wind-data';
import { DEFAULT_XC_POLAR, isXcPolar } from '@av/contracts/layers';
import { XC_POLAR_SPEEDS_KMH } from '@av/contracts/xc-file';
import {
  MAX_XC_RESPONSE_BYTES, XC_QUERY_MODES, cleanOriginName,
  type RouteEstimateResponse, type XcQueryMode
} from '@av/contracts/xc-route';
import { solarPosition } from '@av/solar';
import pLimit from 'p-limit';
import {
  AIRSPACE_TILE_ZOOM, airspaceTileKeys, airspaceTilesAround, buildMapDataXcLattice, xcHazardInputs, createXcAirspaceIndex, decodeAirspaceMvtTile,
  resolveXcPolar, runBounded, searchRadiusM, selectSolarDateFrames, selectSolarDayFrames, suggestXcRoutes,
  type ChunkSpan, type DecodedAirspaceTile, type MapDataChunkProvider, type XcAirspaceIndex, type XcFrameMeta
} from '@av/xc';
import { cached, canonicalRequest, finish, mapCacheRepresentation, taggedJson } from './http';
import { fail } from './problem';
import { requireMapData } from './publication';
import { ByteCache, countCacheHit, edgeCache, ISOLATE_CACHE_BUDGETS, MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, readBoundedStream, reserveAllocation, reserveLatticeAllocation, ResourceLimitError, waitFor, type WaitContext } from './resources';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';
import { PrunedRouteWeather, routeWeather } from './xc-weather';
import { estimateSeries } from './xc-series';
import { windFrame, windSpanRanges, windSpans } from './wind-data';

const FRAME_CONCURRENCY = 2, FIELD_CONCURRENCY = 2, BATCH_CONCURRENCY = 2, AIRSPACE_CONCURRENCY = 6;
const MAX_BATCH_GAP_BYTES = 512 * 1024;
/** Estimates one isolate builds at a time. A solve computes without yielding, so more would only hold memory. */
const MAX_ESTIMATES = 4;
/** Solver checkpoints. The clock stands still while a Worker computes, so this ends a long solve. The longest measured solve takes 36,900. */
const MAX_SOLVE_STEPS = 40_000;
const BARE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_ISO_TIME_RE = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(Z|([+-])(\d{2}):(\d{2}))$/;
const STRICT_DECIMAL_RE = /^[+-]?\d+(?:\.\d+)?$/;

const AIRSPACE_RULE_VERSION = 'v5';
const AIRSPACE_TTL_MS = HOUR_MS;
const AIRSPACE_TILE_LIMIT = 512 * 1024;
const AIRSPACE_INDEX_BYTES = (1 << (AIRSPACE_TILE_ZOOM * 2)) >>> 3;
const airIdxCache = new ByteCache<string, Uint8Array>(4, ISOLATE_CACHE_BUDGETS.airspaceIndex);
const airTileCache = new ByteCache<string, DecodedAirspaceTile>(128, ISOLATE_CACHE_BUDGETS.airspaceTiles);
const airKeyCache = new Map<string, string>();

type AirspaceLoadResult =
  | { readonly status: 'complete'; readonly index?: XcAirspaceIndex; readonly bytes: number }
  | { readonly status: 'unavailable' };

function normalizeAirspaceUrl(raw?: string): string | undefined {
  const t = raw?.trim();
  if (!t) return;
  try {
    const u = new URL(t);
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.href.replace(/\/+$/, '');
  } catch {
    return t.replace(/\/+$/, '') || t;
  }
}

async function airspaceRepresentation(url?: string): Promise<string> {
  if (!url) return 'none';
  let h = airKeyCache.get(url);
  if (h) return h;
  h = (await sha256Hex(new TextEncoder().encode(`${AIRSPACE_RULE_VERSION}\0${url}`))).slice(0, 16);
  if (airKeyCache.size >= 16) airKeyCache.clear();
  airKeyCache.set(url, h);
  return h;
}

/** Memory of a decoded tile, about 15 % low. */
function tileBytes(tile: DecodedAirspaceTile): number {
  let bytes = 128 + tile.polys.length * 320 + tile.offsets.byteLength + tile.indices.byteLength;
  for (const poly of tile.polys) for (const ring of poly.rings) bytes += 168 + ring.pts.byteLength + (ring.boxes.length > 4 ? 200 + ring.boxes.byteLength : 0);
  return bytes;
}

function packAirspaceIndex(keys: Iterable<number>): Uint8Array {
  const bits = new Uint8Array(AIRSPACE_INDEX_BYTES);
  for (const key of keys) bits[key >>> 3]! |= 1 << (key & 7);
  return bits;
}

async function loadWindowAirspace(
  base: string,
  airspaceRep: string,
  tilesInWindow: ReturnType<typeof airspaceTilesAround>,
  signal: AbortSignal,
  ctx: WaitContext & { limitIO: NonNullable<WaitContext['limitIO']> },
  controlled?: RouteEstimateResponse['controlled']
): Promise<AirspaceLoadResult> {
  const { limitIO } = ctx;
  const useStorageCache = Boolean(edgeCache() && ctx.cacheOrigin && ctx.responseCacheEnabled !== false);
  const fetchBytes = async (path: string, limit: number, sig: AbortSignal): Promise<Uint8Array> => {
    sig.throwIfAborted();
    const res = await fetch(`${base}/${path}`, { signal: sig });
    // Content-Length describes the wire bytes. Only an unencoded body has the same decoded length.
    const declared = res.headers.has('content-encoding') ? null : res.headers.get('content-length');
    const size = declared === null ? limit : Number(declared);
    if (res.status !== 200 || !res.body || !Number.isSafeInteger(size) || size <= 0 || size > limit) {
      void res.body?.cancel().catch(() => {});
      throw new Error('Missing airspace');
    }
    return readBoundedStream(res.body, size, undefined, { signal: sig, exactLength: declared !== null, allowView: true });
  };
  try {
    let present = airIdxCache.get(airspaceRep);
    if (present) {
      countCacheHit(ctx);
    } else {
      const idxKey = `airspace-idx:${airspaceRep}`;
      const loaded = await limitIO(async () => {
        if (useStorageCache) {
          const stored = await matchStorageBytes(idxKey, AIRSPACE_INDEX_BYTES, ctx, signal);
          if (stored && stored.bytes.byteLength === AIRSPACE_INDEX_BYTES) {
            countCacheHit(ctx);
            return { bytes: stored.bytes, until: stored.until, cached: true };
          }
        }
        return { bytes: await fetchBytes('tiles.json', AIRSPACE_TILE_LIMIT, signal), until: Date.now() + AIRSPACE_TTL_MS, cached: false };
      });
      present = loaded.cached ? loaded.bytes : packAirspaceIndex(airspaceTileKeys(new TextDecoder().decode(loaded.bytes)));
      airIdxCache.set(airspaceRep, present, AIRSPACE_INDEX_BYTES + 64, loaded.until);
      if (!loaded.cached && useStorageCache) ctx.waitUntil(storeStorageBytes(idxKey, { bytes: present, until: loaded.until }, ctx));
    }
    const wanted = tilesInWindow.filter(t => (present[t.key >>> 3]! & (1 << (t.key & 7))) !== 0);
    const tiles = new Map<number, DecodedAirspaceTile>();
    await runBounded(wanted, AIRSPACE_CONCURRENCY, signal, async (t, sig) => {
      const cacheKey = `${airspaceRep}:${t.key}`;
      let tile = airTileCache.get(cacheKey);
      if (tile) {
        countCacheHit(ctx);
        tiles.set(t.key, tile);
        return;
      }
      const storageKey = `airspace-tile:${airspaceRep}:${t.key}`;
      const loaded = await limitIO(async () => {
        if (useStorageCache) {
          const stored = await matchStorageBytes(storageKey, AIRSPACE_TILE_LIMIT, ctx, sig);
          if (stored) {
            countCacheHit(ctx);
            return { bytes: stored.bytes, until: stored.until, cached: true };
          }
        }
        return { bytes: await fetchBytes(`${AIRSPACE_TILE_ZOOM}/${t.x}/${t.y}.pbf`, AIRSPACE_TILE_LIMIT, sig), until: Date.now() + AIRSPACE_TTL_MS, cached: false };
      });
      tile = decodeAirspaceMvtTile(loaded.bytes);
      airTileCache.set(cacheKey, tile, tileBytes(tile), loaded.until);
      if (!loaded.cached && useStorageCache) ctx.waitUntil(storeStorageBytes(storageKey, { bytes: loaded.bytes, until: loaded.until }, ctx));
      tiles.set(t.key, tile);
    });
    return { status: 'complete', index: tiles.size ? createXcAirspaceIndex(tiles, controlled) : undefined, bytes: [...tiles.values()].reduce((sum, tile) => sum + tileBytes(tile), 0) };
  } catch {
    signal.throwIfAborted();
    return { status: 'unavailable' };
  }
}

interface EstimatePlace { until: number; releaseLattice?: () => void; releaseAirspace?: () => void; releaseSolve?: () => void }
const estimates = new Set<EstimatePlace>();
function leaveEstimate(place: EstimatePlace): void {
  estimates.delete(place);
  place.releaseSolve?.();
  place.releaseAirspace?.();
  place.releaseLattice?.();
}
/** A place among `MAX_ESTIMATES`. It lapses with its memory if the platform ends the request before it leaves. */
function enterEstimate(): EstimatePlace {
  const now = Date.now();
  for (const place of estimates) if (place.until <= now) leaveEstimate(place);
  if (estimates.size >= MAX_ESTIMATES) throw new ResourceLimitError('Too many route estimates');
  const place = { until: now + 2 * ESTIMATE_DEADLINE_MS };
  estimates.add(place);
  return place;
}

type EstimateLimiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
/** Counts every new estimate of a Cloudflare location under one key. A limiter fault lets the estimate through. */
async function chargeEstimate(total: EstimateLimiter, signal: AbortSignal): Promise<void> {
  let allowed = { success: true };
  try {
    allowed = await waitFor(total.limit({ key: 'all' }), signal);
  } catch (error) {
    signal.throwIfAborted();
    console.error('Estimate rate limiter failed', String(error));
  }
  if (!allowed.success) fail(429, 'rate-limit-exceeded', 'Route estimate rate exceeded');
}

type Entry = StoredModelPointer['retained'][number];

function numParam(url: URL, key: string, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  const val = raw !== null && STRICT_DECIMAL_RE.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(val) || val < min || val > max) {
    fail(400, 'invalid-parameter', `${raw === null ? 'Missing' : 'Invalid'} ${key}`);
  }
  return val;
}

const cleanCoord = (n: number, digits: number): number => {
  const rounded = Number(n.toFixed(digits));
  return Object.is(rounded, -0) ? 0 : rounded;
};

function attachOriginName(est: RouteEstimateResponse, name: string): RouteEstimateResponse {
  const named = (routes: RouteEstimateResponse['routes']) => routes.map(r => ({
    ...r,
    turnpoints: r.turnpoints.map((tp, i) =>
      !i || (r.closed && i === r.turnpoints.length - 1) ? { ...tp, name } : tp
    )
  }));
  return {
    ...est,
    origin: { ...est.origin, name },
    routes: named(est.routes),
    ...(est.alternatives && { alternatives: named(est.alternatives) })
  };
}

/** Returns all eligible solar-day frames plus one trailing interval frame around `(lat, lon)`, or `[]` at night. */
function selectDaylightKeyframes(dayFrames: readonly XcFrameMeta[], lat: number, lon: number, preferredStartMs: number | null): XcFrameMeta[] {
  let first = -1, last = -1, ok = false;
  for (let i = 0; i < dayFrames.length; i++) {
    const ms = dayFrames[i]!.validMs;
    if (solarPosition(lat, lon, ms).isDaylight) {
      if (first < 0) first = i;
      last = i;
      if (preferredStartMs === null || ms >= preferredStartMs) ok = true;
    }
  }
  if (!ok || first < 0) return [];
  let start = preferredStartMs === null ? first : dayFrames.findIndex(f => f.validMs >= preferredStartMs);
  if (preferredStartMs !== null && start > first && dayFrames[start]!.validMs > preferredStartMs) start--;
  return dayFrames.slice(Math.max(start, first), last + 2);
}

/** Coalesces ascending same-page `ChunkSpan`s within `MAX_BATCH_GAP_BYTES` and `WIND_SPAN_MAX_BYTES`. */
export function batchPageSpans(spans: readonly ChunkSpan[], chunkBytes: number): ChunkSpan[][] {
  return windSpanRanges(spans, chunkBytes, { maxRangeBytes: WIND_SPAN_MAX_BYTES, maxGapBytes: MAX_BATCH_GAP_BYTES }).map(group => group.spans);
}

/**
 * `GET /v1/models/:model/runs/:buildId/route-estimate`: camera-invariant XC task suggestion (`fai`, `flat`, `oar`, `open`)
 * centered on `(lat, lon)` for the local solar day containing `time`.
 */
export async function serveRouteEstimate(
  req: Request,
  bucket: R2Bucket,
  ctx: WaitContext,
  m: ManifestV5,
  entry: Entry,
  url: URL,
  airspaceUrl?: string,
  copies: { series?: boolean; weather?: boolean } = {},
  total?: EstimateLimiter
): Promise<Response> {
  const rawLat = numParam(url, 'lat', -90, 90), rawLon = numParam(url, 'lon', -180, 180);
  const lat = cleanCoord(rawLat, 4);
  const rawCleanLon = cleanCoord(rawLon, 4);
  const lon = rawCleanLon === 180 ? -180 : rawCleanLon;
  const native = m.surfaces.find((s): s is ForecastSurfaceV5 => s.kind === 'native');
  const fine = m.surfaces.find((s): s is ForecastSurfaceV5 => s.kind === 'fine') ?? native;
  if (!native || !fine) fail(404, 'not-found', 'Build has no sample grid');

  const frames: XcFrameMeta[] = renderedFrames(m).map(f => ({ id: f.id, validTime: f.validTime, validMs: Date.parse(f.validTime) }));
  if (!frames.length) fail(409, 'product-unavailable', 'Build has no mapped frames');

  const polarRaw = url.searchParams.get('polar');
  const polarId = polarRaw !== null
    ? (isXcPolar(polarRaw) ? polarRaw : fail(400, 'invalid-parameter', 'Invalid polar'))
    : undefined;
  const speed = url.searchParams.has('speed')
    ? Math.round(numParam(url, 'speed', MIN_SOLVER_SPEED_KMH, MAX_SOLVER_SPEED_KMH))
    : XC_POLAR_SPEEDS_KMH[polarId ?? DEFAULT_XC_POLAR];
  const resolvedPolar = resolveXcPolar(polarId, speed);

  const mode = (url.searchParams.get('mode') ?? 'auto') as XcQueryMode;
  if (!(XC_QUERY_MODES as readonly string[]).includes(mode)) fail(400, 'invalid-parameter', 'Invalid mode');
  const controlled = url.searchParams.get('controlled') === 'include' ? 'include' : undefined;
  const name = cleanOriginName(url.searchParams.get('name'));
  const ground = url.searchParams.has('ground') ? Math.round(numParam(url, 'ground', MIN_LAUNCH_ALT_M, MAX_LAUNCH_ALT_M)) : undefined;

  const hasTimeParam = url.searchParams.has('time');
  const rawTimeParam = url.searchParams.get('time');
  let bareDate: string | null = null;
  let refMs = 0;
  let preferredStartMs: number | null = null;
  if (hasTimeParam) {
    const trimmed = rawTimeParam?.trim() ?? '';
    if (!trimmed) fail(400, 'invalid-parameter', 'Invalid time');
    const matchedFrame = frames.find(f => f.id === trimmed);
    if (matchedFrame) {
      refMs = matchedFrame.validMs;
      preferredStartMs = matchedFrame.validMs;
    } else if (BARE_DATE_RE.test(trimmed)) {
      const utcMidnight = Date.parse(`${trimmed}T00:00:00.000Z`);
      if (!Number.isFinite(utcMidnight) || new Date(utcMidnight).toISOString().slice(0, 10) !== trimmed) {
        fail(400, 'invalid-parameter', 'Invalid time');
      }
      bareDate = trimmed;
    } else {
      const iso = STRICT_ISO_TIME_RE.exec(trimmed);
      if (!iso) fail(400, 'invalid-parameter', 'Invalid time');
      const parsed = Date.parse(trimmed);
      const offsetMs = iso[2] === 'Z' ? 0 : (iso[3] === '+' ? 1 : -1) * (Number(iso[4]) * 60 + Number(iso[5])) * MINUTE_MS;
      if (!Number.isFinite(parsed) || (iso[2] !== 'Z' && (Number(iso[4]) > 23 || Number(iso[5]) > 59))
        || new Date(parsed + offsetMs).toISOString().slice(0, 10) !== iso[1]) {
        fail(400, 'invalid-parameter', 'Invalid time');
      }
      refMs = parsed;
      preferredStartMs = parsed;
    }
  } else {
    refMs = frames[Math.min(frames.length - 1, 12)]!.validMs;
  }

  const mapData = requireMapData(m, entry, () => fail(409, 'product-unavailable', 'Numeric map data is unavailable for this build'));

  if (!withinGeographicBounds(lat, lon, m.descriptors.bounds)) fail(404, 'outside-domain', 'Origin outside model domain');
  const natGeom = prepareGridGeometry(native.grid);
  const at = natGeom.geographicToGrid(lat, lon) ?? fail(400, 'invalid-parameter', 'Origin outside projection');
  const gx = native.grid.wrapLongitude ? ((at.x % native.grid.width) + native.grid.width) % native.grid.width : at.x;
  if ((!native.grid.wrapLongitude && (gx < 0 || gx > native.grid.width - 1)) || at.y < 0 || at.y > native.grid.height - 1) {
    fail(404, 'outside-domain', 'Origin outside model domain');
  }

  const { date, frames: dayFrames, outOfHorizon } = bareDate !== null
    ? selectSolarDateFrames(frames, lon, bareDate)
    : selectSolarDayFrames(frames, lon, refMs);
  if (outOfHorizon || !dayFrames.length) {
    fail(400, 'invalid-parameter', 'Requested time is outside mapped forecast horizon');
  }

  const keyframes = selectDaylightKeyframes(dayFrames, lat, lon, preferredStartMs);
  // The answer depends on the start only through the first frame loaded and the first frame a flight may start.
  const startKey: Record<string, string> = preferredStartMs === null ? {} : {
    loaded: keyframes[0]?.id ?? '-',
    from: keyframes.find(f => f.validMs >= preferredStartMs)?.id ?? '-'
  };
  const canon = canonicalRequest(req, url, {
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    date,
    mode,
    ...(controlled ? { controlled } : {}),
    ...(resolvedPolar.id !== 'custom' ? { polar: resolvedPolar.id } : { speed: String(speed) }),
    ...startKey,
    ...(ground !== undefined ? { ground: String(ground) } : {})
  });
  // When `name` is present, compute/cache the canonical unnamed response (preventing `?name=` Cache API busting)
  // and decorate `name` onto a fresh tagged response for the caller.
  const baseCacheReq = name ? new Request(canon.url, { signal: req.signal }) : canon;

  const normalizedAirspaceUrl = normalizeAirspaceUrl(airspaceUrl);
  if (controlled && !normalizedAirspaceUrl) fail(503, 'airspace-unavailable', 'Airspace unavailable');
  const airspaceRep = await airspaceRepresentation(normalizedAirspaceUrl);
  const started = performance.now(), metrics = ctx.metrics;
  const baseRes = await cached(baseCacheReq, m.expiresAt, ctx, async () => {
    const miss = performance.now();
    if (metrics) metrics.estimateLookupMs = miss - started;
    const reqScope = new AbortController();
    const deadlineTimer = setTimeout(() => {
      reqScope.abort(new ResourceLimitError('Route estimate deadline exceeded'));
    }, ESTIMATE_DEADLINE_MS);
    const execSignal = req.signal ? AbortSignal.any([req.signal, reqScope.signal]) : reqScope.signal;

    // Leave room for admission, response caching and request teardown.
    const slots = pLimit(MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST);
    let remaining = 768;
    const limitIO = <T>(read: () => Promise<T>) => slots(() => {
      if (remaining-- <= 0) throw new ResourceLimitError('Route estimate I/O budget exceeded');
      return read();
    });
    const bounded = { ...ctx, waitUntil: (work: Promise<unknown>) => ctx.waitUntil(work), limitIO };
    const blocks = copies.weather ? routeWeather(bucket, m, entry, keyframes, bounded, execSignal) : undefined;
    const series = copies.series ? estimateSeries(bucket, m, entry, keyframes, bounded, execSignal, BATCH_CONCURRENCY) : undefined;
    const provider: MapDataChunkProvider = {
      async readFrame(frameId, sig) {
        return (await windFrame(bucket, m, entry, frameId, bounded, sig ?? execSignal)).descriptor;
      },
      async readSpans(frame, kind, _shards, chunkBytes, spans, sig) {
        const out = new Map<number, Uint8Array>();
        if (!spans.length) return out;
        const shared = await series?.read(frame.frame, kind, chunkBytes, spans, sig ?? execSignal);
        if (shared) {
          if (metrics) metrics.seriesSelections = (metrics.seriesSelections ?? 0) + 1;
          return shared;
        }
        const batches = batchPageSpans(spans, chunkBytes);
        await runBounded(batches, BATCH_CONCURRENCY, sig ?? execSignal, async (batch, batchSig) => {
          const joined = await windSpans(bucket, m, entry, frame.frame, kind, batch, bounded, batchSig);
          let cursor = 0;
          for (const sp of batch) {
            for (let i = 0; i < sp.count; i++) {
              out.set(sp.start + i, joined.subarray(cursor, cursor + chunkBytes));
              cursor += chunkBytes;
            }
          }
        });
        return out;
      }
    };

    let place: EstimatePlace | undefined;
    try {
      const held = place = enterEstimate();
      if (total) await chargeEstimate(total, execSignal);
      const radiusM = searchRadiusM(native.grid);
      let coverage: Promise<AirspaceLoadResult> | undefined;
      const build = (compact: boolean) => buildMapDataXcLattice({
        model: m.model,
        buildId: m.buildId,
        localSolarDate: date,
        nativeGrid: native.grid,
        fineGrid: fine.grid,
        frames: keyframes,
        horizonMs: frames.at(-1)!.validMs,
        provider,
        readRouteWindow: compact ? blocks?.read : undefined,
        ...xcHazardInputs(m.descriptors),
        frameConcurrency: FRAME_CONCURRENCY,
        fieldConcurrency: FIELD_CONCURRENCY,
        window: { lat, lon, radiusM },
        onWindow(grid) {
          if (!normalizedAirspaceUrl || coverage) return;
          const tiles = airspaceTilesAround(lat, lon, radiusM, grid);
          coverage = loadWindowAirspace(normalizedAirspaceUrl, airspaceRep, tiles, execSignal, bounded, controlled).then(result => {
            if (result.status !== 'complete') fail(503, 'airspace-unavailable', 'Airspace unavailable');
            if (result.bytes) held.releaseAirspace = reserveAllocation(result.bytes);
            return result;
          }).finally(() => { if (metrics) metrics.airspaceMs = performance.now() - miss; });
        },
        onAllocateBytes: bytes => { held.releaseLattice ??= reserveLatticeAllocation(Math.max(4096, bytes)); },
        signal: execSignal
      });
      const weather = build(true).catch(error => {
        if (!(error instanceof PrunedRouteWeather)) throw error;
        // A later window disappeared. Rebuild from the first hour so no partial crests survive.
        execSignal.throwIfAborted();
        blocks?.release();
        return build(false);
      }).finally(() => {
        blocks?.release();
        series?.release();
        if (metrics) metrics.latticeMs = performance.now() - miss;
      });
      const [lattice, airspace] = await Promise.all([weather, coverage]).catch(async error => {
        reqScope.abort(error);
        await Promise.allSettled([weather, coverage]);
        if (error instanceof InvalidRouteWeather) fail(503, 'publication-invalid', error.message);
        throw error;
      });
      if (normalizedAirspaceUrl && airspace?.status !== 'complete') fail(503, 'airspace-unavailable', 'Missing search window');
      execSignal.throwIfAborted();
      const fullLattice = airspace?.status === 'complete' && airspace.index ? { ...lattice, airspace: airspace.index } : lattice;
      const solve = performance.now();
      let steps = 0;
      const est = suggestXcRoutes(fullLattice, { lat, lon, groundM: ground }, {
        mode,
        ...(resolvedPolar.id !== 'custom' ? { polar: resolvedPolar.id } : { speedKmh: speed }),
        preferredStartMs,
        onAllocateBytes: bytes => { held.releaseSolve = reserveAllocation(bytes); },
        checkpoint() {
          execSignal.throwIfAborted();
          if (++steps > MAX_SOLVE_STEPS || performance.now() - miss >= ESTIMATE_DEADLINE_MS) throw new ResourceLimitError('Route estimate deadline exceeded');
        }
      });
      held.releaseSolve?.();
      execSignal.throwIfAborted();
      // The Worker clock moves only on I/O, and no further than the next timer: a lookup that always misses lets it catch
      // up with the solve, with the deadline as its only limit. The finished route is returned either way.
      await waitFor(Promise.resolve(edgeCache()?.match(canon)), execSignal).catch(() => {});
      if (metrics) metrics.solveMs = performance.now() - solve;
      return await taggedJson(controlled ? { ...est, controlled } : est, m.expiresAt, MAX_XC_RESPONSE_BYTES);
    } finally {
      clearTimeout(deadlineTimer);
      reqScope.abort();
      if (place) leaveEstimate(place);
    }
  }, mapCacheRepresentation(mapData, `route-estimate-v24-${airspaceRep}`), undefined, MAX_XC_RESPONSE_BYTES);
  if (metrics) metrics.estimateLookupMs ??= performance.now() - started;
  if (!name || baseRes.status !== 200 || !baseRes.body) return baseRes;
  const rawBytes = await readBoundedStream(baseRes.body, MAX_XC_RESPONSE_BYTES, undefined, { signal: req.signal });
  const unnamed = JSON.parse(new TextDecoder().decode(rawBytes)) as RouteEstimateResponse;
  return finish(req, await taggedJson(attachOriginName(unnamed, name), m.expiresAt, MAX_XC_RESPONSE_BYTES), m.expiresAt);
}
