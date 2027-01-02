import { EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import { frameChunkPath, framePath, runRoot } from '@av/contracts/paths';
import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { fieldKind, OVERVIEW_TERRAIN_FIELD, type TileMask, type FrameLayout } from '@av/contracts/wind-data';
import type { PinnedBuild } from './client-types.ts';
import type { PreparationBudget, PreparationLease } from './client-preparation-budget.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import { tileCellsForBounds } from './client-wind-tiles.ts';
import { WindCapacityError, type WindDataCache } from './client-wind-cache.ts';
import { WindFormatError, loadWindFrame } from './client-wind-descriptor.ts';
import { WindTransport, type WindChunkTask, type WindTransportOptions } from './client-wind-transport.ts';

/** One view of map-data to load as a mosaic. */
export interface MosaicViewRequest {
  build: PinnedBuild;
  frame: string;
  bounds: GeographicBounds;
  metresPerPixel: number;
  priority: RequestPriority;
  /** A speculative view can become the selected one while transport waits for memory. */
  onPromote?: ((promote: () => void) => void) | undefined;
  /** A Field hover or press takes the next background slot. */
  preferBackground?: boolean;
  signal: AbortSignal;
  /** Above 1, loads the pyramid level at least this many times coarser than the one the view would load, or the coarsest above it. */
  coarsen?: number;
}

/** The parts every mosaic shares: where texel (0, 0) sits on which level, and the lease that pays for it. */
export interface MosaicBox {
  readonly buildId: string;
  readonly frame: string;
  /** 1 = the grid's own cells, else a pyramid level of that many cells a side. */
  readonly stride: number;
  /** Level-node column and row of texel (0, 0); the column may exceed the level width on wrapped grids. */
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  /** Bytes the mosaic's lease charges: its arrays, and what the caller derives from them (`derivedTexelBytes`). */
  readonly bytes: number;
  /** Releases the preparation lease that pays for the arrays. Idempotent. */
  release(): void;
}

/** One stored pyramid level a mosaic can draw from. */
export interface MosaicLevel {
  readonly stride: number;
  /** Chunk kind, and the id of the level's first chunk inside that kind. */
  readonly kind: string;
  readonly first: number;
  /** Level nodes a tile side, and stored bytes a tile. */
  readonly tileNodes: number;
  readonly chunkBytes: number;
  readonly mask?: TileMask;
}

/** Where each fetched tile lands in the mosaic, in level nodes. */
export interface Placement { slot: number; x: number; y: number; columns: number; rows: number }
export interface MosaicPlan { root: string; cacheRoot?: string; level: MosaicLevel; tasks: WindChunkTask[]; placements: Placement[]; box: { x: number; y: number; width: number; height: number }; transport: WindTransport; descriptor: FrameLayout }

/** What the series warmer calls on a mosaic source. The warmer is loaded on its own, after the first hour. */
export interface SeriesWarmTarget {
  seriesBase(): string;
  seriesFetch(): typeof fetch;
  seriesTasks(request: MosaicViewRequest & { layer?: string }): Promise<WindChunkTask[] | null>;
  hasChunk(build: PinnedBuild, frame: string, kind: string, tile: number, bytes: number): boolean;
  seedChunk(build: PinnedBuild, frame: string, kind: string, tile: number, bytes: Uint8Array): boolean;
}

/** Largest fetched set for one view; a view that needs more uses a coarser level. */
export const MOSAIC_VIEW_MAX_BYTES = 1024 * 1024;
/** Largest mosaic, so that masked holes or a wide box cannot allocate far past the fetched bytes. */
const MOSAIC_MAX_BYTES = 2 * MOSAIC_VIEW_MAX_BYTES;

/** Grid cell size in metres: `dxM` on Lambert grids, |dy| degrees of latitude otherwise. */
export function fineCellMetres(grid: Grid): number {
  return grid.kind === 'lambert-conformal' ? Math.abs(grid.dxM) : Math.abs(grid.dy) * EQUATOR_M_PER_DEGREE;
}

/**
 * The coarsest stride whose cells are at most two screen pixels. `previous` is kept while its
 * cells stay at most 2.5 pixels and the next coarser level's would exceed 1.6, so that small
 * zoom changes do not switch levels.
 */
export function selectLiftStride(strides: readonly number[], fineMetres: number, metresPerPixel: number, previous?: number): number {
  if (previous !== undefined && strides.includes(previous) && fineMetres * previous <= 2.5 * metresPerPixel && fineMetres * previous * 2 > 1.6 * metresPerPixel) return previous;
  let desired = strides[0]!;
  for (const stride of strides) if (fineMetres * stride <= 2 * metresPerPixel) desired = Math.max(desired, stride);
  return desired;
}

/**
 * Places tiles of `size` nodes in a box. On a wrapped grid the box starts after the widest gap
 * between tile columns, and tiles before that gap move one level width (not one tile count)
 * east, so node `levelWidth` follows node `levelWidth − 1` without the last tile's padding.
 */
export function placeTiles(cells: Array<{ logical: number; slot: number }>, size: number, levelWidth: number, levelHeight: number, wrap: boolean) {
  const across = Math.ceil(levelWidth / size);
  let start = 0;
  if (wrap && cells.length) {
    const columns = [...new Set(cells.map(cell => cell.logical % across))].sort((a, b) => a - b);
    let widest = columns[0]! + across - columns.at(-1)!;
    for (let i = 1; i < columns.length; i++) if (columns[i]! - columns[i - 1]! > widest) { widest = columns[i]! - columns[i - 1]!; start = columns[i]!; }
  }
  const placements: Placement[] = cells.map(({ logical, slot }) => {
    const tx = logical % across, ty = Math.floor(logical / across);
    return { slot, x: tx * size + (tx < start ? levelWidth : 0), y: ty * size, columns: Math.min(size, levelWidth - tx * size), rows: Math.min(size, levelHeight - ty * size) };
  });
  if (!placements.length) return { placements, box: { x: 0, y: 0, width: 0, height: 0 } };
  const x = Math.min(...placements.map(item => item.x)), y = Math.min(...placements.map(item => item.y));
  return { placements, box: { x, y, width: Math.max(...placements.map(item => item.x + item.columns)) - x, height: Math.max(...placements.map(item => item.y + item.rows)) - y } };
}

export interface NumericMosaicOptions extends WindTransportOptions {
  baseUrl: string;
  cache: WindDataCache;
  budget?: PreparationBudget;
  /** Called once when a build proves unreadable by this source. */
  onUnsupported?: (buildId: string) => void;
}

/**
 * Loads mosaics of numeric map-data for a view: picks a pyramid level by screen resolution, fetches
 * its stored tiles through the shared [cache](client-wind-cache.ts) and assembles them into one box
 * charged to the preparation budget. Subclasses say which levels a descriptor offers, how to decode
 * a chunk and how to copy it into their arrays; the planning, fetching and budgeting are here.
 */
export abstract class NumericMosaicSource<Request extends MosaicViewRequest, Mosaic extends MosaicBox> {
  private readonly unsupportedBuilds = new Set<string>();
  private readonly previousStride = new Map<string, number>();
  protected readonly budget?: PreparationBudget;
  private disposed = false;
  /** Sequence of foreground loads; only the latest one of a stride key (a layer) to start may write its hysteresis. */
  private loadSequence = 0;
  private readonly latestLoad = new Map<string, number>();
  constructor(protected readonly options: NumericMosaicOptions) {
    if (options.budget) options.cache.bindBudget(options.budget);
    this.budget = options.budget ?? options.cache.preparationBudget;
  }

  /** The grid a request's levels sit on. */
  protected abstract gridFor(build: PinnedBuild): Grid | undefined;
  /** Levels the descriptor stores for `request`, finest first; none when it has nothing to draw. */
  protected abstract levelsFor(descriptor: FrameLayout, request: Request, grid: Grid): MosaicLevel[];
  protected abstract decode(plan: MosaicPlan, kind: string, bytes: Uint8Array): DataView;
  /** Bytes of a mosaic of `texels` texels. */
  protected abstract texelBytes(texels: number): number;
  protected abstract assemble(plan: MosaicPlan, request: Request, chunks: Map<number, DataView>, lease: { bytes: number; release(): void }): Mosaic;
  /** Names this source's mosaics in the preparation budget. */
  protected abstract readonly leaseName: string;
  /** Hysteresis key: one level per build, or per build and layer. */
  protected strideKey(request: Request): string { return request.build.manifest.buildId; }

  /** Whether a frame with no levels for a request shows the whole build lacks this source's data (an older format). */
  protected buildLacks(_descriptor: FrameLayout): boolean { return false; }

  private markUnsupported(buildId: string): void {
    if (this.unsupportedBuilds.has(buildId)) return;
    this.unsupportedBuilds.add(buildId);
    this.options.onUnsupported?.(buildId);
  }

  /** True once a build's map-data proved to be a format this client cannot read (e.g. v3). */
  unsupported(buildId: string): boolean {
    return this.unsupportedBuilds.has(buildId);
  }

  seriesBase(): string { return this.options.baseUrl.replace(/\/+$/, ''); }

  seriesFetch(): typeof fetch { return this.options.fetchImpl ?? fetch; }

  /** Tiles a background view of `request` would fetch, or null when the view cannot be planned. */
  async seriesTasks(request: Request): Promise<WindChunkTask[] | null> {
    const plan = await this.plan({ ...request, priority: 'background' });
    if (plan === 'unavailable') return null;
    const tasks = plan.tasks.map(task => ({ kind: task.kind, tile: task.tile, bytes: task.bytes }));
    plan.transport.releaseAll();
    return tasks;
  }

  hasChunk(build: PinnedBuild, frame: string, kind: string, tile: number, bytes: number): boolean {
    return this.options.cache.hasReady(this.chunkUrl(build, frame, kind, tile), bytes);
  }

  seedChunk(build: PinnedBuild, frame: string, kind: string, tile: number, bytes: Uint8Array): boolean {
    return this.options.cache.seedReady(this.chunkUrl(build, frame, kind, tile), bytes, build.expiresAtMs);
  }

  private chunkUrl(build: PinnedBuild, frame: string, kind: string, tile: number): string {
    return frameChunkPath(framePath(runRoot(this.options.baseUrl, build), frame), kind, tile);
  }

  /**
   * Loads one view. A view that covers no stored tile gives an empty (0 × 0) mosaic, not
   * `'unavailable'`: the build has map-data, there is just nothing to draw there.
   */
  async load(request: Request): Promise<Mosaic | 'unavailable'> {
    const key = this.strideKey(request), sequence = request.priority === 'foreground' && (request.coarsen ?? 1) <= 1 ? ++this.loadSequence : 0;
    if (sequence) this.latestLoad.set(key, sequence);
    const plan = await this.plan(request);
    if (plan === 'unavailable') return plan;
    try {
      const chunks = await this.fetch(plan, request);
      if (this.disposed) return 'unavailable';
      const mosaic = this.mosaic(plan, request, chunks);
      // Hysteresis follows the latest completed foreground view, never warms, background or aborted loads.
      if (sequence && sequence === this.latestLoad.get(key)) this.previousStride.set(key, plan.level.stride);
      return mosaic;
    } finally { plan.transport.releaseAll(); }
  }

  /** Fetches a view's chunks into the shared cache without building a mosaic. */
  async warm(request: Request): Promise<void> {
    const plan = await this.plan({ ...request, priority: 'background' });
    if (plan === 'unavailable') return;
    try { await this.fetch(plan, request); }
    finally { plan.transport.releaseAll(); }
  }

  dispose(): void {
    this.disposed = true;
    this.previousStride.clear();
    this.latestLoad.clear();
    this.unsupportedBuilds.clear();
  }

  private async plan(request: Request): Promise<MosaicPlan | 'unavailable'> {
    const { build, frame, bounds } = request, { manifest } = build;
    if (this.disposed || !manifest.mapData || this.unsupportedBuilds.has(manifest.buildId) || this.options.cache.isBuildUnavailable(manifest.buildId)) return 'unavailable';
    if (build.expiresAtMs <= Date.now() || Date.parse(manifest.expiresAt) !== build.expiresAtMs) return 'unavailable';
    if (!manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length).some(item => item.id === frame)) return 'unavailable';
    if (!bounds.every(Number.isFinite) || bounds[1] < -90 || bounds[3] > 90 || bounds[1] > bounds[3] || bounds[0] < -180 || bounds[0] > 180 || bounds[2] < -180 || bounds[2] > 180) throw new RangeError('Invalid view bounds');
    if (!Number.isFinite(request.metresPerPixel) || request.metresPerPixel <= 0) throw new RangeError('Invalid view resolution');
    const coarsen = request.coarsen ?? 1;
    if (!Number.isFinite(coarsen) || coarsen < 1) throw new RangeError('Invalid coarsening');
    const native = manifest.surfaces.find(surface => surface.kind === 'native'), fine = manifest.surfaces.find(surface => surface.kind === 'fine'), grid = this.gridFor(build);
    if (!native || !fine || !grid) return 'unavailable';
    request.signal.throwIfAborted();
    const transport = new WindTransport(this.options.cache, this.budget, this.options, request.priority, request.preferBackground);
    request.onPromote?.(() => transport.setPriority('foreground'));
    let layout: Awaited<ReturnType<typeof loadWindFrame>>;
    try { layout = await loadWindFrame(transport, this.options.cache, { run: runRoot(this.options.baseUrl, build), frame, build, native: native.grid, fine: fine.grid, signal: request.signal }); }
    catch (error) {
      transport.releaseAll();
      if (!(error instanceof WindFormatError)) throw error;
      // An unknown version is the build's; a corrupt or mismatched descriptor fails only its own frame.
      if (error.wholeBuild && !this.disposed) this.markUnsupported(manifest.buildId);
      return 'unavailable';
    }
    if (!layout || this.disposed) { transport.releaseAll(); return 'unavailable'; }
    try {
      const levels = this.levelsFor(layout.descriptor, request, grid);
      if (!levels.length && !this.disposed && this.buildLacks(layout.descriptor)) this.markUnsupported(manifest.buildId);
      const plan = levels.length ? this.choose(request, levels, layout.descriptor, grid, layout.root, transport, coarsen) : null;
      if (!plan) transport.releaseAll();
      // In v6 this field comes only from the build's fixed DEM and coverage. A shared layout
      // guarantees identical tile slots. Device packs can hold different subsets by hour.
      else if (!build.fromDevice && layout.descriptor.version === 6 && plan.level.kind === fieldKind(OVERVIEW_TERRAIN_FIELD)) {
        plan.cacheRoot = layout.entry.url;
      }
      return plan ?? 'unavailable';
    } catch (error) { transport.releaseAll(); throw error; }
  }

  private choose(request: Request, levels: MosaicLevel[], descriptor: FrameLayout, grid: Grid, root: string, transport: WindTransport, coarsen: number): MosaicPlan | null {
    const strides = levels.map(level => level.stride);
    const chosen = selectLiftStride(strides, fineCellMetres(grid), request.metresPerPixel, coarsen > 1 ? undefined : this.previousStride.get(this.strideKey(request)));
    const fit = (from: number): MosaicPlan | null => {
      for (const level of levels.filter(item => item.stride >= from)) {
        const { stride, tileNodes, chunkBytes } = level;
        const cells = tileCellsForBounds(grid, request.bounds, tileNodes * stride, 2 * stride, level.mask, Math.floor(MOSAIC_VIEW_MAX_BYTES / chunkBytes));
        if (!cells) continue;
        const { placements, box } = placeTiles(cells, tileNodes, Math.ceil(grid.width / stride), Math.ceil(grid.height / stride), grid.wrapLongitude);
        if (this.texelBytes(box.width * box.height) > MOSAIC_MAX_BYTES) continue;
        return { root, level, transport, placements, box, descriptor, tasks: cells.map(cell => ({ kind: level.kind, tile: level.first + cell.slot, bytes: chunkBytes })) };
      }
      return null;
    };
    let plan = fit(chosen);
    if (plan && coarsen > 1) {
      const coarser = strides.filter(item => item > plan!.level.stride);
      if (coarser.length) plan = fit(coarser.find(item => item >= plan!.level.stride * coarsen) ?? coarser.at(-1)!) ?? plan;
    }
    return plan;
  }

  private async fetch(plan: MosaicPlan, request: Request): Promise<Map<number, DataView>> {
    const chunks = await plan.transport.fetchChunks(plan, request.build.expiresAtMs, plan.tasks, request.signal, (kind, bytes) => this.decode(plan, kind, bytes), true, !request.build.fromDevice && 'rows');
    const bySlot = new Map<number, DataView>();
    for (const chunk of chunks) bySlot.set(chunk.tile - plan.level.first, chunk.decoded as DataView);
    return bySlot;
  }

  /** Bytes a texel of `request`'s mosaic costs the caller beyond its arrays (data it derives and keeps per mosaic). */
  protected derivedTexelBytes(_request: Request): number { return 0; }

  private mosaic(plan: MosaicPlan, request: Request, chunks: Map<number, DataView>): Mosaic {
    const texels = plan.box.width * plan.box.height, bytes = this.texelBytes(texels) + texels * this.derivedTexelBytes(request);
    let lease: PreparationLease | null | undefined;
    if (this.budget) {
      lease = this.budget.reserve(this.leaseName, bytes, plan.transport.foreground ? 'foreground' : 'background');
      if (!lease) throw new WindCapacityError(undefined, 'preparation');
    }
    let released = false;
    try { return this.assemble(plan, request, chunks, { bytes, release() { if (!released) { released = true; lease?.release(); } } }); }
    catch (error) { lease?.release(); throw error; }
  }
}
