import { fineCellMetres, type MosaicViewRequest } from './client-numeric-mosaic.ts';
import { frameChunkPath, runRoot } from '@av/contracts/paths';
import { nearerContributor, normalizeLon, prepareGridGeometry, withinGeographicBounds, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { WIND_HEADER_BYTES, WIND_VECTOR_BYTES, WIND_SURFACE, WIND_TOL, topWindRatio, FINE_CELL, FINE_CELL_OUTPUT, fineCellOffset, windSlot, OVERVIEW_TERRAIN_FIELD, decodeLift, encodeWindByte, WIND_CHUNK_LIMIT, WIND_FRAME_LIMIT, WIND_OVERVIEW_TILE_SIZE, overviewChunkId, overviewMode, overviewStatus, overviewU, overviewV, windOverviewLayout, type TileMask } from '@av/contracts/wind-data';
import { decodePackedWindChunk, encodeWindColumns, samplePackedWindColumns, type PackedWindChunk } from '@av/records/wind';
import { FieldMapSource, sampleFieldMosaic, type FieldMosaic } from './client-field-map.ts';
import type { PinnedBuild } from './client-types.ts';
import type { PreparationBudget } from './client-preparation-budget.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import { MAX_CHUNKS, chunks, flags, offsets, overviewCoordinate, samplingPlan, targetHeight, tileCellsForBounds, tilesForBounds, tilesForSamples, validateChunk, values, type WindSampleGrid } from './client-wind-sampling.ts';
import { WIND_FIELD_SAMPLER_BYTES, WIND_FIELD_SLOTS, WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES, WindCapacityError, WindDataCache } from './client-wind-cache.ts';
import { loadWindFrame } from './client-wind-descriptor.ts';
import { DEFAULT_PREPARED_GRID_SIZE, WindPreparedGrids, finishPreparation, finishPreparationSliced, type WindPreparationOptions, type WindPreparationTask, type WindPreparedGrid, type WindRowFiller } from './client-wind-preparation.ts';
import { UnsupportedProjection, WindTransport, waitForWind, type WindChunkTask, type WindTransportOptions } from './client-wind-transport.ts';

export type { WindSampleGrid } from './client-wind-sampling.ts';
export { FramePacks, isTransientNumericError } from './client-wind-transport.ts';
export { WIND_NUMERIC_BYTES, WIND_WINDOW_BYTES, WIND_WINDOW_ENTRIES, WindCapacityError, WindDataCache } from './client-wind-cache.ts';
export { preparedBounds, preparedGridSerial, type WindPreparedGrid } from './client-wind-preparation.ts';

type WindStatus = 'valid' | 'unavailable' | 'outside' | 'no-lift';
/** `surface` marks a top-of-lift sample that reads surface wind where there is no lift. */
interface WindSample { status: WindStatus; u: number | null; v: number | null; surface?: true }
type WindHeight = 'surface' | number | 'lift';
export type WindReference = 'agl' | 'msl';
const windKey = (height: WindHeight, reference: WindReference = 'agl'): string =>
  typeof height === 'number' ? `${reference}:${height}` : height;
/** Overview modes that sampling `height` reads: top of lift also holds surface (mode 0) for its no-lift cells. */
function overviewModes(height: WindHeight, reference: WindReference): number[] {
  const mode = overviewMode(height, reference);
  return mode < 0 ? [] : height === 'lift' ? [mode, 0] : [mode];
}
/**
 * One overview level over the loaded tiles. Each published chunk holds one wind height (mode),
 * so `modes` fills as heights are asked for: mode → tile → chunk.
 */
interface Overview { stride: number; width: number; height: number; tilesAcross: number; tileCount: number; tiles: number[]; root: string; modes: Map<number, Map<number, DataView>>; loading: Map<number, Promise<void>>; /** Mode asked for last (`-1` while retained-v5 MSL modes are active). */ wanted?: number; terrain?: FieldMosaic | null; terrainLoading?: Promise<void>; terrainWanted?: boolean }
/** Lightweight overview metadata used to feather a core-narrowed detail view via live cache lookups. */
interface SeamOverviewLevel { stride: number; width: number; height: number; tilesAcross: number; tileCount: number; chunkBytes: number; coreTiles: number[] }
interface SeamOverviewState { root: string; outerBounds: GeographicBounds; levels: SeamOverviewLevel[] }
const CORE_FEATHER_FRACTION = 0.1;
const smoothstep = (t: number) => t * t * (3 - 2 * t);

/** C1-smooth detail weight inside `core`: 0 on the boundary, 1 beyond the edge feather band. */
function coreFeatherWeight(lat: number, lon: number, core: GeographicBounds): number {
  const [west, south, east, north] = core;
  const spanLat = north - south;
  const spanLon = east >= west ? east - west : east + 360 - west;
  if (spanLat <= 0 || spanLon <= 0 || lat <= south || lat >= north) return 0;
  const distLat = Math.min(lat - south, north - lat);
  const featherLat = spanLat * CORE_FEATHER_FRACTION;
  const tLat = featherLat > 0 ? Math.min(1, distLat / featherLat) : 1;
  let tLon = 1;
  if (spanLon < 360 - 1e-9) {
    let relLon = (normalizeLon(lon) - normalizeLon(west)) % 360;
    if (relLon < 0) relLon += 360;
    if (relLon <= 0 || relLon >= spanLon) return 0;
    const distLon = Math.min(relLon, spanLon - relLon);
    const featherLon = spanLon * CORE_FEATHER_FRACTION;
    tLon = featherLon > 0 ? Math.min(1, distLon / featherLon) : 1;
  }
  return smoothstep(tLon) * smoothstep(tLat);
}
const empty = (status: WindStatus): WindSample => ({ status, u: null, v: null });
const emptyStatus = (status: number) => empty(status === STATUS_NO_LIFT ? 'no-lift' : status === STATUS_OUTSIDE ? 'outside' : 'unavailable');
const statusCode = (status: WindStatus) => status === 'valid' ? STATUS_VALID : status === 'no-lift' ? STATUS_NO_LIFT : status === 'outside' ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
const DETAIL_MAX_BYTES = WIND_NUMERIC_BYTES / 2 - WIND_FRAME_LIMIT, SINGLE_VIEW_MAX_BYTES = WIND_NUMERIC_BYTES - WIND_FRAME_LIMIT;
const FIELD_SLOTS = WIND_FIELD_SLOTS;
const OUTSIDE_WIND = decodePackedWindChunk(encodeWindColumns([null], 1));

interface WindViewRequest {
  build: PinnedBuild; frame: string; bounds: GeographicBounds; core?: GeographicBounds;
  signal?: AbortSignal; finerThan?: number; height?: WindHeight; reference?: WindReference;
  overview?: boolean; detailGrids?: readonly WindSampleGrid[];
  /** Inner bounds of a flat map. Only native wind columns use this smaller margin. */
  windBounds?: GeographicBounds;
  /** Flat-map surface or native top-of-lift only. Other heights require a new view with full columns. */
  compact?: boolean;
  /** A surface view also needs these AGL heights (m), terrain or published top-of-lift wind. */
  stack?: { readonly heights: readonly number[]; readonly withGround?: boolean; readonly withLift?: boolean };

}

interface WindSourceOptions extends WindTransportOptions, Pick<MosaicViewRequest, 'onPromote'> {
  cache?: WindDataCache;
  budget?: PreparationBudget;
  priority?: RequestPriority;
  horizon?: number;
  overviewForHorizon?: boolean;
  onDecode?: (source: WindDataSource, start: number) => void;
}

/**
 * Load one bounded wind viewport and sample it. [Transport](client-wind-transport.ts) fills the
 * shared [cache](client-wind-cache.ts); [preparation](client-wind-preparation.ts) owns rendered grids.
 */
export class WindSampler {
  private controller?: AbortController;
  protected current?: { compact: boolean; build: PinnedBuild; hasOverviewTerrain: boolean; bounds: GeographicBounds; tileSize: number; fineTileSize: number; native: Grid; fineGrid: Grid; nativeGeometry: GridGeometry; fineGeometry: GridGeometry; wind: Map<number, PackedWindChunk>; fine: Map<number, DataView>; windMask?: TileMask; fineMask?: TileMask; overview?: Overview; seam?: SeamOverviewState };
  protected generation = 0;
  private disposed = false;
  private pending: Promise<unknown> = Promise.resolve();
  protected readonly cache: WindDataCache;
  protected readonly transport: WindTransport;
  protected readonly prepared?: WindPreparedGrids;
  protected onDecode?: (start: number) => void;
  protected readonly fields = new Map<string | number, { field: ReturnType<WindSampler['field']>; dispose(): void }>();
  protected readonly budget?: PreparationBudget;
  protected horizonResources?: { root: string; tasks: WindChunkTask[] };
  private active?: AbortController;
  constructor(private readonly baseUrl: string, protected readonly options: Omit<WindSourceOptions, 'onDecode'> = {}) {
    if (options.horizon !== undefined && (!Number.isSafeInteger(options.horizon) || options.horizon < 1)) throw new RangeError('Invalid wind horizon');
    this.cache = options.cache ?? new WindDataCache(WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES, options.budget);
    if (options.cache && options.budget) this.cache.bindBudget(options.budget);
    this.budget = options.budget ?? this.cache.preparationBudget;
    this.transport = new WindTransport(this.cache, this.budget, options, options.priority);
    options.onPromote?.(() => this.promote());
  }

  promote(): void {
    this.setPriority('foreground');
  }

  setPriority(priority: RequestPriority): void {
    this.transport.setPriority(priority);
  }

  protected get priority(): RequestPriority {
    return this.transport.foreground ? 'foreground' : 'background';
  }

  memoryUsage(horizon = this.options.horizon ?? 1): { fieldSamplerBytes: number; preparedBytes: number; numericBytes: number; horizonNumericRemaining: number | null } {
    return { fieldSamplerBytes: this.fields.size * WIND_FIELD_SAMPLER_BYTES,
      preparedBytes: this.prepared?.bytes ?? 0,
      numericBytes: this.cache.allocatedBytes,
      horizonNumericRemaining: this.horizonResources ? this.cache.horizonScan(this.horizonResources.root)(this.horizonResources.tasks, horizon).remaining : null };
  }

  /** This online map can use a compact native product. */
  get compact(): boolean {
    return !!this.current?.compact;
  }

  get isOverview(): boolean | undefined {
    return this.current ? !!this.current.overview : undefined;
  }

  /** Overview stride actually loaded. Native detail has no stride. */
  get overviewStride(): number | null {
    return this.current?.overview?.stride ?? null;
  }

  private clearCurrent(): void {
    const overview = this.current?.overview;
    if (overview) { overview.terrainWanted = false; overview.terrain?.release(); overview.terrain = undefined; }
    this.current = undefined;
  }

  hasField(height: WindHeight, reference: WindReference = 'agl'): boolean {
    return !!this.current && this.current.build.expiresAtMs > Date.now() && this.fields.has(windKey(height, reference));
  }

  /** Fast direct-mapped quantized field sampler (~220 m cells, zero heap allocation) for 60fps map rendering. */
  field(height: WindHeight, reference: WindReference = 'agl'): { sample(lat: number, lon: number): { u: number | null; v: number | null; status: number } } {
    const key = windKey(height, reference), cached = this.fields.get(key);
    if (cached) return cached.field;
    if (this.disposed) return { sample: () => ({ u: null, v: null, status: STATUS_UNAVAILABLE }) };
    if (this.fields.size >= 4) {
      const oldest = this.fields.keys().next().value!;
      this.fields.get(oldest)?.dispose(); this.fields.delete(oldest);
    }
    const lease = this.budget?.reserve('wind-sampler', WIND_FIELD_SAMPLER_BYTES, this.priority);
    if (this.budget && !lease) throw new WindCapacityError();
    let storage: { keys: Float64Array; uv: Float32Array; statuses: Uint8Array } | undefined;
    try { storage = { keys: new Float64Array(FIELD_SLOTS).fill(-1), uv: new Float32Array(FIELD_SLOTS * 2), statuses: new Uint8Array(FIELD_SLOTS) }; }
    catch (error) { lease?.release(); throw error; }
    const out = { u: null as number | null, v: null as number | null, status: STATUS_UNAVAILABLE };
    let gen = this.generation, cacheRev = this.cache.revision;
    const field = {
      sample: (lat: number, lon: number) => {
        if (!this.current || this.current.build.expiresAtMs <= Date.now()) {
          this.clearCurrent(); out.status = STATUS_UNAVAILABLE; out.u = out.v = null; return out;
        }
        if (!storage) {
          const sample = this.sampleRender(lat, lon, height, reference);
          out.status = statusCode(sample.status);
          out.u = sample.u; out.v = sample.v; return out;
        }
        const { keys, uv, statuses } = storage;
        if (gen !== this.generation || (this.current.seam && cacheRev !== this.cache.revision)) {
          keys.fill(-1); gen = this.generation; cacheRev = this.cache.revision;
        }
        const wrapped = normalizeLon(lon);
        const iy = Math.round((lat + 90) * 500), ix = Math.round((wrapped + 180) * 500);
        const tag = iy * 180_002 + ix, slot = ((Math.imul(iy, 2654435761) ^ Math.imul(ix, 2246822519)) >>> 0) & (FIELD_SLOTS - 1);
        if (keys[slot] === tag) {
          const st = statuses[slot]!;
          out.status = st; out.u = st === STATUS_VALID ? uv[slot * 2]! : null; out.v = st === STATUS_VALID ? uv[slot * 2 + 1]! : null;
          return out;
        }
        const s = this.sampleRender(lat, wrapped, height, reference), st = statusCode(s.status);
        keys[slot] = tag; statuses[slot] = st;
        uv[slot * 2] = s.u ?? 0; uv[slot * 2 + 1] = s.v ?? 0;
        out.status = st; out.u = s.u; out.v = s.v;
        return out;
      }
    };
    this.fields.set(key, { field, dispose: () => { storage = undefined; lease?.release(); } });
    return field;
  }

  protected overviewTasks(grid: Grid, overview: Overview, mode: number): WindChunkTask[] {
    const kind = `overview-${overview.stride}`, bytes = windOverviewLayout(grid, overview.stride).chunkBytes;
    return overview.tiles.map(tile => ({ kind, tile: overviewChunkId(mode, tile, overview.tileCount), bytes }));
  }

  /** Releases every loaded overview height outside `keep`, with its prepared grids, samplers, and unused overview terrain. */
  protected keepModes(keep: ReadonlySet<number>, kept: string, keepTerrain = false): void {
    const overview = this.current?.overview;
    if (!overview) return;
    if (!keepTerrain) {
      overview.terrainWanted = false;
      overview.terrain?.release();
      overview.terrain = undefined;
    }
    for (const mode of [...overview.modes.keys()]) {
      if (keep.has(mode)) continue;
      overview.modes.delete(mode);
      const first = mode * overview.tileCount, prefix = `${overview.root}/overview-${overview.stride}/`;
      for (const entry of [...this.transport.held]) {
        const tile = entry.url.startsWith(prefix) ? Number(entry.url.slice(prefix.length)) : -1;
        if (tile >= first && tile < first + overview.tileCount) this.transport.release(entry);
      }
    }
    this.prepared?.trim(kept);
    for (const [key, item] of this.fields) if (key !== kept) { item.dispose(); this.fields.delete(key); }
  }

  /** Bounds actually loaded. A padded request keeps the camera rectangle when the pad exceeds one view. */
  admitted: GeographicBounds | null = null;

  /**
   * Loads the view. A view too wide for native detail loads an overview level, which carries one
   * wind height per chunk: `height` picks the one fetched now, and `loadHeight` or `prepareAsync` fetches others on demand.
   * `overview` loads an overview level whatever the view's width.
   * `detailGrids` restricts native reads to the given sample positions. Only sample those positions.
   * A point-only load leaves `admitted` null. Overview fallback still covers `bounds`.
   */
  async load(request: WindViewRequest): Promise<'ready' | 'unavailable'> {
    const { signal } = request;
    this.controller?.abort(); this.clearCurrent(); this.admitted = null; this.horizonResources = undefined; this.prepared?.clear(); this.generation++;
    if (this.disposed) throw new Error('Wind source is disposed');
    const controller = new AbortController(); this.controller = controller;
    const previous = this.pending;
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    this.pending = previous.then(() => turn);
    const waiting = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      waiting.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const abort = () => { waiting.removeEventListener('abort', abort); reject(waiting.reason); };
        waiting.addEventListener('abort', abort, { once: true });
        if (waiting.aborted) abort();
        previous.then(() => { waiting.removeEventListener('abort', abort); resolve(); });
      });
      waiting.throwIfAborted();
      this.transport.releaseAll();
      this.active = controller;
      const abort = () => this.transport.releaseAll();
      waiting.addEventListener('abort', abort, { once: true });
      try { return await this.loadView(request, controller, waiting); }
      finally { waiting.removeEventListener('abort', abort); }
    } finally {
      if (this.active === controller) {
        this.active = undefined;
        if (this.disposed || controller.signal.aborted || !this.current) { this.horizonResources = undefined; this.transport.releaseAll(); }
      }
      release();
    }
  }

  private async loadView(request: WindViewRequest, controller: AbortController, baseSignal: AbortSignal): Promise<'ready' | 'unavailable'> {
    const { build, frame, bounds, finerThan, height = 'surface', reference = 'agl', overview: overviewOnly, detailGrids } = request;
    const core = detailGrids ? undefined : request.core;
    if (build.expiresAtMs <= Date.now() || Date.parse(build.manifest.expiresAt) !== build.expiresAtMs) return 'unavailable';
    if (this.cache.isBuildUnavailable(build.manifest.buildId)) return 'unavailable';
    if (!build.manifest.frames.slice(0, build.manifest.mapFrameCount ?? build.manifest.frames.length).some(item => item.id === frame)) return 'unavailable';
    const validExtent = (extent: GeographicBounds | undefined): extent is GeographicBounds => !!extent
      && extent.every(Number.isFinite) && extent[1] >= -90 && extent[3] <= 90 && extent[1] <= extent[3]
      && extent[0] >= -180 && extent[0] <= 180 && extent[2] >= -180 && extent[2] <= 180;
    if (!validExtent(bounds)) throw new RangeError('Invalid wind bounds');
    const native = build.manifest.surfaces.find(s => s.kind === 'native'), fine = build.manifest.surfaces.find(s => s.kind === 'fine');
    if (!native || !fine) return 'unavailable';
    baseSignal.throwIfAborted();
    const frameLayout = await loadWindFrame(this.transport, this.cache, { run: runRoot(this.baseUrl, build), frame, build, native: native.grid, fine: fine.grid, signal: baseSignal });
    if (!frameLayout) return 'unavailable';
    const { root, entry: descEntry, descriptor, windMask, fineMask, windBytes, fineBytes } = frameLayout;
    let box = bounds;
    const detailTiles = (grid: Grid, size: number, mask?: TileMask) => detailGrids
      ? tilesForSamples(grid, detailGrids, size, mask) : tilesForBounds(grid, bounds, size, 2, mask);
    let winds = detailTiles(native.grid, descriptor.tileSize, windMask);
    let fines = detailTiles(fine.grid, descriptor.fineTileSize, fineMask);
    const wind = new Map<number, PackedWindChunk>(), fineData = new Map<number, DataView>();
    let capacityResource: 'numeric' | 'preparation' | null = null;
    // One cache scan per synchronous admission pass; the pass after a failed fetch scans again.
    let cost = this.cache.horizonScan(root);
    const horizonCost = (tasks: WindChunkTask[]) => {
      const result = cost(tasks, this.options.horizon ?? 1);
      if (!result.fits) capacityResource = result.resource;
      return result.fits ? result.remaining : Infinity;
    };

    const extents = () => {
      const list: GeographicBounds[] = [];
      const add = (extent: GeographicBounds | undefined) => {
        if (!validExtent(extent) || list.some(item => item.every((value, index) => value === extent[index]))) return;
        list.push(extent);
      };
      add(bounds);
      if (validExtent(core) && bounds[0] <= bounds[2] && core[0] <= core[2]) {
        const reduced: GeographicBounds = [(bounds[0] + core[0]) / 2, (bounds[1] + core[1]) / 2, (bounds[2] + core[2]) / 2, (bounds[3] + core[3]) / 2];
        if (core[0] >= reduced[0] && core[1] >= reduced[1] && core[2] <= reduced[2] && core[3] <= reduced[3]) add(reduced);
      }
      add(core);
      return list;
    };
    // A height the overview does not carry still loads the view; sampling it reports unavailable.
    const rawMode = overviewMode(height, reference), loadModes = rawMode < 0 ? [0] : overviewModes(height, reference);
    const selectOverview = () => {
      let selected: { overview: Overview; tasks: WindChunkTask[]; bounds: GeographicBounds } | undefined;
      let partial: typeof selected;
      const levels = [...(descriptor.overview ?? [])].filter(level => finerThan === undefined || level.stride < finerThan).sort((a, b) => a.stride - b.stride);
      for (const level of levels) {
        const layout = windOverviewLayout(native.grid, level.stride);
        let horizonChoice: typeof selected, partialChoice: typeof selected;
        for (const extent of extents()) {
          const tiles = tilesForBounds(native.grid, extent, WIND_OVERVIEW_TILE_SIZE * level.stride, level.stride * 2);
          if (!tiles || tiles.length * layout.chunkBytes > DETAIL_MAX_BYTES) continue;
          const overview: Overview = { stride: level.stride, width: layout.width, height: layout.height, tilesAcross: Math.ceil(layout.width / WIND_OVERVIEW_TILE_SIZE), tileCount: layout.tiles, tiles, root,
            modes: new Map(loadModes.map(mode => [mode, new Map<number, DataView>()])), loading: new Map<number, Promise<void>>() };
          const tasks = loadModes.flatMap(mode => this.overviewTasks(native.grid, overview, mode));
          const candidate = { overview, tasks, bounds: extent };
          const single = cost(tasks, 1);
          const incoming = tasks.reduce((sum, task) => sum + task.bytes, 0);
          const response = Math.min(incoming, Math.max(0, single.remaining));
          const full = cost(tasks, this.options.horizon ?? 1, response);
          const partialPlan = response === 0 ? single : cost(tasks, 1, response);
          if (full.fits) horizonChoice ??= candidate;
          else if (partialPlan.fits) partialChoice ??= candidate;
          else capacityResource = partialPlan.resource ?? full.resource ?? capacityResource;
        }
        if (horizonChoice) { selected = horizonChoice; break; }
        partial ??= partialChoice;
      }
      const chosen = selected ?? partial;
      if (chosen) box = chosen.bounds;
      return chosen;
    };

    const fetchTasks = async (tasks: WindChunkTask[], targetOverview?: Overview, pack: 'rows' | 'stack' = 'rows') => {
      const decode = (kind: string, bytes: Uint8Array) => {
        const measure = this.onDecode;
        const start = measure ? performance.now() : 0;
        const chunk = validateChunk(kind, bytes, descriptor.tileSize, descriptor.levels, !!targetOverview);
        measure?.(start);
        return chunk;
      };
      // Native detail needs every chunk, so a view past what the device holds falls back to the overview, which draws what it has.
      for (const chunk of await this.transport.fetchChunks(root, build.expiresAtMs, tasks, baseSignal, decode, !!targetOverview, !build.fromDevice && pack, cost)) {
        if (!targetOverview && chunk.kind !== 'fine') wind.set(chunk.tile, chunk.decoded as PackedWindChunk);
        else if (targetOverview) {
          const mode = Math.floor(chunk.tile / targetOverview.tileCount);
          let tiles = targetOverview.modes.get(mode);
          if (!tiles) targetOverview.modes.set(mode, tiles = new Map());
          tiles.set(chunk.tile % targetOverview.tileCount, chunk.decoded as DataView);
        } else fineData.set(chunk.tile, chunk.decoded as DataView);
      }
    };

    let selected: ReturnType<typeof selectOverview>, compact = false, coreNarrowed = false;
    const detailBudget = descriptor.overview?.length ? DETAIL_MAX_BYTES : SINGLE_VIEW_MAX_BYTES;
    const admits = (windTiles: number[] | null, fineTiles: number[] | null) => !!windTiles && !!fineTiles
      && windTiles.length + fineTiles.length <= MAX_CHUNKS && windBytes <= WIND_CHUNK_LIMIT
      && windTiles.length * windBytes + fineTiles.length * fineBytes <= detailBudget
      && (!this.options.overviewForHorizon || Number.isFinite(horizonCost([...windTiles.map(tile => ({ kind: 'wind', tile, bytes: windBytes })), ...fineTiles.map(tile => ({ kind: 'fine', tile, bytes: fineBytes }))])));
    if (!admits(winds, fines) && validExtent(core)) {
      const coreWinds = tilesForBounds(native.grid, core, descriptor.tileSize, 2, windMask);
      const coreFines = tilesForBounds(fine.grid, core, descriptor.fineTileSize, 2, fineMask);
      if (admits(coreWinds, coreFines)) { box = core; winds = coreWinds; fines = coreFines; coreNarrowed = true; }
    }
    if ((!overviewOnly || !descriptor.overview?.length) && winds && fines && admits(winds, fines)) {
      // Preserve admission and the pan margin. On a linear grid the furthest bilinear donor is one cell away.
      if (core && !coreNarrowed && !build.fromDevice && height === 'surface' && native.grid.kind === 'regular-latlon'
        && !native.grid.wrapLongitude && bounds[0] < bounds[2] && bounds[0] > -180 && bounds[2] < 180) {
        winds = tilesForBounds(native.grid, bounds, descriptor.tileSize, 1, windMask) ?? winds;
      }
      const quarters = new Map<number, string>();
      const inner = request.stack?.withLift && request.windBounds;
      if (inner && validExtent(inner) && bounds[0] <= inner[0] && inner[0] < inner[2] && inner[2] <= bounds[2]
        && bounds[1] <= inner[1] && inner[3] <= bounds[3] && native.grid.kind === 'regular-latlon' && !native.grid.wrapLongitude) {
        // The full extent still determines admission. Keep every bilinear donor within one cell of the inner bounds.
        const columns = tileCellsForBounds(native.grid, inner, descriptor.tileSize, 1, windMask, MAX_CHUNKS, quarters);
        if (columns) {
          winds = columns.map(c => c.slot);
          box = inner;
        }
      }
      // Decide resolution and extent with the ordinary columns first. Only the flat map opts
      // in. A TOL projection is specific to this frame's native lift and cloud-base brackets.
      const projected = request.compact && !build.fromDevice && !core && !detailGrids && !this.cache.fullWindOnly && height === 'surface';
      const surface = !request.stack;
      compact = !!projected && (surface || !!request.stack?.withLift && !!topWindRatio(native.grid, fine.grid));
      const tops = compact && surface && this.cache.retainedTops(root);
      const column = (tile: number): WindChunkTask => {
        const ready = (kind: string) => this.cache.hasReady(frameChunkPath(root, kind, tile), windBytes);
        if (!compact || ready('wind')) return { kind: 'wind', tile, bytes: windBytes };
        // TOL always includes the original surface. A surface tile never supplies a height.
        const clip = quarters.get(tile);
        const kind = tops ? tops.get(tile) : clip && !ready(WIND_TOL) ? `${WIND_TOL}-${clip}` : WIND_TOL;
        if (kind) return { kind, tile, bytes: windBytes, sourceBytes: windBytes + fineBytes };
        return { kind: WIND_SURFACE, tile, bytes: WIND_HEADER_BYTES + descriptor.tileSize ** 2 * WIND_VECTOR_BYTES, sourceBytes: windBytes };
      };
      const detailTasks = [...winds.map(column), ...fines.map(tile => ({ kind: 'fine', tile, bytes: fineBytes }))];
      this.horizonResources = { root, tasks: detailTasks };
      try {
        await fetchTasks(detailTasks);
      } catch (error) {
        for (const entry of [...this.transport.held]) if (entry !== descEntry) this.transport.release(entry);
        if (compact && error instanceof UnsupportedProjection && !baseSignal.aborted) {
          this.cache.fullWindOnly = true;
          this.transport.releaseAll();
          return this.loadView(request, controller, baseSignal);
        }
        compact = false;
        wind.clear(); fineData.clear();
        const eligible = !baseSignal.aborted && ((this.options.overviewForHorizon && error instanceof WindCapacityError) || (error instanceof Error && error.message === 'Numeric chunk missing') || Boolean(build.fromDevice));
        if (eligible) cost = this.cache.horizonScan(root);
        selected = eligible ? selectOverview() : undefined;
        if (!selected) { controller.abort(); throw error; }
      }
    } else {
      selected = selectOverview();
      if (!selected) { if (capacityResource) throw new WindCapacityError(undefined, capacityResource); return 'unavailable'; }
    }

    const overview = selected?.overview;
    const hasOverviewTerrain = Boolean(descriptor.fields?.some(item => item.layer === OVERVIEW_TERRAIN_FIELD));
    if (selected && overview) {
      this.horizonResources = { root, tasks: selected.tasks };
      // Choose the resolution with exactly the same surface request. All other modes are independent
      // once that choice is made. Keep surface, height and lift missing-tile checks separate.
      const { stack } = request;
      const more = (heights: readonly WindHeight[], pack: 'rows' | 'stack') => {
        // A saved area may lack a whole mode. Mark it loaded only when one of its tiles arrives.
        const modes = new Set(heights.map(height => overviewMode(height)));
        const tasks = [...modes].flatMap(mode => mode < 0 || overview.modes.has(mode) ? [] : this.overviewTasks(native.grid, overview, mode));
        return tasks.length && fetchTasks(tasks, overview, pack);
      };
      try {
        await Promise.all([
          fetchTasks(selected.tasks, overview),
          stack && more(stack.heights, 'stack'),
          stack?.withLift && more(['lift', 'surface'], 'rows'),
          stack?.withGround && hasOverviewTerrain && this.readTerrain({ build, bounds: box, native: native.grid }, overview, baseSignal, this.priority)
        ]);
        baseSignal.throwIfAborted();
      } catch (error) { controller.abort(); overview.terrain?.release(); throw error; }
    }

    baseSignal.throwIfAborted();
    if (this.controller !== controller || build.expiresAtMs <= Date.now()) { overview?.terrain?.release(); return 'unavailable'; }
    let seam: SeamOverviewState | undefined;
    if (coreNarrowed && !overview && descriptor.overview?.length) {
      const levels = [...descriptor.overview].sort((a, b) => a.stride - b.stride).flatMap(level => {
        const layout = windOverviewLayout(native.grid, level.stride);
        const coreTiles = tilesForBounds(native.grid, box, WIND_OVERVIEW_TILE_SIZE * level.stride, level.stride * 2);
        if (!coreTiles?.length) return [];
        return [{ stride: level.stride, width: layout.width, height: layout.height, tilesAcross: Math.ceil(layout.width / WIND_OVERVIEW_TILE_SIZE), tileCount: layout.tiles, chunkBytes: layout.chunkBytes, coreTiles }];
      });
      if (levels.length) seam = { root, outerBounds: bounds, levels };
    }
    this.generation++;
    this.admitted = detailGrids && !overview ? null : box;
    this.current = { compact, build, hasOverviewTerrain, bounds: box, tileSize: descriptor.tileSize, fineTileSize: descriptor.fineTileSize, native: native.grid, fineGrid: fine.grid, nativeGeometry: prepareGridGeometry(native.grid), fineGeometry: prepareGridGeometry(fine.grid), wind, fine: fineData, windMask, fineMask, overview, seam };
    return 'ready';
  }

  /** Local DEM or overview terrain elevation (m MSL) at `(lat, lon)` when already resident in memory, else null. */
  groundAt(lat: number, lon: number): number | null {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) return null;
    if (!withinGeographicBounds(lat, lon, current.bounds) || !withinGeographicBounds(lat, lon, current.build.manifest.descriptors.bounds)) return null;
    if (current.overview) {
      return current.overview.terrain ? sampleFieldMosaic(current.overview.terrain, current.native, current.nativeGeometry, lat, lon) : null;
    }
    const finePlan = samplingPlan(current.fineGrid, current.fineGeometry, lat, lon, 1);
    if (!finePlan) return null;
    let nearest = 0, nearestOutput = 0;
    for (let i = 0; i < finePlan.contributors.length; i++) {
      const item = finePlan.contributors[i]!, best = finePlan.contributors[nearest]!, size = current.fineTileSize;
      const slot = windSlot(current.fineGrid, size, current.fineMask, item);
      let packed = STATUS_OUTSIDE, val = 0;
      if (slot >= 0) {
        const view = current.fine.get(slot);
        if (!view) return null;
        const pos = fineCellOffset(item);
        packed = view.getUint8(pos + FINE_CELL.packed);
        val = view.getInt16(pos + FINE_CELL.terrain, true);
      }
      values[i] = val; flags[i] = packed & STATUS_MASK;
      if (i === 0 || nearerContributor(item.weight, item.row, item.column, best.weight, best.row, best.column)) { nearest = i; nearestOutput = packed & FINE_CELL_OUTPUT; }
    }
    if (!nearestOutput) return null;
    const selected = targetHeight(finePlan, 0, 'agl');
    return selected.status === STATUS_VALID ? selected.value : null;
  }

  sample(lat: number, lon: number, height: WindHeight, reference: WindReference = 'agl'): WindSample {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) { this.clearCurrent(); return empty('unavailable'); }
    if (!withinGeographicBounds(lat, lon, current.bounds) || !withinGeographicBounds(lat, lon, current.build.manifest.descriptors.bounds)) return empty('outside');
    if (current.overview) return this.sampleOverview(current, lat, lon, height, reference);
    const windPlan = samplingPlan(current.native, current.nativeGeometry, lat, lon, 0), finePlan = samplingPlan(current.fineGrid, current.fineGeometry, lat, lon, 1);
    if (!windPlan || !finePlan) return empty('outside');
    let nearest = 0, nearestOutput = 0;
    for (let i = 0; i < finePlan.contributors.length; i++) {
      const item = finePlan.contributors[i]!, best = finePlan.contributors[nearest]!, size = current.fineTileSize;
      const slot = windSlot(current.fineGrid, size, current.fineMask, item);
      let packed = STATUS_OUTSIDE, liftFlags = STATUS_OUTSIDE, val = 0;
      if (slot >= 0) {
        const view = current.fine.get(slot);
        if (!view) return empty('unavailable');
        const pos = fineCellOffset(item);
        packed = view.getUint8(pos + FINE_CELL.packed); liftFlags = view.getUint8(pos + FINE_CELL.mslFlags);
        val = height === 'lift' ? decodeLift(view.getUint16(pos + FINE_CELL.liftMsl, true)) : view.getInt16(pos + FINE_CELL.terrain, true);
      }
      values[i] = val;
      flags[i] = height === 'lift' ? liftFlags : packed & STATUS_MASK;
      if (i === 0 || nearerContributor(item.weight, item.row, item.column, best.weight, best.row, best.column)) { nearest = i; nearestOutput = packed & FINE_CELL_OUTPUT; }
    }
    if (!nearestOutput) return empty('outside');
    let target: number | 'surface' = 'surface', surface = false;
    if (height !== 'surface') {
      const selected = targetHeight(finePlan, height, reference);
      if (height === 'lift' && selected.status === STATUS_NO_LIFT) surface = true;
      else if (selected.status !== STATUS_VALID || selected.value === null) return emptyStatus(selected.status);
      else target = selected.value;
    }
    chunks.length = windPlan.contributors.length;
    for (let i = 0; i < windPlan.contributors.length; i++) {
      const item = windPlan.contributors[i]!, size = current.tileSize;
      const slot = windSlot(current.native, size, current.windMask, item);
      if (slot < 0) { chunks[i] = OUTSIDE_WIND; offsets[i] = 0; continue; }
      chunks[i] = current.wind.get(slot);
      offsets[i] = (item.row % size) * size + item.column % size;
      if (!chunks[i]) { chunks.length = 0; return empty('unavailable'); }
    }
    offsets.length = chunks.length;
    const result = samplePackedWindColumns(windPlan, chunks, offsets, target, reference === 'msl' && typeof height === 'number' ? STATUS_NO_LIFT : STATUS_UNAVAILABLE);
    chunks.length = 0;
    if (result.status === STATUS_VALID) return surface ? { status: 'valid', u: result.u, v: result.v, surface: true } : { status: 'valid', u: result.u, v: result.v };
    return emptyStatus(result.status);
  }

  /**
   * Visual-only sampler for `field()` and prepared particle grids. Feathers the core-box detail
   * boundary smoothly into live cached overview wind without retaining overview buffers, while
   * leaving numeric `sample()` untouched.
   */
  protected sampleRender(lat: number, lon: number, height: WindHeight, reference: WindReference = 'agl'): WindSample {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) { this.clearCurrent(); return empty('unavailable'); }
    const seam = current.seam;
    if (!seam) return this.sample(lat, lon, height, reference);
    const mode = overviewMode(height, reference);
    if (mode < 0) return this.sample(lat, lon, height, reference);
    const weight = coreFeatherWeight(lat, lon, current.bounds);
    if (weight >= 1) return this.sample(lat, lon, height, reference);
    const now = Date.now(), level = this.findLiveSeamLevel(current, seam, mode, now);
    if (!level) return this.sample(lat, lon, height, reference);
    if (!withinGeographicBounds(lat, lon, current.build.manifest.descriptors.bounds)) return empty('outside');
    const size = WIND_OVERVIEW_TILE_SIZE;
    const tileAt = (r: number, c: number) => this.peekOverviewTile(current, seam.root, level, mode, Math.floor(r / size) * level.tilesAcross + Math.floor(c / size), now);
    const surfaceAt = height === 'lift' ? (r: number, c: number) => this.peekOverviewTile(current, seam.root, level, 0, Math.floor(r / size) * level.tilesAcross + Math.floor(c / size), now) : undefined;
    if (!withinGeographicBounds(lat, lon, current.bounds)) {
      if (!withinGeographicBounds(lat, lon, seam.outerBounds)) return empty('outside');
      const over = this.sampleOverviewAt(current, level, tileAt, lat, lon, surfaceAt);
      return over.status === 'valid' ? over : empty('outside');
    }
    const detail = this.sample(lat, lon, height, reference);
    // Surface wind standing in for top of lift is not blended into the overview's top of lift.
    if (detail.surface || detail.status === 'no-lift' || detail.status === 'outside') return detail;
    const over = this.sampleOverviewAt(current, level, tileAt, lat, lon, surfaceAt);
    if (detail.status !== 'valid' || detail.u === null || detail.v === null) {
      return over.status === 'valid' ? over : detail;
    }
    if (over.status !== 'valid' || over.surface || over.u === null || over.v === null) return detail;
    if (weight <= 0) return over;
    const inv = 1 - weight;
    return { status: 'valid', u: detail.u * weight + over.u * inv, v: detail.v * weight + over.v * inv };
  }

  private peekOverviewTile(current: NonNullable<WindSampler['current']>, root: string, level: SeamOverviewLevel, mode: number, tile: number, now: number): DataView | undefined {
    const entry = this.cache.peekReady(frameChunkPath(root, `overview-${level.stride}`, overviewChunkId(mode, tile, level.tileCount)), level.chunkBytes, now);
    if (!entry) return undefined;
    if (entry.decoded instanceof DataView) return entry.decoded;
    try {
      const view = validateChunk(`overview-${level.stride}`, entry.bytes, current.tileSize, 0, true) as DataView;
      entry.decoded = view;
      return view;
    } catch { return undefined; }
  }

  private findLiveSeamLevel(current: NonNullable<WindSampler['current']>, seam: SeamOverviewState, mode: number, now: number): SeamOverviewLevel | null {
    for (const level of seam.levels) {
      let complete = true;
      for (const tile of level.coreTiles) {
        if (!this.peekOverviewTile(current, seam.root, level, mode, tile, now)) { complete = false; break; }
      }
      if (complete) return level;
    }
    return null;
  }

  private sampleOverview(current: NonNullable<WindSampler['current']>, lat: number, lon: number, height: WindHeight, reference: WindReference = 'agl'): WindSample {
    const overview = current.overview!, mode = overviewMode(height, reference);
    if (mode < 0) return empty('unavailable');
    const data = overview.modes.get(mode), surface = height === 'lift' ? overview.modes.get(0) : undefined;
    if (!data) return empty('unavailable');
    const size = WIND_OVERVIEW_TILE_SIZE, at = (tiles: Map<number, DataView>) => (r: number, c: number) => tiles.get(Math.floor(r / size) * overview.tilesAcross + Math.floor(c / size));
    return this.sampleOverviewAt(current, overview, at(data), lat, lon, surface && at(surface));
  }

  /** `surfaceAt`, given for top of lift, reads surface wind where the owner cell has no lift. */
  private sampleOverviewAt(current: NonNullable<WindSampler['current']>, spec: { stride: number; width: number; height: number }, tileAt: (row: number, column: number) => DataView | undefined, lat: number, lon: number, surfaceAt?: (row: number, column: number) => DataView | undefined): WindSample {
    const { stride, width, height: rows } = spec, point = current.nativeGeometry.geographicToGrid(lat, lon);
    if (!point || point.x < 0 || point.y < 0 || (!current.native.wrapLongitude && point.x > current.native.width - 1) || point.y > current.native.height - 1) return empty('outside');
    const size = WIND_OVERVIEW_TILE_SIZE, ox = current.native.wrapLongitude ? Math.floor((point.x + 0.5) / stride) % width : Math.min(width - 1, Math.floor((point.x + 0.5) / stride)), oy = Math.min(rows - 1, Math.floor((point.y + 0.5) / stride));
    const owner = tileAt(oy, ox);
    if (!owner) return empty('unavailable');
    const cell = (oy % size) * size + ox % size, status = overviewStatus(owner, cell);
    if (status === STATUS_NO_LIFT && surfaceAt) {
      const sample = this.sampleOverviewAt(current, spec, surfaceAt, lat, lon);
      return sample.status === 'valid' ? { ...sample, surface: true } : sample;
    }
    if (status !== STATUS_VALID) return emptyStatus(status);
    const x = overviewCoordinate(point.x, current.native.width, stride, current.native.wrapLongitude), y = overviewCoordinate(point.y, current.native.height, stride), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    let u = 0, v = 0;
    for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
      const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
      if (!weight) continue;
      const column = current.native.wrapLongitude ? ((x0 + dx) % width + width) % width : Math.max(0, Math.min(width - 1, x0 + dx)), row = Math.max(0, Math.min(rows - 1, y0 + dy));
      const donor = tileAt(row, column), pos = (row % size) * size + column % size;
      if (!donor || overviewStatus(donor, pos) !== STATUS_VALID) return { status: 'valid', u: overviewU(owner, cell), v: overviewV(owner, cell) };
      u += overviewU(donor, pos) * weight; v += overviewV(donor, pos) * weight;
    }
    return { status: 'valid', u, v };
  }

  /**
   * Fetches the overview chunks of `height` for the loaded tiles. Resolves at once for native
   * detail, which holds every level, and for a height already loaded.
   */
  async loadHeight(height: WindHeight, signal?: AbortSignal, evict = true, reference: WindReference = 'agl'): Promise<void> {
    const current = this.current, overview = current?.overview, controller = this.controller;
    if (!current || !overview || !controller) return;
    const mode = overviewMode(height, reference), wKey = windKey(height, reference);
    if (mode < 0) return;
    if (evict) overview.wanted = mode;
    const modes = overviewModes(height, reference), keep = new Set(modes);
    const pending = modes.map(each => this.loadMode(current, overview, controller, each, evict && mode, keep, wKey)).filter(item => item !== undefined);
    if (!pending.length) return;
    // Top of lift samples its no-lift cells again once surface arrives too.
    const loading = pending.length === 1 && modes.length === 1 ? pending[0]! : Promise.all(pending).then(() => {
      if (this.current === current) { this.fields.get(wKey)?.dispose(); this.fields.delete(wKey); }
    });
    return waitForWind(loading, signal);
  }

  /**
   * Fetches one overview mode, shared with callers already fetching it; undefined once loaded. When `wanted` is the
   * mode asked for last, a full budget gives back the modes outside `keep` and asks once more.
   */
  private loadMode(current: NonNullable<WindSampler['current']>, overview: Overview, controller: AbortController, mode: number, wanted: number | false, keep: ReadonlySet<number>, wKey: string): Promise<void> | undefined {
    if (overview.modes.has(mode)) return undefined;
    let loading = overview.loading.get(mode);
    if (loading) return loading;
    const tasks = this.overviewTasks(current.native, overview, mode);
    const fetch = () => this.transport.fetchChunks(overview.root, current.build.expiresAtMs, tasks, controller.signal, (kind, bytes) => validateChunk(kind, bytes, current.tileSize, 0, true), true, !current.build.fromDevice && 'rows');
    loading = fetch().catch(error => {
      // A full budget still holds the heights this one replaces: give them back and ask once more.
      // Only the height asked for last may do that: an older fetch still in flight must not evict the one in use.
      if (wanted === false || !(error instanceof WindCapacityError) || this.current !== current || overview.modes.size === 0 || overview.wanted !== wanted) throw error;
      this.keepModes(keep, wKey); this.cache.evictUnreferenced();
      return fetch();
    }).then(chunks => {
      if (this.current !== current) return;
      overview.modes.set(mode, new Map(chunks.map(chunk => [chunk.tile - mode * overview.tileCount, chunk.decoded as DataView])));
      // A sampler made before the chunks arrived has cached unavailable cells.
      this.fields.get(wKey)?.dispose(); this.fields.delete(wKey);
    }).finally(() => { overview.loading.delete(mode); });
    overview.loading.set(mode, loading);
    loading.catch(() => {});
    return loading;
  }

  /** Hold several published AGL heights together, packing their missing overview tiles into bounded requests. */
  async loadHeights(heights: readonly number[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const current = this.current, overview = current?.overview, controller = this.controller;
    if (!current || !overview || !controller) return;
    const modes = new Map<number, string>();
    for (const height of heights) {
      const mode = overviewMode(height, 'agl');
      if (mode >= 0 && !overview.modes.has(mode)) modes.set(mode, windKey(height));
    }
    if (!modes.size) return;
    const tasks = [...modes.keys()].flatMap(mode => this.overviewTasks(current.native, overview, mode));
    // A cancelled stack may overlap a single-height read. Each owns its claims until the stack completes.
    const reader = new WindTransport(this.cache, this.budget, this.options, this.priority);
    const stop = this.transport.onPromote(() => reader.setPriority('foreground'));
    try {
      const chunks = await reader.fetchChunks(overview.root, current.build.expiresAtMs, tasks,
        AbortSignal.any([controller.signal, signal]), (kind, bytes) => validateChunk(kind, bytes, current.tileSize, 0, true), true, !current.build.fromDevice && 'stack');
      signal.throwIfAborted();
      if (this.current !== current) return;
      reader.transferTo(this.transport);
      for (const { tile, decoded } of chunks) {
        const mode = Math.floor(tile / overview.tileCount);
        let tiles = overview.modes.get(mode);
        if (!tiles) {
          overview.modes.set(mode, tiles = new Map());
          const key = modes.get(mode)!;
          this.fields.get(key)?.dispose(); this.fields.delete(key);
        }
        tiles.set(tile % overview.tileCount, decoded as DataView);
      }
    } finally { stop(); reader.releaseAll(); }
  }

  /** Load coarse terrain for `groundAt`; callers that need it for the visible wind can request foreground priority. */
  async warmTerrain(signal?: AbortSignal, priority: RequestPriority = 'background'): Promise<void> {
    const current = this.current, overview = current?.overview, controller = this.controller;
    if (!current || !overview || !controller || !current.hasOverviewTerrain) return;
    overview.terrainWanted = true;
    if (overview.terrain) return;
    if (!overview.terrainLoading) {
      overview.terrainLoading = this.readTerrain(current, overview, controller.signal, priority).finally(() => { overview.terrainLoading = undefined; });
      overview.terrainLoading.catch(() => {});
    }
    return waitForWind(overview.terrainLoading, signal);
  }

  private async readTerrain(current: { build: PinnedBuild; bounds: GeographicBounds; native: Grid }, overview: Overview, signal: AbortSignal, priority: RequestPriority): Promise<void> {
    const fields = new FieldMapSource({ ...this.options, baseUrl: this.baseUrl, cache: this.cache, budget: this.budget });
    try {
      const cellM = fineCellMetres(current.native);
      const mosaic = await fields.load({ build: current.build, frame: overview.root.split('/').at(-1)!, bounds: current.bounds, layer: OVERVIEW_TERRAIN_FIELD, metresPerPixel: Math.max(1, cellM * overview.stride / 2), priority, onPromote: this.options.onPromote, signal });
      if (mosaic === 'unavailable') return;
      if (!signal.aborted && overview.terrainWanted !== false && !overview.terrain) overview.terrain = mosaic;
      else mosaic.release();
    } finally { fields.dispose(); }
  }

  /** Whether sampling `height` needs no further fetch: always for native detail, per loaded mode for an overview. */
  hasHeight(height: WindHeight, reference: WindReference = 'agl'): boolean {
    const current = this.current, overview = current?.overview;
    if (!current) return false;
    if (!overview) return true;
    const modes = overviewModes(height, reference);
    return modes.length > 0 && modes.every(mode => overview.modes.has(mode));
  }

  dispose(): void {
    this.disposed = true; this.controller?.abort(); this.clearCurrent(); this.horizonResources = undefined; this.prepared?.clear(); this.generation++;
    for (const entry of this.fields.values()) entry.dispose();
    this.fields.clear();
    if (!this.active) this.transport.releaseAll();
  }
}

