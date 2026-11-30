import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_OUTSIDE } from '@av/contracts/layers';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, decodeTileMask, liftOverviewLayout, planarChunks, type TileMask } from '@av/contracts/wind-data';
import type { PinnedBuild } from './client-types.ts';
import type { PreparationBudget, PreparationLease } from './client-preparation-budget.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import { tileCellsForBounds, validateChunk, validateLiftChunk } from './client-wind-sampling.ts';
import { WindCapacityError, type WindDataCache } from './client-wind-cache.ts';
import { WindFormatError, loadWindFrame } from './client-wind-descriptor.ts';
import { WindTransport, type WindChunkTask, type WindTransportOptions } from './client-wind-transport.ts';

export type LiftLayer = 'usable-lift-msl' | 'usable-lift-agl';

/** One lift mosaic: stored lift values (`encodeLift`) and flag bytes for a box of level nodes. */
export interface LiftMosaic {
  readonly buildId: string;
  readonly frame: string;
  /** 1 = fine cells, else the `lift-{stride}` pyramid level. */
  readonly stride: number;
  /** Level-node column and row of texel (0, 0); the column may exceed the grid width on wrapped grids. */
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly msl: Uint16Array;
  readonly agl: Uint16Array;
  readonly mslFlags: Uint8Array;
  readonly aglFlags: Uint8Array;
  /** Sum of the four arrays' byte lengths. */
  readonly bytes: number;
  /** Releases the preparation lease that pays for the arrays. Idempotent. */
  release(): void;
}

export interface LiftViewRequest {
  build: PinnedBuild;
  frame: string;
  bounds: GeographicBounds;
  metresPerPixel: number;
  priority: RequestPriority;
  signal: AbortSignal;
  /** Above 1, loads the pyramid level at least this many times coarser than the one the view would load, or the coarsest above it. */
  coarsen?: number;
}

/** Largest fetched set for one lift view; a view that needs more uses a coarser level. */
export const LIFT_VIEW_MAX_BYTES = 1024 * 1024;
const FINE_TILE = 64, FINE_CHUNK_BYTES = FINE_TILE * FINE_TILE * WIND_FINE_CELL_BYTES;
const LIFT_CHUNK_BYTES = LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES;
const METRES_PER_DEGREE = 111_320;

