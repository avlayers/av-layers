/** Ridge prepares whole hours for a settled view. Only the selected image reaches MapLibre. */
import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { computed, effect, signal, untracked, type ReadonlySignal } from '@preact/signals';
import { fieldValue, mosaicTexelAt, type FieldMapSource, type FieldMosaic, type GeoPoint, type PinnedBuild, type PreparationLease, type RequestPriority } from '@av/client';
import type { WindDataSource, WindSampleGrid } from '@av/client/wind';
import { prepareGridGeometry, type GeographicBounds } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { STABLE_MASK, STABLE_SHIFT } from '@av/contracts/wind-data';
import { solarPosition } from '@av/solar';
import type { Services } from '../../app/services';
import { SelectionTrace } from '../../platform/trace';
import { lonNear, MAX_LAT, tileLat } from '../map/mercator';
import { onSettle } from '../map/settle';
import { contains, viewBounds } from '../raster/overview-geometry';
import { BudgetedBitmapCache } from '../sky/bitmap-cache';
import { planRasterCrop, type RasterCrop } from '../sky/raster-crop';
import { removeStyle, ridgeBeforeId } from '../sky/sky-layer-order';
import type { RidgeWind } from './ridge-render';
import { indexAt, pixel, type RidgeDisplay } from './ridge-readout';
import { RIDGE_BUILD, RIDGE_MAX_ZOOM, RIDGE_MIN_ZOOM, RIDGE_VISIBLE_ZOOM } from './ridge-release';
import { CLIMB_COLOURS, colourRidge, hatchIndex, LATTICE, ridgePalette, type RidgeImage, RidgeState, STABLE_LOST, TILE_PX } from './ridge-rules';
import type { RidgeBytes, RidgeJob, RidgeReply } from './ridge.worker';

const ID = 'av-ridge', EARTH_M = 40_075_016.686;
const WIND_50M_T = Math.log(50 / 10) / Math.log(100 / 10);
type Wind = Pick<WindDataSource, 'load' | 'loadHeights' | 'sample' | 'overviewStride' | 'dispose'>;
interface RidgeFieldOptions {
  readonly map: MapLibreMap;
  readonly services: Pick<Services, 'mapSource' | 'preparationBudget'>;
  readonly build: ReadonlySignal<PinnedBuild | null>;
  readonly frame: ReadonlySignal<string | null>;
  readonly point: ReadonlySignal<GeoPoint | null>;
  readonly pointFrame: ReadonlySignal<string | null>;
  readonly onPoint: (mps: number | null) => void;
  readonly active: ReadonlySignal<boolean>;
  readonly hatches: ReadonlySignal<boolean>;
  readonly preferred: ReadonlySignal<readonly string[]>;
  readonly wind: (priority: RequestPriority) => Wind;
  readonly field: Pick<FieldMapSource, 'load'>;
  readonly ramp: Uint8Array; readonly rampTopMps: number;
  readonly onFailed: (failed: boolean) => void;
  readonly onDisplay: (display: RidgeDisplay | null) => void;
  readonly onReady: (ready: Set<string> | null, limit?: number, shown?: string) => void;
  readonly spawn?: () => Worker;
}

interface Hour {
  readonly validMs: number; readonly wind: Wind;
  readonly gust: FieldMosaic | null;
  readonly cloud: FieldMosaic | null | 'lost';
  readonly grid: Parameters<typeof prepareGridGeometry>[0] | undefined;
  readonly geometry: ReturnType<typeof prepareGridGeometry> | undefined;
}