/** The particle map prepares and warms display grids in addition to sampling the loaded view. */
export class WindDataSource extends WindSampler {
  // The selected hour keeps the grid on screen and four warmed next to it; other hours four.
  protected override readonly prepared = new WindPreparedGrids(this.budget, () => this.transport.foreground ? 5 : 4);

  constructor(baseUrl: string, options: WindSourceOptions = {}) {
    super(baseUrl, options);
    const measure = options.onDecode;
    if (measure) this.onDecode = start => measure(this, start);
  }

  /**
   * Quantized rendered lattice for the admitted extent. Sampling runs against the scientific
   * sampler once per retained frame; selection only uploads the returned bytes.
   */
  hasPrepared(height: WindHeight, size = DEFAULT_PREPARED_GRID_SIZE, reference: WindReference = 'agl'): boolean {
    return !!this.current && this.current.build.expiresAtMs > Date.now() && this.prepared.has(`${this.generation}:${windKey(height, reference)}:${size}`);
  }

  prepare(height: WindHeight, size = DEFAULT_PREPARED_GRID_SIZE, reference: WindReference = 'agl'): WindPreparedGrid | null {
    this.aimHorizon(height, reference);
    const task = this.beginPreparation(height, size, reference);
    return task && 'step' in task ? finishPreparation(task) : task;
  }

