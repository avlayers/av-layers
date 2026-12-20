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
import { constrainedNetwork } from '../../platform/connection';
import { online } from '../../platform/network';
import { SelectionTrace } from '../../platform/trace';
import { lonNear, MAX_LAT, tileLat } from '../map/mercator';
import { onSettle } from '../map/settle';
import { contains, viewBounds } from '../raster/overview-geometry';
import { BudgetedBitmapCache } from '../sky/bitmap-cache';
import { planRasterCrop, type RasterCrop } from '../sky/raster-crop';
import { removeStyle, ridgeBeforeId } from '../sky/sky-layer-order';
import type { RidgeWind } from './ridge-render';
import { indexAt, pixel, type RidgeDisplay } from './ridge-readout';
import { RIDGE_BUILD, RIDGE_DETAIL_BUILD, RIDGE_MAX_TILES, RIDGE_MAX_ZOOM, RIDGE_MIN_ZOOM, RIDGE_VISIBLE_ZOOM } from './ridge-release';
import { CLIMB_COLOURS, colourRidge, hatchIndex, LATTICE, ridgePalette, type RidgeImage, RidgeState, STABLE_LOST, TILE_PX } from './ridge-rules';
import type { RidgeBytes, RidgeJob, RidgeReply } from './ridge.worker';

const ID = 'av-ridge', EARTH_M = 40_075_016.686;
const timeout = (parent: AbortSignal, ms: number) => AbortSignal.any([parent, AbortSignal.timeout(ms)]);
const WIND_50M_T = Math.log(50 / 10) / Math.log(100 / 10);
const blend = (a: number | null, b: number | null) => a === null || b === null ? NaN : a + (b - a) * WIND_50M_T;
const offsets = Array.from({ length: LATTICE }, (_, i) => i / (LATTICE - 1));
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
  readonly gust: FieldMosaic | null | undefined;
  readonly cloud: FieldMosaic | null | undefined;
  readonly grid: Parameters<typeof prepareGridGeometry>[0] | undefined;
  readonly geometry: ReturnType<typeof prepareGridGeometry> | undefined;
}

