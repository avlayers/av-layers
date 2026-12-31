/**
 * Pinned multi-model v5 fixture builder, GeoJSON-backed MVT airspace stub, and Alps local R2 seeder
 * for `scripts/route-reuse-study.ts`.
 */
import { HOUR_MS } from '@av/contracts/time';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import {
  CELL_BYTES,
  LAYER_IDS,
  SAMPLE_BLOCK_SIZE,
  STATUS_NO_LIFT,
  STATUS_OUTSIDE,
  STATUS_VALID,
  canonicalGridJson,
  createRecipeIdentity,
  createWholeDomainDescriptors,
  gridToGeographic,
  layerSurface,
  manifestV5Schema,
  planWholeDomainGrid,
  renderedFrames,
  sparseCoverageFromDense,
  type ForecastSurfaceV5,
  type Grid,
  type LayerId,
  type ManifestV5,
  type ProductDefinition,
  type SparseCoverageMask
} from '@av/contracts';
import { routeWeatherKey, routeWeatherLayout, routeWeatherPrefix } from '@av/contracts/route-weather';
import {
  FIELD_CELL_BYTES,
  FIELD_CHUNK_BYTES,
  FIELD_ENCODINGS,
  FIELD_TILE_SIZE,
  FINE_CELL,
  FINE_CELL_OUTPUT,
  LIFT_OVERVIEW_CELL_BYTES,
  OVERVIEW_TERRAIN_ENCODING,
  OVERVIEW_TERRAIN_FIELD,
  WIND_FINE_CELL_BYTES,
  WIND_FINE_TILE_SIZE,
  WIND_OVERVIEW_MODES,
  encodeLift,
  encodeOverviewMode,
  fieldKind,
  fieldLevelOffsets,
  fieldStrides,
  liftOverviewLayout,
  liftOverviewStrides,
  overviewStrides,
  toBytePlanes,
  windLayout,
  windOverviewLayout
} from '@av/contracts/wind-data';
import { seriesPrefix } from '@av/contracts/wind-series';
import { prepareShardedSamplePackLayout, type ShardedSamplePackLayout } from '@av/records/sample-pack';
import { profileRecordBytes, writeProfileRecord, type NativeProfileInput } from '@av/records/profile-pack';
import { airspaceTilesAround } from '../packages/xc/src/index.js';
import { readXcLattice } from '../apps/archive/src/xc-file.js';
import { describeSparseCoverage } from '../apps/batch/src/coverage.js';
import { writeWindSeries } from '../apps/batch/src/wind-series.js';
import { MemoryStorage } from '../tests/memory-storage.js';
import { stageRouteWeather } from './route-weather.js';
import { openLocalPreviewStore } from './sample-preview.js';

export const BENCHMARK_CYCLE = '2026-11-01T00:00:00.000Z';
const BENCHMARK_EXPIRES = '2099-01-01T00:00:00.000Z';
const STUDY_BUILD_ID = '20261101T000000Z-00000000-0000-0000-0000-000000001625';

export interface StudyApp {
  fetch(request: Request, env?: unknown, executionCtx?: unknown): Promise<Response> | Response;
}

const API_INDEX_MODULE = '../apps/api/src/index.js';
const API_RESOURCES_MODULE = '../apps/api/src/resources.js';

let cachedApiModules: Promise<{
  readonly createApp: (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp;
  readonly inFlightAllocationBytes: () => number;
}> | null = null;

export function loadApiModules() {
  return (cachedApiModules ??= Promise.all([import(API_INDEX_MODULE), import(API_RESOURCES_MODULE)]).then(
    ([apiMod, resMod]) => ({
      createApp: apiMod.createApp as (opts?: { products?: Record<string, ProductDefinition> }) => StudyApp,
      inFlightAllocationBytes: resMod.inFlightAllocationBytes as () => number
    })
  ));
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const encJson = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(bytes);
      ctrl.close();
    }
  });

export class StudyMemoryCache {
  private readonly entries = new Map<string, { readonly status: number; readonly headers: Headers; readonly bytes: Uint8Array }>();
  puts = 0;

  async match(request: Request | string): Promise<Response | undefined> {
    const key = typeof request === 'string' ? request : request.url;
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    return new Response(hit.bytes.slice(), { status: hit.status, headers: new Headers(hit.headers) });
  }

  async put(request: Request | string, response: Response): Promise<void> {
    const key = typeof request === 'string' ? request : request.url;
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    this.entries.set(key, { status: response.status, headers: new Headers(response.headers), bytes });
    this.puts++;
  }

  async delete(request: Request | string): Promise<boolean> {
    const key = typeof request === 'string' ? request : request.url;
    return this.entries.delete(key);
  }

  hasKeyContaining(substr: string): boolean {
    for (const k of this.entries.keys()) if (k.includes(substr)) return true;
    return false;
  }
}

function makeWaitContext() {
  const owners: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      owners.push(promise);
    },
    passThroughOnException() {},
    props: {}
  };
  return {
    ctx,
    settle: async () => {
      while (owners.length) await Promise.all(owners.splice(0));
    }
  };
}

const allowLimiter = () => ({ limit: async () => ({ success: true }) });

export interface StudyFixture {
  readonly product: ProductDefinition;
  readonly modelId: string;
  readonly buildId: string;
  readonly manifest: ManifestV5;
  readonly mapDataRef: { readonly sha256: string; readonly bytes: number };
  readonly objects: Map<string, Uint8Array>;
  readonly shardSha: Map<string, string>;
  readonly origin: { readonly lat: number; readonly lon: number };
  readonly midFrameId: string;
  readonly lateSparseFrameId: string;
  readonly buildStats: {
    readonly mapDataBytes: number;
    readonly mapDataObjects: number;
    readonly seriesMs: number;
    readonly seriesBytes: number;
    readonly seriesObjects: number;
    readonly routeWeatherMs: number;
    readonly routeWeatherBytes: number;
    readonly routeWeatherPartBytes: number;
    readonly routeWeatherObjects: number;
  };
}