  /** Yield between small row batches; a new preparation, load or disposal cancels unfinished work. */
  async prepareAsync(height: WindHeight, options: WindPreparationOptions = {}): Promise<WindPreparedGrid | null> {
    const reference = options.reference ?? 'agl';
    options.signal?.throwIfAborted();
    // Native detail and a loaded overview height start sampling in this turn.
    if (!this.hasHeight(height, reference) && this.canLoadOverviewHeight(height, reference)) {
      await this.loadHeight(height, options.signal, true, reference);
      options.signal?.throwIfAborted();
    }
    this.aimHorizon(height, reference);
    const task = this.beginPreparation(height, options.size ?? DEFAULT_PREPARED_GRID_SIZE, reference);
    // An overview on a regular lat/lon grid fills in a few milliseconds; projected and detail grids yield between slices.
    const whole = !!this.current?.overview && this.current.native.kind === 'regular-latlon';
    return task && 'step' in task ? (whole ? finishPreparation(task) : finishPreparationSliced(task, options.signal)) : task;
  }

  /** Marks the prepared grids of `heights` as just used, so warming the rest of them evicts other heights first. */
  keepHeights(heights: readonly WindHeight[], reference: WindReference = 'agl'): void {
    for (const height of heights) this.prepared.touch(`${this.generation}:${windKey(height, reference)}:${DEFAULT_PREPARED_GRID_SIZE}`);
  }

