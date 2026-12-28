// Live size measurement of an offline pack against an API deployment:
// map-data tiles (wire gzip, per-chunk deflate-raw IDB bytes, pack-estimate comparison, series plane-order probe),
// route packs (Cache Storage uncompressed bytes vs deflate-raw and MAX_ROUTE_PACKS overflow),
// /profile + /sample point JSON bytes per frame, xc/0/0/0 + xc/5/{x}/{y} tiles, and launches/8/{x}/{y} tiles.
//
// Usage:
//   node --import tsx scripts/pack-size.ts --bbox west,south,east,north
//     [--models gfs,icon-eu | --pack-models] [--detail west,south,east,north] [--point lat,lon]
//     [--frames 5] [--route-samples 4] [--point-frames 6] [--concurrency 2] [--json]
//     [--api https://windy-av-api-production.jdorrance.workers.dev]
//   or pass --center lat,lon --side-km 60 (adds --detail ±0.06° when --launch-detail is set).
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { parseArgs } from 'node:util';
import { brotliDecompressSync, deflateRawSync, gunzipSync, inflateSync } from 'node:zlib';
import { boundsOverlap, normalizeLon, prepareGridGeometry, type GeographicBounds, type Grid } from '@av/contracts/geometry';
import { decodeLaunchTile, LAUNCH_ZOOM } from '@av/contracts/launch-file';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { maxProfileFrames } from '@av/contracts/point-products';
import { renderedFrames } from '@av/contracts/publication';
import {
  ROUTE_LAYERS,
  ROUTE_NATIVE_LAYERS,
  ROUTE_PACK_SIDE,
  routePackCells,
  routePackDataBytes,
  routePackDays,
  routePackNativeCells,
  routePackSurface
} from '@av/contracts/route-pack';
import { parseFrameLayout, WIND_PACK_MAX_BYTES } from '@av/contracts/wind-data';
import { decodeXcTile, XC_DETAIL_ZOOM } from '@av/contracts/xc-file';
import { packSpans, packTiles, type PackSpan } from '@av/client/pack-plan';
import { pointSelection } from '../packages/client/src/client-point.ts';

const ESTIMATE_STORED_RATIO = 0.3;
const ESTIMATE_POINT_FRAME_BYTES = 5_600;
const PACK_MODELS = 3;
const MAX_ROUTE_PACKS = 240;
const BOX_STEPS = 8;
const PACK_SPANS = 24;
const PACK_BYTES = WIND_PACK_MAX_BYTES / 2;
const PACK_QUERY = 1_800;
const DETAIL_HALF_DEG = 0.06;
const KM_PER_DEGREE = 111.32;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 4;

interface CatalogEntry {
  readonly model: string;
  readonly available?: boolean;
  readonly latestBuildId?: string;
  readonly nominalDxMeters?: number;
  readonly bounds?: GeographicBounds;
}

interface HttpResult {
  readonly status: number;
  readonly wireBytes: number;
  readonly body: Uint8Array;
  readonly contentEncoding: string;
  readonly retryAfter?: string;
  readonly problemTitle?: string;
}

interface SeriesLayout {
  readonly frames: readonly string[];
  readonly kinds: ReadonlyArray<{ readonly kind: string; readonly chunkBytes: number; readonly window: number }>;
}

const argv = process.argv.slice(2);
for (let i = 0; i < argv.length - 1; i++) {
  if (
    (argv[i] === '--bbox' || argv[i] === '--detail' || argv[i] === '--center' || argv[i] === '--point') &&
    /^-(?:\d|\.)/.test(argv[i + 1]!)
  ) {
    argv.splice(i, 2, `${argv[i]}=${argv[i + 1]}`);
  }
}

const { values: args } = parseArgs({
  args: argv,
  strict: true,
  options: {
    bbox: { type: 'string' },
    center: { type: 'string' },
    'side-km': { type: 'string' },
    'launch-detail': { type: 'boolean', default: false },
    models: { type: 'string' },
    'pack-models': { type: 'boolean', default: false },
    detail: { type: 'string' },
    point: { type: 'string' },
    frames: { type: 'string', default: '5' },
    'route-samples': { type: 'string', default: '4' },
    'point-frames': { type: 'string', default: '6' },
    concurrency: { type: 'string', default: '2' },
    json: { type: 'boolean', default: false },
    api: { type: 'string' }
  }
});

const parseBox = (value: string | undefined): GeographicBounds | undefined => {
  if (value === undefined) return undefined;
  const parts = value.split(',').map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) throw new Error(`Invalid box ${value}`);
  return parts as unknown as GeographicBounds;
};

const parsePoint = (value: string | undefined): { lat: number; lon: number } | undefined => {
  if (value === undefined) return undefined;
  const parts = value.split(',').map(Number);
  if (parts.length !== 2 || !parts.every(Number.isFinite)) throw new Error(`Invalid point ${value}`);
  return { lat: parts[0]!, lon: parts[1]! };
};

const boxAround = (lat: number, lon: number, halfLatDeg: number): GeographicBounds => {
  const halfLonDeg = halfLatDeg / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return [
    normalizeLon(lon - halfLonDeg),
    Math.max(-85, lat - halfLatDeg),
    normalizeLon(lon + halfLonDeg),
    Math.min(85, lat + halfLatDeg)
  ];
};

const boxCenter = ([west, south, east, north]: GeographicBounds): { lat: number; lon: number } => ({
  lat: (south + north) / 2,
  lon: normalizeLon((west + (east < west ? east + 360 : east)) / 2)
});

const parseNonNegInt = (value: string, name: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`Invalid ${name} ${value}`);
  return parsed;
};

