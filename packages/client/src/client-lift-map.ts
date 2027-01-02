import type { Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_OUTSIDE } from '@av/contracts/layers';
import { FINE_TOP, FINE_TOP_BYTES, validLiftFlags, FINE_CELL, FINE_CELL_OUTPUT, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, decodeTileMask, liftOverviewLayout, windLayout, type FrameLayout } from '@av/contracts/wind-data';
import type { PinnedBuild } from './client-types.ts';
import { NumericMosaicSource, type MosaicBox, type MosaicLevel, type MosaicPlan, type MosaicViewRequest, type Placement } from './client-numeric-mosaic.ts';
import { UnsupportedProjection } from './client-wind-transport.ts';
import { validateChunk, validateLiftChunk } from './client-wind-sampling.ts';

export type LiftLayer = 'usable-lift-msl' | 'usable-lift-agl';

/** One lift mosaic: stored lift values (`encodeLift`) and flag bytes for a box of level nodes. */
export interface LiftMosaic extends MosaicBox {
  readonly msl: Uint16Array;
  readonly agl: Uint16Array;
  readonly mslFlags: Uint8Array;
  readonly aglFlags: Uint8Array;
}

interface LiftViewRequest extends MosaicViewRequest {
  /** Overview wind already has terrain. It needs only MSL top and flags at full resolution. */
  topOnly?: boolean;
}

const FINE_CHUNK_BYTES = WIND_FINE_TILE_SIZE ** 2 * WIND_FINE_CELL_BYTES;
const LIFT_CHUNK_BYTES = LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES;

/**
 * Loads lift mosaics from map-data: the fine cells near the ground, or a `lift-{stride}`
 * pyramid level when zoomed out. Chunks share the wind cache, so fine chunks the wind layer
 * already fetched are not fetched again.
 */
export class LiftMapSource extends NumericMosaicSource<LiftViewRequest, LiftMosaic> {
  protected readonly leaseName = 'lift-mosaic';
  private supportsTop = true;

  override async load(request: LiftViewRequest): Promise<LiftMosaic | 'unavailable'> {
    try { return await super.load(request); }
    catch (error) {
      if (!(error instanceof UnsupportedProjection) || request.signal.aborted) throw error;
      this.supportsTop = false;
      return super.load(request);
    }
  }

  protected gridFor(build: PinnedBuild): Grid | undefined {
    return build.manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  }

  protected levelsFor(descriptor: FrameLayout, request: LiftViewRequest, grid: Grid): MosaicLevel[] {
    const fineMask = decodeTileMask(descriptor.fineMask, windLayout(grid.width, grid.height, descriptor.fineTileSize).count) ?? undefined;
    const fine = request.topOnly && this.supportsTop && !request.build.fromDevice
      ? { kind: FINE_TOP, projectedBytes: FINE_TOP_BYTES } : { kind: 'fine' };
    return [
      { stride: 1, ...fine, first: 0, tileNodes: WIND_FINE_TILE_SIZE, chunkBytes: FINE_CHUNK_BYTES, ...(fineMask ? { mask: fineMask } : {}) },
      ...descriptor.lift.map(level => {
        // Level 2 tiles are the fine tiles, so level 2 shares the fine mask.
        const mask = level.stride === 2 ? fineMask : decodeTileMask(level.mask, liftOverviewLayout(grid, level.stride).total) ?? undefined;
        return { stride: level.stride, kind: `lift-${level.stride}`, first: 0, tileNodes: LIFT_OVERVIEW_TILE_SIZE, chunkBytes: LIFT_CHUNK_BYTES, ...(mask ? { mask } : {}) };
      })
    ];
  }

  protected decode(plan: MosaicPlan, kind: string, bytes: Uint8Array): DataView {
    if (kind === FINE_TOP) {
      if (bytes.length !== FINE_TOP_BYTES || !bytes.subarray(2 * WIND_FINE_TILE_SIZE ** 2).every(validLiftFlags)) throw new Error('Invalid lift top');
      return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    return kind === 'fine' ? validateChunk('fine', bytes, 0, 0, false) as DataView : validateLiftChunk(bytes);
  }

  protected texelBytes(texels: number): number { return texels * 6; }

  protected assemble(plan: MosaicPlan, request: LiftViewRequest, chunks: Map<number, DataView>, lease: { bytes: number; release(): void }): LiftMosaic {
    const { box, level } = plan, { width, height } = box, texels = width * height;
    const msl = new Uint16Array(texels), agl = new Uint16Array(texels), mslFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE), aglFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE);
    const copy = level.kind === FINE_TOP ? copyTop : level.stride === 1 ? copyFine : copyLift;
    for (const tile of plan.placements) {
      const view = chunks.get(tile.slot);
      if (view) copy(view, level.tileNodes, tile, box, msl, agl, mslFlags, aglFlags);
    }
    return { buildId: request.build.manifest.buildId, frame: request.frame, stride: level.stride, originX: box.x, originY: box.y, width, height,
      msl, agl, mslFlags, aglFlags, bytes: lease.bytes, release: lease.release };
  }
}

type Copy = (view: DataView, size: number, tile: Placement, box: MosaicPlan['box'], msl: Uint16Array, agl: Uint16Array, mslFlags: Uint8Array, aglFlags: Uint8Array) => void;

const copyTop: Copy = (view, size, tile, box, msl, _agl, mslFlags) => {
  const cells = size ** 2;
  for (let row = 0; row < tile.rows; row++) {
    const target = (tile.y - box.y + row) * box.width + tile.x - box.x;
    for (let column = 0; column < tile.columns; column++) {
      const i = row * size + column, flags = view.getUint8(2 * cells + i);
      mslFlags[target + column] = flags;
      if ((flags & STATUS_MASK) !== STATUS_OUTSIDE) msl[target + column] = view.getUint8(i) | (view.getUint8(cells + i) << 8);
    }
  }
};

/** Fine cells: halo cells (no output bit) stay outside, as in the pyramid. */
const copyFine: Copy = (view, size, tile, box, msl, agl, mslFlags, aglFlags) => {
  for (let row = 0; row < tile.rows; row++) {
    const target = (tile.y - box.y + row) * box.width + tile.x - box.x;
    for (let column = 0; column < tile.columns; column++) {
      const pos = (row * size + column) * WIND_FINE_CELL_BYTES, index = target + column;
      if ((view.getUint8(pos + FINE_CELL.packed) & FINE_CELL_OUTPUT) === 0) continue;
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