  private canLoadOverviewHeight(height: WindHeight, reference: WindReference): boolean {
    return !!this.current?.overview && overviewMode(height, reference) >= 0;
  }

  /**
   * Readies `height` ahead of a switch without touching the height in use. Zoomed out, its overview chunks are
   * fetched at background priority into the shared cache and released at once, so a later `loadHeight` needs no
   * request and nothing stays pinned. Zoomed in, every height is loaded: its grid is prepared at background
   * priority when this source has no other preparation running. Capacity or abort just stops it.
   */
  async warmHeight(height: WindHeight, signal: AbortSignal, reference: WindReference = 'agl'): Promise<void> {
    const current = this.current, overview = current?.overview, mode = overviewMode(height, reference);
    if (!current || signal.aborted || mode < 0 && !!overview) return;
    try {
      if (overview) {
        const tasks = overviewModes(height, reference).filter(each => !overview.modes.has(each) && !overview.loading.has(each))
          .flatMap(each => this.overviewTasks(current.native, overview, each));
        if (!tasks.length) return;
        // Its own background transport: background lanes and request priority, and nothing held once it returns.
        const transport = new WindTransport(this.cache, this.budget, this.options, 'background');
        try { await transport.fetchChunks(overview.root, current.build.expiresAtMs, tasks, signal, (kind, bytes) => validateChunk(kind, bytes, current.tileSize, 0, true), true); }
        finally { transport.releaseAll(); }
        return;
      }
      if (this.hasPrepared(height, DEFAULT_PREPARED_GRID_SIZE, reference) || this.prepared.busy) return;
      const generation = this.generation, wKey = windKey(height, reference);
      const task = this.prepared.begin(`${generation}:${wKey}:${DEFAULT_PREPARED_GRID_SIZE}`, height, DEFAULT_PREPARED_GRID_SIZE, current.bounds, 'background', (lat, lon) => this.sampleRender(lat, lon, height, reference),
        () => this.current === current && this.generation === generation && current.build.expiresAtMs > Date.now(), undefined, wKey);
      if ('step' in task) await finishPreparationSliced(task, signal);
    } catch { /* Warming is best effort: a capacity limit, failure or abort leaves the switch to load as before. */ }
  }