function denseMask(grid: Grid, maxZoom: number, active: (x: number, y: number) => boolean, bounds: ProductDefinition['bounds']): SparseCoverageMask {
  const output = new Uint8Array(Math.ceil((grid.width * grid.height) / 8));
  const halo = new Uint8Array(output.length);
  const set = (bits: Uint8Array, x: number, y: number) => {
    const idx = y * grid.width + x;
    bits[idx >> 3] = (bits[idx >> 3] ?? 0) | (1 << (idx & 7));
  };
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) if (active(x, y)) set(output, x, y);
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (!active(x, y)) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = grid.wrapLongitude ? (((x + dx) % grid.width) + grid.width) % grid.width : x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < grid.width && ny >= 0 && ny < grid.height && !active(nx, ny)) set(halo, nx, ny);
        }
      }
    }
  }
  return {
    grid,
    bounds,
    maxZoom,
    tiles: new Uint8Array(Math.ceil((4 ** (maxZoom + 1) - 1) / 3 / 8)),
    coverage: sparseCoverageFromDense({
      width: grid.width,
      height: grid.height,
      wrapLongitude: grid.wrapLongitude,
      gridHash: sha(new TextEncoder().encode(canonicalGridJson(grid))),
      output,
      halo
    })
  };
}

function buildSurfaceFixture(
  product: ProductDefinition,
  grid: Grid,
  id: 'fine' | 'native',
  layers: LayerId[],
  frameCount: number,
  active: (x: number, y: number) => boolean,
  valueAt: (channel: number, x: number, y: number) => { readonly value: number; readonly flags: number },
  prefix: string,
  groupFrames: number,
  attachProfiles: boolean
) {
  const mask = denseMask(grid, product.maxNativeZoom, active, product.bounds);
  mask.tiles[0] = 1;
  const desc = describeSparseCoverage(mask, product);
  const coveragePrefix = `coverage/${desc.hash}`;
  const gridHash = sha(new TextEncoder().encode(canonicalGridJson(grid)));
  const objects = new Map<string, Uint8Array>([
    [`${coveragePrefix}/manifest.json`, desc.bytes],
    [`${coveragePrefix}/sparse.bin`, desc.sparseBytes],
    [`${coveragePrefix}/tiles.bin`, mask.tiles]
  ]);
  const shardSha = new Map<string, string>([
    [`${coveragePrefix}/manifest.json`, desc.hash],
    [`${coveragePrefix}/sparse.bin`, sha(desc.sparseBytes)],
    [`${coveragePrefix}/tiles.bin`, sha(mask.tiles)]
  ]);

  const groups: Array<{ key: string; sha: string; bytes: Uint8Array; layout: ShardedSamplePackLayout; firstFrame: number; frames: number }> = [];
  for (let firstFrame = 0; firstFrame < frameCount; firstFrame += groupFrames) {
    const frames = Math.min(groupFrames, frameCount - firstFrame);
    const channels = frames * layers.length;
    const layout = prepareShardedSamplePackLayout(grid, mask.coverage.blockIds, channels);
    const bytes = new Uint8Array(layout.byteLength);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < layout.blockCount; i++) {
      const b = layout.block(i);
      for (let y = 0; y < b.height; y++) {
        for (let x = 0; x < b.width; x++) {
          const gx = grid.wrapLongitude ? (b.column + x) % grid.width : b.column + x;
          const gy = b.row + y;
          for (let c = 0; c < channels; c++) {
            const cell = valueAt(firstFrame * layers.length + c, gx, gy);
            const off = b.byteOffset + ((y * b.width + x) * channels + c) * CELL_BYTES;
            view.setFloat32(off, cell.value, true);
            view.setUint8(off + 4, cell.flags);
          }
        }
      }
    }
    const key = `${prefix}/surfaces/${id}/samples/g${groups.length}-b0.bin`;
    const digest = sha(bytes);
    objects.set(key, bytes);
    shardSha.set(key, digest);
    groups.push({ key, sha: digest, bytes, layout, firstFrame, frames });
  }

  const baseLayout = groups[0]!.layout;
  let profiles: ForecastSurfaceV5['profiles'];
  if (attachProfiles && id === 'native') {
    const levelCount = 4;
    const recBytes = profileRecordBytes(levelCount);
    const sampleProfile: NativeProfileInput = {
      modelTerrainM: 600,
      surfacePressureHpa: 945,
      status: 'valid',
      levels: [
        { pressureHpa: 900, heightM: 1000, temperatureC: 16, dewPointC: 6, uWindMps: 4.5, vWindMps: 0.5, omegaPaS: -0.05 },
        { pressureHpa: 850, heightM: 1500, temperatureC: 11.5, dewPointC: 3, uWindMps: 5.5, vWindMps: 0.5, omegaPaS: -0.08 },
        { pressureHpa: 750, heightM: 2550, temperatureC: 2.5, dewPointC: -5, uWindMps: 6.5, vWindMps: 0.8, omegaPaS: -0.03 },
        { pressureHpa: 700, heightM: 3100, temperatureC: -2, dewPointC: -11, uWindMps: 7.5, vWindMps: 1.0, omegaPaS: 0 }
      ]
    };
    const profileGroups: NonNullable<ForecastSurfaceV5['profiles']>['groups'] = [];
    for (let firstFrame = 0; firstFrame < frameCount; firstFrame += groupFrames) {
      const frames = Math.min(groupFrames, frameCount - firstFrame);
      const layout = prepareShardedSamplePackLayout(grid, mask.coverage.blockIds, frames, undefined, recBytes);
      const bytes = new Uint8Array(layout.byteLength);
      for (let i = 0; i < layout.blockCount; i++) {
        const b = layout.block(i);
        for (let y = 0; y < b.height; y++) {
          for (let x = 0; x < b.width; x++) {
            for (let f = 0; f < frames; f++) {
              const off = b.byteOffset + ((y * b.width + x) * frames + f) * recBytes;
              writeProfileRecord(bytes.subarray(off, off + recBytes), sampleProfile);
            }
          }
        }
      }
      const key = `${prefix}/surfaces/${id}/profiles/g${profileGroups.length}-b0.bin`;
      const digest = sha(bytes);
      objects.set(key, bytes);
      shardSha.set(key, digest);
      profileGroups.push({
        firstFrame,
        frameCount: frames,
        shards: [{ key, sha256: digest, bytes: bytes.length, firstBlock: 0, blockCount: layout.blockCount, storedCells: layout.storedCells }]
      });
    }
    profiles = {
      format: 'native-column-profile-v1',
      blockSize: SAMPLE_BLOCK_SIZE,
      levelCount,
      recordBytes: recBytes,
      coverageHash: desc.hash,
      blockCount: baseLayout.blockCount,
      storedCells: baseLayout.storedCells,
      groups: profileGroups
    };
  }

  const surface: ForecastSurfaceV5 = {
    id,
    kind: id,
    grid,
    gridHash,
    layers,
    coverage: { id: desc.descriptor.id, hash: desc.hash, maskKey: `${coveragePrefix}/manifest.json`, maxZoom: product.maxNativeZoom, gridHash },
    samples: {
      format: 'frame-group-block-shards-v1',
      blockSize: SAMPLE_BLOCK_SIZE,
      channelOrder: 'frame-then-layer',
      channelCount: frameCount * layers.length,
      coverageHash: desc.hash,
      blockCount: baseLayout.blockCount,
      storedCells: baseLayout.storedCells,
      shards: groups.map((g, idx) => ({
        group: idx,
        firstFrame: g.firstFrame,
        frameCount: g.frames,
        blockShard: 0,
        firstBlock: 0,
        blockCount: baseLayout.blockCount,
        storedCells: baseLayout.storedCells,
        bytes: g.bytes.length,
        key: g.key,
        sha256: g.sha
      }))
    },
    ...(id === 'fine'
      ? {
          terrain: {
            dataId: 'd'.repeat(64),
            key: `terrain/prepared/${'d'.repeat(64)}/manifest.json`,
            sha256: 'd'.repeat(64),
            verticalDatum: 'EGM2008' as const,
            surface: 'DSM' as const,
            gridHash,
            coverageHash: desc.hash,
            layoutVersion: 1 as const
          }
        }
      : {}),
    ...(profiles ? { profiles } : {})
  };
  return { surface, objects, shardSha };
}

