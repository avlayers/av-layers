/**
 * The Ridge Field on the map: a raster source whose 512 px tiles a worker paints from the pinned ridge build's response
 * tiles and the selected hour's wind ([ridge-render.ts](ridge-render.ts)). Tiles at z9–11; MapLibre overzooms past 11.
 * The worker holds up to 64 decoded response tiles (about 37 MB) while Ridge is on and is ended when it goes off.
 */
import { addProtocol, type Map as MapLibreMap } from 'maplibre-gl';
import { effect, type ReadonlySignal } from '@preact/signals';
import { fieldValue, mosaicTexelAt, type FieldMapSource, type FieldMosaic, type PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { prepareGridGeometry, type GeographicBounds } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { STABLE_MASK, STABLE_SHIFT } from '@av/contracts/wind-data';
import { solarPosition } from '@av/solar';
import { ridgeBeforeId } from '../sky/sky-layer-order';
import type { RidgeWind } from './ridge-render';
import { RIDGE_MAX_ZOOM, RIDGE_MIN_ZOOM } from './ridge-release';
import { HATCH, LATTICE, LEE_MAX_M, LEE_MIN_MPS, RidgeState, STABLE_LOST } from './ridge-rules';
import { RIDGE_SIZE, RIDGE_ZOOM } from './ridge-tile';
import type { RidgeCancel, RidgeJob, RidgeReply } from './ridge.worker';

const RETRY_MS = 30_000, SCHEME = 'av-ridge', SOURCE = 'av-ridge', LAYER = 'av-ridge', N10 = 2 ** RIDGE_ZOOM, EARTH_M = 40_075_016.686;
/** The 50 m wind's share of the way from 10 m to 100 m on a log profile. */
const WIND_50M_T = Math.log(50 / 10) / Math.log(100 / 10);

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
  /** Whether any map tile drawn for this hour had failed data (manifest, hour, worker or a response tile). */
  readonly onFailed: (failed: boolean) => void;
  readonly fetch?: typeof fetch;
  readonly spawn?: () => Worker;
}

type Handler = (z: number, x: number, y: number, signal: AbortSignal) => Promise<ImageBitmap | null>;
let handler: Handler | null = null;
// The URL's hour key makes MapLibre reload tiles when the hour changes; the handler always paints the hour shown now.
addProtocol(SCHEME, async ({ url }, controller) => {
  const [, z, x, y] = url.slice(SCHEME.length + 3).split('/') as [string, string, string, string];
  const image = handler ? await handler(Number(z), Number(x), Number(y), controller.signal) : null;
  if (image && controller.signal.aborted) image.close();
  return { data: image && !controller.signal.aborted ? image : new ArrayBuffer(0) };
});

/** The loaded hour over `box` (in the view's longitudes, which may run past ±180): wind in `options.wind`, gust and stability. */
interface Hour {
  readonly key: string; readonly box: GeographicBounds; readonly validMs: number;
  /** Gust or stability failed to load; after `RETRY_MS` the hour goes stale and the map asks for its tiles again. */
  readonly lost: boolean; stale: boolean;
  readonly gust: FieldMosaic | null;
  /** The stable-air class's field; null where the model has none, 'lost' where it failed to load. */
  readonly cloud: FieldMosaic | null | 'lost';
  readonly grid: Parameters<typeof prepareGridGeometry>[0] | null; readonly geometry: ReturnType<typeof prepareGridGeometry> | null;
}