/** Blend model surface wind with wind 100 m above fine terrain on a log profile to estimate 50 m wind. */
function lattice(current: Hour, { latitudes, longitudes }: WindSampleGrid): RidgeWind {
  const n = LATTICE * LATTICE, plane = () => new Float32Array(n).fill(NaN);
  const u = plane(), v = plane(), gust = plane(), { cloud, grid, geometry } = current;
  const stable = new Uint8Array(n).fill(cloud === null ? 0 : STABLE_LOST), night = new Uint8Array(n);
  let k = -1;
  for (const lat of latitudes) for (const lon of longitudes) {
    k++;
    night[k] = solarPosition(lat, lon, current.validMs).isDaylight ? 0 : 1;
    const low = current.wind.sample(lat, lon, 'surface'), high = current.wind.sample(lat, lon, 100);
    if (low.status === 'valid' && high.status === 'valid') {
      u[k] = blend(low.u, high.u); v[k] = blend(low.v, high.v);
    }
    if (!grid || !geometry) continue;
    if (current.gust) {
      const texel = mosaicTexelAt(current.gust, grid, geometry, lat, lon);
      if (texel >= 0) gust[k] = fieldValue(current.gust, texel) ?? NaN;
    }
    const flags = cloud?.flags[mosaicTexelAt(cloud, grid, geometry, lat, lon)];
    if (flags !== undefined && (flags & STATUS_MASK) === STATUS_VALID) stable[k] = (flags & STABLE_MASK) >> STABLE_SHIFT;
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
  const { zoom, tiles, mapStride } = crop, n = 2 ** zoom, first = tiles[0]!, last = tiles.at(-1)!;
  const lon = (x: number) => lonNear(x / n * 360 - 180, 0);
  const bounds: GeographicBounds = [lon(first.x), tileLat(last.y + 1, n), lon(last.x + 1), tileLat(first.y, n)];
  const grids = tiles.map(({ canonicalX, y }) => ({
    latitudes: offsets.map(t => tileLat(y + t, n)),
    longitudes: offsets.map(t => (canonicalX + t) / n * 360 - 180)
  }));
  const request = { build, frame, bounds, priority, signal, metresPerPixel: EARTH_M / crop.worldSize };
  const field = (layer: string) => options.field.load({ ...request, layer }).then(value => value === 'unavailable' ? null : value, () => undefined);
  const wind = options.wind(priority);
  // A one-pixel crop can fit more detail than the map that supplied its colour.
  const overview = zoom < RIDGE_MAX_ZOOM || mapStride != null;
  const [gust, cloud, ready] = await Promise.all([
    field('wind-gust-10m'), field('surface-lcl-msl'),
    wind.load({ ...request, overview, detailGrids: overview ? undefined : grids }).then(async result => {
      if (result !== 'ready' || (mapStride !== undefined && wind.overviewStride !== mapStride)) return false;
      await wind.loadHeights([100], signal);
      return true;
    }).catch(() => false)
  ]);
  try {
    signal.throwIfAborted();
    if (!ready) throw new Error();
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
    const validMs = Date.parse(build.manifest.frames.find(f => f.id === frame)!.validTime);
    const hour = { validMs, wind, gust, cloud, grid, geometry: grid && prepareGridGeometry(grid) };
    return {
      stride: wind.overviewStride, partial: gust === undefined || cloud === undefined,
      tiles: tiles.map((tile, i) => ({ ...tile, x: tile.canonicalX, wind: lattice(hour, grids[i]!) }))
    };
  } finally {
    wind.dispose();
    gust?.release();
    cloud?.release();
  }
}

/** Undefined below Ridge's minimum zoom. Null when the eligible view exceeds the crop budget. */
function viewport(map: MapLibreMap, previous: RasterCrop | null | undefined) {
  const bounds = viewBounds(map), zoom = Math.min(RIDGE_MAX_ZOOM, Math.round(map.getZoom()));
  if (zoom < RIDGE_MIN_ZOOM) return undefined;
  for (let z = zoom; z >= RIDGE_MIN_ZOOM; z--) for (const marginFractionPerEdge of [0.05, 0]) {
    const crop = planRasterCrop(bounds, z, { tileSize: TILE_PX, marginFractionPerEdge });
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
  const { map, active, point, frame: hour, onPoint, onFailed, ramp, rampTopMps, services: { preparationBudget, mapSource } } = options;
  const trace = new SelectionTrace(), crop = signal<RasterCrop | null | undefined>();
  const presented = signal(false);
  const defer = () => { presented.value = false; };
  const settle = () => { crop.value = viewport(map, crop.peek()); };
  const idle = () => { trace.idle(); presented.value = true; };
  let worker: Worker | undefined, nextId = 0, terrain: PreparationLease | null = null;
  // Charge the worker for up to 64 decoded tiles. Each slot holds two byte planes and two float planes.
  const slotBytes = TILE_PX ** 2 * 2 + 4 * (128 ** 2 + 32 ** 2);
  const spareBytes = () => preparationBudget.backgroundLimit - preparationBudget.used;
  const capacity = () => {
    terrain ??= preparationBudget.reserve('ridge-terrain', 0, 'background');
    if (!terrain) return 0;
    if (terrain.bytes < RIDGE_MAX_TILES * slotBytes) terrain.resize(terrain.bytes + slotBytes);
    return terrain.bytes / slotBytes;
  };
  const endWorker = () => { worker?.terminate(); worker = undefined; terrain?.release(); terrain = null; };
  const read = async (path: string, priority: RequestPriority, signal: AbortSignal, detail = false) => {
    const url = `${mapSource.baseUrl}/v1/terrain/ridge/${detail ? RIDGE_DETAIL_BUILD : RIDGE_BUILD}/${path}`;
    try {
      const response = await mapSource.request({ url, priority, init: { signal: timeout(signal, 5_000) }, kind: 'raster', maxResponseBytes: 1 << 20 }).response;
      if (response.ok) return await response.arrayBuffer();
      await response.body?.cancel();
    } catch { /* unknown terrain */ }
  };
  const paint = async (build: PinnedBuild, frame: string, view: Crop, priority: RequestPriority, parent: AbortSignal, detail?: boolean, refine?: RidgeJob['tiles']) => {
    const signal = timeout(parent, 20_000);
    // A stalled neighbour must leave time to draw the tiles that arrived.
    const terrainSignal = timeout(signal, 16_000);
    // Overlap the cold terrain index with the two wind heights and hazard fields.
    const manifest = !worker && read('manifest', priority, terrainSignal);
    const { tiles, stride, partial } = refine ? { tiles: refine } : await weather(options, build, frame, view, priority, signal);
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
          const bytes = await (path === 'manifest' && manifest ? manifest : read(path, priority, terrainSignal, data.detail));
          if (signal.aborted || worker !== target) return;
          const keep = bytes && path !== 'manifest' ? capacity() : undefined;
          target.postMessage({ id, path, bytes, keep } satisfies RidgeBytes, bytes ? [bytes] : []);
        };
        const sampleIndex = indexAt(view, point.value);
        const spare = priority === 'background' && width * height > 1
          ? Math.min(RIDGE_MAX_TILES, Math.floor((spareBytes() - width * height) / slotBytes)) : undefined;
        target.postMessage({ id, z, width, height, tiles, ramp, rampTopMps, spare, sampleIndex, detail } satisfies RidgeJob);
      });
      if (!result.image) throw new Error();
      return { ...result, image: result.image, stride, partial: partial || result.partial, refine: result.refine ? tiles : undefined };
    } finally { signal.removeEventListener('abort', cancel!); }
  };

  const sampling = signal(false);
  type Prepared = { image: RidgeImage; stride?: number | null; partial?: boolean; terrainReady?: boolean; detail?: boolean; refine?: RidgeJob['tiles'] };
  type Selected = Prepared & { frame: string };
  function followPoint(build: PinnedBuild, view?: RasterCrop, current?: ReadonlySignal<Selected | null>) {
    return effect(() => {
      const at = point.value, frame = hour.value;
      onPoint(null);
      if (!at || !frame || options.pointFrame.value !== frame || Math.abs(at.lat) >= MAX_LAT || build.expiresAtMs <= Date.now()) return;
      const i = view && indexAt(view, at), shown = current?.value;
      if (current && (shown?.frame !== frame || shown.partial)) return;
      const source = i === undefined ? null : shown;
      if (source && i !== undefined) {
        const { data, sample } = source.image;
        if (sample?.index === i) { onPoint(sample.mps); return; }
        if (!data[i] || data[i]! > CLIMB_COLOURS) return;
      }
      // One worker. The selected map goes first, the pin goes next, then warm hours.
      sampling.value = true;
      const abort = new AbortController();
      const timer = setTimeout(async () => {
        const result = await paint(build, frame, pointCrop(at, view?.zoom ?? RIDGE_MAX_ZOOM, source?.stride), 'background', abort.signal, source?.detail).catch(() => null);
        if (abort.signal.aborted) return;
        if (result && !result.partial && build.expiresAtMs > Date.now()) onPoint(result.image.sample?.mps ?? null);
        sampling.value = false;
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
    if (!active.value) return;
    settle();
    return onSettle(map, settle);
  });
  const preferred = computed(() => options.preferred.value.join());
  const pinned = computed(() => !!point.value);
  const stop = effect(() => {
    const view = crop.value, build = options.build.value;
    if (!active.value || !view || !build) {
      hide();
      const failed = active.value && build && view === null;
      if (failed) untracked(() => onFailed(true));
      const stopPoint = build && pinned.value ? followPoint(build) : null;
      if (!stopPoint) endWorker();
      return () => {
        if (stopPoint) { stopPoint(); onPoint(null); endWorker(); }
        if (failed) onFailed(false);
      };
    }
    const expired = () => build.expiresAtMs <= Date.now();
    const bytes = Math.min(32 << 20, preparationBudget.backgroundLimit / 5);
    // Pending refinements reuse the exact wind, gust, stability and daylight samples of this hour.
    const grids = view.zoom === RIDGE_MAX_ZOOM ? view.tiles.length * LATTICE ** 2 * 14 : 0;
    const size = view.width * view.height, limit = Math.min(32, Math.floor(bytes / (size + grids)));
    const cache = new BudgetedBitmapCache<Prepared>(limit, 'ridge-bitmap', preparationBudget);
    const retain = (frame: string, result: Prepared) => cache.set(frame, result, hour.peek()!, result.refine ? grids : 0);
    const slots = () => Math.min(limit, [...cache.keys()].length + Math.floor(spareBytes() / size));
    const current = signal<Selected | null>(null);
    const shown = computed(() => current.value?.partial ? undefined : current.value?.frame);
    let image = painted?.image;
    const draw = effect(() => {
      const selected = current.value;
      if (!selected) {
        if (painted && (painted.build !== build || painted.frame !== hour.value || painted.colours !== palette.value
          || expired() || !overlaps(painted.view, view))) hide();
        return;
      }
      const colours = palette.value;
      if (image?.width !== view.width || image.height !== view.height) image = new ImageData(view.width, view.height);
      colourRidge(selected.image.data, colours, image.data);
      painted = { build, frame: selected.frame, view, colours, image };
      const show = () => {
        if (expired()) return;
        const { frame } = selected, { coordinates } = view;
        try {
          if (!map.getSource(ID)) {
            map.addSource(ID, { type: 'image', coordinates });
            map.addLayer({ id: ID, type: 'raster', source: ID, minzoom: RIDGE_VISIBLE_ZOOM, paint: { 'raster-fade-duration': 0 } }, ridgeBeforeId(map));
          }
          map.setPaintProperty(ID, 'raster-resampling', selected.detail ? 'nearest' : 'linear');
          map.getSource<ImageSource>(ID)!.updateImage({ image: image!, coordinates });
          trace.mark('av:uploaded', { build, frame, layer: 'ridge' });
        } catch { options.onDisplay(null); return; } // style.load retries
        options.onDisplay({ build, frame, view, pixels: selected.image.data });
      };
      map.on('style.load', show);
      show();
      return () => { map.off('style.load', show); options.onDisplay(null); };
    });
    const report = (capacity = 1) => untracked(() => {
      const frames = new Set(cache.keys()), frame = shown.peek();
      if (frame) frames.add(frame);
      options.onReady(frames, capacity, frame);
    });
    const select = effect(() => {
      const frame = hour.value;
      if (!frame || expired()) { current.value = null; return; }
      const abort = new AbortController(), { signal } = abort;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const commit = (result: Prepared, fresh = false) => {
        if (signal.aborted || expired()) return;
        if (fresh && !result.partial) retain(frame, result);
        if (result.refine) defer();
        current.value = { frame, ...result, refine: undefined };
        onFailed(!!result.partial);
        if (result.partial) retry = setTimeout(load, 30_000);
        report();
      };
      const load = async () => {
        try {
          commit(await paint(build, frame, view, 'foreground', signal), true);
        } catch {
          commit({ image: unknown(view), partial: true });
        }
      };
      const hit = cache.get(frame);
      if (hit) untracked(() => commit(hit));
      else { current.value = null; report(); void load(); }
      return () => {
        clearTimeout(retry); abort.abort();
        if (retry !== undefined) onFailed(false);
      };
    });
    const stopPoint = followPoint(build, view, current);
    const warm = effect(() => {
      const selected = shown.value;
      if (!selected || sampling.value || constrainedNetwork() || expired()) return;
      const base = cache.get(selected);
      if (!base?.terrainReady) return;
      const refine = base.refine && online.value && !build.fromDevice && spareBytes() >= size;
      if (refine && !presented.value) return;
      const frames = preferred.value ? options.preferred.peek() : [];
      const abort = new AbortController(), { signal } = abort;
      let i = 1;
      void (async () => {
        if (refine) {
          const result = await paint(build, selected, view, 'background', signal, true, base.refine).catch(() => null);
          if (signal.aborted || expired()) return;
          base.refine = undefined;
          if (result?.detail && spareBytes() >= size) {
            base.image = result.image;
            base.detail = true;
            current.value = { ...base, frame: selected };
          }
          retain(selected, base);
        }
        if (frames[0] !== selected) return;
        // Evict off-axis hours first, then the far end of the new axis under pressure.
        for (let j = Math.min(frames.length, slots()) - 1; j > 0; j--) cache.get(frames[j]!);
        for (; i < frames.length && i < slots(); i++) {
          const frame = frames[i]!;
          if (cache.get(frame)) continue;
          if (expired()) return;
          report(slots());
          const result = await paint(build, frame, view, 'background', signal);
          if (signal.aborted || expired() || result.partial || i >= slots() || !retain(frame, result)) break;
        }
      })().catch(() => {}).then(() => { if (!signal.aborted) report(i); });
      return () => abort.abort();
    });
    return () => {
      if (current.peek()?.partial) hide();
      warm(); stopPoint(); onPoint(null); select(); draw(); cache.clear(); trace.clear(); onFailed(false); options.onReady(null);
    };
  });
  map.on('idle', idle); map.on('movestart', defer);
  return () => { stopView(); stop(); hide(); endWorker(); map.off('idle', idle); map.off('movestart', defer); };
}

function unknown({ width, height }: RasterCrop) {
  const index = hatchIndex(RidgeState.Unknown), data = new Uint8ClampedArray(width * height).fill(index);
  for (let y = 0; y < height; y++) if (y % 6 < 2) {
    for (let x = 0; x < width; x += 6) data.fill(index + 1, y * width + x, y * width + Math.min(x + 2, width));
  }
  return { width, height, data };
}