const NATIVE_DEFAULT_VALUES: Partial<Record<LayerId, number>> = {
  'surface-lcl-msl': 2900,
  'thermal-top-msl': 2700,
  'bl-mean-wind-u': 5.2,
  'bl-mean-wind-v': 0.6,
  'wind-gust-10m': 7.0,
  'precip-rate': 0,
  'star-rating': 4.5,
  'star-rating-reason': 0,
  'storm-level': 0,
  'cape-jkg': 420,
  'cloud-cover-total': 20,
  'cloud-cover-low': 10,
  'sfc-temp-c': 21,
  'sfc-dewpoint-c': 9,
  'wind-10m-u': 3.0,
  'wind-10m-v': 0.4,
  visibility: 45_000,
  'pbl-height-agl': 2100
};

export async function buildStudyFixture(
  product: ProductDefinition,
  opts: {
    readonly width: number;
    readonly height: number;
    readonly wrapLongitude: boolean;
    readonly frameCount: number;
    readonly sparseEdge?: boolean;
    readonly noLift?: boolean;
    readonly attachProfiles?: boolean;
    readonly lat0Override?: number;
    readonly lon0Override?: number;
    readonly dxOverride?: number;
    readonly dyOverride?: number;
  }
): Promise<StudyFixture> {
  const baseGrid = product.grid;
  const grid: Grid =
    baseGrid.kind === 'regular-latlon'
      ? {
          ...baseGrid,
          width: opts.width,
          height: opts.height,
          wrapLongitude: opts.wrapLongitude,
          ...(opts.lat0Override !== undefined ? { lat0: opts.lat0Override } : {}),
          ...(opts.lon0Override !== undefined ? { lon0: opts.lon0Override } : {}),
          ...(opts.dxOverride !== undefined ? { dx: opts.dxOverride } : {}),
          ...(opts.dyOverride !== undefined ? { dy: opts.dyOverride } : {})
        }
      : { ...baseGrid, width: opts.width, height: opts.height, wrapLongitude: false };

  const fineGrid = planWholeDomainGrid(grid, 2).fine;
  const centerPt = gridToGeographic(grid, Math.floor(grid.width / 2), Math.floor(grid.height / 2));
  if (!centerPt) throw new Error(`Failed to project center of ${product.modelId}`);
  const origin = { lat: Number(centerPt.lat.toFixed(5)), lon: Number(centerPt.lon.toFixed(5)) };

  const startHour = Math.round(8 - origin.lon / 15 + 24);
  const frameHours = Array.from({ length: opts.frameCount }, (_, i) => startHour + i);
  const cycleMs = Date.parse(BENCHMARK_CYCLE);
  const frames = frameHours.map(h => ({
    id: `h${String(h).padStart(3, '0')}`,
    validTime: new Date(cycleMs + h * HOUR_MS).toISOString(),
    intervalStart: new Date(cycleMs + (h - 1) * HOUR_MS).toISOString(),
    intervalEnd: new Date(cycleMs + h * HOUR_MS).toISOString()
  }));

  const fineLayers: LayerId[] = ['usable-lift-msl', 'usable-lift-agl'];
  const nativeLayers: LayerId[] = LAYER_IDS.filter(l => layerSurface(l) === 'native');
  const buildId = STUDY_BUILD_ID;
  const prefix = `builds/${product.modelId}/${buildId}`;
  const activeNative = (x: number, y: number) => !opts.sparseEdge || (x < grid.width - 4 && y < grid.height - 4);
  const activeFine = (x: number, y: number) => !opts.sparseEdge || (x < fineGrid.width - 8 && y < fineGrid.height - 8);

  const studyProduct: ProductDefinition = {
    ...product,
    bounds: [-180, -90, 180, 90],
    grid,
    coverageId: `study-${product.modelId}`,
    coverageDescription: 'Pinned study fixture',
    maxNativeZoom: 2,
    supportHaloCells: 1,
    terrainSubdivisionFactor: 2,
    frameHours,
    layers: [...fineLayers, ...nativeLayers]
  };
  const sampleActiveNative = opts.attachProfiles ? activeNative : (x: number, y: number) => x < 4 && y < 4;
  const sampleActiveFine = opts.attachProfiles ? activeFine : (x: number, y: number) => x < 8 && y < 8;
  const groupFrames = Math.min(3, frames.length);

  const fineSurface = buildSurfaceFixture(
    studyProduct,
    fineGrid,
    'fine',
    fineLayers,
    frames.length,
    sampleActiveFine,
    (ch, x, y) => {
      if (!activeFine(x, y)) return { value: NaN, flags: STATUS_OUTSIDE };
      const layer = fineLayers[ch % fineLayers.length]!;
      return { value: opts.noLift ? 0 : layer === 'usable-lift-msl' ? 2700 : 2100, flags: opts.noLift ? STATUS_NO_LIFT : STATUS_VALID };
    },
    prefix,
    groupFrames,
    false
  );
  const nativeSurface = buildSurfaceFixture(
    studyProduct,
    grid,
    'native',
    nativeLayers,
    frames.length,
    sampleActiveNative,
    (ch, x, y) => {
      if (!activeNative(x, y)) return { value: NaN, flags: STATUS_OUTSIDE };
      const layer = nativeLayers[ch % nativeLayers.length]!;
      const value =
        opts.noLift && layer === 'thermal-velocity'
          ? 0
          : opts.noLift && layer === 'star-rating'
            ? 0.5
            : layer === 'thermal-velocity'
              ? 2.3 + ((x + y) % 3) * 0.15
              : (NATIVE_DEFAULT_VALUES[layer] ?? 300);
      return { value, flags: STATUS_VALID };
    },
    prefix,
    groupFrames,
    Boolean(opts.attachProfiles)
  );

  const objects = new Map<string, Uint8Array>([...fineSurface.objects, ...nativeSurface.objects]);
  const shardSha = new Map<string, string>([...fineSurface.shardSha, ...nativeSurface.shardSha]);

  const lStrides = liftOverviewStrides(fineGrid);
  const oStrides = overviewStrides(grid);
  const fLevels = fieldStrides(grid).map(stride => ({ stride }));
  const fChunkTotal = fieldLevelOffsets(grid, fLevels).at(-1)!;
  const wLay = windLayout(grid.width, grid.height, 16, 1);

  let mapDataBytes = 0;
  let mapDataObjects = 0;
  const putShard = (key: string, chunks: Uint8Array[]) => {
    const buf = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    const idxBuf = new Uint8Array(chunks.length * 32);
    let off = 0;
    chunks.forEach((c, i) => {
      buf.set(c, off);
      off += c.length;
      idxBuf.set(createHash('sha256').update(c).digest(), i * 32);
    });
    const idxKey = key.replace(/\.bin$/, '.idx');
    const bSha = sha(buf);
    const iSha = sha(idxBuf);
    objects.set(key, buf);
    objects.set(idxKey, idxBuf);
    shardSha.set(key, bSha);
    shardSha.set(idxKey, iSha);
    mapDataBytes += buf.length + idxBuf.length;
    mapDataObjects += 2;
    return [{ sha256: bSha, bytes: buf.length, indexSha256: iSha, count: chunks.length }];
  };

  const frameRefs = frames.map(fr => {
    const dir = `${prefix}/map-data/${fr.id}`;
    const windShards = putShard(`${dir}/wind-0.bin`, Array.from({ length: wLay.count }, () => new Uint8Array(wLay.chunkBytes)));
    const fineLay = windLayout(fineGrid.width, fineGrid.height, WIND_FINE_TILE_SIZE);
    const fineShards = putShard(
      `${dir}/fine-0.bin`,
      Array.from({ length: fineLay.count }, () => {
        const raw = new Uint8Array(fineLay.chunkBytes);
        const dv = new DataView(raw.buffer);
        for (let i = 0; i < WIND_FINE_TILE_SIZE ** 2; i++) {
          const p = i * WIND_FINE_CELL_BYTES;
          dv.setInt16(p + FINE_CELL.terrain, 600, true);
          dv.setUint8(p + FINE_CELL.mslFlags, STATUS_VALID);
          dv.setUint8(p + FINE_CELL.aglFlags, STATUS_VALID);
          dv.setUint8(p + FINE_CELL.packed, STATUS_VALID | FINE_CELL_OUTPUT);
        }
        return toBytePlanes(raw, WIND_FINE_CELL_BYTES);
      })
    );

    const lift = lStrides.map(stride => {
      const lay = liftOverviewLayout(fineGrid, stride);
      const chunks = Array.from({ length: lay.total }, (_, tileIdx) => {
        const tx = tileIdx % lay.columns;
        const ty = Math.floor(tileIdx / lay.columns);
        const raw = new Uint8Array(32 * 32 * LIFT_OVERVIEW_CELL_BYTES);
        const v = new DataView(raw.buffer);
        for (let r = 0; r < 32; r++) {
          for (let c = 0; c < 32; c++) {
            const fx = (tx * 32 + c) * stride;
            const fy = (ty * 32 + r) * stride;
            const inside = fx < fineGrid.width && fy < fineGrid.height && activeFine(fx, fy);
            const p = (r * 32 + c) * LIFT_OVERVIEW_CELL_BYTES;
            if (!inside) {
              v.setUint8(p + 4, STATUS_OUTSIDE);
              v.setUint8(p + 5, STATUS_OUTSIDE);
            } else if (opts.noLift) {
              v.setUint16(p, encodeLift(600), true);
              v.setUint16(p + 2, encodeLift(0), true);
              v.setUint8(p + 4, STATUS_NO_LIFT);
              v.setUint8(p + 5, STATUS_NO_LIFT);
            } else {
              v.setUint16(p, encodeLift(2700), true);
              v.setUint16(p + 2, encodeLift(2100), true);
              v.setUint8(p + 4, STATUS_VALID);
              v.setUint8(p + 5, STATUS_VALID);
            }
          }
        }
        return toBytePlanes(raw, LIFT_OVERVIEW_CELL_BYTES);
      });
      return { stride, shards: putShard(`${dir}/lift-${stride}-0.bin`, chunks) };
    });

    const modeChunk = encodeOverviewMode(new Float32Array(1024).fill(5.2), new Float32Array(1024).fill(0.6), new Uint8Array(1024).fill(STATUS_VALID));
    const overview = oStrides.map(stride => {
      const lay = windOverviewLayout(grid, stride, 6);
      return { stride, shards: putShard(`${dir}/overview-${stride}-0.bin`, Array.from({ length: lay.tiles * WIND_OVERVIEW_MODES }, () => modeChunk)) };
    });

    const makeField = (layer: string, scale: number, offset: number, val: number) => {
      const stored = Math.round(val * scale) + offset;
      const chunks: Uint8Array[] = [];
      for (const { stride: s } of fLevels) {
        const tilesAcross = Math.ceil(Math.ceil(grid.width / s) / FIELD_TILE_SIZE);
        const tilesDown = Math.ceil(Math.ceil(grid.height / s) / FIELD_TILE_SIZE);
        for (let ty = 0; ty < tilesDown; ty++) {
          for (let tx = 0; tx < tilesAcross; tx++) {
            const raw = new Uint8Array(FIELD_CHUNK_BYTES);
            const dv = new DataView(raw.buffer);
            for (let r = 0; r < FIELD_TILE_SIZE; r++) {
              for (let c = 0; c < FIELD_TILE_SIZE; c++) {
                const nx = (tx * FIELD_TILE_SIZE + c) * s;
                const ny = (ty * FIELD_TILE_SIZE + r) * s;
                const p = (r * FIELD_TILE_SIZE + c) * FIELD_CELL_BYTES;
                if (nx < grid.width && ny < grid.height && activeNative(nx, ny)) {
                  dv.setUint16(p, stored, true);
                  dv.setUint8(p + 2, STATUS_VALID);
                } else {
                  dv.setUint8(p + 2, STATUS_OUTSIDE);
                }
              }
            }
            chunks.push(toBytePlanes(raw, FIELD_CELL_BYTES));
          }
        }
      }
      if (chunks.length !== fChunkTotal) throw new Error(`Chunk mismatch for ${layer}: ${chunks.length} vs ${fChunkTotal}`);
      return { layer, scale, offset, levels: fLevels, shards: putShard(`${dir}/${fieldKind(layer)}-0.bin`, chunks) };
    };

    const fields = [
      makeField(OVERVIEW_TERRAIN_FIELD, OVERVIEW_TERRAIN_ENCODING.scale, OVERVIEW_TERRAIN_ENCODING.offset, 600),
      makeField('thermal-velocity', FIELD_ENCODINGS['thermal-velocity']!.scale, FIELD_ENCODINGS['thermal-velocity']!.offset, opts.noLift ? 0 : 2.4),
      makeField('surface-lcl-msl', FIELD_ENCODINGS['surface-lcl-msl']!.scale, FIELD_ENCODINGS['surface-lcl-msl']!.offset, 2900),
      makeField('star-rating', FIELD_ENCODINGS['star-rating']!.scale, FIELD_ENCODINGS['star-rating']!.offset, opts.noLift ? 0.5 : 4.5),
      makeField('precip-rate', FIELD_ENCODINGS['precip-rate']!.scale, FIELD_ENCODINGS['precip-rate']!.offset, 0),
      makeField('wind-gust-10m', FIELD_ENCODINGS['wind-gust-10m']!.scale, FIELD_ENCODINGS['wind-gust-10m']!.offset, 7),
      makeField('cape-jkg', FIELD_ENCODINGS['cape-jkg']!.scale, FIELD_ENCODINGS['cape-jkg']!.offset, 420)
    ];

    const descBytes = encJson({ version: 6, frame: fr.id, levels: 1, tileSize: 16, fineTileSize: WIND_FINE_TILE_SIZE, wind: windShards, fine: fineShards, overview, lift, fields });
    const dSha = sha(descBytes);
    objects.set(`${dir}.json`, descBytes);
    shardSha.set(`${dir}.json`, dSha);
    mapDataBytes += descBytes.length;
    mapDataObjects += 1;
    return { id: fr.id, sha256: dSha, bytes: descBytes.length };
  });

  const rootBytes = encJson({ version: 1, model: product.modelId, buildId, frames: frameRefs });
  const mapDataRef = { sha256: sha(rootBytes), bytes: rootBytes.length };
  objects.set(`${prefix}/map-data.json`, rootBytes);
  shardSha.set(`${prefix}/map-data.json`, mapDataRef.sha256);
  mapDataBytes += rootBytes.length;
  mapDataObjects += 1;

  const provKey = `${prefix}/provenance.json`;
  const provBytes = encJson({
    version: 2,
    model: product.modelId,
    buildId,
    cycle: BENCHMARK_CYCLE,
    frames: frameHours.map(h => ({ frame: `f${String(h).padStart(3, '0')}`, hour: h, key: `${prefix}/provenance/f${String(h).padStart(3, '0')}.json`, bytes: 1, sha256: 'c'.repeat(64) }))
  });
  objects.set(provKey, provBytes);
  shardSha.set(provKey, sha(provBytes));

  const descriptors = createWholeDomainDescriptors(studyProduct);
  const manifest = manifestV5Schema.parse({
    version: 5,
    model: product.modelId,
    buildId,
    cycle: BENCHMARK_CYCLE,
    createdAt: BENCHMARK_CYCLE,
    expiresAt: BENCHMARK_EXPIRES,
    descriptors,
    recipe: createRecipeIdentity(studyProduct, 'a'.repeat(64)),
    method: { id: [...new Set(studyProduct.layers.map(l => descriptors.layers[l].methodId))].join('+'), hash: 'a'.repeat(64) },
    frames,
    layers: [...fineLayers, ...nativeLayers],
    mapFrameCount: frames.length,
    artifacts: [],
    surfaces: [fineSurface.surface, nativeSurface.surface],
    source: { provider: 'StudyFixture', provenanceKey: provKey, provenanceSha256: sha(provBytes) },
    mapData: mapDataRef,
    tool: { useStoredMslNoLift: true, ...(opts.attachProfiles ? { profileDewpointReference: 'liquid-vapor-pressure' as const } : {}) },
    palettes: descriptors.palettes.map(p => p.id),
    metrics: {}
  });
  const manifestKey = `${prefix}/manifest.json`;
  const manifestBytes = encJson(manifest);
  objects.set(manifestKey, manifestBytes);
  shardSha.set(manifestKey, sha(manifestBytes));

  const ptrKey = `catalog/${product.modelId}/latest.json`;
  const ptrBytes = encJson({
    version: 1,
    model: product.modelId,
    latestBuildId: buildId,
    retained: [{ buildId, manifestKey, cycle: BENCHMARK_CYCLE, expiresAt: BENCHMARK_EXPIRES, mapData: mapDataRef }]
  });
  objects.set(ptrKey, ptrBytes);
  shardSha.set(ptrKey, sha(ptrBytes));

  const store = new MemoryStorage();
  for (const [k, b] of objects) store.set(k, b, shardSha.has(k) ? { metadata: { sha256: shardSha.get(k)! } } : undefined);

  const seriesT0 = performance.now();
  const seriesOutcome = await writeWindSeries(store, product.modelId);
  const seriesMs = performance.now() - seriesT0;
  if (seriesOutcome.status !== 'written') throw new Error(`writeWindSeries failed for ${product.modelId}: ${seriesOutcome.status}`);
  const sPrefix = `${seriesPrefix(product.modelId, buildId)}/`;
  for (const [k, obj] of store.objects) {
    if (k.startsWith(sPrefix)) {
      objects.set(k, obj.bytes);
      shardSha.set(k, obj.metadata?.sha256 ?? sha(obj.bytes));
    }
  }

  const rwT0 = performance.now();
  const stage = await stageRouteWeather(store, manifest, mapDataRef);
  if (!stage) throw new Error(`Unsupported route-weather layout for ${product.modelId}`);
  try {
    await readXcLattice({ head: key => store.head(key), get: (key, range) => store.get(key, range) }, manifest, mapDataRef, undefined, undefined, stage.onRouteFrame);
    const pub = await stage.publish();
    if (!pub) throw new Error(`stageRouteWeather publish returned empty for ${product.modelId}`);
  } finally {
    await stage.close();
  }
  const routeWeatherMs = performance.now() - rwT0;
  const rwPrefix = `${routeWeatherPrefix(product.modelId, buildId)}/`;
  const rwIndexKey = routeWeatherKey(routeWeatherPrefix(product.modelId, buildId));
  let rwBytes = 0;
  let rwPartBytes = 0;
  let rwObjects = 0;
  for (const [k, obj] of store.objects) {
    if (k.startsWith(rwPrefix)) {
      objects.set(k, obj.bytes);
      shardSha.set(k, obj.metadata?.sha256 ?? sha(obj.bytes));
      rwBytes += obj.bytes.length;
      if (k !== rwIndexKey) rwPartBytes += obj.bytes.length;
      rwObjects++;
    }
  }

  return {
    product: studyProduct,
    modelId: product.modelId,
    buildId,
    manifest,
    mapDataRef,
    objects,
    shardSha,
    origin,
    midFrameId: frames[Math.min(4, frames.length - 1)]!.id,
    lateSparseFrameId: frames[Math.max(0, frames.length - 2)]!.id,
    buildStats: {
      mapDataBytes,
      mapDataObjects,
      seriesMs,
      seriesBytes: seriesOutcome.bytes,
      seriesObjects: seriesOutcome.objects,
      routeWeatherMs,
      routeWeatherBytes: rwBytes,
      routeWeatherPartBytes: rwPartBytes,
      routeWeatherObjects: rwObjects
    }
  };
}