export function installRidgeField(options: RidgeFieldOptions): () => void {
  const { map, ramp, rampTopMps } = options, fetchImpl = options.fetch ?? fetch;
  const base = `${options.apiBaseUrl}/v1/terrain/ridge/${options.ridgeBuild}`;
  let manifest: Promise<RidgeManifest> | null = null, worker: Worker | null = null, nextId = 0;
  const replies = new Map<number, (reply: RidgeReply) => void>(), failed = new Set<string>();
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

  /** Ends the worker and fails its jobs; the next tile starts a new one. */
  const endWorker = (ended: Worker | null = worker) => {
    if (!ended) return;
    ended.terminate();
    // A late error from a worker already replaced leaves the new one's jobs alone.
    if (worker !== ended) return;
    worker = null;
    for (const [id, reply] of replies) reply({ id, error: 'Ridge worker ended' });
    replies.clear();
  };
  const startWorker = () => {
    if (worker) return worker;
    const spawned = worker = options.spawn?.() ?? new Worker(new URL('./ridge.worker.ts', import.meta.url), { type: 'module' });
    spawned.onmessage = ({ data }: MessageEvent<RidgeReply>) => {
      const reply = replies.get(data.id);
      // A reply to a tile already dropped still carries its bitmap.
      if (!reply) { data.image?.close(); return; }
      replies.delete(data.id); reply(data);
    };
    spawned.onerror = spawned.onmessageerror = () => endWorker(spawned);
    return spawned;
  };

  let retry: ReturnType<typeof setTimeout> | undefined, retrying = false;
  /**
   * Tiles in view are not asked for again on their own: after a failure, `RETRY_MS` later the map is asked for them
   * again, and a lost hour reloads.
   */
  const armRetry = (key: string) => {
    if (retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      if (key !== shownKey) return;
      // Only a retry that brings a load of its own may clear the notice when that load comes back whole.
      if (!loading && (hour?.key !== key || hour.lost)) { if (hour?.key === key) hour.stale = true; retrying = true; }
      restyle();
    }, RETRY_MS);
  };
  const endRetry = () => { clearTimeout(retry); retry = undefined; retrying = false; };
  const dropHour = () => { hour?.gust?.release(); if (typeof hour?.cloud === 'object') hour.cloud?.release(); hour = null; };
  const mark = (tile: string, bad: boolean) => {
    const had = failed.size > 0;
    if (bad) failed.add(tile); else failed.delete(tile);
    if (had !== failed.size > 0) options.onFailed(failed.size > 0);
  };
  const clearFailed = () => { if (failed.size) { failed.clear(); options.onFailed(false); } };

  /** Starts loading the hour over the view padded half a view each side, and over `need`. */
  function loadHour(build: PinnedBuild, frame: string, key: string, need: GeographicBounds) {
    const view = map.getBounds(), w = view.getWest(), s = view.getSouth(), e = view.getEast(), n = view.getNorth(), padX = (e - w) / 2, padY = (n - s) / 2;
    const box: GeographicBounds = [Math.min(w - padX, need[0]), Math.max(-85, Math.min(s - padY, need[1])), Math.max(e + padX, need[2]), Math.min(85, Math.max(n + padY, need[3]))];
    const abort = new AbortController(), signal = abort.signal;
    const validMs = Date.parse(build.manifest.frames.find(f => f.id === frame)?.validTime ?? '');
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null;
    const metresPerPixel = EARTH_M / (512 * 2 ** Math.max(RIDGE_MIN_ZOOM, Math.floor(map.getZoom())));
    // The wind source clears its hour as a load starts, so the old hour goes now.
    dropHour();
    const afterRetry = retrying;
    retrying = false;
    const done = (async () => {
      if (await options.wind.load({ build, frame, bounds: box, height: 'surface', overview: true, signal }) === 'ready') await options.wind.loadHeights([100], signal);
      const field = <T>(layer: string, failed: T) => options.field.load({ build, frame, layer, bounds: box, metresPerPixel, priority: 'foreground', signal })
        .then(mosaic => mosaic === 'unavailable' ? null : mosaic, () => failed);
      const [gust, cloud] = await Promise.all([field('wind-gust-10m', 'lost' as const), field('surface-lcl-msl', 'lost' as const)]);
      if (signal.aborted) { if (typeof gust === 'object') gust?.release(); if (typeof cloud === 'object') cloud?.release(); return; }
      const lost = gust === 'lost' || cloud === 'lost';
      // After a retry the notice stays until the hour is whole, so tiles that left view stop holding it.
      if (afterRetry && !lost) clearFailed();
      hour = { key, box, validMs, lost, stale: false, gust: gust === 'lost' ? null : gust, cloud, grid, geometry: grid ? prepareGridGeometry(grid) : null };
      if (lost) armRetry(key);
    })().catch(() => {}).finally(() => { if (loading?.done === done) loading = null; });
    loading = { key, done, abort };
  }

  /**
   * The wind lattice for map tile z/x/y once hour `key` covers it, or null once `key` is no longer the hour shown;
   * throws if the hour fails to load. The lattice is read in the same step as the coverage check, so no other tile's
   * load can clear the wind in between.
   */
  async function windFor(key: string, z: number, x: number, y: number, signal: AbortSignal): Promise<{ wind: RidgeWind; lost: boolean } | null> {
    for (let started = false; ;) {
      signal.throwIfAborted();
      const build = options.build.peek(), frame = options.frame.peek();
      if (!build || !frame || !options.active.peek() || key !== frameKey(build, frame)) return null;
      if (loading) { await loading.done; continue; }
      const need = inViewLongitudes(tileBounds(z, x, y), map.getCenter().lng);
      if (hour?.key === key && (started || !hour.stale) && contains(hour.box, need)) return { wind: lattice(hour, z, x, y), lost: hour.lost };
      if (started) throw new Error('Ridge hour failed to load');
      loadHour(build, frame, key, need);
      started = true;
    }
  }

  /** The hour's wind at 50 m (log profile between 10 m and 100 m above model ground), gust, stable class and night. */
  function lattice(current: Hour, z: number, x: number, y: number): RidgeWind {
    const n = LATTICE * LATTICE, u = new Float32Array(n).fill(NaN), v = new Float32Array(n).fill(NaN), gust = new Float32Array(n).fill(NaN);
    const stable = new Uint8Array(n), night = new Uint8Array(n), { grid, geometry } = current;
    for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
      const lat = tileLat(y + j / (LATTICE - 1), z), lon = (x + i / (LATTICE - 1)) / 2 ** z * 360 - 180, k = j * LATTICE + i;
      night[k] = solarPosition(lat, lon, current.validMs).isDaylight ? 0 : 1;
      const low = options.wind.sample(lat, lon, 'surface'), high = options.wind.sample(lat, lon, 100);
      if (low.status === 'valid' && high.status === 'valid' && low.u !== null && low.v !== null && high.u !== null && high.v !== null) {
        u[k] = low.u + (high.u - low.u) * WIND_50M_T; v[k] = low.v + (high.v - low.v) * WIND_50M_T;
      }
      if (!grid || !geometry) continue;
      if (current.gust) { const texel = mosaicTexelAt(current.gust, grid, geometry, lat, lon); const g = texel >= 0 ? fieldValue(current.gust, texel) : null; if (g !== null) gust[k] = g; }
      if (current.cloud === 'lost') stable[k] = STABLE_LOST;
      else if (current.cloud) {
        const texel = mosaicTexelAt(current.cloud, grid, geometry, lat, lon), flags = texel >= 0 ? current.cloud.flags[texel]! : 0;
        if ((flags & STATUS_MASK) === STATUS_VALID) stable[k] = (flags & STABLE_MASK) >> STABLE_SHIFT;
      }
    }
    return { u, v, gust, stable, night };
  }

  /** Paints map tile z/x/y for hour `key`; null when the hour changed under it or the request was dropped. */
  async function paint(z: number, x: number, y: number, key: string, signal: AbortSignal): Promise<RidgeReply | null> {
    const index = await getManifest(), hourWind = await windFor(key, z, x, y, signal);
    if (!hourWind) return null;
    const { wind, lost } = hourWind;
    const id = nextId++, cancel = () => { worker?.postMessage({ cancel: id } satisfies RidgeCancel); replies.get(id)?.({ id }); replies.delete(id); };
    signal.addEventListener('abort', cancel, { once: true });
    const reply = await new Promise<RidgeReply>(resolve => {
      replies.set(id, resolve);
      startWorker().postMessage({ id, z, x, y, base: `${base}/10`, tiles: responseTiles(index, z, x, y, wind), wind, ramp, rampTopMps } satisfies RidgeJob);
    }).finally(() => signal.removeEventListener('abort', cancel));
    if (reply.error) throw new Error(reply.error);
    return lost ? { ...reply, partial: true } : reply;
  }

  const mine: Handler = async (z, x, y, signal) => {
    if (z < RIDGE_MIN_ZOOM || z > RIDGE_MAX_ZOOM) return null;
    const tile = `${z}/${x}/${y}`;
    try {
      // The hour may move on while this tile paints: it paints again, so whichever request finishes last is right.
      for (;;) {
        const build = options.build.peek(), frame = options.frame.peek();
        if (!build || !frame || !options.active.peek()) return null;
        const key = frameKey(build, frame), painted = await paint(z, x, y, key, signal);
        const now = options.build.peek(), later = options.frame.peek();
        if (painted && now && later && frameKey(now, later) === key) {
          if (painted.image) mark(tile, Boolean(painted.partial));
          if (painted.partial) armRetry(key);
          return painted.image ?? null;
        }
        painted?.image?.close();
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (!options.active.peek() || !shownKey || handler !== mine) return null;
      // A failed tile reads unknown, never as clear air.
      mark(tile, true);
      armRetry(shownKey);
      return unknownTile();
    }
  };
  handler = mine;

  const add = (build: PinnedBuild, frame: string) => {
    const tiles = [`${SCHEME}://${encodeURIComponent(frameKey(build, frame))}/{z}/{x}/{y}`];
    const source = map.getSource(SOURCE) as { setTiles?: (tiles: string[]) => void } | undefined;
    if (source?.setTiles) { source.setTiles(tiles); return; }
    map.addSource(SOURCE, { type: 'raster', tiles, tileSize: 512, minzoom: RIDGE_MIN_ZOOM, maxzoom: RIDGE_MAX_ZOOM });
    map.addLayer({ id: LAYER, type: 'raster', source: SOURCE, minzoom: RIDGE_MIN_ZOOM - 0.5, paint: { 'raster-fade-duration': 0 } }, ridgeBeforeId(map));
  };
  // Before the first style, and during a style switch, MapLibre refuses sources; `style.load` adds it then.
  const show = (build: PinnedBuild, frame: string) => { try { add(build, frame); } catch { /* added on style.load */ } };
  const hide = () => {
    try {
      if (map.getLayer(LAYER)) map.removeLayer(LAYER);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    } catch { /* the next style has none */ }
  };

  let shownKey: string | null = null;
  const stop = effect(() => {
    const build = options.build.value, frame = options.frame.value, active = options.active.value;
    const key = active && build && frame ? frameKey(build, frame) : null;
    // Another hour, or Ridge off, stops the load under way; off also frees the hour and the worker.
    if (loading && loading.key !== key) loading.abort.abort();
    if (key !== shownKey) { clearFailed(); endRetry(); }
    shownKey = key;
    if (key) show(build!, frame!);
    else { hide(); dropHour(); endWorker(); }
  });
  const restyle = () => { const build = options.build.peek(), frame = options.frame.peek(); if (options.active.peek() && build && frame) show(build, frame); };
  map.on('style.load', restyle);
  return () => {
    stop(); map.off('style.load', restyle); hide(); endRetry();
    if (handler === mine) handler = null;
    loading?.abort.abort(); endWorker(); dropHour();
  };
}