/** Fine cell size in metres: `dxM` on Lambert grids, |dy| degrees of latitude otherwise. */
export function fineCellMetres(grid: Grid): number {
  return grid.kind === 'lambert-conformal' ? Math.abs(grid.dxM) : Math.abs(grid.dy) * METRES_PER_DEGREE;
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

/** Where each fetched tile lands in the mosaic, in level nodes. */
interface Placement { slot: number; x: number; y: number; columns: number; rows: number }
interface LiftPlan { root: string; stride: number; planar: boolean; tasks: WindChunkTask[]; placements: Placement[]; box: { x: number; y: number; width: number; height: number }; transport: WindTransport }

/** Largest mosaic, so that masked holes or a wide box cannot allocate far past the fetched bytes. */
const LIFT_MOSAIC_MAX_BYTES = 2 * LIFT_VIEW_MAX_BYTES;

/**
 * Places tiles of `size` nodes in a box. On a wrapped grid the box starts after the widest gap
 * between tile columns, and tiles before that gap move one level width (not one tile count)
 * east, so node `levelWidth` follows node `levelWidth − 1` without the last tile's padding.
 */
function placeTiles(cells: Array<{ logical: number; slot: number }>, size: number, levelWidth: number, levelHeight: number, wrap: boolean) {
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

/**
 * Loads lift mosaics from v4 or v5 map-data: the fine cells near the ground, or a `lift-{stride}`
 * pyramid level when zoomed out. Chunks share the wind [cache](client-wind-cache.ts), so fine
 * chunks the wind layer already fetched are not fetched again.
 */
export class LiftMapSource {
  private readonly unsupportedBuilds = new Set<string>();
  private readonly previousStride = new Map<string, number>();
  private readonly budget?: PreparationBudget;
  private disposed = false;
  /** Sequence of foreground loads; only the latest one to start may write hysteresis. */
  private loadSequence = 0;
  constructor(private readonly options: WindTransportOptions & { baseUrl: string; cache: WindDataCache; budget?: PreparationBudget }) {
    if (options.budget) options.cache.bindBudget(options.budget);
    this.budget = options.budget ?? options.cache.preparationBudget;
  }

  /** True once a build's map-data proved to be a format this client cannot read (e.g. v3). */
  unsupported(buildId: string): boolean {
    return this.unsupportedBuilds.has(buildId);
  }

  /**
   * Loads one view. A view that covers no stored tile gives an empty (0 × 0) mosaic, not
   * `'unavailable'`: the build has map-data, there is just nothing to draw there.
   */
  async load(request: LiftViewRequest): Promise<LiftMosaic | 'unavailable'> {
    const sequence = request.priority === 'foreground' && (request.coarsen ?? 1) <= 1 ? ++this.loadSequence : 0;
    const plan = await this.plan(request);
    if (plan === 'unavailable') return plan;
    try {
      const chunks = await this.fetch(plan, request);
      if (this.disposed) return 'unavailable';
      const mosaic = this.mosaic(plan, request, chunks);
      // Hysteresis follows the latest completed foreground view, never warms, background or aborted loads.
      if (sequence && sequence === this.loadSequence) this.previousStride.set(request.build.manifest.buildId, plan.stride);
      return mosaic;
    } finally { plan.transport.releaseAll(); }
  }

  /** Fetches a view's chunks into the shared cache without building a mosaic. */
  async warm(request: LiftViewRequest): Promise<void> {
    const plan = await this.plan({ ...request, priority: 'background' });
    if (plan === 'unavailable') return;
    try { await this.fetch(plan, request); }
    finally { plan.transport.releaseAll(); }
  }

  dispose(): void {
    this.disposed = true;
    this.previousStride.clear();
    this.unsupportedBuilds.clear();
  }

  private async plan(request: LiftViewRequest): Promise<LiftPlan | 'unavailable'> {
    const { build, frame, bounds } = request, { manifest } = build;
    if (this.disposed || !manifest.mapData || this.unsupportedBuilds.has(manifest.buildId) || this.options.cache.isBuildUnavailable(manifest.buildId)) return 'unavailable';
    if (build.expiresAtMs <= Date.now() || Date.parse(manifest.expiresAt) !== build.expiresAtMs) return 'unavailable';
    if (!manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length).some(item => item.id === frame)) return 'unavailable';
    if (!bounds.every(Number.isFinite) || bounds[1] < -90 || bounds[3] > 90 || bounds[1] > bounds[3] || bounds[0] < -180 || bounds[0] > 180 || bounds[2] < -180 || bounds[2] > 180) throw new RangeError('Invalid lift bounds');
    if (!Number.isFinite(request.metresPerPixel) || request.metresPerPixel <= 0) throw new RangeError('Invalid lift resolution');
    const native = manifest.surfaces.find(surface => surface.kind === 'native'), fine = manifest.surfaces.find(surface => surface.kind === 'fine');
    if (!native || !fine) return 'unavailable';
    request.signal.throwIfAborted();
    const root = `${this.options.baseUrl.replace(/\/+$/, '')}/v1/models/${encodeURIComponent(manifest.model)}/runs/${encodeURIComponent(manifest.buildId)}/data/${encodeURIComponent(frame)}`;
    const transport = new WindTransport(this.options.cache, this.budget, this.options, request.priority);
    let layout: Awaited<ReturnType<typeof loadWindFrame>>;
    try { layout = await loadWindFrame(transport, this.options.cache, { root, frame, buildId: manifest.buildId, expiresAtMs: build.expiresAtMs, native: native.grid, fine: fine.grid, signal: request.signal }); }
    catch (error) {
      transport.releaseAll();
      if (!(error instanceof WindFormatError)) throw error;
      if (!this.disposed) this.unsupportedBuilds.add(manifest.buildId);
      return 'unavailable';
    }
    if (!layout || this.disposed) { transport.releaseAll(); return 'unavailable'; }
    try { return this.choose(request, layout, fine.grid, root, transport); }
    catch (error) { transport.releaseAll(); throw error; }
  }

  private choose(request: LiftViewRequest, layout: NonNullable<Awaited<ReturnType<typeof loadWindFrame>>>, grid: Grid, root: string, transport: WindTransport): LiftPlan | 'unavailable' {
    const { manifest } = request.build, levels = [1, ...layout.descriptor.lift.map(level => level.stride)];
    const masks = new Map<number, TileMask | undefined>([[1, layout.fineMask]]);
    for (const level of layout.descriptor.lift) masks.set(level.stride, level.stride === 2 ? layout.fineMask : decodeTileMask(level.mask, liftOverviewLayout(grid, level.stride).total) ?? undefined);
    const coarsen = request.coarsen ?? 1;
    if (!Number.isFinite(coarsen) || coarsen < 1) throw new RangeError('Invalid lift coarsening');
    const chosen = selectLiftStride(levels, fineCellMetres(grid), request.metresPerPixel, coarsen > 1 ? undefined : this.previousStride.get(manifest.buildId));
    const fit = (from: number) => {
      for (const stride of levels.filter(item => item >= from)) {
        const chunkBytes = stride === 1 ? FINE_CHUNK_BYTES : LIFT_CHUNK_BYTES, size = stride === 1 ? FINE_TILE : LIFT_OVERVIEW_TILE_SIZE * stride;
        const cells = tileCellsForBounds(grid, request.bounds, size, 2 * stride, masks.get(stride), Math.floor(LIFT_VIEW_MAX_BYTES / chunkBytes));
        if (!cells) continue;
        const levelWidth = stride === 1 ? grid.width : Math.ceil(grid.width / stride), levelHeight = stride === 1 ? grid.height : Math.ceil(grid.height / stride);
        const { placements, box } = placeTiles(cells, stride === 1 ? FINE_TILE : LIFT_OVERVIEW_TILE_SIZE, levelWidth, levelHeight, grid.wrapLongitude);
        if (box.width * box.height * 6 > LIFT_MOSAIC_MAX_BYTES) continue;
        const kind = stride === 1 ? 'fine' : `lift-${stride}`;
        return { root, stride, planar: planarChunks(layout.descriptor), transport, placements, box, tasks: cells.map(cell => ({ kind, tile: cell.slot, bytes: chunkBytes })) };
      }
      return null;
    };
    let plan = fit(chosen);
    if (plan && coarsen > 1) {
      const coarser = levels.filter(item => item > plan!.stride);
      plan = coarser.length ? fit(coarser.find(item => item >= plan!.stride * coarsen) ?? coarser.at(-1)!) ?? plan : plan;
    }
    if (!plan) transport.releaseAll();
    return plan ?? 'unavailable';
  }

  private async fetch(plan: LiftPlan, request: LiftViewRequest): Promise<Map<number, DataView>> {
    const decode = (kind: string, bytes: Uint8Array) => kind === 'fine' ? validateChunk('fine', bytes, 0, 0, false, plan.planar) : validateLiftChunk(bytes, plan.planar);
    const chunks = await plan.transport.fetchChunks(plan.root, request.build.expiresAtMs, plan.tasks, request.signal, decode);
    const bySlot = new Map<number, DataView>();
    for (const chunk of chunks) bySlot.set(chunk.tile, chunk.decoded as DataView);
    return bySlot;
  }

  private mosaic(plan: LiftPlan, request: LiftViewRequest, chunks: Map<number, DataView>): LiftMosaic {
    const size = plan.stride === 1 ? FINE_TILE : LIFT_OVERVIEW_TILE_SIZE, { box } = plan, { width, height } = box;
    const texels = width * height, bytes = texels * 6;
    let lease: PreparationLease | null | undefined;
    if (this.budget) {
      lease = this.budget.reserve('lift-mosaic', bytes, request.priority);
      if (!lease) throw new WindCapacityError(undefined, 'preparation');
    }
    try {
      const msl = new Uint16Array(texels), agl = new Uint16Array(texels), mslFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE), aglFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE);
      for (const tile of plan.placements) {
        const view = chunks.get(tile.slot);
        if (view) (plan.stride === 1 ? copyFine : copyLift)(view, size, tile, box, msl, agl, mslFlags, aglFlags);
      }
      let released = false;
      return { buildId: request.build.manifest.buildId, frame: request.frame, stride: plan.stride, originX: box.x, originY: box.y, width, height,
        msl, agl, mslFlags, aglFlags, bytes, release() { if (!released) { released = true; lease?.release(); } } };
    } catch (error) { lease?.release(); throw error; }
  }
}