/* ---- GeoJSON-backed MVT airspace stub (reuses geojson-vt + vt-pbf like alps-land.ts) ---- */

function buildAirspaceTileIndex(origin: { readonly lat: number; readonly lon: number }, blockingCtr: boolean) {
  const { lat, lon } = origin;
  const d = blockingCtr ? 0.5 : 0.15;
  const ring = [
    [lon - d, lat + d],
    [lon + d, lat + d],
    [lon + d, lat - d],
    [lon - d, lat - d],
    [lon - d, lat + d]
  ];
  const props = blockingCtr
    ? { k: 'ctl', c: 'C', n: 'STUDY CTR', f: '0 ft GND', t: '20000 ft MSL' }
    : { k: 'radio', c: 'G', n: 'STUDY INFO', f: '0 ft GND', t: '100 ft MSL' };
  return new GeoJSONVT(
    { type: 'FeatureCollection', features: [{ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } }] } as never,
    { maxZoom: 7, indexMaxZoom: 7, indexMaxPoints: 0, tolerance: 1, extent: 8192, buffer: 64 }
  );
}

export function withStubbedAirspace<T>(
  origin: { readonly lat: number; readonly lon: number },
  opts: { readonly blockingCtr?: boolean; readonly failTile?: boolean },
  fn: (airspaceBaseUrl: (tag: string) => string) => Promise<T>
): Promise<T> {
  const origFetch = globalThis.fetch;
  const tiles = airspaceTilesAround(origin.lat, origin.lon, 250_000);
  const index = buildAirspaceTileIndex(origin, Boolean(opts.blockingCtr));
  const tileBytes = new Map<string, Uint8Array>();
  const listedKeys: number[] = [];
  for (const t of tiles) {
    const vt = index.getTile(7, t.x, t.y);
    if (vt?.features.length) {
      tileBytes.set(`${t.x}/${t.y}`, fromGeojsonVt({ area: vt }, { version: 2, extent: 8192 }));
      listedKeys.push(t.key);
    }
  }
  const indexBody = JSON.stringify(listedKeys);

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.startsWith('https://airspace.study.local/')) {
      if (u.endsWith('/tiles.json')) return new Response(indexBody, { status: 200, headers: { 'content-type': 'application/json' } });
      const m = /\/7\/(\d+)\/(\d+)\.pbf$/.exec(u);
      if (m) {
        if (opts.failTile) return new Response(null, { status: 404 });
        const body = tileBytes.get(`${m[1]}/${m[2]}`);
        if (!body) return new Response(null, { status: 404 });
        return new Response(body.slice(), { status: 200, headers: { 'content-type': 'application/x-protobuf', 'content-length': String(body.length) } });
      }
    }
    return origFetch(input, init);
  }) as typeof fetch;

  return fn(tag => `https://airspace.study.local/${tag}`).finally(() => {
    globalThis.fetch = origFetch;
  });
}