/**
 * Response tiles under map tile z/x/y, plus those within `LEE_MAX_M` upwind of it where the wind is strong enough for
 * lee. Columns stay unwrapped across the antimeridian; the worker wraps them to fetch.
 */
export function responseTiles(index: RidgeManifest, z: number, x: number, y: number, wind: Pick<RidgeWind, 'u' | 'v'>): RidgeJob['tiles'] {
  const scale = 2 ** (RIDGE_ZOOM - z), px0 = x * 512 * scale, py0 = y * 512 * scale, px1 = px0 + 512 * scale, py1 = py0 + 512 * scale;
  const pixelM = EARTH_M * Math.cos(tileLat(y + 0.5, z) * Math.PI / 180) / (N10 * RIDGE_SIZE), margin = LEE_MAX_M / pixelM;
  let west = 0, east = 0, south = 0, north = 0;
  for (let k = 0; k < wind.u.length; k++) {
    const u = wind.u[k]!, v = wind.v[k]!;
    if (!(Math.hypot(u, v) >= LEE_MIN_MPS)) continue;
    // Wind toward east carries lee from the west; toward north, from the south (larger rows).
    if (u > 0) west = margin; else if (u < 0) east = margin;
    if (v > 0) south = margin; else if (v < 0) north = margin;
  }
  const tiles: { x: number; y: number; state: 'stored' | 'flat' | 'missing' }[] = [];
  const tx1 = Math.floor((px1 - 1 + east) / RIDGE_SIZE), ty1 = Math.min(N10 - 1, Math.floor((py1 - 1 + south) / RIDGE_SIZE));
  for (let ty = Math.max(0, Math.floor((py0 - north) / RIDGE_SIZE)); ty <= ty1; ty++) {
    for (let tx = Math.floor((px0 - west) / RIDGE_SIZE); tx <= tx1; tx++) {
      const wx = (tx + N10) % N10;
      tiles.push({ x: tx, y: ty, state: !bit(index.built, wx, ty) ? 'missing' : bit(index.stored, wx, ty) ? 'stored' : 'flat' });
    }
  }
  return tiles;
}

