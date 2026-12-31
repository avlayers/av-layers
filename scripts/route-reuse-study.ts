/**
 * Reproducible replay study for route forecast reuse and time to first preview (#1625, under #1606).
 *
 * Usage:
 *   pnpm study:route-reuse [--part all|api|workerd|browser] [--samples 21] [--browser-samples 5] [--json <file>]
 */
import { HOUR_MS } from '@av/contracts/time';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import { preview as vitePreview } from 'vite';
import { gridToGeographic, planWholeDomainGrid, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { PRODUCTS } from '@av/contracts/models';
import { routePackBlocks, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { parseRouteWeatherIndex, routeGrid, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix } from '@av/contracts/route-weather';
import { LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, liftOverviewStrides, overviewStrides, WIND_OVERVIEW_CHUNK_BYTES } from '@av/contracts/wind-data';
import { seriesWindow } from '@av/contracts/wind-series';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import deployment from '../apps/api/wrangler.json' with { type: 'json' };
import modelsConfig from '../packages/contracts/config/models.json' with { type: 'json' };
import { buildWorker } from '../apps/preview/vite.config.js';
import { BROWSER_DEVICES, emulateDevice, openBrowser, SOFTWARE_3D, type DeviceProfile } from './built-site.js';
import { freePort, waitForHttp } from './fixture-stack.js';
import { AIRSPACE_RELEASE, landAnswer, routeAlpsLand } from './fixtures/alps-land.js';
import { ALPS_PRODUCT } from './fixtures/alps-product.js';
import { prepareAlpsData } from './fixtures/alps.js';
import { build as runBuild, joinFronts, viteBuild } from './fronts.js';
import {
  BENCHMARK_CYCLE,
  StudyMemoryCache,
  buildStudyFixture,
  callApi,
  loadApiModules,
  makeInstrumentedBucket,
  seedAlpsCopies,
  withStubbedAirspace,
  type StudyApp,
  type StudyFixture
} from './route-reuse-fixture.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROD_ROUTE_WEATHER = deployment.env.production.vars.AV_ROUTE_WEATHER;
const PROD_ROUTE_SERIES = deployment.env.production.vars.AV_ROUTE_SERIES;
const ALL_MODEL_IDS = PRODUCTS.map(p => p.modelId).join(',');
const ALPS_ORIGIN = { lat: 47.4412, lon: 11.7583, name: 'Rofan' } as const;

/** Cloudflare Standard R2 published rates (USD). */
const R2_STORAGE_PER_GB_MONTH = 0.015;
const R2_CLASS_A_PER_MILLION = 4.5;
/** Default Alps `0.bin` part gzip ratio (`partBytes / (11 * 32 * 32 * 6 * 40)`, excluding `index.bin`) when Part A runs without Part B. */
const DEFAULT_ALPS_PART_GZIP_RATIO = 0.218448;

/** @internal */
export interface StatsSummary {
  readonly n: number;
  readonly min: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

/**
 * Nearest-rank p95 (`sorted[ceil(0.95 * n) - 1]`) and standard median.
 * @internal
 */
export function summarizeStats(values: readonly number[]): StatsSummary {
  if (!values.length) throw new RangeError('summarizeStats requires at least one sample');
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const p95 = sorted[Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1))]!;
  const mean = sorted.reduce((sum, v) => sum + v, 0) / n;
  return { n, min: sorted[0]!, median, p95, max: sorted[n - 1]!, mean };
}

/** @internal */
export interface ParsedServerTiming {
  readonly workerMs: number | null;
  readonly admitMs: number | null;
  readonly r2Ms: number | null;
  readonly estimateCacheMs: number | null;
  readonly latticeMs: number | null;
  readonly airspaceMs: number | null;
  readonly solveMs: number | null;
  readonly routeWeather: boolean;
  readonly series: boolean;
}

/**
 * Parses `Server-Timing` tokens emitted by `apps/api/src/index.ts`.
 * @internal
 */
export function parseServerTiming(header: string | null): ParsedServerTiming {
  const num = (name: string): number | null => {
    const m = new RegExp(`(?:^|,\\s*)${name};dur=([0-9.]+)`).exec(header ?? '');
    return m ? Number(m[1]) : null;
  };
  const hasToken = (name: string): boolean => new RegExp(`(?:^|,\\s*)${name}(?:;|,|$)`).test(header ?? '');
  return {
    workerMs: num('worker'),
    admitMs: num('admit'),
    r2Ms: num('r2'),
    estimateCacheMs: num('estimate-cache'),
    latticeMs: num('lattice'),
    airspaceMs: num('airspace'),
    solveMs: num('solve'),
    routeWeather: hasToken('route-weather'),
    series: hasToken('series')
  };
}

/** @internal */
export type ActualReader = 'route-weather' | 'series' | 'series+frames' | 'frames' | 'none';

/**
 * Classifies the actual weather reader from `Server-Timing` and observed R2 object keys.
 * Terrain `field-overview-terrain-m` always reads once from `map-data`, so only non-terrain
 * `map-data/*.bin` reads count as frame fallback alongside `series/`.
 * @internal
 */
export function detectActualReader(serverTimingHeader: string | null, r2Keys: readonly string[]): ActualReader {
  const st = parseServerTiming(serverTimingHeader);
  if (st.routeWeather) return 'route-weather';
  const hasSeriesBin = st.series || r2Keys.some(k => k.startsWith('series/') && k.endsWith('.bin'));
  const hasNonTerrainFrameBin = r2Keys.some(k => k.includes('/map-data/') && k.endsWith('.bin') && !k.includes('field-overview-terrain-m'));
  if (hasSeriesBin && hasNonTerrainFrameBin) return 'series+frames';
  if (hasSeriesBin) return 'series';
  if (hasNonTerrainFrameBin || r2Keys.some(k => k.includes('/map-data/'))) return 'frames';
  return 'none';
}

/** @internal */
export interface ProductionLayoutRow {
  readonly modelId: string;
  readonly projection: string;
  readonly nativeWidth: number;
  readonly nativeHeight: number;
  readonly mapFrames: number;
  readonly runsPerDay: number;
  readonly xcStride: number;
  readonly xcWidth: number;
  readonly xcHeight: number;
  readonly routeWeatherMode: 'global' | 'regional' | 'unsupported';
  readonly routeWeatherTile: number;
  readonly routeWeatherWindowHours: number;
  readonly routeWeatherParts: number;
  readonly routeWeatherRecords: number;
  readonly routeWeatherRawBytes: number;
  readonly routeWeatherEstimatedStoredBytes: number;
  readonly seriesEligibleProd: boolean;
  readonly seriesLiftWindow: number;
  readonly seriesOverviewWindow: number;
  readonly routePackFineBlocks: number;
  readonly routePackDaysCount: number;
  readonly routeWeatherMonthlyStorageUsd: number;
  readonly routeWeatherMonthlyClassAUsd: number;
}

/**
 * Full-grid analytical storage and write-cost model from `PRODUCTS` and measured part gzip ratios (excluding `index.bin`).
 * Assumes 2 retained builds per model in R2 for storage and `expectedRunsPerDay * 30` publishes/month for Class A writes.
 * @internal
 */
export function estimateProductionLayoutCost(
  products: readonly ProductDefinition[],
  gzipRatioByMode: { readonly global: number; readonly regionalStride1: number; readonly regionalPooled: number },
  retainedBuilds = 2
): readonly ProductionLayoutRow[] {
  const prodSeriesSet = new Set(PROD_ROUTE_SERIES.split(',').filter(Boolean));
  return products.map(product => {
    const mapEnd = product.mapEndHour ?? product.frameHours.at(-1)!;
    const mapFrameHours = product.frameHours.filter(h => h <= mapEnd);
    const fineGrid = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor ?? 1).fine;
    const syntheticFrames = mapFrameHours.map(h => ({
      id: `h${String(h).padStart(3, '0')}`,
      validTime: new Date(Date.parse(BENCHMARK_CYCLE) + h * HOUR_MS).toISOString(),
      leadHours: h,
      map: true
    }));
    const synthManifest = {
      surfaces: [
        { kind: 'native', grid: product.grid },
        { kind: 'fine', grid: fineGrid }
      ],
      frames: syntheticFrames
    } as unknown as ManifestV5;
    const rg = routeGrid(product.grid);
    const rw = routeWeatherLayout(synthManifest);
    const rwRecords = rw ? rw.columns * rw.rows * rw.windows : 0;
    const runsPerDay = modelsConfig.models.find(m => m.modelId === product.modelId)?.forecast.expectedRunsPerDay ?? 4;
    const rpGrid = product.terrainSubdivisionFactor && product.terrainSubdivisionFactor > 1 ? fineGrid : product.grid;
    const [rpBx, rpBy] = routePackBlocks(rpGrid);
    const rwRawBytes = rw ? rwRecords * rw.recordBytes : 0;
    const ratio = !rw ? 1 : !rw.spatial ? gzipRatioByMode.global : rw.stride === 1 ? gzipRatioByMode.regionalStride1 : gzipRatioByMode.regionalPooled;
    const indexBytes = rw ? (rw.parts + rwRecords) * 36 + 2048 : 0;
    const rwStored = rw ? Math.round(rwRawBytes * ratio) + indexBytes : 0;
    const monthlyClassAOps = (rw ? rw.parts + 1 : 0) * runsPerDay * 30;
    return {
      modelId: product.modelId,
      projection: product.grid.kind,
      nativeWidth: product.grid.width,
      nativeHeight: product.grid.height,
      mapFrames: mapFrameHours.length,
      runsPerDay,
      xcStride: rg.stride,
      xcWidth: rg.width,
      xcHeight: rg.height,
      routeWeatherMode: !rw ? 'unsupported' : rw.spatial ? 'regional' : 'global',
      routeWeatherTile: rw?.tile ?? 0,
      routeWeatherWindowHours: rw?.hours ?? 0,
      routeWeatherParts: rw?.parts ?? 0,
      routeWeatherRecords: rwRecords,
      routeWeatherRawBytes: rwRawBytes,
      routeWeatherEstimatedStoredBytes: rwStored,
      seriesEligibleProd: prodSeriesSet.has(product.modelId),
      seriesLiftWindow: seriesWindow(LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES),
      seriesOverviewWindow: seriesWindow(WIND_OVERVIEW_CHUNK_BYTES),
      routePackFineBlocks: rpBx * rpBy,
      routePackDaysCount: routePackDays(syntheticFrames, rpGrid).length,
      routeWeatherMonthlyStorageUsd: ((rwStored * retainedBuilds) / 1e9) * R2_STORAGE_PER_GB_MONTH,
      routeWeatherMonthlyClassAUsd: (monthlyClassAOps / 1e6) * R2_CLASS_A_PER_MILLION
    };
  });
}

/* ---- Part A: 10-model API/Worker Replay ---- */

interface CaseSpec {
  readonly label: string;
  readonly product: ProductDefinition;
  readonly width: number;
  readonly height: number;
  readonly wrap: boolean;
  readonly frames: number;
  readonly lat0?: number;
  readonly lon0?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly attachProfiles?: boolean;
}

function buildCaseSpecs(): readonly CaseSpec[] {
  return [
    ...PRODUCTS.map(p => ({
      label: p.modelId,
      product: p,
      width: 35,
      height: 21,
      wrap: false,
      frames: 9,
      ...(p.grid.wrapLongitude ? { lat0: 12, lon0: 0 } : {}),
      attachProfiles: p.modelId === 'icon-eu'
    })),
    { label: 'gfs-global', product: PRODUCTS.find(p => p.modelId === 'gfs')!, width: 32, height: 18, wrap: true, frames: 9, lat0: 17, lon0: -180, dx: 11.25, dy: -1 },
    { label: 'rrfs-multitile', product: PRODUCTS.find(p => p.modelId === 'rrfs')!, width: 66, height: 22, wrap: false, frames: 9 }
  ];
}