export function makeInstrumentedBucket(
  objects: ReadonlyMap<string, Uint8Array>,
  shardSha: ReadonlyMap<string, string>,
  inFlightBytes: () => number,
  hook?: (key: string, range?: { offset: number; length: number }) => 'null' | 'corrupt' | 'ok'
) {
  const keysRead: string[] = [];
  let peakAllocBytes = 0;
  const bucket = {
    get: async (key: string, options?: { range?: { offset: number; length: number } }) => {
      peakAllocBytes = Math.max(peakAllocBytes, inFlightBytes());
      keysRead.push(key);
      const action = hook?.(key, options?.range) ?? 'ok';
      if (action === 'null') return null;
      const whole = objects.get(key);
      if (!whole) return null;
      const slice = options?.range ? whole.subarray(options.range.offset, options.range.offset + options.range.length) : whole;
      const part = Uint8Array.from(slice);
      if (action === 'corrupt' && part.length > 0) part[0] = part[0]! ^ 0xff;
      peakAllocBytes = Math.max(peakAllocBytes, inFlightBytes());
      return {
        size: whole.length,
        ...(options?.range ? { range: options.range } : {}),
        customMetadata: shardSha.has(key) ? { sha256: shardSha.get(key)! } : undefined,
        body: streamOf(part)
      };
    },
    head: async (key: string) => (objects.has(key) ? { size: objects.get(key)!.length } : null)
  };
  return {
    bucket,
    reset() {
      keysRead.length = 0;
      peakAllocBytes = 0;
    },
    snapshot() {
      peakAllocBytes = Math.max(peakAllocBytes, inFlightBytes());
      return { keysRead: [...keysRead], peakAllocBytes };
    }
  };
}

