import { nearerContributor, normalizeLon, prepareGridGeometry, withinGeographicBounds, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { FINE_CELL, decodeLift, planarChunks, encodeWindByte, WIND_CHUNK_LIMIT, WIND_HEIGHTS, WIND_OVERVIEW_MODES, WIND_FINE_CELL_BYTES, WIND_FRAME_LIMIT, WIND_OVERVIEW_TILE_SIZE, overviewChunkId, overviewMode, overviewStatus, overviewU, overviewV, windOverviewLayout, type TileMask } from '@av/contracts/wind-data';
import { decodePackedWindChunk, encodeWindColumns, samplePackedWindColumns, type PackedWindChunk } from '@av/forecast/wind';
import type { PinnedBuild } from './client-types.ts';
import type { PreparationBudget } from './client-preparation-budget.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import { MAX_CHUNKS, chunks, flags, offsets, overviewCoordinate, samplingPlan, targetHeight, tilesForBounds, validateChunk, values } from './client-wind-sampling.ts';
import { WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES, WindCapacityError, WindDataCache } from './client-wind-cache.ts';
import { loadWindFrame } from './client-wind-descriptor.ts';
import { DEFAULT_PREPARED_GRID_SIZE, WindPreparedGrids, finishPreparation, finishPreparationSliced, type WindPreparationOptions, type WindPreparationTask, type WindPreparedGrid, type WindRowFiller } from './client-wind-preparation.ts';
import { WindTransport, type WindChunkTask, type WindTransportOptions } from './client-wind-transport.ts';

export { isTransientNumericError } from './client-wind-transport.ts';
export { WIND_NUMERIC_BYTES, WIND_WINDOW_BYTES, WIND_WINDOW_ENTRIES, WindCapacityError, WindDataCache } from './client-wind-cache.ts';
export { WIND_PREPARED_GRID_BYTES, preparedBounds, preparedGridSerial, type WindPreparedGrid } from './client-wind-preparation.ts';

type WindStatus = 'valid' | 'unavailable' | 'outside' | 'no-lift';
interface WindSample { status: WindStatus; u: number | null; v: number | null }
type WindHeight = 'surface' | number | 'lift';
/**
 * One overview level over the loaded tiles. Each published chunk holds one wind height (mode),
 * so `modes` fills as heights are asked for: mode → tile → chunk.
 */
interface Overview { stride: number; width: number; height: number; tilesAcross: number; tileCount: number; tiles: number[]; root: string; modes: Map<number, Map<number, DataView>>; loading: Map<number, Promise<void>>; /** Mode asked for last. */ wanted?: number }
/** Cached overview levels available to feather a core-narrowed detail view for map rendering only. */
interface SeamOverviewLevel { stride: number; width: number; height: number; tilesAcross: number; tileCount: number; chunkBytes: number; coreTiles: number[]; outerTiles: number[] }
interface SeamOverviewState { root: string; outerBounds: GeographicBounds; levels: SeamOverviewLevel[]; modes: Map<number, Overview | null> }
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
const FIELD_SLOTS = 8192;
export const WIND_FIELD_SAMPLER_BYTES = FIELD_SLOTS * 17;
const OUTSIDE_WIND = decodePackedWindChunk(encodeWindColumns([null], 1));

interface WindSourceOptions extends WindTransportOptions {
  cache?: WindDataCache;
  budget?: PreparationBudget;
  priority?: RequestPriority;
  horizon?: number;
  overviewForHorizon?: boolean;
}

/**
 * Load one bounded wind viewport and sample it. [Transport](client-wind-transport.ts) fills the
 * shared [cache](client-wind-cache.ts); [preparation](client-wind-preparation.ts) owns rendered grids.
 */
export class WindDataSource {
  private controller?: AbortController;
  private current?: { build: PinnedBuild; bounds: GeographicBounds; tileSize: number; fineTileSize: number; native: Grid; fineGrid: Grid; nativeGeometry: GridGeometry; fineGeometry: GridGeometry; wind: Map<number, PackedWindChunk>; fine: Map<number, DataView>; windMask?: TileMask; fineMask?: TileMask; overview?: Overview; seam?: SeamOverviewState };
  private generation = 0;
  private disposed = false;
  private pending: Promise<unknown> = Promise.resolve();
  private readonly cache: WindDataCache;
  private readonly transport: WindTransport;
  private readonly prepared: WindPreparedGrids;
  private readonly fields = new Map<string | number, { field: ReturnType<WindDataSource['field']>; dispose(): void }>();
  private readonly budget?: PreparationBudget;
  private horizonResources?: { root: string; tasks: WindChunkTask[] };
  private active?: AbortController;
  constructor(private readonly baseUrl: string, private readonly options: WindSourceOptions = {}) {
    if (options.horizon !== undefined && (!Number.isSafeInteger(options.horizon) || options.horizon < 1)) throw new RangeError('Invalid wind horizon');
    this.cache = options.cache ?? new WindDataCache(WIND_NUMERIC_BYTES, WIND_WINDOW_ENTRIES, options.budget);
    if (options.cache && options.budget) this.cache.bindBudget(options.budget);
    this.budget = options.budget ?? this.cache.preparationBudget;
    this.transport = new WindTransport(this.cache, this.budget, options, options.priority);
    // The selected hour keeps the grid on screen and four warmed next to it; other hours four.
    this.prepared = new WindPreparedGrids(this.budget, () => this.transport.foreground ? 5 : 4);
  }

  promote(): void {
    this.setPriority('foreground');
  }

  setPriority(priority: RequestPriority): void {
    this.transport.setPriority(priority);
  }

  private get priority(): RequestPriority {
    return this.transport.foreground ? 'foreground' : 'background';
  }

  memoryUsage(): { fieldSamplerBytes: number; preparedBytes: number; numericBytes: number; horizonNumericRemaining: number | null } {
    return { fieldSamplerBytes: this.fields.size * WIND_FIELD_SAMPLER_BYTES,
      preparedBytes: this.prepared.bytes,
      numericBytes: this.cache.allocatedBytes,
      horizonNumericRemaining: this.horizonResources ? this.cache.horizonCost(this.horizonResources.root, this.horizonResources.tasks, this.options.horizon ?? 1).remaining : null };
  }

  get isOverview(): boolean | undefined {
    return this.current ? !!this.current.overview : undefined;
  }

  /** Overview stride actually loaded. Native detail has no stride. */
  get overviewStride(): number | null {
    return this.current?.overview?.stride ?? null;
  }

  hasField(height: WindHeight): boolean {
    return !!this.current && this.current.build.expiresAtMs > Date.now() && this.fields.has(height);
  }

  /** Fast direct-mapped quantized field sampler (~220 m cells, zero heap allocation) for 60fps map rendering. */
  field(height: WindHeight): { sample(lat: number, lon: number): { u: number | null; v: number | null; status: number } } {
    const cached = this.fields.get(height);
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
    let gen = this.generation;
    const field = {
      sample: (lat: number, lon: number) => {
        if (!this.current || this.current.build.expiresAtMs <= Date.now()) {
          this.current = undefined; out.status = STATUS_UNAVAILABLE; out.u = out.v = null; return out;
        }
        if (!storage) {
          const sample = this.sampleRender(lat, lon, height);
          out.status = statusCode(sample.status);
          out.u = sample.u; out.v = sample.v; return out;
        }
        const { keys, uv, statuses } = storage;
        if (gen !== this.generation) { keys.fill(-1); gen = this.generation; }
        const wrapped = normalizeLon(lon);
        const iy = Math.round((lat + 90) * 500), ix = Math.round((wrapped + 180) * 500);
        const tag = iy * 180_002 + ix, slot = ((Math.imul(iy, 2654435761) ^ Math.imul(ix, 2246822519)) >>> 0) & (FIELD_SLOTS - 1);
        if (keys[slot] === tag) {
          const st = statuses[slot];
          out.status = st; out.u = st === STATUS_VALID ? uv[slot * 2] : null; out.v = st === STATUS_VALID ? uv[slot * 2 + 1] : null;
          return out;
        }
        const s = this.sampleRender(lat, wrapped, height), st = statusCode(s.status);
        keys[slot] = tag; statuses[slot] = st;
        uv[slot * 2] = s.u ?? 0; uv[slot * 2 + 1] = s.v ?? 0;
        out.status = st; out.u = s.u; out.v = s.v;
        return out;
      }
    };
    this.fields.set(height, { field, dispose: () => { storage = undefined; lease?.release(); } });
    return field;
  }

  /**
   * Quantized rendered lattice for the admitted extent. Sampling runs against the scientific
   * sampler once per retained frame; selection only uploads the returned bytes.
   */
  hasPrepared(height: WindHeight, size = DEFAULT_PREPARED_GRID_SIZE): boolean {
    return !!this.current && this.current.build.expiresAtMs > Date.now() && this.prepared.has(`${this.generation}:${height}:${size}`);
  }

  prepare(height: WindHeight, size = DEFAULT_PREPARED_GRID_SIZE): WindPreparedGrid | null {
    this.aimHorizon(height);
    const task = this.beginPreparation(height, size);
    return task && 'step' in task ? finishPreparation(task) : task;
  }

  /** Yield between small row batches; a new preparation, load or disposal cancels unfinished work. */
  async prepareAsync(height: WindHeight, options: WindPreparationOptions = {}): Promise<WindPreparedGrid | null> {
    options.signal?.throwIfAborted();
    // Native detail and a loaded overview height start sampling in this turn.
    if (!this.hasHeight(height) && overviewMode(height) >= 0) {
      await this.loadHeight(height, options.signal);
      options.signal?.throwIfAborted();
    }
    this.aimHorizon(height);
    const task = this.beginPreparation(height, options.size ?? DEFAULT_PREPARED_GRID_SIZE);
    // An overview grid is small: on a regular lat/lon grid its rows fill in a few milliseconds, and the hour on screen
    // (a pilot's switch) finishes in one turn on any grid; other hours' projected grids stay sliced.
    const whole = !!this.current?.overview && (this.current.native.kind === 'regular-latlon' || this.transport.foreground);
    return task && 'step' in task ? (whole ? finishPreparation(task) : finishPreparationSliced(task, options.signal)) : task;
  }

  /** Marks the prepared grids of `heights` as just used, so warming the rest of them evicts other heights first. */
  keepHeights(heights: readonly WindHeight[]): void {
    for (const height of heights) this.prepared.touch(`${this.generation}:${height}:${DEFAULT_PREPARED_GRID_SIZE}`);
  }

  private overviewTasks(grid: Grid, overview: Overview, mode: number): WindChunkTask[] {
    const kind = `overview-${overview.stride}`, bytes = windOverviewLayout(grid, overview.stride).chunkBytes;
    return overview.tiles.map(tile => ({ kind, tile: overviewChunkId(mode, tile, overview.tileCount), bytes }));
  }

  /**
   * Readies `height` ahead of a switch without touching the height in use. Zoomed out, its overview chunks are
   * fetched at background priority into the shared cache and released at once, so a later `loadHeight` needs no
   * request and nothing stays pinned. Zoomed in, every height is loaded: its grid is prepared at background
   * priority when this source has no other preparation running. Capacity or abort just stops it.
   */
  async warmHeight(height: WindHeight, signal: AbortSignal): Promise<void> {
    const current = this.current, overview = current?.overview, mode = overviewMode(height);
    if (!current || signal.aborted || mode < 0 && !!overview) return;
    try {
      if (overview) {
        if (overview.modes.has(mode) || overview.loading.has(mode)) return;
        const tasks = this.overviewTasks(current.native, overview, mode);
        // Its own background transport: background lanes and request priority, and nothing held once it returns.
        const transport = new WindTransport(this.cache, this.budget, this.options, 'background');
        try { await transport.fetchChunks(overview.root, current.build.expiresAtMs, tasks, signal, (kind, bytes) => validateChunk(kind, bytes, current.tileSize, 0, true), true); }
        finally { transport.releaseAll(); }
        return;
      }
      if (this.hasPrepared(height) || this.prepared.busy) return;
      const generation = this.generation;
      const task = this.prepared.begin(`${generation}:${height}:${DEFAULT_PREPARED_GRID_SIZE}`, height, DEFAULT_PREPARED_GRID_SIZE, current.bounds, 'background', (lat, lon) => this.sampleRender(lat, lon, height),
        () => this.current === current && this.generation === generation && current.build.expiresAtMs > Date.now());
      if ('step' in task) await finishPreparationSliced(task, signal);
    } catch { /* Warming is best effort: a capacity limit, failure or abort leaves the switch to load as before. */ }
  }

  /** Reclaim historical heights while retaining the active height (and optional companion overview height) across the timeline. */
  trimHeights(height: WindHeight, retain?: WindHeight): void {
    this.prepared.trim(height);
    for (const [key, item] of this.fields) if (key !== height) { item.dispose(); this.fields.delete(key); }
    // Other heights' overview chunks go back to the cache, unless `height` itself is not loaded yet.
    const keep = overviewMode(height);
    if (this.current?.overview?.modes.has(keep)) { this.dropModes(keep, retain !== undefined ? overviewMode(retain) : -1); this.aimHorizon(height); }
  }

  /** Releases every loaded overview height but `keep` (and optional `extra`), with its prepared grids and samplers. */
  private dropModes(keep: number, extra = -1): void {
    const overview = this.current?.overview;
    if (!overview) return;
    for (const mode of [...overview.modes.keys()]) {
      if (mode === keep || mode === extra) continue;
      overview.modes.delete(mode);
      const first = mode * overview.tileCount, prefix = `${overview.root}/overview-${overview.stride}/`;
      for (const entry of [...this.transport.held]) {
        const tile = entry.url.startsWith(prefix) ? Number(entry.url.slice(prefix.length)) : -1;
        if (tile >= first && tile < first + overview.tileCount) this.transport.release(entry);
      }
    }
    const kept = keep === 0 ? 'surface' : keep === WIND_OVERVIEW_MODES - 1 ? 'lift' : WIND_HEIGHTS[keep - 1];
    this.prepared.trim(kept as WindHeight);
    for (const [key, item] of this.fields) if (key !== kept) { item.dispose(); this.fields.delete(key); }
  }

  /** The horizon estimate follows the overview height in use. */
  private aimHorizon(height: WindHeight): void {
    const current = this.current, overview = current?.overview, mode = overviewMode(height);
    if (!current || !overview || !overview.modes.has(mode)) return;
    overview.wanted = mode;
    this.horizonResources = { root: overview.root, tasks: this.overviewTasks(current.native, overview, mode) };
  }

  private beginPreparation(height: WindHeight, size: number): WindPreparedGrid | WindPreparationTask | null {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) return null;
    if (!Number.isSafeInteger(size) || size < 1 || size > 1024) throw new RangeError('Invalid wind preparation size');
    if (height !== 'surface' && height !== 'lift' && (!Number.isFinite(height) || height < 0)) throw new RangeError('Invalid AGL height');
    // An overview height still to be fetched has nothing to sample yet; `prepareAsync` fetches it first.
    if (overviewMode(height) >= 0 && !this.hasHeight(height)) return null;
    const generation = this.generation;
    return this.prepared.begin(`${generation}:${height}:${size}`, height, size, current.bounds, this.priority, (lat, lon) => this.sampleRender(lat, lon, height),
      () => this.current === current && this.generation === generation && current.build.expiresAtMs > Date.now(),
      (bounds, lattice) => this.overviewRows(current, height, bounds, lattice));
  }

  /**
   * Row filler for an overview on a regular lat/lon grid, where lattice columns and rows map to grid
   * columns and rows independently. It applies the rules of `sample` and `sampleOverview` with the
   * per-axis work done once, and writes the same bytes.
   */
  private overviewRows(current: NonNullable<WindDataSource['current']>, height: WindHeight, bounds: GeographicBounds, lattice: number): WindRowFiller | null {
    const overview = current.overview, grid = current.native, data = overview?.modes.get(overviewMode(height));
    if (!overview || !data || grid.kind !== 'regular-latlon') return null;
    const [west, south, east, north] = bounds, span = east - west, { stride, width, height: rows, tilesAcross } = overview, size = WIND_OVERVIEW_TILE_SIZE;
    const limits = [current.bounds, current.build.manifest.descriptors.bounds] as const;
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
    const tile = (row: number, column: number) => data.get(Math.floor(row / size) * tilesAcross + Math.floor(column / size));
    const cell = (row: number, column: number) => (row % size) * size + column % size;
    return (row, out) => {
      if (!lines.ok[row]) return;
      const oy = lines.owner[row], fy = lines.fraction[row];
      for (let x = 0; x < lattice; x++) {
        if (!columns.ok[x]) continue;
        const ox = columns.owner[x], owner = tile(oy, ox);
        if (!owner) continue;
        const own = cell(oy, ox);
        if (overviewStatus(owner, own) !== STATUS_VALID) continue;
        const fx = columns.fraction[x];
        let u = 0, v = 0;
        blend: for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
          const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
          if (!weight) continue;
          const r = dy ? lines.upper[row] : lines.lower[row], c = dx ? columns.upper[x] : columns.lower[x], donor = tile(r, c), pos = cell(r, c);
          if (!donor || overviewStatus(donor, pos) !== STATUS_VALID) { u = overviewU(owner, own); v = overviewV(owner, own); break blend; }
          u += overviewU(donor, pos) * weight; v += overviewV(donor, pos) * weight;
        }
        const offset = (row * lattice + x) * 4;
        out[offset] = encodeWindByte(u); out[offset + 1] = encodeWindByte(v); out[offset + 3] = 255;
      }
    };
  }

  /** Bounds actually loaded. A padded request keeps the camera rectangle when the pad exceeds one view. */
  admitted: GeographicBounds | null = null;

  /**
   * Loads the view. A view too wide for native detail loads an overview level, which carries one
   * wind height per chunk: `height` picks the one fetched now, and `loadHeight` or `prepareAsync` fetches others on demand.
   * `overview` loads an overview level whatever the view's width.
   */
  async load({ build, frame, bounds, core, signal, finerThan, height = 'surface', overview = false }: { build: PinnedBuild; frame: string; bounds: GeographicBounds; core?: GeographicBounds; signal?: AbortSignal; finerThan?: number; height?: WindHeight; overview?: boolean }): Promise<'ready' | 'unavailable'> {
    this.controller?.abort(); this.current = undefined; this.admitted = null; this.horizonResources = undefined; this.prepared.clear(); this.generation++;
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
      try { return await this.loadView(build, frame, bounds, controller, signal, core, finerThan, height, overview); }
      finally { waiting.removeEventListener('abort', abort); }
    } finally {
      if (this.active === controller) {
        this.active = undefined;
        if (this.disposed || controller.signal.aborted || !this.current) { this.horizonResources = undefined; this.transport.releaseAll(); }
      }
      release();
    }
  }

  private async loadView(build: PinnedBuild, frame: string, bounds: GeographicBounds, controller: AbortController, signal?: AbortSignal, core?: GeographicBounds, finerThan?: number, height: WindHeight = 'surface', overviewOnly = false): Promise<'ready' | 'unavailable'> {
    if (build.expiresAtMs <= Date.now() || Date.parse(build.manifest.expiresAt) !== build.expiresAtMs) return 'unavailable';
    if (this.cache.isBuildUnavailable(build.manifest.buildId)) return 'unavailable';
    if (!build.manifest.frames.slice(0, build.manifest.mapFrameCount ?? build.manifest.frames.length).some(item => item.id === frame)) return 'unavailable';
    const validExtent = (extent: GeographicBounds | undefined): extent is GeographicBounds => !!extent
      && extent.every(Number.isFinite) && extent[1] >= -90 && extent[3] <= 90 && extent[1] <= extent[3]
      && extent[0] >= -180 && extent[0] <= 180 && extent[2] >= -180 && extent[2] <= 180;
    if (!validExtent(bounds)) throw new RangeError('Invalid wind bounds');
    const native = build.manifest.surfaces.find(s => s.kind === 'native'), fine = build.manifest.surfaces.find(s => s.kind === 'fine');
    if (!native || !fine) return 'unavailable';
    const baseSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    baseSignal.throwIfAborted();
    const root = `${this.baseUrl.replace(/\/+$/, '')}/v1/models/${encodeURIComponent(build.manifest.model)}/runs/${encodeURIComponent(build.manifest.buildId)}/data/${encodeURIComponent(frame)}`;
    const frameLayout = await loadWindFrame(this.transport, this.cache, { root, frame, buildId: build.manifest.buildId, expiresAtMs: build.expiresAtMs, native: native.grid, fine: fine.grid, signal: baseSignal });
    if (!frameLayout) return 'unavailable';
    const { entry: descEntry, descriptor, windMask, fineMask, windBytes, fineBytes } = frameLayout;
    let box = bounds;
    let winds = tilesForBounds(native.grid, bounds, descriptor.tileSize, 2, windMask);
    let fines = tilesForBounds(fine.grid, bounds, descriptor.fineTileSize, 2, fineMask);
    const wind = new Map<number, PackedWindChunk>(), fineData = new Map<number, DataView>();
    let capacityResource: 'numeric' | 'preparation' | null = null;
    const horizonCost = (tasks: WindChunkTask[]) => {
      const result = this.cache.horizonCost(root, tasks, this.options.horizon ?? 1);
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
    const mode = Math.max(0, overviewMode(height));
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
            modes: new Map([[mode, new Map<number, DataView>()]]), loading: new Map<number, Promise<void>>() };
          const tasks = this.overviewTasks(native.grid, overview, mode);
          const candidate = { overview, tasks, bounds: extent };
          const single = this.cache.horizonCost(root, tasks, 1);
          const incoming = tasks.reduce((sum, task) => sum + task.bytes, 0);
          const response = Math.min(incoming, Math.max(0, single.remaining));
          const full = this.cache.horizonCost(root, tasks, this.options.horizon ?? 1, response);
          const partialPlan = response === 0 ? single : this.cache.horizonCost(root, tasks, 1, response);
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

    const fetchTasks = async (tasks: WindChunkTask[], targetOverview?: Overview) => {
      const decode = (kind: string, bytes: Uint8Array) => validateChunk(kind, bytes, descriptor.tileSize, descriptor.levels, !!targetOverview, planarChunks(descriptor));
      // Native detail needs every chunk, so a view past what the device holds falls back to the overview, which draws what it has.
      for (const chunk of await this.transport.fetchChunks(root, build.expiresAtMs, tasks, baseSignal, decode, !!targetOverview)) {
        if (chunk.kind === 'wind') wind.set(chunk.tile, chunk.decoded as PackedWindChunk);
        else if (targetOverview) targetOverview.modes.get(mode)!.set(chunk.tile - mode * targetOverview.tileCount, chunk.decoded as DataView);
        else fineData.set(chunk.tile, chunk.decoded as DataView);
      }
    };

    let overview: Overview | undefined, coreNarrowed = false;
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
      const detailTasks = [...winds.map(tile => ({ kind: 'wind', tile, bytes: windBytes })), ...fines.map(tile => ({ kind: 'fine', tile, bytes: fineBytes }))];
      this.horizonResources = { root, tasks: detailTasks };
      try {
        await fetchTasks(detailTasks);
      } catch (error) {
        for (const entry of [...this.transport.held]) if (entry !== descEntry) this.transport.release(entry);
        wind.clear(); fineData.clear();
        const fallback = !baseSignal.aborted && ((this.options.overviewForHorizon && error instanceof WindCapacityError) || (error instanceof Error && error.message === 'Numeric chunk missing')) ? selectOverview() : undefined;
        if (!fallback) { controller.abort(); throw error; }
        this.horizonResources = { root, tasks: fallback.tasks };
        overview = fallback.overview;
        try { await fetchTasks(fallback.tasks, overview); } catch (fallbackError) { controller.abort(); throw fallbackError; }
      }
    } else {
      const selected = selectOverview();
      if (!selected) { if (capacityResource) throw new WindCapacityError(undefined, capacityResource); return 'unavailable'; }
      this.horizonResources = { root, tasks: selected.tasks };
      overview = selected.overview;
      try { await fetchTasks(selected.tasks, overview); } catch (error) { controller.abort(); throw error; }
    }

    baseSignal.throwIfAborted();
    if (this.controller !== controller || build.expiresAtMs <= Date.now()) return 'unavailable';
    let seam: SeamOverviewState | undefined;
    if (coreNarrowed && !overview && descriptor.overview?.length) {
      const levels = [...descriptor.overview].sort((a, b) => a.stride - b.stride).flatMap(level => {
        const layout = windOverviewLayout(native.grid, level.stride);
        const coreTiles = tilesForBounds(native.grid, box, WIND_OVERVIEW_TILE_SIZE * level.stride, level.stride * 2);
        if (!coreTiles?.length) return [];
        const outerTiles = tilesForBounds(native.grid, bounds, WIND_OVERVIEW_TILE_SIZE * level.stride, level.stride * 2) ?? coreTiles;
        return [{ stride: level.stride, width: layout.width, height: layout.height, tilesAcross: Math.ceil(layout.width / WIND_OVERVIEW_TILE_SIZE), tileCount: layout.tiles, chunkBytes: layout.chunkBytes, coreTiles, outerTiles }];
      });
      if (levels.length) seam = { root, outerBounds: bounds, levels, modes: new Map() };
    }
    this.generation++;
    this.admitted = box;
    this.current = { build, bounds: box, tileSize: descriptor.tileSize, fineTileSize: descriptor.fineTileSize, native: native.grid, fineGrid: fine.grid, nativeGeometry: prepareGridGeometry(native.grid), fineGeometry: prepareGridGeometry(fine.grid), wind, fine: fineData, windMask, fineMask, overview, seam };
    return 'ready';
  }

  sample(lat: number, lon: number, height: WindHeight): WindSample {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) { this.current = undefined; return empty('unavailable'); }
    if (!withinGeographicBounds(lat, lon, current.bounds) || !withinGeographicBounds(lat, lon, current.build.manifest.descriptors.bounds)) return empty('outside');
    if (current.overview) return this.sampleOverview(current, current.overview, lat, lon, height);
    const windPlan = samplingPlan(current.native, current.nativeGeometry, lat, lon, 0), finePlan = samplingPlan(current.fineGrid, current.fineGeometry, lat, lon, 1);
    if (!windPlan || !finePlan) return empty('outside');
    let nearest = 0, nearestOutput = 0;
    for (let i = 0; i < finePlan.contributors.length; i++) {
      const item = finePlan.contributors[i], best = finePlan.contributors[nearest], size = current.fineTileSize;
      const logical = Math.floor(item.row / size) * Math.ceil(current.fineGrid.width / size) + Math.floor(item.column / size);
      const slot = current.fineMask ? current.fineMask.slot(logical) : logical;
      let packed = STATUS_OUTSIDE, liftFlags = STATUS_OUTSIDE, val = 0;
      if (slot >= 0) {
        const view = current.fine.get(slot);
        if (!view) return empty('unavailable');
        const pos = ((item.row % size) * size + item.column % size) * WIND_FINE_CELL_BYTES;
        packed = view.getUint8(pos + FINE_CELL.packed); liftFlags = view.getUint8(pos + FINE_CELL.mslFlags);
        val = height === 'lift' ? decodeLift(view.getUint16(pos + FINE_CELL.liftMsl, true)) : view.getInt16(pos + FINE_CELL.terrain, true);
      }
      values[i] = val;
      flags[i] = height === 'lift' ? liftFlags : packed & STATUS_MASK;
      if (i === 0 || nearerContributor(item.weight, item.row, item.column, best.weight, best.row, best.column)) { nearest = i; nearestOutput = (packed >> 4) & 1; }
    }
    if (!nearestOutput) return empty('outside');
    let target: number | 'surface' = 'surface';
    if (height !== 'surface') {
      const selected = targetHeight(finePlan, height);
      if (selected.status !== STATUS_VALID || selected.value === null) return emptyStatus(selected.status);
      target = selected.value;
    }
    chunks.length = windPlan.contributors.length;
    for (let i = 0; i < windPlan.contributors.length; i++) {
      const item = windPlan.contributors[i], size = current.tileSize;
      const logical = Math.floor(item.row / size) * Math.ceil(current.native.width / size) + Math.floor(item.column / size);
      const slot = current.windMask ? current.windMask.slot(logical) : logical;
      if (slot < 0) { chunks[i] = OUTSIDE_WIND; offsets[i] = 0; continue; }
      chunks[i] = current.wind.get(slot);
      offsets[i] = (item.row % size) * size + item.column % size;
      if (!chunks[i]) { chunks.length = 0; return empty('unavailable'); }
    }
    offsets.length = chunks.length;
    const result = samplePackedWindColumns(windPlan, chunks, offsets, target);
    chunks.length = 0;
    return { u: result.u, v: result.v, status: result.status === STATUS_VALID ? 'valid' : result.status === STATUS_OUTSIDE ? 'outside' : 'unavailable' };
  }

  /**
   * Visual-only sampler for `field()` and prepared particle grids. Feathers the core-box detail
   * boundary smoothly into cached overview wind while leaving numeric `sample()` untouched.
   */
  private sampleRender(lat: number, lon: number, height: WindHeight): WindSample {
    const current = this.current;
    if (!current || current.build.expiresAtMs <= Date.now()) { this.current = undefined; return empty('unavailable'); }
    const seam = current.seam;
    if (!seam) return this.sample(lat, lon, height);
    const mode = overviewMode(height);
    const overview = mode >= 0 ? this.resolveSeamOverview(current, seam, mode) : null;
    if (!overview) return this.sample(lat, lon, height);
    if (!withinGeographicBounds(lat, lon, current.build.manifest.descriptors.bounds)) return empty('outside');
    if (!withinGeographicBounds(lat, lon, current.bounds)) {
      if (!withinGeographicBounds(lat, lon, seam.outerBounds)) return empty('outside');
      const over = this.sampleOverview(current, overview, lat, lon, height);
      return over.status === 'valid' ? over : empty('outside');
    }
    const weight = coreFeatherWeight(lat, lon, current.bounds);
    if (weight >= 1) return this.sample(lat, lon, height);
    const over = this.sampleOverview(current, overview, lat, lon, height);
    if (weight <= 0) return over.status === 'valid' ? over : this.sample(lat, lon, height);
    const detail = this.sample(lat, lon, height);
    if (detail.status !== 'valid' || detail.u === null || detail.v === null) {
      return over.status === 'valid' ? over : detail;
    }
    if (over.status !== 'valid' || over.u === null || over.v === null) return detail;
    const inv = 1 - weight;
    return { status: 'valid', u: detail.u * weight + over.u * inv, v: detail.v * weight + over.v * inv };
  }

  private resolveSeamOverview(current: NonNullable<WindDataSource['current']>, seam: SeamOverviewState, mode: number): Overview | null {
    if (seam.modes.has(mode)) return seam.modes.get(mode)!;
    const now = Date.now();
    for (const level of seam.levels) {
      const data = new Map<number, DataView>();
      let complete = true;
      for (const tile of level.coreTiles) {
        const entry = this.cache.peekReady(`${seam.root}/overview-${level.stride}/${overviewChunkId(mode, tile, level.tileCount)}`, level.chunkBytes, now);
        if (!entry) { complete = false; break; }
        let view = entry.decoded;
        if (!(view instanceof DataView)) {
          try { view = validateChunk(`overview-${level.stride}`, entry.bytes, current.tileSize, 0, true); entry.decoded = view; }
          catch { complete = false; break; }
        }
        data.set(tile, view as DataView);
      }
      if (!complete) continue;
      for (const tile of level.outerTiles) {
        if (data.has(tile)) continue;
        const entry = this.cache.peekReady(`${seam.root}/overview-${level.stride}/${overviewChunkId(mode, tile, level.tileCount)}`, level.chunkBytes, now);
        if (!entry) continue;
        let view = entry.decoded;
        if (!(view instanceof DataView)) {
          try { view = validateChunk(`overview-${level.stride}`, entry.bytes, current.tileSize, 0, true); entry.decoded = view; }
          catch { continue; }
        }
        data.set(tile, view as DataView);
      }
      const overview: Overview = {
        stride: level.stride, width: level.width, height: level.height, tilesAcross: level.tilesAcross,
        tileCount: level.tileCount, tiles: level.outerTiles, root: seam.root,
        modes: new Map([[mode, data]]), loading: new Map()
      };
      seam.modes.set(mode, overview);
      return overview;
    }
    seam.modes.set(mode, null);
    return null;
  }

  private sampleOverview(current: NonNullable<WindDataSource['current']>, overview: Overview, lat: number, lon: number, height: WindHeight): WindSample {
    const { stride, modes, width, height: rows, tilesAcross } = overview, point = current.nativeGeometry.geographicToGrid(lat, lon);
    if (!point || point.x < 0 || point.y < 0 || (!current.native.wrapLongitude && point.x > current.native.width - 1) || point.y > current.native.height - 1) return empty('outside');
    const data = modes.get(overviewMode(height));
    if (!data) return empty('unavailable');
    const size = WIND_OVERVIEW_TILE_SIZE, ox = current.native.wrapLongitude ? Math.floor((point.x + 0.5) / stride) % width : Math.min(width - 1, Math.floor((point.x + 0.5) / stride)), oy = Math.min(rows - 1, Math.floor((point.y + 0.5) / stride));
    const tileAt = (r: number, c: number) => data.get(Math.floor(r / size) * tilesAcross + Math.floor(c / size));
    const owner = tileAt(oy, ox);
    if (!owner) return empty('unavailable');
    const cell = (oy % size) * size + ox % size, status = overviewStatus(owner, cell);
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
  async loadHeight(height: WindHeight, signal?: AbortSignal, evict = true): Promise<void> {
    const current = this.current, overview = current?.overview, mode = overviewMode(height), controller = this.controller;
    if (!current || !overview || !controller || mode < 0) return;
    if (evict) overview.wanted = mode;
    if (overview.modes.has(mode)) return;
    let loading = overview.loading.get(mode);
    if (!loading) {
      const tasks = this.overviewTasks(current.native, overview, mode);
      const fetch = () => this.transport.fetchChunks(overview.root, current.build.expiresAtMs, tasks, controller.signal, (kind, bytes) => validateChunk(kind, bytes, current.tileSize, 0, true), true);
      loading = fetch().catch(error => {
        // A full budget still holds the heights this one replaces: give them back and ask once more.
        // Only the height asked for last may do that: an older fetch still in flight must not evict the one in use.
        if (!evict || !(error instanceof WindCapacityError) || this.current !== current || overview.modes.size === 0 || overview.wanted !== mode) throw error;
        this.dropModes(mode); this.cache.evictUnreferenced();
        return fetch();
      }).then(chunks => {
        if (this.current !== current) return;
        overview.modes.set(mode, new Map(chunks.map(chunk => [chunk.tile - mode * overview.tileCount, chunk.decoded as DataView])));
        // A sampler made before the chunks arrived has cached unavailable cells.
        this.fields.get(height)?.dispose(); this.fields.delete(height);
      }).finally(() => { overview.loading.delete(mode); });
      overview.loading.set(mode, loading);
      loading.catch(() => {});
    }
    if (!signal) return loading;
    signal.throwIfAborted();
    let abort!: () => void;
    const aborted = new Promise<never>((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); });
    try { await Promise.race([loading, aborted]); } finally { signal.removeEventListener('abort', abort); }
  }

  /** Whether sampling `height` needs no further fetch: always for native detail, per loaded mode for an overview. */
  hasHeight(height: WindHeight): boolean {
    const overview = this.current?.overview;
    return !!this.current && (!overview || overview.modes.has(overviewMode(height)));
  }

  dispose(): void {
    this.disposed = true; this.controller?.abort(); this.current = undefined; this.horizonResources = undefined; this.prepared.clear(); this.generation++;
    for (const entry of this.fields.values()) entry.dispose();
    this.fields.clear();
    if (!this.active) this.transport.releaseAll();
  }
}