const api = (args.api ?? 'https://windy-av-api-production.jdorrance.workers.dev').replace(/\/+$/, '');
const centerArg = parsePoint(args.center);
const sideKm = args['side-km'] !== undefined ? Number(args['side-km']) : undefined;
if (sideKm !== undefined && (!Number.isFinite(sideKm) || sideKm <= 0)) throw new Error(`Invalid --side-km ${args['side-km']}`);

const bounds =
  parseBox(args.bbox) ??
  (centerArg && sideKm !== undefined ? boxAround(centerArg.lat, centerArg.lon, sideKm / 2 / KM_PER_DEGREE) : undefined);
if (!bounds) throw new Error('Pass --bbox west,south,east,north or --center lat,lon --side-km km');

const point = parsePoint(args.point) ?? centerArg ?? boxCenter(bounds);
const detail = parseBox(args.detail) ?? (args['launch-detail'] ? boxAround(point.lat, point.lon, DETAIL_HALF_DEG) : undefined);
const sampleFrames = parseNonNegInt(args.frames, '--frames');
const routeSamples = parseNonNegInt(args['route-samples'], '--route-samples');
const pointFrameSamples = parseNonNegInt(args['point-frames'], '--point-frames');
const requestedConcurrency = Math.max(1, parseNonNegInt(args.concurrency, '--concurrency'));
const apiHost = new URL(api).hostname;
const isLocalHost = apiHost === 'localhost' || apiHost === '127.0.0.1' || apiHost === '[::1]' || apiHost === '::1';
const concurrency = !isLocalHost && requestedConcurrency > 2 ? 2 : requestedConcurrency;
if (concurrency !== requestedConcurrency) {
  console.error(`Clamping --concurrency from ${requestedConcurrency} to ${concurrency} for non-localhost API ${api}`);
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const decompress = (raw: Buffer, encoding: string): Uint8Array => {
  if (encoding === 'gzip') return new Uint8Array(gunzipSync(raw));
  if (encoding === 'br') return new Uint8Array(brotliDecompressSync(raw));
  if (encoding === 'deflate') return new Uint8Array(inflateSync(raw));
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
};

function fetchOnce(urlString: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const transport = url.protocol === 'http:' ? httpRequest : httpsRequest;
    const req = transport(
      url,
      {
        method: 'GET',
        headers: { 'accept-encoding': 'gzip', 'user-agent': 'av-layers-pack-size/2' },
        timeout: REQUEST_TIMEOUT_MS
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const contentEncoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
          try {
            const body = decompress(raw, contentEncoding);
            let problemTitle: string | undefined;
            if ((res.statusCode ?? 0) >= 400) {
              try {
                const parsed = JSON.parse(new TextDecoder().decode(body)) as { title?: unknown };
                if (typeof parsed.title === 'string') problemTitle = parsed.title;
              } catch {
                /* non-json error */
              }
            }
            const retryAfterHeader = res.headers['retry-after'];
            resolve({
              status: res.statusCode ?? 0,
              wireBytes: raw.byteLength,
              body,
              contentEncoding,
              retryAfter: Array.isArray(retryAfterHeader) ? retryAfterHeader[0] : retryAfterHeader,
              problemTitle
            });
          } catch (error) {
            reject(error);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout after ${REQUEST_TIMEOUT_MS}ms: ${urlString}`)));
    req.on('error', reject);
    req.end();
  });
}

const retryAfterMs = (header: string | undefined): number | null => {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(60_000, Number(trimmed) * 1000);
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.min(60_000, Math.max(0, at - Date.now())) : null;
};

async function fetchUrl(url: string): Promise<HttpResult> {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await fetchOnce(url);
      if ((result.status === 429 || result.status === 503) && attempt < MAX_RETRIES) {
        const delayMs = retryAfterMs(result.retryAfter) ?? 500 * 2 ** attempt;
        await sleep(delayMs + Math.round(Math.random() * 250));
        continue;
      }
      return result;
    } catch (error) {
      if (attempt >= MAX_RETRIES) throw error;
      await sleep(500 * 2 ** attempt);
    }
  }
}

async function fetchOk(url: string): Promise<HttpResult> {
  const result = await fetchUrl(url);
  if (result.status !== 200) throw new Error(`${result.status} ${result.problemTitle ?? ''} ${url}`.trim());
  return result;
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    })
  );
  return results;
}

const pickSpread = <T>(items: readonly T[], count: number): T[] => {
  if (count <= 0 || count >= items.length) return [...items];
  return Array.from({ length: count }, (_, index) => items[Math.floor(((index + 0.5) * items.length) / count)]!);
};

const isGlobal = (box: GeographicBounds | undefined): boolean => !box || box[2] - box[0] >= 359;

function selectPackModels(catalog: readonly CatalogEntry[], area: GeographicBounds): CatalogEntry[] {
  const reach = catalog
    .filter(entry => entry.available && entry.latestBuildId && (isGlobal(entry.bounds) || boundsOverlap(entry.bounds, area)))
    .sort((a, b) => (a.nominalDxMeters ?? Infinity) - (b.nominalDxMeters ?? Infinity));
  const picked = reach.slice(0, PACK_MODELS);
  const fallback = reach.find(entry => isGlobal(entry.bounds));
  return fallback && !picked.includes(fallback) ? [...picked, fallback] : picked;
}

const spanPath = (span: PackSpan): string => `${span.kind}/${span.first}${span.last > span.first ? `-${span.last}` : ''}`;
const spanBytes = (span: PackSpan): number => (span.last - span.first + 1) * span.bytes;

function batchFrameSpans(spans: readonly PackSpan[]): PackSpan[][] {
  const batches: PackSpan[][] = [];
  for (let from = 0; from < spans.length; ) {
    let to = from;
    let bytes = 0;
    let query = 0;
    while (
      to < spans.length &&
      to - from < PACK_SPANS &&
      (bytes += spanBytes(spans[to]!)) <= PACK_BYTES &&
      (query += spanPath(spans[to]!).length + 1) <= PACK_QUERY
    ) {
      to++;
    }
    const batch = spans.slice(from, Math.max(to, from + 1));
    from += batch.length;
    batches.push(batch);
  }
  return batches;
}

/** Per-chunk deflate-raw byte total matching `writeFrame` in `pack-store.ts`. */
function deflateChunks(span: Uint8Array, tileBytes: number): number {
  let total = 0;
  for (let offset = 0; offset < span.byteLength; offset += tileBytes) {
    total += deflateRawSync(span.subarray(offset, offset + tileBytes)).byteLength;
  }
  return total;
}

function mercatorTilesIn(area: GeographicBounds, zoom: number): Array<{ x: number; y: number }> {
  const [west, south, east, north] = area;
  const size = 2 ** zoom;
  const col = (lon: number) => Math.min(size - 1, Math.max(0, Math.floor(((lon + 180) / 360) * size)));
  const row = (lat: number) => {
    const rad = Math.max(-85.0511, Math.min(85.0511, lat)) * (Math.PI / 180);
    return Math.min(size - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * size)));
  };
  const y0 = row(north);
  const y1 = row(south);
  let x0 = col(west);
  let x1 = col(east);
  if (west > east) x1 += size;
  if (x1 - x0 >= size) {
    x0 = 0;
    x1 = size - 1;
  }
  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      tiles.push({ x: ((x % size) + size) % size, y });
    }
  }
  return tiles;
}

interface RouteBoxPlan {
  readonly blocksPerDay: number;
  readonly days: number;
  readonly totalPacks: number;
  readonly cappedPacks: number;
  readonly omittedPacks: number;
  readonly formulaBytesTotal: number;
  readonly formulaBytesCapped: number;
  readonly entries: ReadonlyArray<{ readonly block: string; readonly day: number; readonly formulaBytes: number; readonly frameCount: number }>;
}

function planRouteBox(
  manifest: ReturnType<typeof projectClientManifest>['manifest'],
  area: GeographicBounds
): RouteBoxPlan | null {
  const grid: Grid | undefined = routePackSurface(manifest.surfaces)?.grid;
  if (!grid) return null;
  const geometry = prepareGridGeometry(grid);
  const columns = Math.ceil(grid.width / ROUTE_PACK_SIDE);
  const rows = Math.ceil(grid.height / ROUTE_PACK_SIDE);
  const blocks = new Set<string>();
  const cell = (lat: number, lon: number): [number, number] | null => {
    const at = geometry.geographicToGrid(lat, lon);
    if (!at) return null;
    const x = grid.wrapLongitude ? ((at.x % grid.width) + grid.width) % grid.width : at.x;
    return Number.isFinite(x) && Number.isFinite(at.y) ? [x, at.y] : null;
  };
  const add = (x0: number, x1: number, y0: number, y1: number) => {
    const clampBlock = (value: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(value / ROUTE_PACK_SIDE)));
    for (let y = clampBlock(y0, rows); y <= clampBlock(y1 + 1, rows); y++) {
      for (let x = clampBlock(x0, columns); x <= clampBlock(x1 + 1, columns); x++) blocks.add(`${x},${y}`);
    }
    if (grid.wrapLongitude && x1 + 1 >= grid.width) {
      for (let y = clampBlock(y0, rows); y <= clampBlock(y1 + 1, rows); y++) blocks.add(`0,${y}`);
    }
  };
  const [west, south, east, north] = area;
  const span = west <= east ? east - west : east + 360 - west;
  const cells: Array<[number, number]> = [];
  for (let i = 0; i <= BOX_STEPS; i++) {
    for (let j = 0; j <= BOX_STEPS; j++) {
      const at = cell(south + ((north - south) * j) / BOX_STEPS, normalizeLon(west + (span * i) / BOX_STEPS));
      if (at) cells.push(at);
    }
  }
  if (!cells.length) return null;
  const xs = cells.map(at => at[0]);
  const ys = cells.map(at => at[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (span <= 180 && grid.wrapLongitude && maxX - minX > grid.width / 2) {
    add(0, Math.max(...xs.filter(x => x < grid.width / 2)), minY, maxY);
    add(Math.min(...xs.filter(x => x >= grid.width / 2)), grid.width - 1, minY, maxY);
  } else {
    add(minX, maxX, minY, maxY);
  }
  const layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
  const native = routePackSurface(manifest.surfaces)?.kind === 'fine' ? manifest.surfaces.find(s => s.kind === 'native') : undefined;
  const categorical = native ? ROUTE_NATIVE_LAYERS.filter(layer => manifest.layers.includes(layer)).length : 0;
  const bytesPerFrame = new Map(
    [...blocks].map(block => {
      const at = block.split(',').map(Number) as [number, number];
      const [across, down] = routePackCells(grid, at);
      const fineBytes = routePackDataBytes(layers - categorical, 1, across * down);
      const nativeBytes = native && categorical ? routePackDataBytes(categorical, 1, routePackNativeCells(grid, native.grid, at).length) : 0;
      return [block, fineBytes + nativeBytes];
    })
  );
  const frames = renderedFrames(manifest);
  const days = routePackDays(frames, grid);
  const entries: Array<{ block: string; day: number; formulaBytes: number; frameCount: number }> = [];
  let cappedPacks = 0;
  let omittedPacks = 0;
  let formulaBytesTotal = 0;
  let formulaBytesCapped = 0;
  days.forEach(([, count], day) => {
    const withinCap = cappedPacks + blocks.size <= MAX_ROUTE_PACKS;
    if (withinCap) cappedPacks += blocks.size;
    else omittedPacks += blocks.size;
    for (const block of blocks) {
      const formulaBytes = bytesPerFrame.get(block)! * count;
      formulaBytesTotal += formulaBytes;
      if (withinCap) formulaBytesCapped += formulaBytes;
      entries.push({ block, day, formulaBytes, frameCount: count });
    }
  });
  return {
    blocksPerDay: blocks.size,
    days: days.length,
    totalPacks: entries.length,
    cappedPacks,
    omittedPacks,
    formulaBytesTotal,
    formulaBytesCapped,
    entries
  };
}

const round2 = (n: number) => Number(n.toFixed(2));
const round3 = (n: number) => Number(n.toFixed(3));
const mb = (bytes: number) => round2(bytes / 1e6);
const kb = (bytes: number) => round2(bytes / 1e3);

const catalogBody = await fetchOk(`${api}/v1/catalog`);
const catalog = JSON.parse(new TextDecoder().decode(catalogBody.body)) as { models: CatalogEntry[] };
const selectedEntries = args.models
  ? args.models.split(',').map(id => catalog.models.find(entry => entry.model === id) ?? { model: id })
  : args['pack-models']
    ? selectPackModels(catalog.models, bounds)
    : catalog.models;

const box250 = boxAround(point.lat, point.lon, 250 / 2 / KM_PER_DEGREE);

const summaryRows: Array<Record<string, string | number>> = [];
const kindRows: Array<Record<string, string | number>> = [];
const routeRows: Array<Record<string, string | number>> = [];
const pointRows: Array<Record<string, string | number>> = [];
const xcRows: Array<Record<string, string | number>> = [];
const launchRows: Array<Record<string, string | number>> = [];
const seriesRows: Array<Record<string, string | number>> = [];
const jsonReport: {
  measuredAt: string;
  api: string;
  bounds: GeographicBounds;
  detail: GeographicBounds | null;
  point: { lat: number; lon: number };
  models: unknown[];
} = {
  measuredAt: new Date().toISOString(),
  api,
  bounds,
  detail: detail ?? null,
  point,
  models: []
};

for (const entry of selectedEntries) {
  const model = entry.model;
  const started = Date.now();
  const latestRes = await fetchOk(`${api}/v1/models/${model}/latest?expand=manifest`);
  const latest = JSON.parse(new TextDecoder().decode(latestRes.body)) as { manifest: unknown };
  const { manifest } = projectClientManifest(latest.manifest);
  const native = manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  const fine = manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  if (!native || !fine || !manifest.mapData) {
    console.error(`${model}: no map data`);
    continue;
  }
  const root = `${api}/v1/models/${model}/runs/${manifest.buildId}`;
  const layout = parseFrameLayout((await fetchOk(`${root}/data-layout`)).body);
  const tiles = packTiles(layout, { native, fine }, bounds, detail ? { detail: [detail] } : {});
  const spans = packSpans(tiles);
  const mapFrames = renderedFrames(manifest);
  const pickedFrames = pickSpread(mapFrames, sampleFrames);
  const frameScale = mapFrames.length / Math.max(1, pickedFrames.length);
  const batches = batchFrameSpans(spans);

  // 1. Map-data tiles (frame packs, falling back to single spans on sparse 404).
  const byKind = new Map<string, { raw: number; deflate: number; missing: number }>();
  for (const span of spans) {
    if (!byKind.has(span.kind)) byKind.set(span.kind, { raw: 0, deflate: 0, missing: 0 });
  }
  let sampledWireBytes = 0;
  let sampledRequests = 0;

  const workItems = pickedFrames.flatMap(frame => batches.map(batch => ({ frameId: frame.id, batch })));
  await pool(workItems, concurrency, async ({ frameId, batch }) => {
    const trySingleSpan = async (span: PackSpan) => {
      sampledRequests++;
      const res = await fetchUrl(`${root}/data/${frameId}/${spanPath(span)}`);
      if (res.status === 200) {
        sampledWireBytes += res.wireBytes;
        const stat = byKind.get(span.kind)!;
        stat.raw += res.body.byteLength;
        stat.deflate += deflateChunks(res.body, span.bytes);
        return;
      }
      if (res.status === 404 && span.first < span.last) {
        for (let tile = span.first; tile <= span.last; tile++) {
          sampledRequests++;
          const one = await fetchUrl(`${root}/data/${frameId}/${span.kind}/${tile}`);
          if (one.status === 200) {
            sampledWireBytes += one.wireBytes;
            const stat = byKind.get(span.kind)!;
            stat.raw += one.body.byteLength;
            stat.deflate += deflateChunks(one.body, span.bytes);
          } else if (one.status === 404) {
            byKind.get(span.kind)!.missing++;
          } else {
            throw new Error(`${one.status} ${root}/data/${frameId}/${span.kind}/${tile}`);
          }
        }
        return;
      }
      if (res.status === 404) {
        byKind.get(span.kind)!.missing += span.last - span.first + 1;
        return;
      }
      throw new Error(`${res.status} ${root}/data/${frameId}/${spanPath(span)}`);
    };

    if (batch.length > 1) {
      sampledRequests++;
      const query = batch.map(span => spanPath(span).replace('/', ':')).join(',');
      const res = await fetchUrl(`${root}/data/${frameId}/pack?spans=${query}`);
      if (res.status === 200) {
        sampledWireBytes += res.wireBytes;
        let offset = 0;
        for (const span of batch) {
          const length = spanBytes(span);
          const slice = res.body.subarray(offset, offset + length);
          offset += length;
          const stat = byKind.get(span.kind)!;
          stat.raw += slice.byteLength;
          stat.deflate += deflateChunks(slice, span.bytes);
        }
        return;
      }
      if (res.status !== 404 && res.status !== 400) {
        throw new Error(`${res.status} ${root}/data/${frameId}/pack?spans=${query}`);
      }
    }
    for (const span of batch) await trySingleSpan(span);
  });

  const plannedRawBytes = tiles.reduce((sum, tile) => sum + tile.bytes, 0) * mapFrames.length;
  const sampledRawBytes = [...byKind.values()].reduce((sum, s) => sum + s.raw, 0);
  const sampledDeflateBytes = [...byKind.values()].reduce((sum, s) => sum + s.deflate, 0);
  const totalWireBytes = sampledWireBytes * frameScale;
  const totalDeflateBytes = sampledDeflateBytes * frameScale;
  const totalActualRawBytes = sampledRawBytes * frameScale;
  const deflateRatio = totalActualRawBytes > 0 ? totalDeflateBytes / totalActualRawBytes : 0;
  const estTileBytes = plannedRawBytes * ESTIMATE_STORED_RATIO;
  const tileDeltaPct = totalDeflateBytes > 0 ? ((estTileBytes - totalDeflateBytes) / totalDeflateBytes) * 100 : 0;

  for (const kind of [...byKind.keys()].sort()) {
    const stat = byKind.get(kind)!;
    const kindTiles = tiles.filter(tile => tile.kind === kind);
    const kindRaw = stat.raw * frameScale;
    const kindDeflate = stat.deflate * frameScale;
    kindRows.push({
      model,
      kind,
      tilesPerFrame: kindTiles.length,
      rawMB: mb(kindRaw),
      deflateMB: mb(kindDeflate),
      ratio: kindRaw > 0 ? round3(kindDeflate / kindRaw) : 0,
      missingChunks: stat.missing
    });
  }

  // 1b. Series order=frame vs order=plane probe (#1643 coordination).
  let seriesProbe: {
    kind: string;
    windowFrames: number;
    tiles: number;
    rawBytes: number;
    frameWireBytes: number;
    planeWireBytes: number;
    planeSavingsPct: number;
  } | null = null;
  const seriesRes = await fetchUrl(`${root}/series`);
  if (seriesRes.status === 200) {
    const series = JSON.parse(new TextDecoder().decode(seriesRes.body)) as SeriesLayout;
    const candidate =
      series.kinds.find(k => k.kind === 'fine' && spans.some(s => s.kind === k.kind)) ??
      series.kinds.find(k => spans.some(s => s.kind === k.kind));
    if (candidate) {
      const span = spans.find(s => s.kind === candidate.kind)!;
      const runParam = `${span.kind}:0:${span.first}${span.last > span.first ? `-${span.last}` : ''}`;
      const [frameRes, planeRes] =
        concurrency === 1
          ? [
              await fetchUrl(`${root}/series/pack?runs=${runParam}`),
              await fetchUrl(`${root}/series/pack?runs=${runParam}&order=plane`)
            ]
          : await Promise.all([
              fetchUrl(`${root}/series/pack?runs=${runParam}`),
              fetchUrl(`${root}/series/pack?runs=${runParam}&order=plane`)
            ]);
      if (frameRes.status === 200 && planeRes.status === 200) {
        const savings = frameRes.wireBytes > 0 ? ((frameRes.wireBytes - planeRes.wireBytes) / frameRes.wireBytes) * 100 : 0;
        seriesProbe = {
          kind: span.kind,
          windowFrames: Math.min(candidate.window, series.frames.length),
          tiles: span.last - span.first + 1,
          rawBytes: frameRes.body.byteLength,
          frameWireBytes: frameRes.wireBytes,
          planeWireBytes: planeRes.wireBytes,
          planeSavingsPct: round2(savings)
        };
        seriesRows.push({
          model,
          kind: seriesProbe.kind,
          windowFrames: seriesProbe.windowFrames,
          tiles: seriesProbe.tiles,
          rawKB: kb(seriesProbe.rawBytes),
          frameWireKB: kb(seriesProbe.frameWireBytes),
          planeWireKB: kb(seriesProbe.planeWireBytes),
          planeSavingsPct: seriesProbe.planeSavingsPct
        });
      }
    }
  }

  // 2. Route packs (sample representative block@day entries and extrapolate to box and 250 km box).
  const routePlan = planRouteBox(manifest, bounds);
  const routePlan250 = planRouteBox(manifest, box250);
  let routeMetrics: {
    blocksPerDay: number;
    days: number;
    totalPacks: number;
    cappedPacks: number;
    omittedPacks: number;
    sampledCount: number;
    wireMB: number;
    cacheRawMB: number;
    deflateMB: number;
    deflateRatio: number;
    estCappedMB: number;
    estUncappedFormulaMB: number;
    box250TotalPacks: number;
    box250CacheRawMB: number;
    box250DeflateMB: number;
  } | null = null;

  if (routePlan && routeSamples > 0 && routePlan.entries.length > 0) {
    const pickedRoute = pickSpread(routePlan.entries, routeSamples);
    const sampledRoute = await pool(pickedRoute, concurrency, async item => {
      const res = await fetchOk(`${root}/route-pack?block=${item.block}&day=${item.day}&version=2`);
      return {
        ...item,
        wireBytes: res.wireBytes,
        rawBytes: res.body.byteLength,
        deflateBytes: deflateRawSync(res.body).byteLength
      };
    });
    const sumFormula = sampledRoute.reduce((s, r) => s + r.formulaBytes, 0);
    const sumRaw = sampledRoute.reduce((s, r) => s + r.rawBytes, 0);
    const sumWire = sampledRoute.reduce((s, r) => s + r.wireBytes, 0);
    const sumDeflate = sampledRoute.reduce((s, r) => s + r.deflateBytes, 0);
    const meanHeaderBytes = sampledRoute.reduce((s, r) => s + Math.max(0, r.rawBytes - r.formulaBytes), 0) / sampledRoute.length;
    const rawPerFormula = sumFormula > 0 ? sumRaw / sumFormula : 1;
    const wirePerRaw = sumRaw > 0 ? sumWire / sumRaw : 0;
    const deflatePerRaw = sumRaw > 0 ? sumDeflate / sumRaw : 0;
    const cacheRawTotal = routePlan.formulaBytesTotal + meanHeaderBytes * routePlan.totalPacks;
    const box250CacheRaw = routePlan250 ? routePlan250.formulaBytesTotal + meanHeaderBytes * routePlan250.totalPacks : 0;
    // Sanity check ratio stays close to 1.0 when header overhead is small.
    const cacheRaw = sumFormula > 0 && Math.abs(rawPerFormula - 1) > 0.25 ? routePlan.formulaBytesTotal * rawPerFormula : cacheRawTotal;
    const box250Raw =
      routePlan250 && sumFormula > 0 && Math.abs(rawPerFormula - 1) > 0.25
        ? routePlan250.formulaBytesTotal * rawPerFormula
        : box250CacheRaw;

    routeMetrics = {
      blocksPerDay: routePlan.blocksPerDay,
      days: routePlan.days,
      totalPacks: routePlan.totalPacks,
      cappedPacks: routePlan.cappedPacks,
      omittedPacks: routePlan.omittedPacks,
      sampledCount: sampledRoute.length,
      wireMB: mb(cacheRaw * wirePerRaw),
      cacheRawMB: mb(cacheRaw),
      deflateMB: mb(cacheRaw * deflatePerRaw),
      deflateRatio: round3(deflatePerRaw),
      estCappedMB: mb(routePlan.formulaBytesCapped),
      estUncappedFormulaMB: mb(routePlan.formulaBytesTotal),
      box250TotalPacks: routePlan250?.totalPacks ?? 0,
      box250CacheRawMB: mb(box250Raw),
      box250DeflateMB: mb(box250Raw * deflatePerRaw)
    };
    routeRows.push({
      model,
      blocksPerDay: routeMetrics.blocksPerDay,
      days: routeMetrics.days,
      packs: routeMetrics.totalPacks,
      omitted: routeMetrics.omittedPacks,
      estCappedMB: routeMetrics.estCappedMB,
      cacheRawMB: routeMetrics.cacheRawMB,
      deflateMB: routeMetrics.deflateMB,
      deflateRatio: routeMetrics.deflateRatio,
      wireMB: routeMetrics.wireMB,
      box250Packs: routeMetrics.box250TotalPacks,
      box250RawMB: routeMetrics.box250CacheRawMB,
      box250DeflateMB: routeMetrics.box250DeflateMB
    });
  }

  // 3. /profile + /sample JSON bytes per frame.
  const selection = pointSelection({ manifest }, true);
  const allFrameIds = manifest.frames.map(f => f.id);
  const sampleFrameIds = selection.sample.frames ? allFrameIds.filter(id => selection.sample.frames!.has(id)) : allFrameIds;
  let pointMetrics: {
    levels: number;
    profileFrames: number;
    sampleFrames: number;
    profileBytesPerFrame: number;
    sampleBytesPerFrame: number;
    combinedBytesPerFrame: number;
    estBytesPerFrame: number;
    deltaPct: number;
    pointStoredKB: number;
    pointWireKB: number;
    pointDeflateKB: number;
  } | null = null;

  if (pointFrameSamples > 0) {
    let profileFrameBytesAvg = 0;
    let profileRestBytes = 0;
    let profileWirePerFrame = 0;
    let profileDeflatePerFrame = 0;
    if (selection.profile) {
      const pickedProfile = pickSpread(allFrameIds, pointFrameSamples);
      const pageSize = Math.max(1, maxProfileFrames(selection.profile.levelCount, selection.profile.layers.length));
      const pages: string[][] = [];
      for (let i = 0; i < pickedProfile.length; i += pageSize) pages.push(pickedProfile.slice(i, i + pageSize));
      const results = await pool(pages, concurrency, async page =>
        fetchOk(
          `${root}/profile?lat=${point.lat}&lon=${point.lon}&frame=${page.join(',')}&layers=${selection.profile!.layers.join(',')}`
        )
      );
      let frameJsonSum = 0;
      let frameDeflateSum = 0;
      let frameCount = 0;
      let wireSum = 0;
      for (const res of results) {
        wireSum += res.wireBytes;
        const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { frames: unknown[]; [k: string]: unknown };
        const { frames: frameObjs, ...rest } = parsed;
        if (!profileRestBytes) profileRestBytes = Buffer.byteLength(JSON.stringify(rest), 'utf8');
        for (const frameObj of frameObjs) {
          const text = JSON.stringify(frameObj);
          frameJsonSum += Buffer.byteLength(text, 'utf8');
          frameDeflateSum += deflateRawSync(Buffer.from(text, 'utf8')).byteLength;
          frameCount++;
        }
      }
      if (frameCount > 0) {
        profileFrameBytesAvg = frameJsonSum / frameCount;
        profileDeflatePerFrame = frameDeflateSum / frameCount;
        profileWirePerFrame = wireSum / frameCount;
      }
    }

    let sampleFrameBytesAvg = 0;
    let sampleRestBytes = 0;
    let sampleWirePerFrame = 0;
    let sampleDeflatePerFrame = 0;
    if (selection.sample.layers.length > 0 && sampleFrameIds.length > 0) {
      const pickedSample = pickSpread(sampleFrameIds, pointFrameSamples);
      const pageSize = Math.max(1, Math.floor(manifest.descriptors.maxSampleValues / selection.sample.layers.length));
      const pages: string[][] = [];
      for (let i = 0; i < pickedSample.length; i += pageSize) pages.push(pickedSample.slice(i, i + pageSize));
      const results = await pool(pages, concurrency, async page =>
        fetchOk(
          `${root}/sample?lat=${point.lat}&lon=${point.lon}&frame=${page.join(',')}&layers=${selection.sample.layers.join(',')}`
        )
      );
      let frameJsonSum = 0;
      let frameDeflateSum = 0;
      let frameCount = 0;
      let wireSum = 0;
      for (const res of results) {
        wireSum += res.wireBytes;
        const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { frames: unknown[]; [k: string]: unknown };
        const { frames: frameObjs, ...rest } = parsed;
        if (!sampleRestBytes) sampleRestBytes = Buffer.byteLength(JSON.stringify(rest), 'utf8');
        for (const frameObj of frameObjs) {
          const text = JSON.stringify(frameObj);
          frameJsonSum += Buffer.byteLength(text, 'utf8');
          frameDeflateSum += deflateRawSync(Buffer.from(text, 'utf8')).byteLength;
          frameCount++;
        }
      }
      if (frameCount > 0) {
        sampleFrameBytesAvg = frameJsonSum / frameCount;
        sampleDeflatePerFrame = frameDeflateSum / frameCount;
        sampleWirePerFrame = wireSum / frameCount;
      }
    }

    const totalStored =
      profileRestBytes +
      profileFrameBytesAvg * allFrameIds.length +
      sampleRestBytes +
      sampleFrameBytesAvg * sampleFrameIds.length;
    const totalWire = profileWirePerFrame * allFrameIds.length + sampleWirePerFrame * sampleFrameIds.length;
    const totalDeflate =
      profileDeflatePerFrame * allFrameIds.length + sampleDeflatePerFrame * sampleFrameIds.length;
    const combinedPerFrame = totalStored / Math.max(1, allFrameIds.length);
    const deltaPct = combinedPerFrame > 0 ? ((ESTIMATE_POINT_FRAME_BYTES - combinedPerFrame) / combinedPerFrame) * 100 : 0;

    pointMetrics = {
      levels: selection.profile?.levelCount ?? 0,
      profileFrames: allFrameIds.length,
      sampleFrames: sampleFrameIds.length,
      profileBytesPerFrame: Math.round(profileFrameBytesAvg),
      sampleBytesPerFrame: Math.round(sampleFrameBytesAvg),
      combinedBytesPerFrame: Math.round(combinedPerFrame),
      estBytesPerFrame: ESTIMATE_POINT_FRAME_BYTES,
      deltaPct: round2(deltaPct),
      pointStoredKB: kb(totalStored),
      pointWireKB: kb(totalWire),
      pointDeflateKB: kb(totalDeflate)
    };
    pointRows.push({
      model,
      levels: pointMetrics.levels,
      frames: pointMetrics.profileFrames,
      profileB: pointMetrics.profileBytesPerFrame,
      sampleB: pointMetrics.sampleBytesPerFrame,
      combinedB: pointMetrics.combinedBytesPerFrame,
      estDeltaPct: pointMetrics.deltaPct,
      storedKB: pointMetrics.pointStoredKB,
      wireKB: pointMetrics.pointWireKB,
      deflateKB: pointMetrics.pointDeflateKB
    });
  }

  // 4. XC tiles (xc/0/0/0 + intersecting xc/5/{x}/{y}).
  const xcOverviewRes = await fetchUrl(`${root}/xc/0/0/0`);
  const z5Tiles = mercatorTilesIn(bounds, XC_DETAIL_ZOOM);
  let xcOverviewStatus = String(xcOverviewRes.status);
  let xcOverviewBytes = 0;
  let xcOverviewWire = 0;
  let xcActiveFrames = 0;
  if (xcOverviewRes.status === 200) {
    xcOverviewBytes = xcOverviewRes.body.byteLength;
    xcOverviewWire = xcOverviewRes.wireBytes;
    try {
      const decoded = await decodeXcTile(xcOverviewRes.body);
      xcActiveFrames = decoded.activeFrames.length;
    } catch {
      /* keep 0 if decode fails */
    }
  } else if (xcOverviewRes.problemTitle) {
    xcOverviewStatus = `${xcOverviewRes.status}:${xcOverviewRes.problemTitle}`;
  }

  let xcNotReady = false;
  let xcDetailHits = 0;
  let xcDetailBytes = 0;
  let xcDetailWire = 0;
  let xcDetailMaxBytes = 0;
  if (xcOverviewRes.status === 200) {
    await pool(z5Tiles, concurrency, async ({ x, y }) => {
      if (xcNotReady) return;
      const res = await fetchUrl(`${root}/xc/${XC_DETAIL_ZOOM}/${x}/${y}`);
      if (res.status === 200) {
        xcDetailHits++;
        xcDetailBytes += res.body.byteLength;
        xcDetailWire += res.wireBytes;
        if (res.body.byteLength > xcDetailMaxBytes) xcDetailMaxBytes = res.body.byteLength;
      } else if (res.problemTitle === 'xc-not-ready') {
        xcNotReady = true;
      } else if (res.problemTitle !== 'no-xc' && res.status !== 404) {
        throw new Error(`${res.status} ${root}/xc/${XC_DETAIL_ZOOM}/${x}/${y}`);
      }
    });
  }
  const xcMetrics = {
    overviewStatus: xcOverviewStatus,
    activeFrames: xcActiveFrames,
    overviewKB: kb(xcOverviewBytes),
    z5Intersecting: z5Tiles.length,
    z5Hits: xcDetailHits,
    z5StoredKB: kb(xcDetailBytes),
    z5MaxTileKB: kb(xcDetailMaxBytes),
    totalStoredKB: kb(xcOverviewBytes + xcDetailBytes),
    totalWireKB: kb(xcOverviewWire + xcDetailWire)
  };
  xcRows.push({ model, ...xcMetrics });

  // 5. Launch tiles (launches/8/{x}/{y}).
  const z8Tiles = mercatorTilesIn(bounds, LAUNCH_ZOOM);
  let launchNotReady = false;
  let launchHits = 0;
  let launchNoLaunches = 0;
  let launchBytes = 0;
  let launchWire = 0;
  let launchMaxTileBytes = 0;
  let launchSiteCount = 0;
  await pool(z8Tiles, concurrency, async ({ x, y }) => {
    if (launchNotReady) return;
    const res = await fetchUrl(`${root}/launches/${LAUNCH_ZOOM}/${x}/${y}`);
    if (res.status === 200) {
      launchHits++;
      launchBytes += res.body.byteLength;
      launchWire += res.wireBytes;
      if (res.body.byteLength > launchMaxTileBytes) launchMaxTileBytes = res.body.byteLength;
      try {
        const decoded = await decodeLaunchTile(res.body);
        launchSiteCount += decoded.pge + decoded.osm;
      } catch {
        /* ignore decode failure */
      }
    } else if (res.problemTitle === 'launches-not-ready') {
      launchNotReady = true;
    } else if (res.problemTitle === 'no-launches' || res.status === 404) {
      launchNoLaunches++;
    } else {
      throw new Error(`${res.status} ${root}/launches/${LAUNCH_ZOOM}/${x}/${y}`);
    }
  });
  const launchMetrics = {
    status: launchNotReady ? 'launches-not-ready' : 'ok',
    z8Intersecting: z8Tiles.length,
    z8Hits: launchHits,
    z8Empty: launchNoLaunches,
    launches: launchSiteCount,
    storedKB: kb(launchBytes),
    wireKB: kb(launchWire),
    maxTileKB: kb(launchMaxTileBytes)
  };
  launchRows.push({ model, ...launchMetrics });

  const seconds = (Date.now() - started) / 1000;
  summaryRows.push({
    model,
    buildId: manifest.buildId.slice(0, 16),
    frames: mapFrames.length,
    tilesPerFrame: tiles.length,
    rawMB: mb(totalActualRawBytes),
    wireMB: mb(totalWireBytes),
    idbDeflateMB: mb(totalDeflateBytes),
    deflateRatio: round3(deflateRatio),
    estTileMB: mb(estTileBytes),
    estDeltaPct: round2(tileDeltaPct),
    routeCacheMB: routeMetrics?.cacheRawMB ?? 0,
    routeDeflateMB: routeMetrics?.deflateMB ?? 0,
    xcMB: round3((xcOverviewBytes + xcDetailBytes) / 1e6),
    launchMB: round3(launchBytes / 1e6),
    sampleSec: round2(seconds)
  });

  jsonReport.models.push({
    model,
    buildId: manifest.buildId,
    cycle: manifest.cycle,
    nominalDxMeters: entry.nominalDxMeters ?? null,
    mapFrames: mapFrames.length,
    allFrames: manifest.frames.length,
    tilesPerFrame: tiles.length,
    spansPerFrame: spans.length,
    sampledFrames: pickedFrames.length,
    sampledRequests,
    mapData: {
      plannedRawMB: mb(plannedRawBytes),
      actualRawMB: mb(totalActualRawBytes),
      wireGzipMB: mb(totalWireBytes),
      idbDeflateRawMB: mb(totalDeflateBytes),
      deflateRatio: round3(deflateRatio),
      estimateTileMB: mb(estTileBytes),
      estimateDeltaPct: round2(tileDeltaPct),
      byKind: kindRows.filter(r => r.model === model)
    },
    seriesProbe,
    routePacks: routeMetrics,
    point: pointMetrics,
    xc: xcMetrics,
    launches: launchMetrics
  });
}

if (args.json) {
  console.log(JSON.stringify(jsonReport, null, 2));
} else {
  console.log('=== Map Data & Totals ===');
  console.table(summaryRows);
  console.log('=== Map Data By Kind ===');
  console.table(kindRows);
  if (seriesRows.length) {
    console.log('=== Series Wire Compression (order=frame vs order=plane) ===');
    console.table(seriesRows);
  }
  if (routeRows.length) {
    console.log('=== Route Packs (Cache Storage Raw vs deflate-raw & 250 km Extrapolation) ===');
    console.table(routeRows);
  }
  if (pointRows.length) {
    console.log('=== Point Forecast (/profile + /sample JSON vs POINT_FRAME_BYTES=5600) ===');
    console.table(pointRows);
  }
  console.log('=== XC Reach Tiles (xc/0/0/0 + intersecting xc/5/{x}/{y}) ===');
  console.table(xcRows);
  console.log('=== Launch Tiles (intersecting launches/8/{x}/{y}) ===');
  console.table(launchRows);
}