export async function callApi(
  app: StudyApp,
  path: string,
  instBucket: ReturnType<typeof makeInstrumentedBucket>,
  envOverrides: Record<string, unknown>,
  signal?: AbortSignal
) {
  instBucket.reset();
  const { ctx, settle } = makeWaitContext();
  const req = new Request(`https://api.study.local${path}`, { headers: { 'cf-connecting-ip': '198.51.100.7' }, signal });
  const env = {
    BUCKET: instBucket.bucket,
    NUMERIC_RATE_LIMITER: allowLimiter(),
    SAMPLE_RATE_LIMITER: allowLimiter(),
    AV_RESPONSE_CACHE: 'off',
    AV_ROUTE_WEATHER: 'off',
    AV_ROUTE_SERIES: 'off',
    ...envOverrides
  };
  const t0 = performance.now();
  const res = await app.fetch(req, env, ctx);
  const bodyBuf = new Uint8Array(await res.arrayBuffer());
  const wallMs = performance.now() - t0;
  await settle();
  const snap = instBucket.snapshot();
  const rawServerTiming = res.headers.get('server-timing');
  const r2Reads = Number(res.headers.get('x-av-r2-reads') ?? '0');
  const admitReads = Number(res.headers.get('x-av-admit-r2-reads') ?? '0');
  return {
    status: res.status,
    wallMs,
    bodyBytes: bodyBuf.byteLength,
    gzipBytes: gzipSync(bodyBuf, { level: 6 }).byteLength,
    bodyText: new TextDecoder().decode(bodyBuf),
    r2Reads,
    r2Bytes: Number(res.headers.get('x-av-r2-bytes') ?? '0'),
    weatherReads: Math.max(0, r2Reads - admitReads),
    cacheHits: Number(res.headers.get('x-av-cache-hits') ?? '0'),
    responseCache: res.headers.get('x-av-response-cache') ?? 'none',
    rawServerTiming,
    keysRead: snap.keysRead,
    peakAllocBytes: snap.peakAllocBytes
  };
}

