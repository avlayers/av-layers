/**
 * The Ridge Field on the map: a raster source whose 512 px tiles a worker paints from the pinned ridge build's response
 * tiles and the selected hour's wind ([ridge-render.ts](ridge-render.ts)). Tiles at z9–11; MapLibre overzooms past 11.
 */
import { addProtocol, type Map as MapLibreMap } from 'maplibre-gl';
import { effect, type ReadonlySignal } from '@preact/signals';
import { fieldValue, mosaicTexelAt, type FieldMapSource, type FieldMosaic, type PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { prepareGridGeometry, type GeographicBounds } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { STABLE_MASK, STABLE_SHIFT } from '@av/contracts/wind-data';
import { solarPosition } from '@av/solar';
import { rainCuffBeforeId } from '../sky/sky-layer-order';
import type { RidgeWind } from './ridge-render';
import { RIDGE_MAX_ZOOM, RIDGE_MIN_ZOOM } from './ridge-release';
import { LATTICE } from './ridge-rules';
import { RIDGE_ZOOM } from './ridge-tile';
import type { RidgeJob, RidgeReply } from './ridge.worker';

const SCHEME = 'av-ridge', SOURCE = 'av-ridge', LAYER = 'av-ridge', N10 = 2 ** RIDGE_ZOOM;

/** Built and stored z10 bitmaps of a ridge build's manifest (apps/batch/src/ridge/README.md, "Manifest"). */
interface RidgeManifest { readonly built: Uint8Array; readonly stored: Uint8Array }

async function readRidgeManifest(bytes: Uint8Array): Promise<RidgeManifest> {
  if (bytes.byteLength < 32 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'AVRM' || bytes[4] !== 1) throw new Error('Not a ridge manifest');
  const raw = new Uint8Array(await new Response(new Blob([bytes.subarray(32) as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  const half = N10 * N10 / 8;
  if (raw.length !== 2 * half) throw new Error('Ridge manifest is truncated');
  return { built: raw.subarray(0, half), stored: raw.subarray(half) };
}

const bit = (plane: Uint8Array, x: number, y: number) => (plane[(y * N10 + x) >> 3]! >> (x & 7)) & 1;

interface RidgeFieldOptions {
  readonly map: MapLibreMap;
  readonly apiBaseUrl: string;
  /** The pinned ridge build id. */
  readonly ridgeBuild: string;
  readonly build: ReadonlySignal<PinnedBuild | null>;
  readonly frame: ReadonlySignal<string | null>;
  /** Drawn while true. */
  readonly active: ReadonlySignal<boolean>;
  readonly wind: Pick<WindDataSource, 'load' | 'loadHeights' | 'sample'>;
  /** Loads the hour's gust ('wind-gust-10m') and its stable-air class (on 'surface-lcl-msl'). */
  readonly field: Pick<FieldMapSource, 'load'>;
  /** 256 RGBA entries of the Climb ramp over 0 … `rampTopMps` of net climb. */
  readonly ramp: Uint8Array; readonly rampTopMps: number;
  /** Called with true when the manifest, the hour or a tile fails, false once a tile draws. */
  readonly onFailed: (failed: boolean) => void;
  readonly fetch?: typeof fetch;
  readonly spawn?: () => Worker;
}

type Handler = (z: number, x: number, y: number, key: string, signal: AbortSignal) => Promise<ImageBitmap | null>;
let handler: Handler | null = null;
addProtocol(SCHEME, async ({ url }, controller) => {
  const [key, z, x, y] = url.slice(SCHEME.length + 3).split('/') as [string, string, string, string];
  const image = handler ? await handler(Number(z), Number(x), Number(y), key, controller.signal) : null;
  if (image && controller.signal.aborted) image.close();
  return { data: image && !controller.signal.aborted ? image : new ArrayBuffer(0) };
});

/** The loaded hour over `box`: wind in `options.wind`, gust and stability mosaics on the build's native grid. */
interface Hour {
  readonly key: string; readonly box: GeographicBounds; readonly validMs: number;
  readonly gust: FieldMosaic | null; readonly cloud: FieldMosaic | null;
  readonly grid: Parameters<typeof prepareGridGeometry>[0] | null; readonly geometry: ReturnType<typeof prepareGridGeometry> | null;
}

export function installRidgeField(options: RidgeFieldOptions): () => void {
  const { map, ramp, rampTopMps } = options, fetchImpl = options.fetch ?? fetch;
  const base = `${options.apiBaseUrl}/v1/terrain/ridge/${options.ridgeBuild}`;
  let manifest: Promise<RidgeManifest> | null = null, worker: Worker | null = null, nextId = 0;
  const replies = new Map<number, (reply: RidgeReply) => void>();
  let hour: Hour | null = null, loading: { key: string; done: Promise<void>; abort: AbortController } | null = null;

  const getManifest = () => {
    if (manifest) return manifest;
    const pending = fetchImpl(`${base}/manifest`).then(async response => {
      if (!response.ok) throw new Error(`Ridge manifest ${response.status}`);
      return readRidgeManifest(new Uint8Array(await response.arrayBuffer()));
    });
    pending.catch(() => { if (manifest === pending) manifest = null; });
    return manifest = pending;
  };

  const startWorker = () => {
    if (worker) return worker;
    const spawned = worker = options.spawn?.() ?? new Worker(new URL('./ridge.worker.ts', import.meta.url), { type: 'module' });
    spawned.onmessage = ({ data }: MessageEvent<RidgeReply>) => { replies.get(data.id)?.(data); replies.delete(data.id); };
    // A dead worker fails its jobs, and the next tile starts a new one.
    spawned.onerror = spawned.onmessageerror = () => {
      if (worker === spawned) worker = null;
      spawned.terminate();
      for (const [id, reply] of replies) reply({ id, error: 'Ridge worker failed' });
      replies.clear();
    };
    return spawned;
  };

  const dropHour = () => { hour?.gust?.release(); hour?.cloud?.release(); hour = null; };

  /** Starts loading the hour over the view padded half a view each side, and over `need`. */
  function loadHour(build: PinnedBuild, frame: string, key: string, need: GeographicBounds) {
    const view = map.getBounds(), w = view.getWest(), s = view.getSouth(), e = view.getEast(), n = view.getNorth(), padX = (e - w) / 2, padY = (n - s) / 2;
    const box: GeographicBounds = [Math.min(w - padX, need[0]), Math.max(-85, Math.min(s - padY, need[1])), Math.max(e + padX, need[2]), Math.min(85, Math.max(n + padY, need[3]))];
    const abort = new AbortController(), signal = abort.signal;
    const validMs = Date.parse(build.manifest.frames.find(f => f.id === frame)?.validTime ?? '');
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null;
    const metresPerPixel = 40_075_016 / (512 * 2 ** Math.max(RIDGE_MIN_ZOOM, Math.floor(map.getZoom())));
    // The wind source clears its hour as a load starts, so the old hour goes now.
    dropHour();
    const done = (async () => {
      if (await options.wind.load({ build, frame, bounds: box, height: 'surface', overview: true, signal }) === 'ready') await options.wind.loadHeights([100], signal);
      const field = (layer: string) => options.field.load({ build, frame, layer, bounds: box, metresPerPixel, priority: 'foreground', signal })
        .then(mosaic => mosaic === 'unavailable' ? null : mosaic, () => null);
      const [gust, cloud] = await Promise.all([field('wind-gust-10m'), field('surface-lcl-msl')]);
      if (signal.aborted) { gust?.release(); cloud?.release(); return; }
      hour = { key, box, validMs, gust, cloud, grid, geometry: grid ? prepareGridGeometry(grid) : null };
    })().catch(() => {}).finally(() => { if (loading?.done === done) loading = null; });
    loading = { key, done, abort };
  }

  /** Resolves once hour `key` covers `need`, false once `key` is no longer the hour shown; throws if its load fails. */
  async function ready(key: string, need: GeographicBounds, signal: AbortSignal): Promise<boolean> {
    for (let started = false; ;) {
      signal.throwIfAborted();
      const build = options.build.peek(), frame = options.frame.peek();
      if (!build || !frame || key !== frameKey(build, frame)) return false;
      if (loading) { await loading.done; continue; }
      if (hour?.key === key && contains(hour.box, need)) return true;
      if (started) throw new Error('Ridge hour failed to load');
      loadHour(build, frame, key, need);
      started = true;
    }
  }

  /** The hour's wind at 50 m (between 10 m and 100 m above model ground), gust, stable class and night on the lattice. */
  function lattice(current: Hour, z: number, x: number, y: number): RidgeWind {
    const n = LATTICE * LATTICE, u = new Float32Array(n).fill(NaN), v = new Float32Array(n).fill(NaN), gust = new Float32Array(n).fill(NaN);
    const stable = new Uint8Array(n), night = new Uint8Array(n), { grid, geometry } = current;
    for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
      const lat = tileLat(y + j / (LATTICE - 1), z), lon = (x + i / (LATTICE - 1)) / 2 ** z * 360 - 180, k = j * LATTICE + i;
      if (!solarPosition(lat, lon, current.validMs).isDaylight) { night[k] = 1; continue; }
      const low = options.wind.sample(lat, lon, 'surface'), high = options.wind.sample(lat, lon, 100);
      if (low.status === 'valid' && high.status === 'valid' && low.u !== null && low.v !== null && high.u !== null && high.v !== null) {
        const t = (50 - 10) / (100 - 10);
        u[k] = low.u + (high.u - low.u) * t; v[k] = low.v + (high.v - low.v) * t;
      }
      if (!grid || !geometry) continue;
      if (current.gust) { const texel = mosaicTexelAt(current.gust, grid, geometry, lat, lon); const g = texel >= 0 ? fieldValue(current.gust, texel) : null; if (g !== null) gust[k] = g; }
      if (current.cloud) {
        const texel = mosaicTexelAt(current.cloud, grid, geometry, lat, lon), flags = texel >= 0 ? current.cloud.flags[texel]! : 0;
        if ((flags & STATUS_MASK) === STATUS_VALID) stable[k] = (flags & STABLE_MASK) >> STABLE_SHIFT;
      }
    }
    return { u, v, gust, stable, night };
  }

  handler = async (z, x, y, key, signal) => {
    if (z < RIDGE_MIN_ZOOM || z > RIDGE_MAX_ZOOM) return null;
    try {
      const index = await getManifest();
      if (!await ready(key, tileBounds(z, x, y), signal)) return null;
      // Nothing awaits between `ready` and the lattice, so no other hour can start loading in between.
      const wind = lattice(hour!, z, x, y), id = nextId++;
      const reply = await new Promise<RidgeReply>(resolve => {
        replies.set(id, resolve);
        startWorker().postMessage({ id, z, x, y, base: `${base}/10`, tiles: responseTiles(index, z, x, y, wind), wind, ramp, rampTopMps } satisfies RidgeJob);
      });
      if (reply.error) throw new Error(reply.error);
      options.onFailed(false);
      return reply.image ?? null;
    } catch (error) {
      if (!signal.aborted) options.onFailed(true);
      throw error;
    }
  };

  const show = (build: PinnedBuild, frame: string) => {
    if (!map.isStyleLoaded()) return;
    const tiles = [`${SCHEME}://${frameKey(build, frame)}/{z}/{x}/{y}`];
    const source = map.getSource(SOURCE) as { setTiles?: (tiles: string[]) => void } | undefined;
    if (source?.setTiles) { source.setTiles(tiles); return; }
    map.addSource(SOURCE, { type: 'raster', tiles, tileSize: 512, minzoom: RIDGE_MIN_ZOOM, maxzoom: RIDGE_MAX_ZOOM });
    map.addLayer({ id: LAYER, type: 'raster', source: SOURCE, minzoom: RIDGE_MIN_ZOOM - 0.5, paint: { 'raster-fade-duration': 0 } }, rainCuffBeforeId(map));
  };
  const hide = () => {
    if (map.getLayer(LAYER)) map.removeLayer(LAYER);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  };

  const stop = effect(() => {
    const build = options.build.value, frame = options.frame.value, active = options.active.value;
    // Another hour, or Ridge off, stops the load under way; off also frees the hour's mosaics.
    if (loading && (!active || !build || !frame || loading.key !== frameKey(build, frame))) loading.abort.abort();
    if (active && build && frame) show(build, frame);
    else { hide(); dropHour(); options.onFailed(false); }
  });
  const restyle = () => { const build = options.build.peek(), frame = options.frame.peek(); if (options.active.peek() && build && frame) show(build, frame); };
  map.on('style.load', restyle);
  return () => {
    stop(); map.off('style.load', restyle); hide(); handler = null;
    loading?.abort.abort(); worker?.terminate(); dropHour();
  };
}

/** Response tiles under map tile z/x/y, plus a ring on the sides the wind blows from, for lee across the seam. */
export function responseTiles(index: RidgeManifest, z: number, x: number, y: number, wind: Pick<RidgeWind, 'u' | 'v'>): RidgeJob['tiles'] {
  const scale = 2 ** (RIDGE_ZOOM - z), x0 = Math.floor(x * scale), y0 = Math.floor(y * scale), span = Math.max(1, scale);
  const blows = (values: Float32Array, sign: number) => values.some(value => value * sign > 0);
  // Wind toward east (u > 0) carries lee from the west; toward north (v > 0) from the south, the larger rows.
  const west = +blows(wind.u, 1), east = +blows(wind.u, -1), south = +blows(wind.v, 1), north = +blows(wind.v, -1);
  const tiles: { x: number; y: number; state: 'stored' | 'flat' | 'missing' }[] = [];
  for (let ty = y0 - north; ty < y0 + span + south; ty++) for (let tx = x0 - west; tx < x0 + span + east; tx++) {
    if (ty < 0 || ty >= N10) continue;
    // Keys keep the unwrapped column the painter asks for; the worker wraps it to fetch.
    const wx = (tx + N10) % N10;
    tiles.push({ x: tx, y: ty, state: !bit(index.built, wx, ty) ? 'missing' : bit(index.stored, wx, ty) ? 'stored' : 'flat' });
  }
  return tiles;
}

const frameKey = (build: PinnedBuild, frame: string) => encodeURIComponent(`${build.manifest.buildId}~${frame}`);
const tileLat = (row: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
const tileBounds = (z: number, x: number, y: number): GeographicBounds => [x / 2 ** z * 360 - 180, Math.max(-85, tileLat(y + 1, z)), (x + 1) / 2 ** z * 360 - 180, Math.min(85, tileLat(y, z))];
const contains = (outer: GeographicBounds, inner: GeographicBounds) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