/** A map tile of the unknown hatch, for a tile that failed. */
function unknownTile(): Promise<ImageBitmap> {
  const rgba = new Uint8ClampedArray(512 * 512 * 4), [r, g, b, a] = HATCH[RidgeState.Unknown]!;
  for (let py = 0; py < 512; py++) for (let px = 0; px < 512; px++) {
    const o = (py * 512 + px) * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = px % 6 < 2 && py % 6 < 2 ? a : Math.round(a * 0.2);
  }
  return createImageBitmap(new ImageData(rgba, 512, 512));
}

const frameKey = (build: PinnedBuild, frame: string) => `${build.manifest.buildId}~${frame}`;
const tileLat = (row: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
const tileBounds = (z: number, x: number, y: number): GeographicBounds => [x / 2 ** z * 360 - 180, Math.max(-85, tileLat(y + 1, z)), (x + 1) / 2 ** z * 360 - 180, Math.min(85, tileLat(y, z))];
/** `box` shifted by whole turns to sit nearest the view's centre longitude, as `getBounds` reports the view. */
const inViewLongitudes = (box: GeographicBounds, centre: number): GeographicBounds => {
  const turn = Math.round((centre - (box[0] + box[2]) / 2) / 360) * 360;
  return [box[0] + turn, box[1], box[2] + turn, box[3]];
};
const contains = (outer: GeographicBounds, inner: GeographicBounds) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