  /** Reclaim historical heights while retaining the active height (and optional companion overview height) across the timeline. */
  trimHeights(height: WindHeight, retain?: WindHeight, reference: WindReference = 'agl', retainReference: WindReference = 'agl', keepTerrain = false): void {
    const current = this.current, wKey = windKey(height, reference);
    this.prepared.trim(wKey);
    for (const [key, item] of this.fields) if (key !== wKey) { item.dispose(); this.fields.delete(key); }
    if (!current?.overview) return;
    const extra = retain !== undefined ? overviewMode(retain, retainReference) : -1;
    // Other heights' overview chunks go back to the cache, unless `height` itself is not loaded yet.
    const keep = overviewMode(height, reference);
    if (current.overview.modes.has(keep)) {
      const keepSet = new Set(overviewModes(height, reference));
      if (extra >= 0) keepSet.add(extra);
      this.keepModes(keepSet, wKey, keepTerrain);
      this.aimHorizon(height, reference);
    } else if (!keepTerrain) {
      current.overview.terrainWanted = false;
      current.overview.terrain?.release();
      current.overview.terrain = undefined;
    }
  }

  /** The horizon estimate follows the overview height in use. */
  private aimHorizon(height: WindHeight, reference: WindReference = 'agl'): void {
    const current = this.current, overview = current?.overview, mode = overviewMode(height, reference);
    if (!current || !overview || mode < 0 || !overview.modes.has(mode)) return;
    overview.wanted = mode;
    this.horizonResources = { root: overview.root, tasks: overviewModes(height, reference).flatMap(each => this.overviewTasks(current.native, overview, each)) };
  }

