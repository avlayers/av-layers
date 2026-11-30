import type { Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_OUTSIDE } from '@av/contracts/layers';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, decodeTileMask, liftOverviewLayout, planarChunks, windLayout, type WindFrame } from '@av/contracts/wind-data';
import type { PinnedBuild } from './client-types.ts';
import { NumericMosaicSource, type MosaicBox, type MosaicLevel, type MosaicPlan, type MosaicViewRequest, type Placement } from './client-numeric-mosaic.ts';
import { validateChunk, validateLiftChunk } from './client-wind-sampling.ts';

export { MOSAIC_VIEW_MAX_BYTES as LIFT_VIEW_MAX_BYTES, fineCellMetres, selectLiftStride } from './client-numeric-mosaic.ts';

export type LiftLayer = 'usable-lift-msl' | 'usable-lift-agl';

/** One lift mosaic: stored lift values (`encodeLift`) and flag bytes for a box of level nodes. */
export interface LiftMosaic extends MosaicBox {
  readonly msl: Uint16Array;
  readonly agl: Uint16Array;
  readonly mslFlags: Uint8Array;
  readonly aglFlags: Uint8Array;
}

export type LiftViewRequest = MosaicViewRequest;

const FINE_TILE = 64, FINE_CHUNK_BYTES = FINE_TILE * FINE_TILE * WIND_FINE_CELL_BYTES;
const LIFT_CHUNK_BYTES = LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES;

/**
 * Loads lift mosaics from v4 or v5 map-data: the fine cells near the ground, or a `lift-{stride}`
 * pyramid level when zoomed out. Chunks share the wind cache, so fine chunks the wind layer
 * already fetched are not fetched again.
 */
export class LiftMapSource extends NumericMosaicSource<LiftViewRequest, LiftMosaic> {
  protected readonly leaseName = 'lift-mosaic';

  protected gridFor(build: PinnedBuild): Grid | undefined {
    return build.manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  }

  protected levelsFor(descriptor: WindFrame, _request: LiftViewRequest, grid: Grid): MosaicLevel[] {
    const fineMask = decodeTileMask(descriptor.fineMask, windLayout(grid.width, grid.height, descriptor.fineTileSize).count) ?? undefined;
    return [
      { stride: 1, kind: 'fine', first: 0, tileNodes: FINE_TILE, chunkBytes: FINE_CHUNK_BYTES, ...(fineMask ? { mask: fineMask } : {}) },
      ...descriptor.lift.map(level => {
        // Level 2 tiles are the fine tiles, so level 2 shares the fine mask.
        const mask = level.stride === 2 ? fineMask : decodeTileMask(level.mask, liftOverviewLayout(grid, level.stride).total) ?? undefined;
        return { stride: level.stride, kind: `lift-${level.stride}`, first: 0, tileNodes: LIFT_OVERVIEW_TILE_SIZE, chunkBytes: LIFT_CHUNK_BYTES, ...(mask ? { mask } : {}) };
      })
    ];
  }

  protected decode(plan: MosaicPlan, kind: string, bytes: Uint8Array): DataView {
    const planar = planarChunks(plan.descriptor);
    return kind === 'fine' ? validateChunk('fine', bytes, 0, 0, false, planar) as DataView : validateLiftChunk(bytes, planar);
  }

  protected texelBytes(texels: number): number { return texels * 6; }

  protected assemble(plan: MosaicPlan, request: LiftViewRequest, chunks: Map<number, DataView>, lease: { bytes: number; release(): void }): LiftMosaic {
    const { box, level } = plan, { width, height } = box, texels = width * height;
    const msl = new Uint16Array(texels), agl = new Uint16Array(texels), mslFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE), aglFlags = new Uint8Array(texels).fill(STATUS_OUTSIDE);
    for (const tile of plan.placements) {
      const view = chunks.get(tile.slot);
      if (view) (level.stride === 1 ? copyFine : copyLift)(view, level.tileNodes, tile, box, msl, agl, mslFlags, aglFlags);
    }
    return { buildId: request.build.manifest.buildId, frame: request.frame, stride: level.stride, originX: box.x, originY: box.y, width, height,
      msl, agl, mslFlags, aglFlags, bytes: lease.bytes, release: lease.release };
  }
}

type Copy = (view: DataView, size: number, tile: Placement, box: MosaicPlan['box'], msl: Uint16Array, agl: Uint16Array, mslFlags: Uint8Array, aglFlags: Uint8Array) => void;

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
