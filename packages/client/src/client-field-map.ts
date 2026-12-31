import type { Grid, GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_OUTSIDE, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import { FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_ENCODINGS, FIELD_TILE_SIZE, decodeTileMask, fieldKind, fieldLayout, fieldLevelOffsets, interleaveBytePlanesInPlace, type FrameLayout } from '@av/contracts/wind-data';
import type { PinnedBuild } from './client-types.ts';
import { NumericMosaicSource, type MosaicBox, type NumericMosaicOptions, type MosaicLevel, type MosaicPlan, type MosaicViewRequest, type Placement } from './client-numeric-mosaic.ts';
import { overviewCoordinate } from './client-wind-sampling.ts';

/** One scalar-field mosaic: stored values and flag bytes for a box of level nodes, with the field's encoding. */
export interface FieldMosaic extends MosaicBox {
  readonly layer: string;
  /** value = (stored − offset) / scale where the status is valid. */
  readonly scale: number;
  readonly offset: number;
  readonly values: Uint16Array;
  readonly flags: Uint8Array;
}

export interface FieldViewRequest extends MosaicViewRequest {
  /** A layer the build publishes as a scalar field (`fieldLayers`). */
  layer: string;
}

/** Decoded value of texel `index`, or null unless its status is valid. `cover` mosaics pack mean % in the low byte. */
export function fieldValue(mosaic: Pick<FieldMosaic, 'layer' | 'values' | 'flags' | 'scale' | 'offset'>, index: number): number | null {
  if ((mosaic.flags[index]! & STATUS_MASK) !== STATUS_VALID) return null;
  const stored = FIELD_ENCODINGS[mosaic.layer as LayerId]?.aggregate === 'cover' ? mosaic.values[index]! & 0xff : mosaic.values[index]!;
  return (stored - mosaic.offset) / mosaic.scale;
}

/**
 * Index of the mosaic texel nearest to (`lat`, `lon`), or -1 outside the mosaic. `geometry` is the
 * prepared geometry of the native `grid` (`prepareGridGeometry`); a wrapped grid's texels repeat
 * one level width apart.
 */
export function mosaicTexelAt(mosaic: Pick<MosaicBox, 'stride' | 'originX' | 'originY' | 'width' | 'height'>, grid: Grid, geometry: GridGeometry, lat: number, lon: number): number {
  const point = geometry.geographicToGrid(lat, lon);
  if (!point) return -1;
  const { stride } = mosaic, node = (value: number) => Math.round(stride === 1 ? value : (value - (stride - 1) / 2) / stride);
  let x = node(point.x) - mosaic.originX;
  const y = node(point.y) - mosaic.originY;
  if (grid.wrapLongitude && (x < 0 || x >= mosaic.width)) {
    const levelWidth = Math.ceil(grid.width / stride);
    x = ((x % levelWidth) + levelWidth) % levelWidth;
  }
  return x < 0 || y < 0 || x >= mosaic.width || y >= mosaic.height ? -1 : y * mosaic.width + x;
}

/**
 * Bilinearly samples a scalar-field mosaic at (`lat`, `lon`) using the same overview coordinate
 * mapping and valid-donor fallback as `WindDataSource.sampleOverview`. Returns null outside the
 * mosaic or when the owning cell is not valid.
 */
export function sampleFieldMosaic(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, lat: number, lon: number): number | null {
  const point = geometry.geographicToGrid(lat, lon);
  if (!point || point.x < 0 || point.y < 0 || (!grid.wrapLongitude && point.x > grid.width - 1) || point.y > grid.height - 1) return null;
  const { stride, originX, originY, width, height } = mosaic;
  const levelWidth = Math.ceil(grid.width / stride), levelHeight = Math.ceil(grid.height / stride);
  const at = (row: number, column: number): number | null => {
    let x = column - originX;
    const y = row - originY;
    if (grid.wrapLongitude && (x < 0 || x >= width)) x = ((x % levelWidth) + levelWidth) % levelWidth;
    return x < 0 || y < 0 || x >= width || y >= height ? null : fieldValue(mosaic, y * width + x);
  };
  const ox = grid.wrapLongitude ? Math.floor((point.x + 0.5) / stride) % levelWidth : Math.min(levelWidth - 1, Math.floor((point.x + 0.5) / stride));
  const oy = Math.min(levelHeight - 1, Math.floor((point.y + 0.5) / stride));
  const owner = at(oy, ox);
  if (owner === null) return null;
  const x = overviewCoordinate(point.x, grid.width, stride, grid.wrapLongitude), y = overviewCoordinate(point.y, grid.height, stride);
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  let value = 0;
  for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy);
    if (!weight) continue;
    const column = grid.wrapLongitude ? ((x0 + dx) % levelWidth + levelWidth) % levelWidth : Math.max(0, Math.min(levelWidth - 1, x0 + dx));
    const row = Math.max(0, Math.min(levelHeight - 1, y0 + dy));
    const donor = at(row, column);
    if (donor === null) return owner;
    value += donor * weight;
  }
  return value;
}

