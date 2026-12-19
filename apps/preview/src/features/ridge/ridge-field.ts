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
import { rainCuffBeforeId } from '../sky/sky-layer-order';
import type { RidgeWind } from './ridge-render';
import { LATTICE } from './ridge-rules';
import { RIDGE_ZOOM } from './ridge-tile';
import type { RidgeJob, RidgeReply } from './ridge.worker';

const SCHEME = 'av-ridge', SOURCE = 'av-ridge', LAYER = 'av-ridge', MIN_ZOOM = 9, MAX_ZOOM = 11, N10 = 2 ** RIDGE_ZOOM;
const BYTES_KEEP = 24, MAX_TILE_BYTES = 1 << 20;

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

export interface RidgeFieldOptions {
  readonly map: MapLibreMap;
  readonly apiBaseUrl: string;
  /** The pinned ridge build id. */
  readonly ridgeBuild: string;
  readonly build: ReadonlySignal<PinnedBuild | null>;
  readonly frame: ReadonlySignal<string | null>;
  /** Drawn while true. */
  readonly active: ReadonlySignal<boolean>;
  readonly wind: Pick<WindDataSource, 'load' | 'loadHeights' | 'sample' | 'admitted'>;
  /** Loads the hour's gust ('wind-gust-10m') and its stable-air class (on 'surface-lcl-msl'). */
  readonly field: Pick<FieldMapSource, 'load'>;
  /** 256 RGBA entries of the Climb ramp over 0 … `rampTopMps` of net climb. */
  readonly ramp: Uint8Array; readonly rampTopMps: number;
  readonly fetch?: typeof fetch;
  readonly spawn?: () => Worker;
}

let handler: ((z: number, x: number, y: number, key: string, signal: AbortSignal) => Promise<ImageBitmap | null>) | null = null;
addProtocol(SCHEME, async ({ url }, controller) => {
  const [key, z, x, y] = url.slice(SCHEME.length + 3).split('/') as [string, string, string, string];
  const image = handler ? await handler(Number(z), Number(x), Number(y), key, controller.signal) : null;
  return { data: image ?? new ArrayBuffer(0) };
});