/* ---- Local Alps directory seeding for Part B & Part C ---- */

async function loadLocalDirIntoStore(dir: string, keyPrefix: string, store: MemoryStorage): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    const key = `${keyPrefix}/${e.name}`;
    if (e.isDirectory()) await loadLocalDirIntoStore(full, key, store);
    else if (e.isFile()) {
      const bytes = new Uint8Array(await readFile(full));
      store.set(key, bytes, { metadata: { sha256: sha(bytes) } });
    }
  }
}

async function sumLocalDir(dir: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await sumLocalDir(full);
      count += sub.count;
      bytes += sub.bytes;
    } else if (e.isFile()) {
      count++;
      bytes += (await readFile(full)).byteLength;
    }
  }
  return { count, bytes };
}

export async function seedAlpsCopies(dataRoot: string, persistTo: string, model: string, buildId: string) {
  const outRoot = join(dataRoot, 'output');
  const buildPrefix = `builds/${model}/${buildId}`;
  const manifestKey = `${buildPrefix}/manifest.json`;
  const mapRootKey = `${buildPrefix}/map-data.json`;
  const manifestBytes = new Uint8Array(await readFile(join(outRoot, manifestKey)));
  const mapRootBytes = new Uint8Array(await readFile(join(outRoot, mapRootKey)));
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as ManifestV5;
  const mapDataRef = { bytes: mapRootBytes.byteLength, sha256: sha(mapRootBytes) };
  const ptrKey = `catalog/${model}/latest.json`;
  const ptrBytes = encJson({
    version: 1,
    model,
    latestBuildId: buildId,
    retained: [{ buildId, manifestKey, cycle: manifest.cycle, expiresAt: manifest.expiresAt, mapData: mapDataRef }]
  });

  const mem = new MemoryStorage();
  mem.set(ptrKey, ptrBytes, { metadata: { sha256: sha(ptrBytes) } });
  mem.set(manifestKey, manifestBytes, { metadata: { sha256: sha(manifestBytes) } });
  mem.set(mapRootKey, mapRootBytes, { metadata: { sha256: mapDataRef.sha256 } });
  await loadLocalDirIntoStore(join(outRoot, `${buildPrefix}/map-data`), `${buildPrefix}/map-data`, mem);

  const tSeries = performance.now();
  const series = await writeWindSeries(mem, model);
  const seriesMs = performance.now() - tSeries;

  const tRw = performance.now();
  const stage = await stageRouteWeather(mem, manifest, mapDataRef);
  if (!stage) throw new Error('Alps build does not support route-weather');
  try {
    await readXcLattice({ head: key => mem.head(key), get: (key, range) => mem.get(key, range) }, manifest, mapDataRef, undefined, undefined, stage.onRouteFrame);
    await stage.publish();
  } finally {
    await stage.close();
  }
  const rwMs = performance.now() - tRw;

  const sPrefix = `${seriesPrefix(model, buildId)}/`;
  const rwBase = routeWeatherPrefix(model, buildId);
  const rwPrefix = `${rwBase}/`;
  const rwIndexKey = routeWeatherKey(rwBase);
  const store = await openLocalPreviewStore(persistTo);
  let seriesObjs = 0;
  let seriesBytes = 0;
  let rwObjs = 0;
  let rwBytes = 0;
  let rwIndexBytes = 0;
  let rwPartBytes = 0;
  try {
    for (const [key, obj] of mem.objects) {
      if (key.startsWith(sPrefix) || key.startsWith(rwPrefix)) {
        await store.put(key, obj.bytes, {
          httpMetadata: { contentType: key.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
          customMetadata: { sha256: obj.metadata?.sha256 ?? sha(obj.bytes) }
        });
        if (key.startsWith(sPrefix)) {
          seriesObjs++;
          seriesBytes += obj.bytes.byteLength;
        } else {
          rwObjs++;
          rwBytes += obj.bytes.byteLength;
          if (key === rwIndexKey) rwIndexBytes += obj.bytes.byteLength;
          else rwPartBytes += obj.bytes.byteLength;
        }
      }
    }
  } finally {
    await store.dispose();
  }

  const mapDataDir = await sumLocalDir(join(outRoot, `${buildPrefix}/map-data`));
  const surfacesDir = await sumLocalDir(join(outRoot, `${buildPrefix}/surfaces`));
  const rwLayout = routeWeatherLayout(manifest);
  if (!rwLayout) throw new Error('Alps manifest missing route-weather layout');
  const rawRecordBytes = rwLayout.columns * rwLayout.rows * rwLayout.windows * rwLayout.recordBytes;
  const partGzipRatio = rwPartBytes / rawRecordBytes;
  const activeCells = rwLayout.width * rwLayout.height * renderedFrames(manifest).length;
  const paddedCells = rwLayout.columns * rwLayout.tile * rwLayout.rows * rwLayout.tile * rwLayout.windows * rwLayout.hours;
  const zeroPaddingShare = 1 - activeCells / paddedCells;
  console.log(
    `Seeded Alps copies: series=${seriesMs.toFixed(0)} ms (${seriesObjs} objs, ${seriesBytes} B), route-weather=${rwMs.toFixed(0)} ms (${rwObjs} objs, ${rwBytes} B: part=${rwPartBytes} B, index=${rwIndexBytes} B, partRatio=${(partGzipRatio * 100).toFixed(2)}%)`
  );
  return {
    seriesMs: Number(seriesMs.toFixed(1)),
    routeWeatherMs: Number(rwMs.toFixed(1)),
    seriesStatus: series.status,
    rwPartGzipRatio: Number(partGzipRatio.toFixed(6)),
    rwZeroPaddingShare: Number(zeroPaddingShare.toFixed(4)),
    storage: {
      mapData: { count: mapDataDir.count + 1, bytes: mapDataDir.bytes + mapRootBytes.byteLength },
      surfaces: surfacesDir,
      series: { count: seriesObjs, bytes: seriesBytes },
      routeWeather: { count: rwObjs, bytes: rwBytes, partBytes: rwPartBytes, indexBytes: rwIndexBytes }
    }
  };
}