async function buildPartAFixtures(cases: readonly CaseSpec[]) {
  const fixtures = new Map<string, StudyFixture>();
  const buildRows: Array<Record<string, unknown>> = [];
  for (const spec of cases) {
    const fix = await buildStudyFixture(spec.product, {
      width: spec.width,
      height: spec.height,
      wrapLongitude: spec.wrap,
      frameCount: spec.frames,
      attachProfiles: spec.attachProfiles,
      lat0Override: spec.lat0,
      lon0Override: spec.lon0,
      dxOverride: spec.dx,
      dyOverride: spec.dy
    });
    fixtures.set(spec.label, fix);
    const rwLay = routeWeatherLayout(fix.manifest);
    const rwRawBytes = rwLay ? rwLay.columns * rwLay.rows * rwLay.windows * rwLay.recordBytes : 0;
    buildRows.push({
      case: spec.label,
      modelId: spec.product.modelId,
      grid: `${spec.width}x${spec.height}`,
      frames: spec.frames,
      xcStride: routeGrid(fix.product.grid).stride,
      rwMode: rwLay ? (rwLay.spatial ? 'regional' : 'global') : 'unsupported',
      rwTile: rwLay?.tile ?? 0,
      rwWindowH: rwLay?.hours ?? 0,
      mapDataBytes: fix.buildStats.mapDataBytes,
      seriesMs: Number(fix.buildStats.seriesMs.toFixed(1)),
      seriesBytes: fix.buildStats.seriesBytes,
      seriesObjects: fix.buildStats.seriesObjects,
      rwMs: Number(fix.buildStats.routeWeatherMs.toFixed(1)),
      rwBytes: fix.buildStats.routeWeatherBytes,
      rwPartBytes: fix.buildStats.routeWeatherPartBytes,
      rwObjects: fix.buildStats.routeWeatherObjects,
      rwRawBytes,
      rwPartGzipRatio: rwRawBytes > 0 ? Number((fix.buildStats.routeWeatherPartBytes / rwRawBytes).toFixed(4)) : 1
    });
  }
  return { fixtures, buildRows };
}

async function runCorrectnessGate(
  cases: readonly CaseSpec[],
  fixtures: ReadonlyMap<string, StudyFixture>,
  createApp: (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp,
  inFlightBytes: () => number
) {
  console.log('Running deterministic correctness gate across all 10 configured models + 2 layout grids...');
  const configs = [
    { name: 'frames', env: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' } },
    { name: 'series-prod', env: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: PROD_ROUTE_SERIES } },
    { name: 'series-all', env: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: ALL_MODEL_IDS } },
    { name: 'route-weather', env: { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: 'off' } }
  ] as const;
  const rows: Array<Record<string, unknown>> = [];
  for (const spec of cases) {
    const fix = fixtures.get(spec.label)!;
    const path = `/v1/models/${fix.modelId}/runs/${fix.buildId}/route-estimate?lat=${fix.origin.lat}&lon=${fix.origin.lon}&time=${fix.midFrameId}`;
    await withStubbedAirspace(fix.origin, {}, async airUrl => {
      let baselineText = '';
      let baselineRoutes = 0;
      const readers: Record<string, ActualReader> = {};
      for (const cfg of configs) {
        (globalThis as { caches?: unknown }).caches = { default: new StudyMemoryCache() };
        const app = createApp({ products: { [fix.modelId]: fix.product } });
        const bucket = makeInstrumentedBucket(fix.objects, fix.shardSha, inFlightBytes);
        const res = await callApi(app, path, bucket, { AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: airUrl(`parity-${spec.label}-${cfg.name}`), ...cfg.env });
        if (res.status !== 200) throw new Error(`Parity failed (${spec.label}/${cfg.name}): HTTP ${res.status} ${res.bodyText}`);
        const parsed = JSON.parse(res.bodyText) as RouteEstimateResponse;
        if (!parsed.routes.length) throw new Error(`Expected routes for ${spec.label}/${cfg.name}, got ${parsed.summary.unflyableReason}`);
        if (cfg.name === 'frames') {
          baselineText = res.bodyText;
          baselineRoutes = parsed.routes.length;
        } else if (res.bodyText !== baselineText) {
          throw new Error(`Parity mismatch on ${spec.label}/${cfg.name}`);
        }
        if (inFlightBytes() !== 0) throw new Error(`Leaked allocation bytes after ${spec.label}/${cfg.name}`);
        readers[cfg.name] = detectActualReader(res.rawServerTiming, res.keysRead);
      }
      rows.push({
        case: spec.label,
        modelId: fix.modelId,
        routes: baselineRoutes,
        framesReader: readers['frames'],
        seriesProdReader: readers['series-prod'],
        seriesAllReader: readers['series-all'],
        compactReader: readers['route-weather'],
        byteIdentical: true
      });
    });
  }
  console.log(`Correctness gate PASSED: ${rows.length}/${cases.length} cases byte-identical across all readers.`);
  return rows;
}