  private beginPreparation(height: WindHeight, size: number, reference: WindReference = 'agl'): WindPreparedGrid | WindPreparationTask | null {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) return null;
    if (!Number.isSafeInteger(size) || size < 1 || size > 1024) throw new RangeError('Invalid wind preparation size');
    if (height !== 'surface' && height !== 'lift' && (!Number.isFinite(height) || height < 0)) throw new RangeError('Invalid AGL height');
    // An overview height still to be fetched has nothing to sample yet; `prepareAsync` fetches it first.
    if (this.canLoadOverviewHeight(height, reference) && !this.hasHeight(height, reference)) return null;
    const generation = this.generation, wKey = windKey(height, reference);
    return this.prepared.begin(`${generation}:${wKey}:${size}`, height, size, current.bounds, this.priority, (lat, lon) => this.sampleRender(lat, lon, height, reference),
      () => this.current === current && this.generation === generation && current.build.expiresAtMs > Date.now(),
      (bounds, lattice) => this.overviewRows(current, height, reference, bounds, lattice), wKey);
  }

  /**
   * Row filler for an overview grid. On regular lat/lon grids the per-axis work runs once; on projected
   * grids it hoists bounds, longitudes, mode maps, and tile lookups out of the per-pixel path, writing the same bytes.
   */
  private overviewRows(current: NonNullable<WindSampler['current']>, height: WindHeight, reference: WindReference, bounds: GeographicBounds, lattice: number): WindRowFiller | null {
    const overview = current.overview, grid = current.native, mode = overviewMode(height, reference);
    const data = mode >= 0 ? overview?.modes.get(mode) : undefined, surface = height === 'lift' ? overview?.modes.get(0) : undefined;
    if (!overview || !data) return null;
    const [west, south, east, north] = bounds, span = east - west, { stride, width, height: rows, tilesAcross } = overview, size = WIND_OVERVIEW_TILE_SIZE;
    const limits = [current.bounds, current.build.manifest.descriptors.bounds] as const;
    const tile = (tiles: Map<number, DataView>, row: number, column: number) => tiles.get(Math.floor(row / size) * tilesAcross + Math.floor(column / size));
    const cell = (row: number, column: number) => (row % size) * size + column % size;
    if (grid.kind !== 'regular-latlon') {
      const lons = new Float64Array(lattice);
      for (let x = 0; x < lattice; x++) lons[x] = normalizeLon(west + span * (x + 0.5) / lattice);
      const [curBounds, descBounds] = limits;
      const geometry = current.nativeGeometry, nativeW = grid.width, nativeH = grid.height, wrap = grid.wrapLongitude;
      return (row, out) => {
        const lat = south + (north - south) * (row + 0.5) / lattice;
        if (lat < curBounds[1] || lat > curBounds[3] || (descBounds && (lat < descBounds[1] || lat > descBounds[3]))) return;
        const rowOff = row * lattice;
        let lastTiles: Map<number, DataView> | undefined, lastIdx = -1, lastView: DataView | undefined;
        const tileCached = (tiles: Map<number, DataView>, r: number, c: number) => {
          const idx = Math.floor(r / size) * tilesAcross + Math.floor(c / size);
          if (tiles === lastTiles && idx === lastIdx) return lastView;
          lastTiles = tiles; lastIdx = idx; lastView = tiles.get(idx);
          return lastView;
        };
        for (let x = 0; x < lattice; x++) {
          const lon = lons[x]!;
          if (!withinGeographicBounds(lat, lon, curBounds) || (descBounds && !withinGeographicBounds(lat, lon, descBounds))) continue;
          const point = geometry.geographicToGrid(lat, lon);
          if (!point || point.x < 0 || point.y < 0 || (!wrap && point.x > nativeW - 1) || point.y > nativeH - 1) continue;
          const ox = wrap ? Math.floor((point.x + 0.5) / stride) % width : Math.min(width - 1, Math.floor((point.x + 0.5) / stride));
          const oy = Math.min(rows - 1, Math.floor((point.y + 0.5) / stride));
          let tiles = data, owner = tileCached(tiles, oy, ox);
          if (!owner) continue;
          const own = cell(oy, ox);
          let status = overviewStatus(owner, own);
          if (status === STATUS_NO_LIFT && surface) {
            tiles = surface; owner = tileCached(tiles, oy, ox);
            if (!owner) continue;
            status = overviewStatus(owner, own);
          }
          if (status !== STATUS_VALID) continue;
          const gx = overviewCoordinate(point.x, nativeW, stride, wrap), gy = overviewCoordinate(point.y, nativeH, stride);
          const x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
          let u = 0, v = 0;
          blend: for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
            const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
            if (!weight) continue;
            const col = wrap ? ((x0 + dx) % width + width) % width : Math.max(0, Math.min(width - 1, x0 + dx));
            const r = Math.max(0, Math.min(rows - 1, y0 + dy));
            const donor = tileCached(tiles, r, col), pos = cell(r, col);
            if (!donor || overviewStatus(donor, pos) !== STATUS_VALID) { u = overviewU(owner, own); v = overviewV(owner, own); break blend; }
            u += overviewU(donor, pos) * weight; v += overviewV(donor, pos) * weight;
          }
          const offset = (rowOff + x) * 4;
          out[offset] = encodeWindByte(u); out[offset + 1] = encodeWindByte(v); out[offset + 3] = 255;
        }
      };
    }
    // Each axis: 1 when the point passes the bounds and grid checks, then owner and donor cells and the blend fraction.
    const axis = (count: number, cells: number, wrap: boolean, probe: (i: number) => { ok: boolean; point: number | undefined }, length: number) => {
      const ok = new Uint8Array(count), owner = new Int32Array(count), lower = new Int32Array(count), upper = new Int32Array(count), fraction = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const { ok: inside, point } = probe(i);
        if (!inside || point === undefined || point < 0 || (!wrap && point > length - 1)) continue;
        ok[i] = 1;
        owner[i] = wrap ? Math.floor((point + 0.5) / stride) % cells : Math.min(cells - 1, Math.floor((point + 0.5) / stride));
        const position = overviewCoordinate(point, length, stride, wrap), base = Math.floor(position);
        fraction[i] = position - base;
        lower[i] = wrap ? (base % cells + cells) % cells : Math.max(0, Math.min(cells - 1, base));
        upper[i] = wrap ? ((base + 1) % cells + cells) % cells : Math.max(0, Math.min(cells - 1, base + 1));
      }
      return { ok, owner, lower, upper, fraction };
    };
    const columns = axis(lattice, width, grid.wrapLongitude, x => {
      const lon = normalizeLon(west + span * (x + 0.5) / lattice);
      // Each box's own south edge is inside its latitude range, so only longitude decides here.
      return { ok: limits.every(box => withinGeographicBounds(box?.[1] ?? 0, lon, box)), point: current.nativeGeometry.geographicToGrid(0, lon)?.x };
    }, grid.width);
    const lines = axis(lattice, rows, false, y => {
      const lat = south + (north - south) * (y + 0.5) / lattice;
      return { ok: limits.every(box => withinGeographicBounds(lat, box?.[0] ?? 0, box)), point: current.nativeGeometry.geographicToGrid(lat, grid.lon0)?.y };
    }, grid.height);
    return (row, out) => {
      if (!lines.ok[row]) return;
      const oy = lines.owner[row]!, fy = lines.fraction[row]!;
      for (let x = 0; x < lattice; x++) {
        if (!columns.ok[x]) continue;
        const ox = columns.owner[x]!, own = cell(oy, ox);
        let tiles = data, owner = tile(tiles, oy, ox);
        if (!owner) continue;
        let status = overviewStatus(owner, own);
        if (status === STATUS_NO_LIFT && surface) {
          tiles = surface; owner = tile(tiles, oy, ox);
          if (!owner) continue;
          status = overviewStatus(owner, own);
        }
        if (status !== STATUS_VALID) continue;
        const fx = columns.fraction[x]!;
        let u = 0, v = 0;
        blend: for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
          const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
          if (!weight) continue;
          const r = dy ? lines.upper[row]! : lines.lower[row]!, c = dx ? columns.upper[x]! : columns.lower[x]!, donor = tile(tiles, r, c), pos = cell(r, c);
          if (!donor || overviewStatus(donor, pos) !== STATUS_VALID) { u = overviewU(owner, own); v = overviewV(owner, own); break blend; }
          u += overviewU(donor, pos) * weight; v += overviewV(donor, pos) * weight;
        }
        const offset = (row * lattice + x) * 4;
        out[offset] = encodeWindByte(u); out[offset + 1] = encodeWindByte(v); out[offset + 3] = 255;
      }
    };
  }
}