/** A field chunk: 64×64 three-byte cells whose flags carry a status and support bits. */
export function validateFieldChunk(bytes: Uint8Array): DataView {
  if (bytes.length !== FIELD_CHUNK_BYTES) throw new Error('Invalid field chunk size');
  interleaveBytePlanesInPlace(bytes, FIELD_CELL_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = 2; pos < bytes.length; pos += FIELD_CELL_BYTES) {
    const flags = bytes[pos]!;
    if ((flags & STATUS_MASK) === STATUS_OUTSIDE && flags !== STATUS_OUTSIDE) throw new Error('Invalid field chunk');
  }
  return view;
}

/** Copy a validated chunk into its mosaic. Mark every received texel in `read`, including outside and unavailable cells. */
export function copyFieldChunk(mosaic: FieldMosaic, tile: Placement, view: DataView, read?: Uint8Array): void {
  const { values, flags, originX, originY, width } = mosaic;
  for (let row = 0; row < tile.rows; row++) {
    const target = (tile.y - originY + row) * width + tile.x - originX;
    for (let column = 0; column < tile.columns; column++) {
      const pos = (row * FIELD_TILE_SIZE + column) * FIELD_CELL_BYTES, status = view.getUint8(pos + 2);
      flags[target + column] = status;
      values[target + column] = (status & STATUS_MASK) === STATUS_OUTSIDE ? 0 : view.getUint16(pos, true);
    }
    read?.fill(1, target, target + tile.columns);
  }
}

/**
 * Loads mosaics of a native-grid scalar field (the map-data `fields`): the native cells, or a
 * coarser level of the field's pyramid when zoomed out. Each layer keeps its own level hysteresis.
 */
export class FieldMapSource extends NumericMosaicSource<FieldViewRequest, FieldMosaic> {
  protected readonly leaseName = 'field-mosaic';
  /** Build/layer pairs already reported missing once a frame descriptor carries `fields` without that layer. */
  private readonly missing = new Set<string>();

  /**
   * `onFieldMissing` runs once per build and layer whose frames carry fields but not that layer (published before it);
   * `derivedTexelBytes` is what the caller keeps per texel of a layer's mosaic, charged to its lease.
   */
  constructor(private readonly fieldOptions: NumericMosaicOptions & { onFieldMissing?: (buildId: string, layer: string) => void; derivedTexelBytes?: (layer: string) => number }) { super(fieldOptions); }

  protected override derivedTexelBytes(request: FieldViewRequest): number { return this.fieldOptions.derivedTexelBytes?.(request.layer) ?? 0; }

  protected gridFor(build: PinnedBuild): Grid | undefined {
    return build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  }

  protected override strideKey(request: FieldViewRequest): string { return `${request.build.manifest.buildId}|${request.layer}`; }

  protected levelsFor(descriptor: FrameLayout, request: FieldViewRequest, grid: Grid): MosaicLevel[] {
    const field = descriptor.fields?.find(item => item.layer === request.layer);
    if (!field) {
      const key = `${request.build.manifest.buildId}|${request.layer}`;
      if (descriptor.fields && !this.missing.has(key)) {
        this.missing.add(key);
        this.fieldOptions.onFieldMissing?.(request.build.manifest.buildId, request.layer);
      }
      return [];
    }
    const offsets = fieldLevelOffsets(grid, field.levels);
    return field.levels.map((level, index) => {
      const mask = decodeTileMask(level.mask, fieldLayout(grid, level.stride).total) ?? undefined;
      return { stride: level.stride, kind: fieldKind(field.layer), first: offsets[index]!, tileNodes: FIELD_TILE_SIZE, chunkBytes: FIELD_CHUNK_BYTES, ...(mask ? { mask } : {}) };
    });
  }

  /** Map-data from before scalar fields has none in any frame, so the build is unsupported here at once. */
  protected override buildLacks(descriptor: FrameLayout): boolean { return !descriptor.fields; }

  protected decode(_plan: MosaicPlan, _kind: string, bytes: Uint8Array): DataView { return validateFieldChunk(bytes); }

  protected texelBytes(texels: number): number { return texels * FIELD_CELL_BYTES; }

  protected assemble(plan: MosaicPlan, request: FieldViewRequest, chunks: Map<number, DataView>, lease: { bytes: number; release(): void }): FieldMosaic {
    const { box, level } = plan, { width, height } = box, texels = width * height;
    const field = plan.descriptor.fields!.find(item => item.layer === request.layer)!;
    const mosaic: FieldMosaic = {
      buildId: request.build.manifest.buildId, frame: request.frame, layer: request.layer, stride: level.stride,
      originX: box.x, originY: box.y, width, height, scale: field.scale, offset: field.offset,
      values: new Uint16Array(texels), flags: new Uint8Array(texels).fill(STATUS_OUTSIDE), bytes: lease.bytes, release: lease.release
    };
    for (const tile of plan.placements) {
      const view = chunks.get(tile.slot);
      if (view) copyFieldChunk(mosaic, tile, view);
    }
    return mosaic;
  }
}