export function installRidgeField(options: RidgeFieldOptions): () => void {
  const { map, apiBaseUrl, ridgeBuild, ramp, rampTopMps } = options, fetchImpl = options.fetch ?? fetch;
  const base = `${apiBaseUrl}/v1/terrain/ridge/${ridgeBuild}`;
  let manifest: Promise<RidgeManifest> | null = null, worker: Worker | null = null, nextId = 0;
  const bytes = new Map<string, Promise<ArrayBuffer | null>>(), replies = new Map<number, (reply: RidgeReply) => void>();
  /** The loaded hour: wind, gust and stability over `bounds`. */
  let loaded: { key: string; bounds: GeographicBounds; gust: FieldMosaic | null; cloud: FieldMosaic | null } | null = null;
  let loading: Promise<void> | null = null, generation = 0;

  const getManifest = () => {
    if (manifest) return manifest;
    const pending = fetchImpl(`${base}/manifest`).then(async response => {
      if (!response.ok) throw new Error(`Ridge manifest ${response.status}`);
      return readRidgeManifest(new Uint8Array(await response.arrayBuffer()));
    });
    pending.catch(() => { if (manifest === pending) manifest = null; });
    return manifest = pending;
  };

  const tileBytes = (x: number, y: number): Promise<ArrayBuffer | null> => {
    const key = `${x}/${y}`;
    let held = bytes.get(key);
    if (held) { bytes.delete(key); bytes.set(key, held); return held; }
    held = fetchImpl(`${base}/10/${x}/${y}`).then(async response => {
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Ridge tile ${response.status}`);
      const body = await response.arrayBuffer();
      if (body.byteLength > MAX_TILE_BYTES) throw new Error('Ridge tile is too large');
      return body;
    });
    held.catch(() => bytes.delete(key));
    bytes.set(key, held);
    if (bytes.size > BYTES_KEEP) bytes.delete(bytes.keys().next().value!);
    return held;
  };

  const startWorker = () => {
    if (worker) return worker;
    worker = options.spawn?.() ?? new Worker(new URL('./ridge.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<RidgeReply>) => { replies.get(data.id)?.(data); replies.delete(data.id); };
    return worker;
  };

  /** Loads the hour over the view (padded half a view each side) unless it already covers `need`. */
  async function cover(build: PinnedBuild, frame: string, need: GeographicBounds, signal: AbortSignal): Promise<void> {
    const key = `${build.manifest.buildId}/${frame}`;
    while (!(loaded?.key === key && contains(loaded.bounds, need))) {
      if (!loading) {
        const view = map.getBounds(), w = view.getWest(), s = view.getSouth(), e = view.getEast(), n = view.getNorth();
        const padX = (e - w) / 2, padY = (n - s) / 2;
        const bounds: GeographicBounds = [Math.min(w - padX, need[0]), Math.max(-85, Math.min(s - padY, need[1])), Math.max(e + padX, need[2]), Math.min(85, Math.max(n + padY, need[3]))];
        const mine = ++generation, abort = new AbortController();
        loading = (async () => {
          const metresPerPixel = 40_075_016 / (512 * 2 ** Math.max(MIN_ZOOM, Math.floor(map.getZoom())));
          if (await options.wind.load({ build, frame, bounds, height: 'surface', overview: true, signal: abort.signal }) === 'ready') await options.wind.loadHeights([100], abort.signal);
          const field = (layer: string) => options.field.load({ build, frame, layer, bounds, metresPerPixel, priority: 'foreground', signal: abort.signal })
            .then(mosaic => mosaic === 'unavailable' ? null : mosaic, () => null);
          const [gust, cloud] = await Promise.all([field('wind-gust-10m'), field('surface-lcl-msl')]);
          if (mine !== generation) { gust?.release(); cloud?.release(); return; }
          loaded?.gust?.release(); loaded?.cloud?.release();
          loaded = { key, bounds: options.wind.admitted ?? bounds, gust, cloud };
        })().finally(() => { loading = null; });
      }
      await loading;
      signal.throwIfAborted();
      if (loaded?.key === key && !contains(loaded.bounds, need)) {
        // The admitted box can be smaller than asked: draw what it holds rather than load forever.
        break;
      }
    }
  }

  /** The hour's wind at 50 m (between 10 m and 100 m above model ground), gust and stable class on the tile's lattice. */
  function lattice(build: PinnedBuild, z: number, x: number, y: number): RidgeWind {
    const n = LATTICE * LATTICE, u = new Float32Array(n).fill(NaN), v = new Float32Array(n).fill(NaN), gust = new Float32Array(n).fill(NaN), stable = new Uint8Array(n);
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid, geometry = grid ? prepareGridGeometry(grid) : null;
    for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
      const lat = tileLat(y + j / (LATTICE - 1), z), lon = (x + i / (LATTICE - 1)) / 2 ** z * 360 - 180, k = j * LATTICE + i;
      const low = options.wind.sample(lat, lon, 'surface'), high = options.wind.sample(lat, lon, 100);
      if (low.status === 'valid' && high.status === 'valid' && low.u !== null && low.v !== null && high.u !== null && high.v !== null) {
        const t = (50 - 10) / (100 - 10);
        u[k] = low.u + (high.u - low.u) * t; v[k] = low.v + (high.v - low.v) * t;
      }
      if (!grid || !geometry) continue;
      if (loaded?.gust) { const texel = mosaicTexelAt(loaded.gust, grid, geometry, lat, lon); const g = texel >= 0 ? fieldValue(loaded.gust, texel) : null; if (g !== null) gust[k] = g; }
      if (loaded?.cloud) {
        const texel = mosaicTexelAt(loaded.cloud, grid, geometry, lat, lon), flags = texel >= 0 ? loaded.cloud.flags[texel]! : 0;
        if ((flags & STATUS_MASK) === STATUS_VALID) stable[k] = (flags & STABLE_MASK) >> STABLE_SHIFT;
      }
    }
    return { u, v, gust, stable };
  }

  handler = async (z, x, y, key, signal) => {
    const build = options.build.peek(), frame = options.frame.peek();
    if (!build || !frame || key !== frameKey(build, frame) || z < MIN_ZOOM || z > MAX_ZOOM) return null;
    const scale = 2 ** (RIDGE_ZOOM - z), span = Math.max(1, scale), x0 = Math.floor(x * scale), y0 = Math.floor(y * scale);
    const [index] = await Promise.all([getManifest(), cover(build, frame, tileBounds(z, x, y), signal)]);
    const tiles: { x: number; y: number; state: 'stored' | 'flat' | 'missing'; bytes?: ArrayBuffer }[] = [];
    for (let ty = y0; ty < y0 + span; ty++) for (let tx = x0; tx < x0 + span; tx++) {
      const state = !bit(index.built, tx, ty) ? 'missing' : bit(index.stored, tx, ty) ? 'stored' : 'flat';
      const body = state === 'stored' ? await tileBytes(tx, ty) : undefined;
      tiles.push(state === 'stored' && body === null ? { x: tx, y: ty, state: 'flat' } : { x: tx, y: ty, state, ...(body ? { bytes: body.slice(0) } : {}) });
    }
    signal.throwIfAborted();
    const wind = lattice(build, z, x, y), id = nextId++;
    const reply = await new Promise<RidgeReply>(resolve => {
      replies.set(id, resolve);
      startWorker().postMessage({ id, z, x, y, tiles, wind, ramp, rampTopMps } satisfies RidgeJob, { transfer: tiles.flatMap(tile => tile.bytes ? [tile.bytes] : []) });
    });
    if (reply.error) throw new Error(reply.error);
    return reply.image ?? null;
  };

  const show = (build: PinnedBuild, frame: string) => {
    const tiles = [`${SCHEME}://${frameKey(build, frame)}/{z}/{x}/{y}`];
    const source = map.getSource(SOURCE) as { setTiles?: (tiles: string[]) => void } | undefined;
    if (source?.setTiles) { source.setTiles(tiles); return; }
    map.addSource(SOURCE, { type: 'raster', tiles, tileSize: 512, minzoom: MIN_ZOOM, maxzoom: MAX_ZOOM });
    map.addLayer({ id: LAYER, type: 'raster', source: SOURCE, minzoom: MIN_ZOOM - 0.5, paint: { 'raster-fade-duration': 0 } }, rainCuffBeforeId(map));
  };
  const hide = () => {
    if (map.getLayer(LAYER)) map.removeLayer(LAYER);
    if (map.getSource(SOURCE)) map.removeSource(SOURCE);
  };

  const stop = effect(() => {
    const build = options.build.value, frame = options.frame.value;
    if (options.active.value && build && frame) show(build, frame); else hide();
  });
  const restyle = () => { const build = options.build.peek(), frame = options.frame.peek(); if (options.active.peek() && build && frame && !map.getSource(SOURCE)) show(build, frame); };
  map.on('style.load', restyle);
  return () => {
    stop(); map.off('style.load', restyle); hide(); handler = null;
    worker?.terminate(); loaded?.gust?.release(); loaded?.cloud?.release();
  };
}

const frameKey = (build: PinnedBuild, frame: string) => encodeURIComponent(`${build.manifest.buildId}~${frame}`);
const tileLat = (row: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
const tileBounds = (z: number, x: number, y: number): GeographicBounds => [x / 2 ** z * 360 - 180, tileLat(y + 1, z), (x + 1) / 2 ** z * 360 - 180, tileLat(y, z)];
const contains = (outer: GeographicBounds, inner: GeographicBounds) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