/** Blend model surface wind with wind 100 m above fine terrain on a log profile to estimate 50 m wind. */
function lattice(current: Hour, { latitudes, longitudes }: WindSampleGrid): RidgeWind {
  const n = LATTICE * LATTICE, u = new Float32Array(n).fill(NaN), v = new Float32Array(n).fill(NaN), gust = new Float32Array(n).fill(NaN);
  const stable = new Uint8Array(n).fill(current.cloud ? STABLE_LOST : 0), night = new Uint8Array(n), { grid, geometry } = current;
  for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
    const lat = latitudes[j]!, lon = longitudes[i]!, k = j * LATTICE + i;
    night[k] = solarPosition(lat, lon, current.validMs).isDaylight ? 0 : 1;
    const low = current.wind.sample(lat, lon, 'surface'), high = current.wind.sample(lat, lon, 100);
    if (low.status === 'valid' && high.status === 'valid' && low.u !== null && low.v !== null && high.u !== null && high.v !== null) {
      u[k] = low.u + (high.u - low.u) * WIND_50M_T; v[k] = low.v + (high.v - low.v) * WIND_50M_T;
    }
    if (!grid || !geometry) continue;
    if (current.gust) { const texel = mosaicTexelAt(current.gust, grid, geometry, lat, lon); const g = texel >= 0 ? fieldValue(current.gust, texel) : null; if (g !== null) gust[k] = g; }
    if (current.cloud && current.cloud !== 'lost') {
      const texel = mosaicTexelAt(current.cloud, grid, geometry, lat, lon), flags = texel >= 0 ? current.cloud.flags[texel]! : 0;
      if (texel >= 0 && (flags & STATUS_MASK) === STATUS_VALID) stable[k] = (flags & STABLE_MASK) >> STABLE_SHIFT;
    }
  }
  return { u, v, gust, stable, night };
}

type Crop = Pick<RasterCrop, 'zoom' | 'worldSize' | 'left' | 'top' | 'tiles' | 'width' | 'height'> & { mapStride?: number | null };

/** Clip the same terrain and weather calculation to one pixel when no prepared image holds its reading. */
function pointCrop(at: GeoPoint, zoom: number, mapStride?: number | null): Crop {
  const worldSize = TILE_PX * 2 ** zoom;
  const { x: left, y: top } = pixel(at, worldSize);
  const x = Math.floor(left / TILE_PX), y = Math.floor(top / TILE_PX);
  return { zoom, worldSize, left, top, mapStride, width: 1, height: 1,
    tiles: [{ x, y, z: zoom, canonicalX: x, drawX: x * TILE_PX - left, drawY: y * TILE_PX - top }] };
}

/** The lattice includes both edges of every source tile, even at deep overzoom. */
async function weather(options: RidgeFieldOptions, build: PinnedBuild, frame: string, crop: Crop, priority: RequestPriority, signal: AbortSignal) {
  const { zoom, tiles } = crop, n = 2 ** zoom, first = tiles[0]!, last = tiles.at(-1)!;
  const lon = (x: number) => lonNear(x / n * 360 - 180, 0);
  const bounds: GeographicBounds = [lon(first.x), tileLat(last.y + 1, n), lon(last.x + 1), tileLat(first.y, n)];
  const grids = tiles.map(({ canonicalX, y }) => ({
    latitudes: Array.from({ length: LATTICE }, (_, i) => tileLat(y + i / (LATTICE - 1), n)),
    longitudes: Array.from({ length: LATTICE }, (_, i) => (canonicalX + i / (LATTICE - 1)) / n * 360 - 180)
  }));
  const request = { build, frame, bounds, priority, signal, metresPerPixel: EARTH_M / crop.worldSize };
  const field = (layer: string) => options.field.load({ ...request, layer }).then(value => value === 'unavailable' ? null : value, () => 'lost' as const);
  const wind = options.wind(priority);
  // A one-pixel crop can fit more detail than the map that supplied its colour.
  const overview = zoom < RIDGE_MAX_ZOOM || crop.mapStride != null;
  const [gust, cloud, ready] = await Promise.all([
    field('wind-gust-10m'), field('surface-lcl-msl'),
    wind.load({ ...request, overview, detailGrids: overview ? undefined : grids }).then(async result => {
      if (result !== 'ready' || (crop.mapStride !== undefined && wind.overviewStride !== crop.mapStride)) return false;
      await wind.loadHeights([100], signal);
      return true;
    }).catch(() => false)
  ]);
  try {
    signal.throwIfAborted();
    if (!ready) throw new Error();
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
    const validMs = Date.parse(build.manifest.frames.find(f => f.id === frame)!.validTime);
    const hour = { validMs, wind, gust: gust === 'lost' ? null : gust, cloud, grid, geometry: grid && prepareGridGeometry(grid) };
    return {
      stride: wind.overviewStride, partial: gust === 'lost' || cloud === 'lost',
      tiles: tiles.map(({ canonicalX: x, y, drawX, drawY }, i) => ({ x, y, drawX, drawY, wind: lattice(hour, grids[i]!) }))
    };
  } finally {
    wind.dispose();
    if (gust !== 'lost') gust?.release();
    if (cloud !== 'lost') cloud?.release();
  }
}