type Copy = (view: DataView, size: number, tile: Placement, box: LiftPlan['box'], msl: Uint16Array, agl: Uint16Array, mslFlags: Uint8Array, aglFlags: Uint8Array) => void;

/** Fine cells: halo cells (no output bit) stay outside, as in the pyramid. */
const copyFine: Copy = (view, size, tile, box, msl, agl, mslFlags, aglFlags) => {
  for (let row = 0; row < tile.rows; row++) {
    const target = (tile.y - box.y + row) * box.width + tile.x - box.x;
    for (let column = 0; column < tile.columns; column++) {
      const pos = (row * size + column) * WIND_FINE_CELL_BYTES, index = target + column;
      if ((view.getUint8(pos + FINE_CELL.packed) & 16) === 0) continue;
      const m = view.getUint8(pos + FINE_CELL.mslFlags), a = view.getUint8(pos + FINE_CELL.aglFlags);
      mslFlags[index] = m; aglFlags[index] = a;
      msl[index] = (m & STATUS_MASK) === STATUS_OUTSIDE ? 0 : view.getUint16(pos + FINE_CELL.liftMsl, true);
      agl[index] = (a & STATUS_MASK) === STATUS_OUTSIDE ? 0 : view.getUint16(pos + FINE_CELL.liftAgl, true);
    }
  }
};

const copyLift: Copy = (view, size, tile, box, msl, agl, mslFlags, aglFlags) => {
  for (let row = 0; row < tile.rows; row++) {
    const target = (tile.y - box.y + row) * box.width + tile.x - box.x;
    for (let column = 0; column < tile.columns; column++) {
      const pos = (row * size + column) * LIFT_OVERVIEW_CELL_BYTES, index = target + column;
      const m = view.getUint8(pos + 4), a = view.getUint8(pos + 5);
      mslFlags[index] = m; aglFlags[index] = a;
      msl[index] = (m & STATUS_MASK) === STATUS_OUTSIDE ? 0 : view.getUint16(pos, true);
      agl[index] = (a & STATUS_MASK) === STATUS_OUTSIDE ? 0 : view.getUint16(pos + 2, true);
    }
  }
};