async function runEdgeAndFailureMatrix(
  fixtures: ReadonlyMap<string, StudyFixture>,
  createApp: (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp,
  inFlightBytes: () => number
) {
  console.log('Running missing, sparse-edge, late-prune, no-task, and failure checks...');
  const edgeCases: Array<Record<string, unknown>> = [];
  const runProbe = async (
    fix: StudyFixture,
    frameId: string,
    airOpts: { readonly blockingCtr?: boolean; readonly failTile?: boolean },
    env: Record<string, unknown>,
    tag: string,
    opts?: {
      readonly objects?: ReadonlyMap<string, Uint8Array>;
      readonly hook?: (key: string, range?: { offset: number; length: number }) => 'null' | 'corrupt' | 'ok';
      readonly signal?: AbortSignal;
    }
  ) => {
    const cache = new StudyMemoryCache();
    (globalThis as { caches?: unknown }).caches = { default: cache };
    const app = createApp({ products: { [fix.modelId]: fix.product } });
    const path = `/v1/models/${fix.modelId}/runs/${fix.buildId}/route-estimate?lat=${fix.origin.lat}&lon=${fix.origin.lon}&time=${frameId}`;
    return withStubbedAirspace(fix.origin, airOpts, async airUrl => {
      const bucket = makeInstrumentedBucket(opts?.objects ?? fix.objects, fix.shardSha, inFlightBytes, opts?.hook);
      const res = await callApi(app, path, bucket, { AV_AIRSPACE_URL: airUrl(tag), ...env }, opts?.signal);
      return { res, cache, reader: detectActualReader(res.rawServerTiming, res.keysRead), leakedBytes: inFlightBytes() };
    });
  };

  // 1. Missing copies under production config
  for (const modelId of ['gfs', 'icon-eu', 'rrfs'] as const) {
    const fix = fixtures.get(modelId)!;
    const base = await runProbe(fix, fix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, `miss-base-${modelId}`);
    const noRw = new Map([...fix.objects].filter(([k]) => !k.startsWith('route-weather/')));
    const miss = await runProbe(fix, fix.midFrameId, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: PROD_ROUTE_SERIES }, `miss-rw-${modelId}`, { objects: noRw });
    edgeCases.push({ category: 'missing-copy', case: `${modelId}:route-weather-absent`, status: miss.res.status, actualReader: miss.reader, exactMatch: miss.res.bodyText === base.res.bodyText, r2Reads: miss.res.r2Reads, r2Bytes: miss.res.r2Bytes, leakedBytes: miss.leakedBytes });
  }

  // 2. Sparse spatial edge (STATUS_OUTSIDE border on rrfs) & sparse 2-frame window (icon-eu)
  {
    const sparseFix = await buildStudyFixture(PRODUCTS.find(p => p.modelId === 'rrfs')!, { width: 35, height: 21, wrapLongitude: false, frameCount: 9, sparseEdge: true });
    const fr = await runProbe(sparseFix, sparseFix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, 'sparse-fr');
    const rw = await runProbe(sparseFix, sparseFix.midFrameId, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: 'off' }, 'sparse-rw');
    const ser = await runProbe(sparseFix, sparseFix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: ALL_MODEL_IDS }, 'sparse-ser');
    edgeCases.push({ category: 'sparse-edge', case: 'rrfs:coverage-edge-status-outside', status: rw.res.status, actualReader: `${rw.reader} / ${ser.reader} / ${fr.reader}`, exactMatch: rw.res.bodyText === fr.res.bodyText && ser.res.bodyText === fr.res.bodyText, r2Reads: `${rw.res.r2Reads} / ${ser.res.r2Reads} / ${fr.res.r2Reads}`, r2Bytes: `${rw.res.r2Bytes} / ${ser.res.r2Bytes} / ${fr.res.r2Bytes}`, leakedBytes: ser.leakedBytes });

    const iconEu = fixtures.get('icon-eu')!;
    const fr2 = await runProbe(iconEu, iconEu.lateSparseFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, 'late2-fr');
    const ser2 = await runProbe(iconEu, iconEu.lateSparseFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: PROD_ROUTE_SERIES }, 'late2-ser');
    const rw2 = await runProbe(iconEu, iconEu.lateSparseFrameId, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: 'off' }, 'late2-rw');
    edgeCases.push({ category: 'sparse-edge', case: 'icon-eu:2-frame-late-window', status: rw2.res.status, actualReader: `rw=${rw2.reader}, series=${ser2.reader}`, exactMatch: rw2.res.bodyText === fr2.res.bodyText && ser2.res.bodyText === fr2.res.bodyText, r2Reads: `rw=${rw2.res.r2Reads}, series=${ser2.res.r2Reads}, frames=${fr2.res.r2Reads}`, r2Bytes: `rw=${rw2.res.r2Bytes}, series=${ser2.res.r2Bytes}, frames=${fr2.res.r2Bytes}`, leakedBytes: rw2.leakedBytes });
  }

  // 3. Late prune mid-request (route-weather 2nd window null -> restart; series 2nd bin null -> series+frames)
  for (const modelId of ['icon-ch1', 'icon-eu'] as const) {
    const fix = fixtures.get(modelId)!;
    const base = await runProbe(fix, fix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, `prune-base-${modelId}`);
    let rwRanges = 0;
    const prRw = await runProbe(fix, fix.midFrameId, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: PROD_ROUTE_SERIES }, `prune-rw-${modelId}`, {
      hook: (key, range) => (key.startsWith('route-weather/') && range && ++rwRanges === 2 ? 'null' : 'ok')
    });
    edgeCases.push({ category: 'late-prune', case: `${modelId}:route-weather-2nd-window-pruned`, status: prRw.res.status, actualReader: prRw.reader, exactMatch: prRw.res.bodyText === base.res.bodyText, r2Reads: prRw.res.r2Reads, r2Bytes: prRw.res.r2Bytes, leakedBytes: prRw.leakedBytes });
    if (modelId === 'icon-eu') {
      let serBins = 0;
      const prSer = await runProbe(fix, fix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: PROD_ROUTE_SERIES }, 'prune-ser-icon-eu', {
        hook: (key, range) => (key.startsWith('series/') && key.endsWith('.bin') && range && ++serBins === 2 ? 'null' : 'ok')
      });
      edgeCases.push({ category: 'late-prune', case: 'icon-eu:series-2nd-bin-pruned', status: prSer.res.status, actualReader: prSer.reader, exactMatch: prSer.res.bodyText === base.res.bodyText, r2Reads: prSer.res.r2Reads, r2Bytes: prSer.res.r2Bytes, leakedBytes: prSer.leakedBytes });
    }
  }

  // 4. Successful no-task cases (reported separately)
  {
    const iconEuProd = PRODUCTS.find(p => p.modelId === 'icon-eu')!;
    const iconEu = fixtures.get('icon-eu')!;
    const nightFix = await buildStudyFixture(iconEuProd, { width: 35, height: 21, wrapLongitude: false, frameCount: 15, lat0Override: 48, lon0Override: 9 });
    const night = await runProbe(nightFix, nightFix.manifest.frames.at(-1)!.id, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'no-task-night');
    const nightBody = JSON.parse(night.res.bodyText) as RouteEstimateResponse;
    edgeCases.push({ category: 'no-task', case: 'icon-eu:no-daylight', status: night.res.status, unflyableReason: nightBody.summary.unflyableReason, routes: nightBody.routes.length, actualReader: night.reader, r2Reads: night.res.r2Reads, weatherReads: night.res.weatherReads, r2Bytes: night.res.r2Bytes, leakedBytes: night.leakedBytes });

    const ctrRw = await runProbe(iconEu, iconEu.midFrameId, { blockingCtr: true }, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'no-task-ctr-rw');
    const ctrFr = await runProbe(iconEu, iconEu.midFrameId, { blockingCtr: true }, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, 'no-task-ctr-fr');
    const ctrBody = JSON.parse(ctrRw.res.bodyText) as RouteEstimateResponse;
    edgeCases.push({ category: 'no-task', case: 'icon-eu:hazard-airspace-ctr', status: ctrRw.res.status, unflyableReason: ctrBody.summary.unflyableReason, routes: ctrBody.routes.length, actualReader: ctrRw.reader, exactMatch: ctrRw.res.bodyText === ctrFr.res.bodyText, r2Reads: ctrRw.res.r2Reads, r2Bytes: ctrRw.res.r2Bytes, leakedBytes: ctrRw.leakedBytes });

    const noLiftFix = await buildStudyFixture(iconEuProd, { width: 35, height: 21, wrapLongitude: false, frameCount: 9, noLift: true });
    const nlRw = await runProbe(noLiftFix, noLiftFix.midFrameId, {}, { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'no-task-nl-rw');
    const nlFr = await runProbe(noLiftFix, noLiftFix.midFrameId, {}, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }, 'no-task-nl-fr');
    const nlBody = JSON.parse(nlRw.res.bodyText) as RouteEstimateResponse;
    edgeCases.push({ category: 'no-task', case: 'icon-eu:no-lift', status: nlRw.res.status, unflyableReason: nlBody.summary.unflyableReason, routes: nlBody.routes.length, actualReader: nlRw.reader, exactMatch: nlRw.res.bodyText === nlFr.res.bodyText, r2Reads: nlRw.res.r2Reads, r2Bytes: nlRw.res.r2Bytes, leakedBytes: nlRw.leakedBytes });
  }

  // 5. Failures & timeouts (AV_RESPONSE_CACHE=on + fresh StudyMemoryCache asserting routeEstimateCached === false)
  {
    const iconEu = fixtures.get('icon-eu')!;
    const prefix = routeWeatherPrefix('icon-eu', iconEu.buildId);
    const second = parseRouteWeatherIndex(iconEu.objects.get(routeWeatherKey(prefix))!, iconEu.manifest, iconEu.mapDataRef)(1, 0);
    const partKey = routeWeatherKey(prefix, second.part);
    const corrupt = await runProbe(iconEu, iconEu.midFrameId, {}, { AV_RESPONSE_CACHE: 'on', AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'fail-corrupt', {
      hook: (k, r) => (k === partKey && r ? 'corrupt' : 'ok')
    });
    if (corrupt.cache.hasKeyContaining('/route-estimate')) throw new Error('Corrupt response must never be cached');
    edgeCases.push({ category: 'failure', case: 'icon-eu:corrupt-route-weather-digest', status: corrupt.res.status, title: (JSON.parse(corrupt.res.bodyText) as { title?: string }).title, routeEstimateCached: false, admitCachePuts: corrupt.cache.puts, leakedBytes: corrupt.leakedBytes });

    const airFail = await runProbe(iconEu, iconEu.midFrameId, { failTile: true }, { AV_RESPONSE_CACHE: 'on', AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'fail-air');
    if (airFail.cache.hasKeyContaining('/route-estimate')) throw new Error('Airspace-unavailable response must never be cached');
    edgeCases.push({ category: 'failure', case: 'icon-eu:missing-airspace-tile', status: airFail.res.status, title: (JSON.parse(airFail.res.bodyText) as { title?: string }).title, routeEstimateCached: false, admitCachePuts: airFail.cache.puts, leakedBytes: airFail.leakedBytes });

    const ctrl = new AbortController();
    ctrl.abort(new Error('study-abort'));
    const abort = await runProbe(iconEu, iconEu.midFrameId, {}, { AV_RESPONSE_CACHE: 'on', AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'fail-abort', { signal: ctrl.signal });
    if (abort.cache.hasKeyContaining('/route-estimate')) throw new Error('Client-abort response must never be cached');
    edgeCases.push({ category: 'failure', case: 'icon-eu:client-abort', status: abort.res.status, r2Reads: abort.res.r2Reads, routeEstimateCached: false, leakedBytes: abort.leakedBytes });

    const origNow = performance.now.bind(performance);
    let jumped = false;
    performance.now = () => (jumped ? origNow() + 20_000 : origNow());
    try {
      const timeout = await runProbe(iconEu, iconEu.midFrameId, {}, { AV_RESPONSE_CACHE: 'on', AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER }, 'fail-timeout', {
        hook: key => {
          if (key.includes('route-weather/')) jumped = true;
          return 'ok';
        }
      });
      if (timeout.cache.hasKeyContaining('/route-estimate')) throw new Error('Timeout response must never be cached');
      const parsed = JSON.parse(timeout.res.bodyText) as { title?: string; detail?: string };
      edgeCases.push({ category: 'timeout', case: 'icon-eu:deadline-overrun', status: timeout.res.status, title: parsed.title, detail: parsed.detail, routeEstimateCached: false, admitCachePuts: timeout.cache.puts, leakedBytes: timeout.leakedBytes });
    } finally {
      performance.now = origNow;
    }
  }
  return edgeCases;
}

async function runPairedApiTimings(
  cases: readonly CaseSpec[],
  fixtures: ReadonlyMap<string, StudyFixture>,
  samples: number,
  createApp: (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp,
  inFlightBytes: () => number
) {
  const timedReaders = [
    { name: 'route-weather', env: { AV_ROUTE_WEATHER: PROD_ROUTE_WEATHER, AV_ROUTE_SERIES: 'off' } },
    { name: 'series', env: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: ALL_MODEL_IDS } },
    { name: 'frames', env: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' } }
  ] as const;
  const rows: Array<Record<string, unknown>> = [];
  console.log(`Timing paired cold-isolate, warm-isolate, and warm-cache runs (n=${samples})...`);
  for (const spec of cases) {
    const tCase = performance.now();
    const fix = fixtures.get(spec.label)!;
    const app = createApp({ products: { [fix.modelId]: fix.product } });
    const path = `/v1/models/${fix.modelId}/runs/${fix.buildId}/route-estimate?lat=${fix.origin.lat}&lon=${fix.origin.lon}&time=${fix.midFrameId}`;
    await withStubbedAirspace(fix.origin, {}, async airUrl => {
      const accs = timedReaders.map(cfg => ({
        cfg,
        coldWalls: [] as number[],
        coldLattices: [] as number[],
        coldSolves: [] as number[],
        coldReads: [] as number[],
        coldBytes: [] as number[],
        coldPeakAlloc: [] as number[],
        coldReader: '' as ActualReader | '',
        bodyBytes: 0,
        gzipBytes: 0,
        warmIsoWalls: [] as number[],
        warmIsoReads: [] as number[],
        warmIsoBytes: [] as number[],
        warmIsoCacheHits: [] as number[],
        warmCacheWalls: [] as number[],
        warmCacheReads: [] as number[]
      }));

      for (let i = 0; i < samples; i++) {
        for (const acc of accs) {
          (globalThis as { caches?: unknown }).caches = { default: new StudyMemoryCache() };
          const bucket = makeInstrumentedBucket(fix.objects, fix.shardSha, inFlightBytes);
          const m = await callApi(app, path, bucket, { AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: airUrl(`cold-${spec.label}-${acc.cfg.name}-${i}`), ...acc.cfg.env });
          if (m.status !== 200) throw new Error(`Cold timing error ${spec.label}/${acc.cfg.name}: ${m.status}`);
          const st = parseServerTiming(m.rawServerTiming);
          if (!acc.coldReader) {
            acc.coldReader = detectActualReader(m.rawServerTiming, m.keysRead);
            acc.bodyBytes = m.bodyBytes;
            acc.gzipBytes = m.gzipBytes;
          }
          acc.coldWalls.push(m.wallMs);
          if (st.latticeMs !== null) acc.coldLattices.push(st.latticeMs);
          if (st.solveMs !== null) acc.coldSolves.push(st.solveMs);
          acc.coldReads.push(m.r2Reads);
          acc.coldBytes.push(m.r2Bytes);
          acc.coldPeakAlloc.push(m.peakAllocBytes);
        }
      }

      const warmIsoStates = accs.map(acc => ({
        acc,
        bucket: makeInstrumentedBucket(fix.objects, fix.shardSha, inFlightBytes),
        env: { AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: airUrl(`warm-iso-${spec.label}-${acc.cfg.name}`), ...acc.cfg.env }
      }));
      (globalThis as { caches?: unknown }).caches = { default: new StudyMemoryCache() };
      for (const s of warmIsoStates) {
        const prime = await callApi(app, path, s.bucket, s.env);
        if (prime.status !== 200) throw new Error(`Warm-iso prime error ${spec.label}/${s.acc.cfg.name}: ${prime.status}`);
      }
      for (let i = 0; i < samples; i++) {
        for (const s of warmIsoStates) {
          const m = await callApi(app, path, s.bucket, s.env);
          if (m.status !== 200) throw new Error(`Warm-iso error ${spec.label}/${s.acc.cfg.name}: ${m.status}`);
          s.acc.warmIsoWalls.push(m.wallMs);
          s.acc.warmIsoReads.push(m.r2Reads);
          s.acc.warmIsoBytes.push(m.r2Bytes);
          s.acc.warmIsoCacheHits.push(m.cacheHits);
        }
      }

      const warmCacheStates = accs.map(acc => ({
        acc,
        cache: new StudyMemoryCache(),
        bucket: makeInstrumentedBucket(fix.objects, fix.shardSha, inFlightBytes),
        env: { AV_RESPONSE_CACHE: 'on', AV_AIRSPACE_URL: airUrl(`warm-cache-${spec.label}-${acc.cfg.name}`), ...acc.cfg.env }
      }));
      for (const s of warmCacheStates) {
        (globalThis as { caches?: unknown }).caches = { default: s.cache };
        const prime = await callApi(app, path, s.bucket, s.env);
        if (prime.status !== 200) throw new Error(`Warm-cache prime error ${spec.label}/${s.acc.cfg.name}: ${prime.status}`);
      }
      for (let i = 0; i < samples; i++) {
        for (const s of warmCacheStates) {
          (globalThis as { caches?: unknown }).caches = { default: s.cache };
          const m = await callApi(app, path, s.bucket, s.env);
          if (m.status !== 200 || m.responseCache !== 'hit' || m.r2Reads !== 0) {
            throw new Error(`Warm-cache invariant failed ${spec.label}/${s.acc.cfg.name}: status=${m.status} cache=${m.responseCache} reads=${m.r2Reads}`);
          }
          s.acc.warmCacheWalls.push(m.wallMs);
          s.acc.warmCacheReads.push(m.r2Reads);
        }
      }

      for (const acc of accs) {
        const coldStat = summarizeStats(acc.coldWalls);
        const warmIsoStat = summarizeStats(acc.warmIsoWalls);
        const warmCacheStat = summarizeStats(acc.warmCacheWalls);
        rows.push({
          case: spec.label,
          modelId: fix.modelId,
          config: acc.cfg.name,
          actualReader: acc.coldReader,
          n: samples,
          coldMedMs: Number(coldStat.median.toFixed(2)),
          coldP95Ms: Number(coldStat.p95.toFixed(2)),
          coldLatticeMedMs: Number(summarizeStats(acc.coldLattices).median.toFixed(2)),
          coldSolveMedMs: Number(summarizeStats(acc.coldSolves).median.toFixed(2)),
          coldR2Reads: summarizeStats(acc.coldReads).median,
          coldR2Bytes: summarizeStats(acc.coldBytes).median,
          coldPeakAllocBytes: summarizeStats(acc.coldPeakAlloc).max,
          warmIsoMedMs: Number(warmIsoStat.median.toFixed(2)),
          warmIsoP95Ms: Number(warmIsoStat.p95.toFixed(2)),
          warmIsoR2Reads: summarizeStats(acc.warmIsoReads).median,
          warmIsoR2Bytes: summarizeStats(acc.warmIsoBytes).median,
          warmIsoCacheHits: summarizeStats(acc.warmIsoCacheHits).median,
          warmCacheMedMs: Number(warmCacheStat.median.toFixed(2)),
          warmCacheP95Ms: Number(warmCacheStat.p95.toFixed(2)),
          warmCacheR2Reads: 0,
          warmCacheHeader: 'hit',
          responseBytes: acc.bodyBytes,
          responseGzipBytes: acc.gzipBytes
        });
      }
    });
    console.log(`  timed ${spec.label} (${(performance.now() - tCase).toFixed(0)} ms)`);
  }
  return rows;
}

async function runWorkloadOverlap(
  iconEu: StudyFixture,
  createApp: (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp,
  inFlightBytes: () => number
) {
  console.log('Recording matched map, route preview, and offline workload R2 key overlap on icon-eu...');
  const basePath = `/v1/models/icon-eu/runs/${iconEu.buildId}`;
  const fineSurf = routePackSurface(iconEu.manifest.surfaces)!;
  const [maxBx, maxBy] = routePackBlocks(fineSurf.grid);
  const packBlocks: Array<readonly [number, number]> = [];
  for (let by = 0; by < Math.min(2, maxBy); by++) for (let bx = 0; bx < Math.min(2, maxBx); bx++) packBlocks.push([bx, by]);
  const dayFrameIds = iconEu.manifest.frames.map(f => f.id);
  const stopCoords = [0, 1, 2, 3].map(i => {
    const pt = gridToGeographic(iconEu.product.grid, 8 + i * 6, 10)!;
    return { lat: Number(pt.lat.toFixed(5)), lon: Number(pt.lon.toFixed(5)) };
  });

  const workloadKeys = new Map<string, Set<string>>();
  const workloadStats: Array<Record<string, unknown>> = [];
  await withStubbedAirspace(iconEu.origin, {}, async airUrl => {
    const run = async (name: string, calls: readonly { readonly path: string; readonly envExtra?: Record<string, string> }[]) => {
      (globalThis as { caches?: unknown }).caches = { default: new StudyMemoryCache() };
      const app = createApp({ products: { 'icon-eu': iconEu.product } });
      const bucket = makeInstrumentedBucket(iconEu.objects, iconEu.shardSha, inFlightBytes);
      const keys = new Set<string>();
      let reads = 0;
      let bytes = 0;
      let respBytes = 0;
      let gzBytes = 0;
      let wallMs = 0;
      for (const c of calls) {
        const m = await callApi(app, c.path, bucket, { AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: airUrl(`ov-${name}`), ...c.envExtra });
        if (m.status !== 200) throw new Error(`Workload ${name} failed on ${c.path}: ${m.status} ${m.bodyText}`);
        for (const k of m.keysRead) if (!k.startsWith('catalog/') && !k.endsWith('/manifest.json')) keys.add(k);
        reads += m.r2Reads;
        bytes += m.r2Bytes;
        respBytes += m.bodyBytes;
        gzBytes += m.gzipBytes;
        wallMs += m.wallMs;
      }
      workloadKeys.set(name, keys);
      workloadStats.push({ workload: name, httpCalls: calls.length, r2Reads: reads, r2Bytes: bytes, distinctPayloadKeys: keys.size, responseBytes: respBytes, gzipBytes: gzBytes, wallMs: Number(wallMs.toFixed(2)) });
    };

    const estPath = `${basePath}/route-estimate?lat=${iconEu.origin.lat}&lon=${iconEu.origin.lon}&time=${iconEu.midFrameId}`;
    await run('estimate:route-weather', [{ path: estPath, envExtra: { AV_ROUTE_WEATHER: '*', AV_ROUTE_SERIES: 'off' } }]);
    await run('estimate:series', [{ path: estPath, envExtra: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'icon-eu' } }]);
    await run('estimate:frames', [{ path: estPath, envExtra: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' } }]);
    await run('preview:route-pack-single', packBlocks.map(([bx, by]) => ({ path: `${basePath}/route-pack?block=${bx},${by}&day=0&version=2` })));
    await run('offline:route-packs-batch', [{ path: `${basePath}/route-packs?blocks=${packBlocks.map(([bx, by]) => `${bx},${by}`).join(';')}&day=0&version=2` }]);
    const stopCalls: Array<{ readonly path: string }> = [];
    for (const sc of stopCoords) {
      for (let off = 0; off < dayFrameIds.length; off += 8) {
        const pageFrames = dayFrameIds.slice(off, off + 8).join(',');
        stopCalls.push({ path: `${basePath}/profile?lat=${sc.lat}&lon=${sc.lon}&frame=${pageFrames}` });
        stopCalls.push({ path: `${basePath}/sample?lat=${sc.lat}&lon=${sc.lon}&frame=${pageFrames}&layers=usable-lift-msl,usable-lift-agl,thermal-velocity` });
      }
    }
    await run('v2-along:4stops+packs', [...stopCalls, ...packBlocks.map(([bx, by]) => ({ path: `${basePath}/route-pack?block=${bx},${by}&day=0&version=2` }))]);
    const liftKind = `lift-${liftOverviewStrides(fineSurf.grid)[0]}`;
    const ovKind = `overview-${overviewStrides(iconEu.product.grid)[0]}`;
    await run('map:frame-pack', [{ path: `${basePath}/data/${iconEu.midFrameId}/pack?spans=${liftKind}:0,${ovKind}:0,field-thermal-velocity:0` }]);
    await run('map+offline:series-pack', [{ path: `${basePath}/series/pack?order=plane&runs=${liftKind}:0:0,${ovKind}:0:0,field-thermal-velocity:0:0` }]);
  });

  const names = [...workloadKeys.keys()];
  const overlapPairs: Array<{ readonly a: string; readonly b: string; readonly sharedKeys: number; readonly sampleKeys: readonly string[] }> = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const shared = [...workloadKeys.get(names[i]!)!].filter(k => workloadKeys.get(names[j]!)!.has(k));
      if (shared.length) overlapPairs.push({ a: names[i]!, b: names[j]!, sharedKeys: shared.length, sampleKeys: shared.slice(0, 3) });
    }
  }
  return { workloadStats, overlapPairs };
}

async function runApiStudy(samples: number, alpsPartGzipRatio: number) {
  console.log(`\n=== PART A: 10-Model API/Worker Replay (n=${samples} paired samples/state) ===`);
  const { createApp, inFlightAllocationBytes } = await loadApiModules();
  const origCaches = (globalThis as { caches?: unknown }).caches;
  try {
    const cases = buildCaseSpecs();
    const { fixtures, buildRows } = await buildPartAFixtures(cases);
    const parityRows = await runCorrectnessGate(cases, fixtures, createApp, inFlightAllocationBytes);
    const edgeCases = await runEdgeAndFailureMatrix(fixtures, createApp, inFlightAllocationBytes);
    const timingRows = await runPairedApiTimings(cases, fixtures, samples, createApp, inFlightAllocationBytes);
    const { workloadStats, overlapPairs } = await runWorkloadOverlap(fixtures.get('icon-eu')!, createApp, inFlightAllocationBytes);
    const productionSizing = estimateProductionLayoutCost(PRODUCTS, {
      global: alpsPartGzipRatio,
      regionalStride1: alpsPartGzipRatio,
      regionalPooled: alpsPartGzipRatio
    });
    return { parityRows, edgeCases, buildRows, timingRows, workloadStats, overlapPairs, productionSizing };
  } finally {
    (globalThis as { caches?: unknown }).caches = origCaches;
  }
}

/* ---- Part B: Local workerd HTTP Replay ---- */

async function startLocalAirspaceServer() {
  const port = await freePort();
  const server = createHttpServer((req, res) => {
    const answer = landAnswer(`http://127.0.0.1:${port}${req.url ?? '/'}`);
    if (!answer) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(answer.status, { 'content-type': answer.type, 'content-length': String(answer.body.length), 'access-control-allow-origin': '*' });
    res.end(answer.body);
  });
  await new Promise<void>(r => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${port}/airspace/${AIRSPACE_RELEASE}`,
    close: () => new Promise<void>((res, rej) => server.close(err => (err ? rej(err) : res())))
  };
}

async function startLocalWrangler(persistTo: string, vars: Record<string, string>, fixedPort?: number) {
  const port = fixedPort ?? (await freePort());
  const apiDir = join(ROOT, 'apps/api');
  const args = [
    join(ROOT, 'node_modules/wrangler/bin/wrangler.js'),
    'dev',
    join(ROOT, 'scripts/fixtures/alps-worker.mjs'),
    '--config',
    join(apiDir, 'wrangler.json'),
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--persist-to',
    persistTo,
    '--log-level',
    'error',
    '--show-interactive-dev-session=false',
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])
  ];
  const child = spawn(process.execPath, args, { cwd: apiDir, stdio: 'inherit', detached: process.platform !== 'win32' });
  const stop = async () => {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
      else child.kill('SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    await new Promise<void>(done => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
        return;
      }
      const force = setTimeout(() => {
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          /* already stopped */
        }
        done();
      }, 3_000).unref();
      child.once('close', () => {
        clearTimeout(force);
        done();
      });
    });
  };
  try {
    await waitForHttp(`http://127.0.0.1:${port}/healthz`, Date.now() + 30_000);
    return { url: `http://127.0.0.1:${port}`, close: stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

interface HttpSample {
  readonly status: number;
  readonly ttfbMs: number;
  readonly fullMs: number;
  readonly bodyBytes: number;
  readonly r2Reads: number;
  readonly r2Bytes: number;
  readonly responseCache: string;
  readonly serverTiming: ParsedServerTiming;
  readonly bodyText: string;
}

async function timedHttpGet(url: string): Promise<HttpSample> {
  const t0 = performance.now();
  const res = await fetch(url, { headers: { 'accept-encoding': 'gzip' } });
  const ttfbMs = performance.now() - t0;
  const buf = new Uint8Array(await res.arrayBuffer());
  const fullMs = performance.now() - t0;
  return {
    status: res.status,
    ttfbMs,
    fullMs,
    bodyBytes: buf.byteLength,
    r2Reads: Number(res.headers.get('x-av-r2-reads') ?? '0'),
    r2Bytes: Number(res.headers.get('x-av-r2-bytes') ?? '0'),
    responseCache: res.headers.get('x-av-response-cache') ?? 'none',
    serverTiming: parseServerTiming(res.headers.get('server-timing')),
    bodyText: new TextDecoder().decode(buf)
  };
}

interface PreparedAlps {
  readonly data: Awaited<ReturnType<typeof prepareAlpsData>>;
  readonly seeded: Awaited<ReturnType<typeof seedAlpsCopies>>;
  readonly studyFrame: { readonly id: string; readonly validTime: string };
}

async function prepareSeededAlps(): Promise<PreparedAlps> {
  console.log('\nPreparing local Alps v5 fixture with series and route-weather copies...');
  // Start at +48h (Day +2 "best day" in @av/sample) so frames[8] (09:00 Vienna) stays >24h ahead of wall clock.
  const data = await prepareAlpsData({}, 48);
  const seeded = await seedAlpsCopies(data.root, data.persistTo, data.model, data.buildId);
  return { data, seeded, studyFrame: data.frames[8] ?? data.frames[0]! };
}

async function runWorkerdStudy(alps: PreparedAlps, samples: number) {
  console.log(`\n=== PART B: Local workerd HTTP Replay (Alps fixture, n=${samples} paired) ===`);
  const air = await startLocalAirspaceServer();
  const basePath = `/v1/models/${alps.data.model}/runs/${alps.data.buildId}`;
  const estPath = `${basePath}/route-estimate?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&time=${encodeURIComponent(alps.studyFrame.validTime)}`;
  const modes = [
    { name: 'route-weather', vars: { AV_ROUTE_WEATHER: '*', AV_ROUTE_SERIES: 'off' } },
    { name: 'series', vars: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: alps.data.model } },
    { name: 'frames', vars: { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' } }
  ] as const;

  const estimateRows: Array<Record<string, unknown>> = [];
  const endpointRows: Array<Record<string, unknown>> = [];
  let baselineBody = '';
  let suggestedEstimate: RouteEstimateResponse | null = null;

  try {
    const stateOffDirs = await Promise.all(modes.map(m => mkdtemp(join(tmpdir(), `av-wd-off-${m.name}-`))));
    const stateOnDirs = await Promise.all(modes.map(m => mkdtemp(join(tmpdir(), `av-wd-on-${m.name}-`))));
    await Promise.all([...stateOffDirs, ...stateOnDirs].map(d => cp(alps.data.persistTo, d, { recursive: true })));
    try {
      const coldSamples: HttpSample[] = [];
      const warmIsoByMode: HttpSample[][] = modes.map(() => []);
      const warmCacheByMode: HttpSample[][] = modes.map(() => []);

      const workersOff: Array<Awaited<ReturnType<typeof startLocalWrangler>>> = [];
      try {
        for (let m = 0; m < modes.length; m++) {
          workersOff.push(await startLocalWrangler(stateOffDirs[m]!, { AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: air.url, ...modes[m]!.vars }));
        }
        for (let m = 0; m < modes.length; m++) {
          const first = await timedHttpGet(`${workersOff[m]!.url}${estPath}`);
          if (first.status !== 200) throw new Error(`workerd ${modes[m]!.name} failed: ${first.status} ${first.bodyText}`);
          if (!baselineBody) {
            baselineBody = first.bodyText;
            suggestedEstimate = JSON.parse(first.bodyText) as RouteEstimateResponse;
          } else if (first.bodyText !== baselineBody) {
            throw new Error(`workerd parity mismatch for ${modes[m]!.name}`);
          }
          coldSamples.push(first);
        }
        for (let i = 0; i < samples; i++) {
          for (let m = 0; m < modes.length; m++) {
            const s = await timedHttpGet(`${workersOff[m]!.url}${estPath}`);
            if (s.status !== 200) throw new Error(`workerd warmIso ${modes[m]!.name} failed: ${s.status}`);
            warmIsoByMode[m]!.push(s);
          }
        }
      } finally {
        await Promise.all(workersOff.map(w => w.close()));
      }

      const workersOn: Array<Awaited<ReturnType<typeof startLocalWrangler>>> = [];
      try {
        for (let m = 0; m < modes.length; m++) {
          workersOn.push(await startLocalWrangler(stateOnDirs[m]!, { AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: 'on', AV_AIRSPACE_URL: air.url, ...modes[m]!.vars }));
        }
        for (let m = 0; m < modes.length; m++) {
          const prime = await timedHttpGet(`${workersOn[m]!.url}${estPath}`);
          if (prime.status !== 200) throw new Error(`workerd prime ${modes[m]!.name} failed: ${prime.status}`);
        }
        for (let i = 0; i < samples; i++) {
          for (let m = 0; m < modes.length; m++) {
            const s = await timedHttpGet(`${workersOn[m]!.url}${estPath}`);
            if (s.status !== 200 || s.responseCache !== 'hit' || s.r2Reads !== 0) {
              throw new Error(`workerd warmCache invariant failed ${modes[m]!.name}: status=${s.status} cache=${s.responseCache} reads=${s.r2Reads}`);
            }
            warmCacheByMode[m]!.push(s);
          }
        }
      } finally {
        await Promise.all(workersOn.map(w => w.close()));
      }

      for (let m = 0; m < modes.length; m++) {
        const mode = modes[m]!;
        const cold1 = coldSamples[m]!;
        const iso = warmIsoByMode[m]!;
        const hit = warmCacheByMode[m]!;
        const isoTtfb = summarizeStats(iso.map(s => s.ttfbMs));
        const isoFull = summarizeStats(iso.map(s => s.fullMs));
        const isoR2 = summarizeStats(iso.map(s => s.serverTiming.r2Ms ?? 0));
        const isoLat = summarizeStats(iso.map(s => s.serverTiming.latticeMs ?? 0));
        const isoSolve = summarizeStats(iso.map(s => s.serverTiming.solveMs ?? 0));
        const hitTtfb = summarizeStats(hit.map(s => s.ttfbMs));
        const hitFull = summarizeStats(hit.map(s => s.fullMs));
        const actualTag = cold1.serverTiming.routeWeather ? 'route-weather' : cold1.serverTiming.series ? 'series' : 'frames';
        console.log(
          `  workerd ${mode.name} (actual=${actualTag}): routes=${suggestedEstimate!.routes.length}, cold1(n=1)=${cold1.fullMs.toFixed(1)} ms (${cold1.r2Reads} reads, ${cold1.r2Bytes} B), warmIso(n=${samples}) med=${isoFull.median.toFixed(1)} ms (lat=${isoLat.median.toFixed(1)} solve=${isoSolve.median.toFixed(1)} r2=${isoR2.median.toFixed(1)}) p95=${isoFull.p95.toFixed(1)} ms, warmCache med=${hitFull.median.toFixed(1)} ms`
        );
        estimateRows.push({
          mode: mode.name,
          actualTag,
          routes: suggestedEstimate!.routes.length,
          parityOk: true,
          cold1N: 1,
          cold1TtfbMs: Number(cold1.ttfbMs.toFixed(2)),
          cold1FullMs: Number(cold1.fullMs.toFixed(2)),
          cold1R2Reads: cold1.r2Reads,
          cold1R2Bytes: cold1.r2Bytes,
          n: samples,
          warmIsoTtfbMedMs: Number(isoTtfb.median.toFixed(2)),
          warmIsoTtfbP95Ms: Number(isoTtfb.p95.toFixed(2)),
          warmIsoFullMedMs: Number(isoFull.median.toFixed(2)),
          warmIsoFullP95Ms: Number(isoFull.p95.toFixed(2)),
          warmIsoR2MedMs: Number(isoR2.median.toFixed(2)),
          warmIsoLatticeMedMs: Number(isoLat.median.toFixed(2)),
          warmIsoSolveMedMs: Number(isoSolve.median.toFixed(2)),
          warmIsoR2Reads: iso[0]!.r2Reads,
          warmIsoR2Bytes: iso[0]!.r2Bytes,
          warmCacheTtfbMedMs: Number(hitTtfb.median.toFixed(2)),
          warmCacheTtfbP95Ms: Number(hitTtfb.p95.toFixed(2)),
          warmCacheFullMedMs: Number(hitFull.median.toFixed(2)),
          warmCacheFullP95Ms: Number(hitFull.p95.toFixed(2)),
          warmCacheR2Reads: 0,
          warmCacheHeader: 'hit',
          bodyBytes: cold1.bodyBytes
        });
      }
    } finally {
      await Promise.all([...stateOffDirs, ...stateOnDirs].map(d => rm(d, { recursive: true, force: true })));
    }

    const stateEpOff = await mkdtemp(join(tmpdir(), 'av-wd-ep-off-'));
    const stateEpOn = await mkdtemp(join(tmpdir(), 'av-wd-ep-on-'));
    await Promise.all([cp(alps.data.persistTo, stateEpOff, { recursive: true }), cp(alps.data.persistTo, stateEpOn, { recursive: true })]);
    try {
      const fineGrid = planWholeDomainGrid(ALPS_PRODUCT.grid, ALPS_PRODUCT.terrainSubdivisionFactor!).fine;
      const geom = prepareGridGeometry(fineGrid);
      const blockSet = new Set<string>();
      for (const tp of suggestedEstimate?.routes[0]?.turnpoints ?? [{ lat: ALPS_ORIGIN.lat, lon: ALPS_ORIGIN.lon }]) {
        const g = geom.geographicToGrid(tp.lat, tp.lon);
        if (g) blockSet.add(`${Math.floor(Math.max(0, Math.min(fineGrid.width - 1, Math.floor(g.x))) / 16)},${Math.floor(Math.max(0, Math.min(fineGrid.height - 1, Math.floor(g.y))) / 16)}`);
      }
      const routeBlocks = [...blockSet].slice(0, 6);
      const firstBlock = routeBlocks[0] ?? '2,4';
      const batchBlocks = routeBlocks.length >= 2 ? routeBlocks.join(';') : '2,4;3,4;2,5;3,5';
      const dayFrames8 = alps.data.frames.slice(4, 12).map(f => f.id).join(',');
      const liftKind = `lift-${liftOverviewStrides(fineGrid)[0]}`;
      const ovKind = `overview-${overviewStrides(ALPS_PRODUCT.grid)[0]}`;
      const endpoints = [
        { name: 'route-pack (1 block, v2)', path: `${basePath}/route-pack?block=${firstBlock}&day=0&version=2` },
        { name: `route-packs (${batchBlocks.split(';').length} blocks batched, v2)`, path: `${basePath}/route-packs?blocks=${batchBlocks}&day=0&version=2` },
        { name: 'profile (1 stop, 8 frames)', path: `${basePath}/profile?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&frame=${dayFrames8}` },
        { name: 'sample (1 stop, 8 frames, 3 layers)', path: `${basePath}/sample?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&frame=${dayFrames8}&layers=usable-lift-msl,usable-lift-agl,thermal-velocity` },
        { name: 'map data frame pack', path: `${basePath}/data/${alps.studyFrame.id}/pack?spans=${liftKind}:0,${ovKind}:0,field-thermal-velocity:0` },
        { name: 'map+offline series pack', path: `${basePath}/series/pack?order=plane&runs=${liftKind}:0:0,${ovKind}:0:0,field-thermal-velocity:0:0` }
      ] as const;

      const wdOff = await startLocalWrangler(stateEpOff, { AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: 'off', AV_AIRSPACE_URL: air.url });
      const wdOn = await startLocalWrangler(stateEpOn, { AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: 'on', AV_AIRSPACE_URL: air.url });
      try {
        for (const ep of endpoints) {
          const pOff = await timedHttpGet(`${wdOff.url}${ep.path}`);
          const pOn = await timedHttpGet(`${wdOn.url}${ep.path}`);
          if (pOff.status !== 200 || pOn.status !== 200) throw new Error(`Endpoint ${ep.name} prime failed: ${pOff.status}/${pOn.status}`);
          const missList: HttpSample[] = [];
          const hitList: HttpSample[] = [];
          for (let i = 0; i < samples; i++) {
            const m = await timedHttpGet(`${wdOff.url}${ep.path}`);
            const h = await timedHttpGet(`${wdOn.url}${ep.path}`);
            if (m.status !== 200) throw new Error(`Endpoint miss ${ep.name}: ${m.status}`);
            if (h.status !== 200 || h.responseCache !== 'hit' || h.r2Reads !== 0) {
              throw new Error(`Endpoint hit invariant ${ep.name}: status=${h.status} cache=${h.responseCache} reads=${h.r2Reads}`);
            }
            missList.push(m);
            hitList.push(h);
          }
          const mTtfb = summarizeStats(missList.map(s => s.ttfbMs));
          const mFull = summarizeStats(missList.map(s => s.fullMs));
          const hTtfb = summarizeStats(hitList.map(s => s.ttfbMs));
          const hFull = summarizeStats(hitList.map(s => s.fullMs));
          endpointRows.push({
            endpoint: ep.name,
            n: samples,
            missTtfbMedMs: Number(mTtfb.median.toFixed(2)),
            missTtfbP95Ms: Number(mTtfb.p95.toFixed(2)),
            missFullMedMs: Number(mFull.median.toFixed(2)),
            missFullP95Ms: Number(mFull.p95.toFixed(2)),
            missR2Reads: missList[0]!.r2Reads,
            missR2Bytes: missList[0]!.r2Bytes,
            hitTtfbMedMs: Number(hTtfb.median.toFixed(2)),
            hitFullMedMs: Number(hFull.median.toFixed(2)),
            hitR2Reads: 0,
            bodyBytes: missList[0]!.bodyBytes
          });
        }
      } finally {
        await Promise.all([wdOff.close(), wdOn.close()]);
      }
    } finally {
      await Promise.all([rm(stateEpOff, { recursive: true, force: true }), rm(stateEpOn, { recursive: true, force: true })]);
    }
  } finally {
    await air.close();
  }
  return { estimateRows, endpointRows, studyFrameIso: alps.studyFrame.validTime, suggestedRoutes: suggestedEstimate?.routes.length ?? 0 };
}

/* ---- Part C: Playwright Browser Replay ---- */

interface NamedDevice extends DeviceProfile {
  readonly name: 'desktop' | 'phone';
}

const STUDY_DEVICES: readonly NamedDevice[] = [
  { name: 'desktop', ...BROWSER_DEVICES.desktop, screen: { ...BROWSER_DEVICES.desktop.screen, locale: 'en-GB', timezoneId: 'Europe/Vienna' } },
  { name: 'phone', ...BROWSER_DEVICES.phone, screen: { ...BROWSER_DEVICES.phone.screen, locale: 'en-GB', timezoneId: 'Europe/Vienna' } }
];

interface CdpRequestRecord {
  readonly id: string;
  readonly url: string;
  readonly startS: number;
  ttfbMs: number | null;
  endS: number | null;
  bytes: number;
  workerMs: number | null;
  failed: boolean;
}

function classifyUrl(url: string): string {
  if (url.includes('/route-estimate')) return 'route-estimate';
  if (url.includes('/route-packs')) return 'route-packs';
  if (url.includes('/route-pack')) return 'route-pack';
  if (url.includes('/profile')) return 'profile';
  if (url.includes('/sample')) return 'sample';
  if (url.includes('/series/')) return 'series';
  if (url.includes('/data/')) return 'map-data';
  if (url.includes('/airspace/')) return 'airspace';
  if (url.includes('mapterhorn.com')) return 'dem';
  if (url.includes('openfreemap.org')) return 'basemap';
  return 'other';
}

function summarizeRequests(records: readonly CdpRequestRecord[]) {
  const byKind: Record<string, { count: number; bytes: number }> = {};
  for (const r of records) {
    const k = classifyUrl(r.url);
    byKind[k] ??= { count: 0, bytes: 0 };
    byKind[k]!.count++;
    byKind[k]!.bytes += r.bytes;
  }
  return byKind;
}

async function attachCdpCollector(context: BrowserContext, page: Page, device: NamedDevice) {
  const tools: CDPSession = await context.newCDPSession(page);
  const all = new Map<string, CdpRequestRecord>();
  const finished: CdpRequestRecord[] = [];
  tools.on('Network.requestWillBeSent', ({ requestId, request, timestamp }) => {
    all.set(requestId, { id: requestId, url: request.url, startS: timestamp, ttfbMs: null, endS: null, bytes: 0, workerMs: null, failed: false });
  });
  tools.on('Network.responseReceivedExtraInfo', ({ requestId, headers }) => {
    const rec = all.get(requestId);
    if (!rec) return;
    const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    rec.workerMs = parseServerTiming(lower.get('server-timing') ?? null).workerMs;
  });
  tools.on('Network.responseReceived', ({ requestId, timestamp, response }) => {
    const rec = all.get(requestId);
    if (!rec || rec.ttfbMs !== null) return;
    const t = response.timing as { requestTime?: number; receiveHeadersStart?: number; receiveHeadersEnd?: number } | undefined;
    if (t && typeof t.requestTime === 'number' && typeof t.receiveHeadersStart === 'number' && t.receiveHeadersStart >= 0) {
      rec.ttfbMs = Math.max(0, (t.requestTime - rec.startS) * 1000 + t.receiveHeadersStart);
    } else if (t && typeof t.requestTime === 'number' && typeof t.receiveHeadersEnd === 'number' && t.receiveHeadersEnd >= 0) {
      rec.ttfbMs = Math.max(0, (t.requestTime - rec.startS) * 1000 + t.receiveHeadersEnd);
    } else {
      rec.ttfbMs = Math.max(0, (timestamp - rec.startS) * 1000);
    }
  });
  tools.on('Network.loadingFinished', ({ requestId, timestamp, encodedDataLength }) => {
    const rec = all.get(requestId);
    if (!rec) return;
    rec.endS = timestamp;
    rec.bytes = encodedDataLength;
    finished.push(rec);
  });
  tools.on('Network.loadingFailed', ({ requestId, timestamp }) => {
    const rec = all.get(requestId);
    if (!rec) return;
    rec.endS = timestamp;
    rec.failed = true;
  });
  await emulateDevice(tools, device);
  return {
    snapshotIds: () => new Set(all.keys()),
    initiatedBetween(beforeIds: ReadonlySet<string>, afterIds: ReadonlySet<string>) {
      const out: CdpRequestRecord[] = [];
      for (const id of afterIds) {
        if (!beforeIds.has(id)) {
          const rec = all.get(id);
          if (rec) out.push(rec);
        }
      }
      return out;
    },
    carriedOverFinished(fromIdx: number, beforeIds: ReadonlySet<string>) {
      return finished.slice(fromIdx).filter(r => beforeIds.has(r.id));
    },
    finished
  };
}

async function createInterceptedContext(browser: Browser, device: NamedDevice, baseUrl: string) {
  const context = await browser.newContext(device.screen);
  await routeAlpsLand(context, baseUrl);
  return context;
}

async function buildJoinedSite(alps: PreparedAlps, apiUrl: string) {
  const previewDir = join(ROOT, 'apps/preview');
  const viteJs = join(previewDir, 'node_modules/vite/bin/vite.js');
  const siteDir = join(alps.data.root, 'study-site');
  const webDir = join(alps.data.root, 'study-web');
  await Promise.all([rm(siteDir, { recursive: true, force: true }), rm(webDir, { recursive: true, force: true })]);

  const previewExit = await new Promise<number | null>(done =>
    spawn(process.execPath, [viteJs, 'build', '--outDir', siteDir, '--logLevel', 'error'], {
      cwd: previewDir,
      stdio: 'inherit',
      env: { ...process.env, AV_API_BASE: apiUrl, VITE_MODEL: alps.data.model, VITE_OFFLINE_FIXTURE: 'false', VITE_AIRSPACE: AIRSPACE_RELEASE, VITE_BUILD_REVISION: 'study1625' }
    }).once('close', done)
  );
  if (previewExit !== 0) throw new Error(`Preview build failed with exit code ${previewExit}`);

  await runBuild(() =>
    viteBuild(['--outDir', webDir, '--emptyOutDir', '--logLevel', 'error'], {
      ...process.env,
      AV_API_BASE: apiUrl,
      VITE_BUILD_REVISION: 'study1625',
      VITE_AIRSPACE: AIRSPACE_RELEASE
    })
  );

  const joined = await joinFronts({
    front: 'v1',
    site: siteDir,
    web: webDir,
    buildWeb: async () => {},
    buildWorker(files, options) {
      process.env['AV_API_BASE'] = apiUrl;
      return buildWorker({ root: previewDir, mode: 'production', envPrefix: ['VITE_', 'AV_API_BASE'] }, siteDir, files, options);
    }
  });
  if (!joined) throw new Error('joinFronts failed');

  const webPort = await freePort();
  const server = await vitePreview({ root: previewDir, configFile: false, appType: 'mpa', build: { outDir: siteDir }, preview: { host: '127.0.0.1', port: webPort, strictPort: true } });
  const baseUrl = `http://127.0.0.1:${webPort}`;
  const v2Html = await (await fetch(`${baseUrl}/v2/`)).text();
  if (!v2Html.includes('/v2/')) {
    await server.close();
    throw new Error(`Expected joined /v2/ MPA page at ${baseUrl}/v2/`);
  }
  return { baseUrl, close: () => server.close() };
}

interface BrowserRunMetrics {
  readonly outcome: 'ok' | 'suggest-failed';
  readonly failureMs: number | null;
  readonly actionToSuggestMarkMs: number | null;
  readonly estSentDelayMs: number | null;
  readonly suggestEstDispatched: boolean;
  readonly estimateTtfbMs: number;
  readonly estimateFullMs: number;
  readonly estimateWorkerMs: number | null;
  readonly actionToOptionsMs: number;
  readonly pickToLineMs: number;
  readonly pickToFirstWeatherMs: number;
  readonly pickToProfileCompleteMs: number;
  readonly actionToFirstPreviewMs: number;
  readonly suggestInitiated: Record<string, { count: number; bytes: number }>;
  readonly suggestCarriedOver: Record<string, { count: number; bytes: number }>;
  readonly pickInitiated: Record<string, { count: number; bytes: number }>;
  readonly pickCarriedOver: Record<string, { count: number; bytes: number }>;
  readonly postInitiated: Record<string, { count: number; bytes: number }>;
  readonly suggestInitiatedBytes: number;
  readonly pickInitiatedBytes: number;
}

const installMarkRecorder = async (page: Page) => {
  await page.addInitScript(() => {
    const g = globalThis as { __avMarks?: Array<{ name: string; at: number }> };
    g.__avMarks = [];
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (e.name.startsWith('av:')) g.__avMarks!.push({ name: e.name, at: e.startTime });
    }).observe({ type: 'mark', buffered: true });
  });
};

async function measurePreviewVisit(browser: Browser, device: NamedDevice, baseUrl: string, studyIso: string): Promise<BrowserRunMetrics> {
  const context = await createInterceptedContext(browser, device, baseUrl);
  try {
    const page = await context.newPage();
    await installMarkRecorder(page);
    const cdp = await attachCdpCollector(context, page, device);
    await page.goto(`${baseUrl}/?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&z=10.6&t=${encodeURIComponent(studyIso)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => ((globalThis as { __avMarks?: Array<{ name: string }> }).__avMarks ?? []).some(m => m.name === 'av:presented'), undefined, { timeout: 90_000 });
    await page.waitForTimeout(800);

    const beforeSuggestIdx = cdp.finished.length;
    const preActionIds = cdp.snapshotIds();
    const tAction = await page.evaluate(() => {
      const t = performance.now();
      document.querySelector<HTMLElement>('#route-button')!.click();
      return t;
    });
    const outcome = await page
      .waitForFunction(
        since => {
          if (document.querySelector('.route-suggest-pill:not([disabled])')) return 'ok';
          const marks = (globalThis as { __avMarks?: Array<{ name: string; at: number }> }).__avMarks ?? [];
          return marks.some(m => m.name === 'av:route-failed' && m.at >= since) ? 'failed' : false;
        },
        tAction,
        { timeout: 60_000 }
      )
      .then(h => h.jsonValue() as Promise<'ok' | 'failed'>)
      .catch(() => 'failed' as const);
    const tOptions = await page.evaluate(() => performance.now());
    const afterSuggestIds = cdp.snapshotIds();
    const suggestInitiatedList = cdp.initiatedBetween(preActionIds, afterSuggestIds);
    const suggestCarriedList = cdp.carriedOverFinished(beforeSuggestIdx, preActionIds);
    const estRec = suggestInitiatedList.find(r => r.url.includes('/route-estimate'));
    const estFullMs = estRec && estRec.endS !== null && !estRec.failed ? (estRec.endS - estRec.startS) * 1000 : NaN;
    const estTtfbMs = estRec?.ttfbMs !== null && estRec?.ttfbMs !== undefined ? Math.min(estRec.ttfbMs, Number.isFinite(estFullMs) ? estFullMs : estRec.ttfbMs) : NaN;
    const estSentDelayMs = await page.evaluate(since => {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const match = entries.find(e => e.name.includes('/route-estimate') && e.startTime >= since);
      return match ? Math.max(0, match.startTime - since) : null;
    }, tAction);
    const marksAfterSuggest = await page.evaluate(() => ((globalThis as { __avMarks?: Array<{ name: string; at: number }> }).__avMarks ?? []).slice());
    const suggestMark = marksAfterSuggest.find(m => m.name === 'av:route-suggest' && m.at >= tAction);
    const optionsMark = marksAfterSuggest.find(m => m.name === 'av:route-options' && m.at >= tAction);
    const failedMark = marksAfterSuggest.find(m => m.name === 'av:route-failed' && m.at >= tAction);
    const actionToSuggestMarkMs = suggestMark ? Math.max(0, suggestMark.at - tAction) : null;

    if (outcome !== 'ok') {
      return {
        outcome: 'suggest-failed',
        failureMs: (failedMark?.at ?? tOptions) - tAction,
        actionToSuggestMarkMs,
        estSentDelayMs,
        suggestEstDispatched: Boolean(estRec),
        estimateTtfbMs: estTtfbMs,
        estimateFullMs: estFullMs,
        estimateWorkerMs: estRec?.workerMs ?? null,
        actionToOptionsMs: NaN,
        pickToLineMs: NaN,
        pickToFirstWeatherMs: NaN,
        pickToProfileCompleteMs: NaN,
        actionToFirstPreviewMs: NaN,
        suggestInitiated: summarizeRequests(suggestInitiatedList),
        suggestCarriedOver: summarizeRequests(suggestCarriedList),
        pickInitiated: {},
        pickCarriedOver: {},
        postInitiated: {},
        suggestInitiatedBytes: suggestInitiatedList.reduce((s, r) => s + r.bytes, 0),
        pickInitiatedBytes: 0
      };
    }

    const beforePickIdx = cdp.finished.length;
    const prePickIds = cdp.snapshotIds();
    const tPick = await page.evaluate(() => {
      const t = performance.now();
      document.querySelector<HTMLElement>('.route-suggest-pill:not([disabled])')!.click();
      return t;
    });
    await page.waitForFunction(
      since => ((globalThis as { __avMarks?: Array<{ name: string; at: number }> }).__avMarks ?? []).some(m => m.name === 'av:route-profile' && m.at >= since),
      tPick,
      { timeout: 90_000 }
    );
    const tProfile = await page.evaluate(() => performance.now());
    const atProfileIds = cdp.snapshotIds();
    const pickInitiatedList = cdp.initiatedBetween(prePickIds, atProfileIds);
    const pickCarriedList = cdp.carriedOverFinished(beforePickIdx, prePickIds);
    await page.waitForTimeout(1500);
    const postInitiatedList = cdp.initiatedBetween(atProfileIds, cdp.snapshotIds());

    const marksFinal = await page.evaluate(() => ((globalThis as { __avMarks?: Array<{ name: string; at: number }> }).__avMarks ?? []).slice());
    const firstAfter = (name: string) => marksFinal.find(m => m.name === name && m.at >= tPick)?.at ?? null;
    const tEdit = firstAfter('av:route-edit') ?? tPick;
    const tFirstWeather = firstAfter('av:route-hazards') ?? firstAfter('av:route-profile') ?? tProfile;
    const tProfMark = firstAfter('av:route-profile') ?? tProfile;
    const optMs = (optionsMark?.at ?? tOptions) - tAction;

    return {
      outcome: 'ok',
      failureMs: null,
      actionToSuggestMarkMs,
      estSentDelayMs,
      suggestEstDispatched: Boolean(estRec),
      estimateTtfbMs: estTtfbMs,
      estimateFullMs: estFullMs,
      estimateWorkerMs: estRec?.workerMs ?? null,
      actionToOptionsMs: optMs,
      pickToLineMs: Math.max(0, tEdit - tPick),
      pickToFirstWeatherMs: Math.max(0, tFirstWeather - tPick),
      pickToProfileCompleteMs: Math.max(0, tProfMark - tPick),
      actionToFirstPreviewMs: optMs + Math.max(0, tProfMark - tPick),
      suggestInitiated: summarizeRequests(suggestInitiatedList),
      suggestCarriedOver: summarizeRequests(suggestCarriedList),
      pickInitiated: summarizeRequests(pickInitiatedList),
      pickCarriedOver: summarizeRequests(pickCarriedList),
      postInitiated: summarizeRequests(postInitiatedList),
      suggestInitiatedBytes: suggestInitiatedList.reduce((s, r) => s + r.bytes, 0),
      pickInitiatedBytes: pickInitiatedList.reduce((s, r) => s + r.bytes, 0)
    };
  } finally {
    await context.close();
  }
}

async function measureWebV2Visit(browser: Browser, device: NamedDevice, baseUrl: string, studyIso: string): Promise<BrowserRunMetrics> {
  const context = await createInterceptedContext(browser, device, baseUrl);
  try {
    const page = await context.newPage();
    const cdp = await attachCdpCollector(context, page, device);
    await page.goto(`${baseUrl}/v2/?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&z=10.6&t=${encodeURIComponent(studyIso)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('[data-shell="ready"] [data-act="route"]') !== null, undefined, { timeout: 90_000 });
    await page.waitForTimeout(800);

    const beforeSuggestIdx = cdp.finished.length;
    const preActionIds = cdp.snapshotIds();
    const tAction = await page.evaluate(() => {
      const t = performance.now();
      document.querySelector<HTMLElement>('[data-act="route"]')!.click();
      return t;
    });
    await page.locator('[data-act="route-page:xc"]').waitFor({ timeout: 20_000 });
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-act="route-page:xc"]')!.click());
    await page.locator('button.xc-task[data-act^="route-xc:"]').first().waitFor({ timeout: 90_000 });
    const tOptions = await page.evaluate(() => performance.now());
    const afterSuggestIds = cdp.snapshotIds();
    const suggestInitiatedList = cdp.initiatedBetween(preActionIds, afterSuggestIds);
    const suggestCarriedList = cdp.carriedOverFinished(beforeSuggestIdx, preActionIds);
    const estRec = suggestInitiatedList.find(r => r.url.includes('/route-estimate'));
    const estFullMs = estRec && estRec.endS !== null && !estRec.failed ? (estRec.endS - estRec.startS) * 1000 : NaN;
    const estTtfbMs = estRec?.ttfbMs !== null && estRec?.ttfbMs !== undefined ? Math.min(estRec.ttfbMs, Number.isFinite(estFullMs) ? estFullMs : estRec.ttfbMs) : NaN;
    const estSentDelayMs = await page.evaluate(since => {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const match = entries.find(e => e.name.includes('/route-estimate') && e.startTime >= since);
      return match ? Math.max(0, match.startTime - since) : null;
    }, tAction);

    const beforePickIdx = cdp.finished.length;
    const prePickIds = cdp.snapshotIds();
    const tPick = await page.evaluate(() => {
      const t = performance.now();
      document.querySelector<HTMLElement>('button.xc-task[data-act^="route-xc:"]')!.click();
      return t;
    });
    await page.locator('[data-id="turn-1"]').waitFor({ timeout: 20_000 });
    const tLine = await page.evaluate(() => performance.now());
    await page.locator('.route-side svg').first().waitFor({ timeout: 90_000 });
    const tWeather = await page.evaluate(() => performance.now());
    const atProfileIds = cdp.snapshotIds();
    const pickInitiatedList = cdp.initiatedBetween(prePickIds, atProfileIds);
    const pickCarriedList = cdp.carriedOverFinished(beforePickIdx, prePickIds);
    await page.waitForTimeout(2000);
    const postInitiatedList = cdp.initiatedBetween(atProfileIds, cdp.snapshotIds());

    return {
      outcome: 'ok',
      failureMs: null,
      actionToSuggestMarkMs: null,
      estSentDelayMs,
      suggestEstDispatched: Boolean(estRec),
      estimateTtfbMs: estTtfbMs,
      estimateFullMs: estFullMs,
      estimateWorkerMs: estRec?.workerMs ?? null,
      actionToOptionsMs: tOptions - tAction,
      pickToLineMs: Math.max(0, tLine - tPick),
      pickToFirstWeatherMs: Math.max(0, tWeather - tPick),
      pickToProfileCompleteMs: Math.max(0, tWeather - tPick),
      actionToFirstPreviewMs: tOptions - tAction + Math.max(0, tWeather - tPick),
      suggestInitiated: summarizeRequests(suggestInitiatedList),
      suggestCarriedOver: summarizeRequests(suggestCarriedList),
      pickInitiated: summarizeRequests(pickInitiatedList),
      pickCarriedOver: summarizeRequests(pickCarriedList),
      postInitiated: summarizeRequests(postInitiatedList),
      suggestInitiatedBytes: suggestInitiatedList.reduce((s, r) => s + r.bytes, 0),
      pickInitiatedBytes: pickInitiatedList.reduce((s, r) => s + r.bytes, 0)
    };
  } finally {
    await context.close();
  }
}

async function measureOfflineSavedPreviews(browser: Browser, baseUrl: string, studyIso: string) {
  const desktop = STUDY_DEVICES[0]!;
  const v1Ctx = await createInterceptedContext(browser, desktop, baseUrl);
  let v1Result: Record<string, unknown>;
  try {
    await v1Ctx.addInitScript(() => localStorage.setItem('av.packs', '1'));
    const page = await v1Ctx.newPage();
    await installMarkRecorder(page);
    await page.goto(`${baseUrl}/?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&z=10.6&t=${encodeURIComponent(studyIso)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => ((globalThis as { __avMarks?: Array<{ name: string }> }).__avMarks ?? []).some(m => m.name === 'av:presented'), undefined, { timeout: 60_000 });
    await page.locator('#route-button').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await page.locator('#route-button').click();
    await page.locator('.route-suggest-pill:not([disabled])').first().waitFor({ timeout: 60_000 });
    await page.locator('.route-suggest-pill:not([disabled])').first().click();
    await page.waitForTimeout(1500);
    const savedUrl = page.url();
    const hadProfileOnline = (await page.locator('.route-profile, .route-strip svg').count()) > 0;
    let offlineEstimateCalls = 0;
    page.on('request', req => {
      if (req.url().includes('/route-estimate')) offlineEstimateCalls++;
    });
    await v1Ctx.setOffline(true);
    await page.waitForTimeout(400);
    v1Result = {
      app: 'preview-v1',
      savedUrlHasRoute: savedUrl.includes('route='),
      hadProfileOnline,
      stillShowsProfileOffline: (await page.locator('.route-strip').count()) > 0,
      suggestBarHiddenOffline: (await page.locator('.route-suggest-bar').count()) === 0,
      offlineEstimateCalls
    };
  } finally {
    await v1Ctx.close();
  }

  const v2Ctx = await createInterceptedContext(browser, desktop, baseUrl);
  let v2Result: Record<string, unknown>;
  try {
    const page = await v2Ctx.newPage();
    await page.goto(`${baseUrl}/v2/?lat=${ALPS_ORIGIN.lat.toFixed(4)}&lon=${ALPS_ORIGIN.lon.toFixed(4)}&z=10.6&t=${encodeURIComponent(studyIso)}`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-shell="ready"] [data-act="route"]').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await page.locator('[data-act="route"]').click();
    await page.locator('[data-act="route-page:xc"]').click();
    await page.locator('button.xc-task[data-act^="route-xc:"]').first().waitFor({ timeout: 60_000 });
    await page.locator('button.xc-task[data-act^="route-xc:"]').first().click();
    await page.locator('.route-side svg').first().waitFor({ timeout: 45_000 });
    await page.locator('[data-act="route-keep"]').click();
    await page.waitForTimeout(300);
    let offlineEstimateCalls = 0;
    page.on('request', req => {
      if (req.url().includes('/route-estimate')) offlineEstimateCalls++;
    });
    await v2Ctx.setOffline(true);
    const t0 = performance.now();
    await page.locator('[data-act="route-page:saved"]').click();
    const savedBtn = page.locator('button[data-act^="route-load:"]').first();
    await savedBtn.waitFor({ timeout: 10_000 });
    await savedBtn.click();
    await page.locator('.route-side svg').first().waitFor({ timeout: 10_000 });
    const reopenMs = performance.now() - t0;
    await page.locator('[data-act="route-page:xc"]').click();
    await page.waitForTimeout(300);
    await page.locator('[data-act="xc-polar:pg-comp"]').click();
    await page.waitForTimeout(400);
    v2Result = {
      app: 'web-v2',
      reopenSavedOfflineMs: Number(reopenMs.toFixed(1)),
      xcTabShowsNoSignal: /no signal/i.test(await page.locator('[data-pane-page="route"]').innerText()),
      offlineEstimateCalls
    };
  } finally {
    await v2Ctx.close();
  }
  return { v1Result, v2Result };
}

async function runBrowserStudy(alps: PreparedAlps, browserSamples: number) {
  console.log(`\n=== PART C: Playwright Browser Replay (n=${browserSamples} paired visits per app/device/cache) ===`);
  const air = await startLocalAirspaceServer();
  const browser = await openBrowser(SOFTWARE_3D);
  const summaryRows: Array<Record<string, unknown>> = [];
  let offlineCheck: Record<string, unknown> = {};
  const apiPort = await freePort();
  const site = await buildJoinedSite(alps, `http://127.0.0.1:${apiPort}`);

  try {
    for (const cacheMode of ['off', 'on'] as const) {
      const stateDir = await mkdtemp(join(tmpdir(), `av-br-${cacheMode}-`));
      await cp(alps.data.persistTo, stateDir, { recursive: true });
      const worker = await startLocalWrangler(stateDir, { AV_LOCAL_DEVELOPMENT: 'true', AV_RESPONSE_CACHE: cacheMode, AV_ROUTE_WEATHER: '*', AV_AIRSPACE_URL: air.url }, apiPort);
      try {
        if (cacheMode === 'on') {
          await measurePreviewVisit(browser, STUDY_DEVICES[0]!, site.baseUrl, alps.studyFrame.validTime);
          await measureWebV2Visit(browser, STUDY_DEVICES[0]!, site.baseUrl, alps.studyFrame.validTime);
        }
        for (const device of STUDY_DEVICES) {
          const runsByApp: Record<'preview-v1' | 'web-v2', BrowserRunMetrics[]> = { 'preview-v1': [], 'web-v2': [] };
          for (let i = 0; i < browserSamples; i++) {
            runsByApp['preview-v1'].push(await measurePreviewVisit(browser, device, site.baseUrl, alps.studyFrame.validTime));
            runsByApp['web-v2'].push(await measureWebV2Visit(browser, device, site.baseUrl, alps.studyFrame.validTime));
          }
          for (const app of ['preview-v1', 'web-v2'] as const) {
            const runs = runsByApp[app];
            const okRuns = runs.filter(r => r.outcome === 'ok');
            const failRuns = runs.filter(r => r.outcome !== 'ok');
            const stat = (vals: readonly number[]) => (vals.length ? summarizeStats(vals) : null);
            const fmt = (s: StatsSummary | null, k: 'median' | 'p95' = 'median') => (s ? Number(s[k].toFixed(1)) : null);
            const opt = stat(okRuns.map(r => r.actionToOptionsMs));
            const suggestMark = stat(runs.map(r => r.actionToSuggestMarkMs ?? NaN).filter(Number.isFinite));
            const sentDelay = stat(okRuns.map(r => r.estSentDelayMs ?? NaN).filter(Number.isFinite));
            const estTtfb = stat(okRuns.map(r => r.estimateTtfbMs).filter(Number.isFinite));
            const estFull = stat(okRuns.map(r => r.estimateFullMs).filter(Number.isFinite));
            const estWorker = stat(okRuns.map(r => r.estimateWorkerMs ?? NaN).filter(Number.isFinite));
            const line = stat(okRuns.map(r => r.pickToLineMs));
            const firstW = stat(okRuns.map(r => r.pickToFirstWeatherMs));
            const fullProf = stat(okRuns.map(r => r.pickToProfileCompleteMs));
            const total = stat(okRuns.map(r => r.actionToFirstPreviewMs));
            const failStat = stat(failRuns.map(r => r.failureMs ?? NaN).filter(Number.isFinite));
            const failDispatched = failRuns.filter(r => r.suggestEstDispatched).length;
            const rep = (okRuns.length ? okRuns : runs)[Math.floor((okRuns.length ? okRuns : runs).length / 2)]!;
            console.log(
              `  browser ${app} ${device.name} (${cacheMode}): ok=${okRuns.length}/${runs.length}` +
                (failRuns.length ? ` fail=${failRuns.length} (med=${failStat?.median.toFixed(0) ?? '?'} ms, mark=${suggestMark?.median.toFixed(0) ?? '?'} ms, dispatched=${failDispatched}/${failRuns.length})` : '') +
                (opt ? `, sent=${sentDelay?.median.toFixed(0) ?? '?'} ms, est=${estTtfb?.median.toFixed(0) ?? '?'}/${estFull?.median.toFixed(0) ?? '?'} ms, options med=${opt.median.toFixed(0)} ms, pick->profile med=${fullProf!.median.toFixed(0)} ms p95=${fullProf!.p95.toFixed(0)} ms, total med=${total!.median.toFixed(0)} ms` : '')
            );
            summaryRows.push({
              app,
              device: device.name,
              apiCache: cacheMode === 'off' ? 'cold-miss' : 'warm-cache',
              n: browserSamples,
              okCount: okRuns.length,
              failCount: failRuns.length,
              failMedMs: fmt(failStat),
              failEstDispatchedCount: failDispatched,
              actionToSuggestMarkMedMs: fmt(suggestMark),
              estSentDelayMedMs: fmt(sentDelay),
              estTtfbMedMs: fmt(estTtfb),
              estFullMedMs: fmt(estFull),
              estWorkerMedMs: fmt(estWorker),
              actionToOptionsMedMs: fmt(opt),
              actionToOptionsP95Ms: fmt(opt, 'p95'),
              pickToLineMedMs: fmt(line),
              pickToFirstWeatherMedMs: fmt(firstW),
              pickToProfileMedMs: fmt(fullProf),
              pickToProfileP95Ms: fmt(fullProf, 'p95'),
              totalToPreviewMedMs: fmt(total),
              totalToPreviewP95Ms: fmt(total, 'p95'),
              suggestInitiatedBytes: rep.suggestInitiatedBytes,
              pickInitiatedBytes: rep.pickInitiatedBytes,
              suggestInitiated: rep.suggestInitiated,
              suggestCarriedOver: rep.suggestCarriedOver,
              pickInitiated: rep.pickInitiated,
              pickCarriedOver: rep.pickCarriedOver,
              postInitiated: rep.postInitiated
            });
          }
        }
        if (cacheMode === 'on') offlineCheck = await measureOfflineSavedPreviews(browser, site.baseUrl, alps.studyFrame.validTime);
      } finally {
        await worker.close();
        await rm(stateDir, { recursive: true, force: true });
      }
    }
  } finally {
    await site.close();
    await browser.close();
    await air.close();
  }
  return { summaryRows, offlineCheck };
}

/* ---- CLI entrypoint ---- */

function isMain(): boolean {
  const invoked = process.argv[1];
  return Boolean(invoked && resolve(invoked) === fileURLToPath(import.meta.url));
}

if (isMain()) {
  const { values } = parseArgs({
    options: {
      part: { type: 'string', default: 'all' },
      samples: { type: 'string', default: '21' },
      'browser-samples': { type: 'string', default: '5' },
      json: { type: 'string' }
    }
  });
  const parts = new Set((values.part ?? 'all').split(','));
  const want = (name: string) => parts.has('all') || parts.has(name);
  const samples = Math.max(3, Number(values.samples ?? '21'));
  const browserSamples = Math.max(1, Number(values['browser-samples'] ?? '5'));
  const output: Record<string, unknown> = {
    meta: { dateUtc: new Date().toISOString(), node: process.version, samples, browserSamples, prodRouteWeather: PROD_ROUTE_WEATHER, prodRouteSeries: PROD_ROUTE_SERIES }
  };

  let alps: PreparedAlps | null = null;
  try {
    if (want('workerd') || want('browser')) {
      alps = await prepareSeededAlps();
      output.alpsSeed = alps.seeded;
    }
    if (want('api')) {
      output.api = await runApiStudy(samples, alps?.seeded.rwPartGzipRatio ?? DEFAULT_ALPS_PART_GZIP_RATIO);
    }
    if (want('workerd')) {
      output.workerd = await runWorkerdStudy(alps!, samples);
      if (!want('api')) {
        output.productionSizing = estimateProductionLayoutCost(PRODUCTS, {
          global: alps!.seeded.rwPartGzipRatio,
          regionalStride1: alps!.seeded.rwPartGzipRatio,
          regionalPooled: alps!.seeded.rwPartGzipRatio
        });
      }
    }
    if (want('browser')) {
      output.browser = await runBrowserStudy(alps!, browserSamples);
    }
  } finally {
    await alps?.data.dispose();
  }

  if (values.json) {
    await writeFile(values.json, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    console.log(`\nWrote JSON study output to ${values.json}`);
  } else {
    console.log(JSON.stringify(output, null, 2));
  }
}