/** Undefined below Ridge's minimum zoom. Null when the eligible view exceeds the crop budget. */
function viewport(map: MapLibreMap, previous: RasterCrop | null | undefined) {
  const bounds = viewBounds(map), zoom = Math.min(RIDGE_MAX_ZOOM, Math.round(map.getZoom()));
  if (zoom < RIDGE_MIN_ZOOM) return undefined;
  for (let z = zoom; z >= RIDGE_MIN_ZOOM; z--) {
    const crop = planRasterCrop(bounds, z, { tileSize: TILE_PX, marginFractionPerEdge: 0.05 })
      ?? planRasterCrop(bounds, z, { tileSize: TILE_PX, marginFractionPerEdge: 0 });
    if (!crop) continue;
    // Above z11 the source zoom stays put while the visible area shrinks.
    return previous?.zoom === z && previous.bytes <= crop.bytes * 2 && contains(previous, bounds) ? previous : crop;
  }
  return null;
}

function overlaps(a: RasterCrop, b: RasterCrop) {
  const shift = Math.round((a.left - b.left) / a.worldSize) * a.worldSize;
  return a.zoom === b.zoom && a.top < b.bottom && b.top < a.bottom && a.left < b.right + shift && b.left + shift < a.right;
}

export function installRidgeField(options: RidgeFieldOptions): () => void {
  const { map, ramp, rampTopMps, services: { preparationBudget, mapSource } } = options;
  const trace = new SelectionTrace(), crop = signal<RasterCrop | null | undefined>(undefined);
  const settle = () => { crop.value = viewport(map, crop.peek()); };
  const idle = () => trace.idle();
  let worker: Worker | undefined, nextId = 0, terrain: PreparationLease | null = null;
  // Charge the worker for up to 64 decoded tiles. Each slot holds two byte planes and two float planes.
  const maxTiles = 64, slotBytes = TILE_PX ** 2 * 2 + 4 * (128 ** 2 + 32 ** 2);
  const spareBytes = () => preparationBudget.backgroundLimit - preparationBudget.used;
  const capacity = () => {
    terrain ??= preparationBudget.reserve('ridge-terrain', 0, 'background');
    if (!terrain) return 0;
    if (terrain.bytes < maxTiles * slotBytes) terrain.resize(terrain.bytes + slotBytes);
    return terrain.bytes / slotBytes;
  };
  const endWorker = () => { worker?.terminate(); worker = undefined; terrain?.release(); terrain = null; };
  const read = async (path: string, priority: RequestPriority, signal: AbortSignal) => {
    const url = `${mapSource.baseUrl}/v1/terrain/ridge/${RIDGE_BUILD}/${path}`;
    try {
      const response = await mapSource.request({ url, priority, init: { signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) }, kind: 'raster', maxResponseBytes: 1 << 20 }).response;
      if (response.ok) return await response.arrayBuffer();
      await response.body?.cancel();
    } catch { /* unknown terrain */ }
    return undefined;
  };
  const paint = async (build: PinnedBuild, frame: string, view: Crop, priority: RequestPriority, parent: AbortSignal) => {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(20_000)]);
    // A stalled neighbour must leave time to draw the tiles that arrived.
    const terrainSignal = AbortSignal.any([signal, AbortSignal.timeout(16_000)]);
    // Overlap the cold terrain index with the two wind heights and hazard fields.
    const manifest = worker ? undefined : read('manifest', priority, terrainSignal);
    const { tiles, partial, stride } = await weather(options, build, frame, view, priority, signal);
    signal.throwIfAborted();
    const id = ++nextId, { zoom: z, width, height } = view;
    const target = worker ??= options.spawn?.() ?? new Worker(new URL('./ridge.worker.ts', import.meta.url), { type: 'module' });
    let cancel: () => void;
    try {
      const result = await new Promise<RidgeReply>((resolve, reject) => {
        cancel = () => { target.postMessage(null); reject(signal.reason); };
        signal.addEventListener('abort', cancel, { once: true });
        target.onerror = target.onmessageerror = () => { if (worker === target) endWorker(); reject(); };
        target.onmessage = async ({ data }: MessageEvent<RidgeReply>) => {
          if (data.id !== id || signal.aborted) return;
          const path = data.read;
          if (!path) { resolve(data); return; }
          const bytes = await (path === 'manifest' && manifest ? manifest : read(path, priority, terrainSignal));
          if (signal.aborted || worker !== target) return;
          const keep = bytes && path !== 'manifest' ? capacity() : undefined;
          target.postMessage({ id, path, bytes, keep } satisfies RidgeBytes, bytes ? [bytes] : []);
        };
        const sampleIndex = indexAt(view, options.point.peek());
        const spare = priority === 'background' && width * height > 1
          ? Math.min(maxTiles - (terrain?.bytes ?? 0) / slotBytes, Math.floor((spareBytes() - width * height) / slotBytes)) : undefined;
        target.postMessage({ id, z, width, height, tiles, ramp, rampTopMps, spare, sampleIndex } satisfies RidgeJob);
      });
      if (!result.image) throw new Error();
      return { image: result.image, stride, partial: partial || result.partial, terrainReady: result.terrainReady };
    } finally { signal.removeEventListener('abort', cancel!); }
  };

  const sampling = signal(false);
  type Prepared = { image: RidgeImage; stride: number | null; partial?: boolean; terrainReady?: boolean };
  type Selected = Prepared & { frame: string };
  function followPoint(build: PinnedBuild, view?: RasterCrop, current?: ReadonlySignal<Selected | null>) {
    return effect(() => {
      const at = options.point.value, frame = options.frame.value;
      options.onPoint(null);
      if (!at || !frame || options.pointFrame.value !== frame || Math.abs(at.lat) >= MAX_LAT || build.expiresAtMs <= Date.now()) return;
      let mapStride: number | null | undefined;
      if (view && current) {
        const shown = current.value;
        if (shown?.frame !== frame) return;
        const i = indexAt(view, at);
        if (i !== undefined) {
          mapStride = shown.stride;
          const { data, sample } = shown.image;
          if (sample?.index === i) { options.onPoint(sample.mps); return; }
          if (!data[i] || data[i]! > CLIMB_COLOURS) return;
        }
      }
      // One worker. The selected map goes first, the pin goes next, then warm hours.
      sampling.value = true;
      const abort = new AbortController();
      const timer = setTimeout(() => {
        void paint(build, frame, pointCrop(at, view?.zoom ?? RIDGE_MAX_ZOOM, mapStride), 'background', abort.signal).then(({ image, partial }) => {
          if (!partial && !abort.signal.aborted && build.expiresAtMs > Date.now()) options.onPoint(image.sample?.mps ?? null);
        }).catch(() => {}).finally(() => { if (!abort.signal.aborted) sampling.value = false; });
      }, 120);
      return () => { clearTimeout(timer); abort.abort(); sampling.value = false; };
    });
  }

  // The georeferenced display can outlive a crop. Its cache and readiness cannot.
  const palette = computed(() => ridgePalette(ramp, options.hatches.value));
  let painted: { build: PinnedBuild; frame: string; view: RasterCrop; colours: Uint32Array; image: ImageData } | undefined;
  const hide = () => {
    painted = undefined;
    trace.clear();
    try { removeStyle(map, [ID], [ID]); } catch { /* between styles */ }
  };

  const stopView = effect(() => {
    if (!options.active.value) return;
    settle();
    return onSettle(map, settle);
  });
  const preferred = computed(() => options.preferred.value.join());
  const pinned = computed(() => !!options.point.value);
  const stop = effect(() => {
    const view = crop.value, build = options.build.value;
    if (!options.active.value || !view || !build) {
      hide();
      const failed = options.active.value && build && view === null;
      if (failed) untracked(() => options.onFailed(true));
      const stopPoint = build && pinned.value ? followPoint(build) : null;
      if (!stopPoint) endWorker();
      return () => {
        if (stopPoint) { stopPoint(); options.onPoint(null); endWorker(); }
        if (failed) options.onFailed(false);
      };
    }
    const expired = () => build.expiresAtMs <= Date.now();
    const bytes = Math.min(32 << 20, preparationBudget.backgroundLimit / 5);
    const size = view.width * view.height, limit = Math.min(32, Math.floor(bytes / size));
    const cache = new BudgetedBitmapCache<Prepared>(limit, 'ridge-bitmap', preparationBudget);
    const slots = () => Math.min(limit, [...cache.keys()].length + Math.floor(spareBytes() / size));
    const ready = signal<string | null>(null);
    const current = signal<Selected | null>(null);
    let image = painted?.image;
    const show = () => {
      const selected = current.peek();
      if (!selected || !image || expired()) return;
      const { frame } = selected, { coordinates } = view;
      try {
        if (!map.getSource(ID)) {
          map.addSource(ID, { type: 'image', coordinates });
          map.addLayer({ id: ID, type: 'raster', source: ID, minzoom: RIDGE_VISIBLE_ZOOM, paint: { 'raster-fade-duration': 0 } }, ridgeBeforeId(map));
        }
        map.getSource<ImageSource>(ID)!.updateImage({ image, coordinates });
        trace.mark('av:uploaded', { build, frame, layer: 'ridge' });
      } catch { options.onDisplay(null); return; } // style.load retries
      options.onDisplay({ build, frame, view, pixels: selected.image.data });
    };
    map.on('style.load', show);
    const draw = effect(() => {
      const selected = current.value;
      if (!selected) {
        if (painted && (painted.build !== build || painted.frame !== options.frame.value || painted.colours !== palette.value
          || expired() || !overlaps(painted.view, view))) hide();
        return;
      }
      const colours = palette.value;
      if (image?.width !== view.width || image.height !== view.height) image = new ImageData(view.width, view.height);
      colourRidge(selected.image.data, colours, image.data);
      painted = { build, frame: selected.frame, view, colours, image };
      show();
      return () => options.onDisplay(null);
    });
    const report = (capacity = 1) => untracked(() => {
      const frames = new Set(cache.keys()), shown = ready.peek();
      if (shown) frames.add(shown);
      options.onReady(frames, capacity, shown ?? undefined);
    });
    const select = effect(() => {
      const frame = options.frame.value;
      if (!frame || expired()) { current.value = null; return; }
      const abort = new AbortController(), { signal } = abort;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const commit = (result: Prepared) => {
        if (signal.aborted || expired()) return;
        current.value = { frame, ...result };
        options.onFailed(!!result.partial);
        if (result.partial) retry = setTimeout(load, 30_000);
        else ready.value = frame;
        report();
      };
      const load = async () => {
        try {
          const result = await paint(build, frame, view, 'foreground', signal);
          if (!signal.aborted && !expired() && !result.partial) cache.set(frame, result, frame);
          commit(result);
        } catch {
          if (!signal.aborted) commit({ image: unknown(view), stride: null, partial: true });
        }
      };
      const hit = cache.get(frame);
      if (hit) untracked(() => commit(hit));
      else { current.value = null; report(); void load(); }
      return () => {
        clearTimeout(retry); abort.abort(); ready.value = null;
        if (retry !== undefined) options.onFailed(false);
      };
    });
    const stopPoint = followPoint(build, view, computed(() => ready.value ? current.value : null));
    const warm = effect(() => {
      const selected = ready.value;
      if (!selected || sampling.value || !preferred.value || options.preferred.peek()[0] !== selected || !cache.get(selected)?.terrainReady) return;
      const abort = new AbortController(), { signal } = abort;
      // Evict off-axis hours first, then the far end of the new axis under pressure.
      const frames = options.preferred.peek();
      for (let j = Math.min(frames.length, slots()) - 1; j > 0; j--) cache.get(frames[j]!);
      let i = 1;
      void (async () => {
        for (; i < frames.length && i < slots(); i++) {
          const frame = frames[i]!;
          if (cache.get(frame)) continue;
          if (expired()) return;
          report(slots());
          const result = await paint(build, frame, view, 'background', signal);
          if (signal.aborted || expired() || result.partial || i >= slots() || !cache.set(frame, result, selected)) break;
        }
      })().catch(() => {}).then(() => { if (!signal.aborted) report(i); });
      return () => abort.abort();
    });
    return () => {
      map.off('style.load', show);
      if (current.peek() && !ready.peek()) hide();
      warm(); stopPoint(); options.onPoint(null); select(); draw(); cache.clear(); trace.clear(); options.onFailed(false); options.onReady(null);
    };
  });
  map.on('idle', idle);
  return () => { stopView(); stop(); hide(); endWorker(); map.off('idle', idle); };
}

function unknown({ width, height }: RasterCrop) {
  const data = new Uint8ClampedArray(width * height), index = hatchIndex(RidgeState.Unknown);
  data.fill(index);
  for (let y = 0; y < height; y += 6) for (let x = 0; x < width; x += 6) {
    for (let row = y; row < y + 2; row++) data.fill(index + 1, row * width + x, row * width + Math.min(x + 2, width));
  }
  return { width, height, data };
}
