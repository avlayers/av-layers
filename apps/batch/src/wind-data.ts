import { createHash } from 'node:crypto';
import { mkdir, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sparseCoverageLookup, type SparseCoverage } from '@av/contracts/sparse-coverage';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK } from '@av/contracts/layers';
import { MAX_WIND_LEVELS, MAX_WIND_TILE_SIZE, MAX_WIND_FRAMES, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_ENCODINGS, FIELD_TILE_SIZE, FINE_CELL, FINE_CELL_OUTPUT, LIFT_VALUE_OFFSET, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD, fieldKind, fieldLayout, fieldLevelOffsets, fieldStrides, fromBytePlanes, toBytePlanes, CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT, STABLE_MASK, STABLE_SHIFT, STABLE_STRONG, STABLE_UNKNOWN, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MAX, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT, STAR_NO_LIFT_SHARE, WIND_FRAME_VERSION, decodeLift, encodeLift, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, liftOverviewLayout, liftOverviewStrides, WIND_CHUNK_LIMIT, WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, WIND_HEIGHTS, WIND_LIFT_MODE, WIND_MSL_HEIGHTS, WIND_OVERVIEW_CELLS, WIND_OVERVIEW_MODES, WIND_OVERVIEW_TILE_SIZE, encodeOverviewMode, overviewStrides, windOverviewLayout, windFrameLayout, windFrameParts, WIND_FRAME_LIMIT, WIND_FRAME_MAX_PAGES, WIND_INDEX_ENTRIES, WIND_ROOT_LIMIT, assertWindFrameLayout, encodeTileMask, windFrameSchema, parseWindFrame, parseFrameLayout, windDataSchema, windLayout, type FieldEncoding, type FrameLayout, type WindFrame } from '@av/contracts/wind-data';
import { SAMPLE_BLOCK_SIZE, encodeBoundedJson, parseBoundedJson, renderedFrames, sameGrid, sameJsonValue, type ManifestV5, type WholeDomainGrid } from '@av/contracts';
import { decodeStarReason, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_WIND_PROFILE_MISSING } from '@av/forecast';
import { encodeWindColumns } from '@av/records/wind';
import { normalizedWindColumn } from '@av/forecast/wind';
import type { GridField } from '@av/records/sampler';
import type { NormalizedFrame } from '@av/forecast/inputs';
import { sparseActiveIndices } from './whole-domain/coverage.js';
import type { WholeDomainPrepared } from './whole-domain/prepare.js';
import { BUILD_BUDGETS, MAX_FORECAST_RECEIPT_ENTRIES, MAX_V5_SHARD_BYTES } from './capacity.js';
import { readLocalFile, sha256 } from './local-file.js';

type WindGrids = Pick<WholeDomainGrid, 'native' | 'fine'>;

/** `shardMapFrames` (default `mapFrames`) bounds the map frames one shard receipt lists. */
interface WindCapacity { mapFrames: number; shardMapFrames?: number; numericBytes: number; estimatedPeakBytes: number; workingSet?: Record<string, number> }
interface WindTerrain { elevationM: Float32Array; valid: Uint8Array }
interface WindObject { key: string; bytes: number; sha256: string; contentType: string }
interface WindSparsity { activeIndices?: Uint32Array; fineCoverage?: SparseCoverage }

interface TileSelection { total: number; count: number; tiles?: number[]; mask?: string }

function selectActiveTiles(grid: WholeDomainGrid['native'], size: number, kind: 'wind' | 'fine', sparsity?: WindSparsity): TileSelection {
  if (!Number.isSafeInteger(grid.width) || !Number.isSafeInteger(grid.height) || grid.width < 1 || grid.height < 1) throw new Error('Invalid wind grid dimensions');
  const cols = Math.ceil(grid.width / size), rows = Math.ceil(grid.height / size), total = cols * rows;
  if (!Number.isSafeInteger(total) || total < 1) throw new Error('Invalid wind grid dimensions');
  const present = new Uint8Array(Math.ceil(total / 8));
  let populated = false;
  if (kind === 'wind' && sparsity?.activeIndices?.length) {
    populated = true;
    for (let i = 0; i < sparsity.activeIndices.length; i++) {
      const idx = sparsity.activeIndices[i]!, x = idx % grid.width, y = Math.floor(idx / grid.width);
      if (x >= 0 && x < grid.width && y >= 0 && y < grid.height) {
        const t = Math.floor(y / size) * cols + Math.floor(x / size);
        present[t >> 3] |= 1 << (t & 7);
      }
    }
  } else if (kind === 'fine' && sparsity?.fineCoverage) {
    populated = true;
    const cov = sparsity.fineCoverage, blockCols = Math.ceil(cov.width / SAMPLE_BLOCK_SIZE);
    for (let i = 0; i < cov.blockIds.length; i++) {
      const id = cov.blockIds[i]!, bx = id % blockCols, by = Math.floor(id / blockCols);
      const t = Math.floor((by * SAMPLE_BLOCK_SIZE) / size) * cols + Math.floor((bx * SAMPLE_BLOCK_SIZE) / size);
      if (t >= 0 && t < total) present[t >> 3] |= 1 << (t & 7);
    }
  }
  if (!populated) return { total, count: total };
  const tiles: number[] = [];
  for (let t = 0; t < total; t++) if (present[t >> 3]! & (1 << (t & 7))) tiles.push(t);
  if (!tiles.length || tiles.length === total) return { total, count: total };
  return { total, count: tiles.length, tiles, mask: encodeTileMask(present, total) };
}

// WND2 layout from #106. Switch to smaller tiles before the chunk byte limit.
const FULL_TILE_MAX_LEVELS = 77, DEEP_TILE_SIZE = 8;

export function estimateWindData(maxLevels: number, plan: WindGrids, capacity: WindCapacity, sparsity?: WindSparsity) {
  const tileSize = maxLevels <= FULL_TILE_MAX_LEVELS ? MAX_WIND_TILE_SIZE : DEEP_TILE_SIZE;
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > MAX_WIND_LEVELS || !Number.isSafeInteger(capacity.mapFrames) || capacity.mapFrames < 1 || capacity.mapFrames > MAX_WIND_FRAMES || !Number.isSafeInteger(capacity.numericBytes) || capacity.numericBytes < 0 || !Number.isSafeInteger(capacity.estimatedPeakBytes) || capacity.estimatedPeakBytes < 0) throw new Error('Invalid wind capacity');
  const windSel = selectActiveTiles(plan.native, tileSize, 'wind', sparsity), fineSel = selectActiveTiles(plan.fine, WIND_FINE_TILE_SIZE, 'fine', sparsity);
  if (windSel.count > WIND_INDEX_ENTRIES * WIND_FRAME_MAX_PAGES || fineSel.count > WIND_INDEX_ENTRIES * WIND_FRAME_MAX_PAGES) throw new Error('Wind grid exceeds index budget');
  const wind = windLayout(plan.native.width, plan.native.height, tileSize, maxLevels, windSel.count);
  const fine = windLayout(plan.fine.width, plan.fine.height, WIND_FINE_TILE_SIZE, undefined, fineSel.count);
  const overviews = overviewStrides(plan.native).map(stride => windOverviewLayout(plan.native, stride));
  const overviewBytes = overviews.reduce((sum, item) => sum + item.count * (item.chunkBytes + 32), 0);
  const lifts = liftOverviewStrides(plan.fine).map(stride => {
    const sel = selectLiftTiles(plan.fine, stride, fineSel);
    return { ...liftOverviewLayout(plan.fine, stride, sel.count), mask: stride === 2 ? 0 : sel.mask?.length ?? 0 };
  });
  const liftBytes = lifts.reduce((sum, item) => sum + item.count * (item.chunkBytes + 32), 0);
  // Every published scalar field is counted, plus the overview terrain datum, whether or not the product carries each layer.
  const fieldLevels = selectFieldLevels(plan.native, sparsity), fieldCount = Object.keys(FIELD_ENCODINGS).length + 1;
  const fieldChunks = fieldLevels.reduce((sum, sel) => sum + sel.count, 0);
  const fieldBytes = fieldCount * fieldChunks * (FIELD_CHUNK_BYTES + 32), fieldPages = fieldCount * Math.ceil(fieldChunks / WIND_INDEX_ENTRIES);
  const fieldMasks = fieldCount * fieldLevels.reduce((sum, sel) => sum + (sel.mask?.length ?? 0), 0);
  const windChunkBytes = wind.chunkBytes, fineChunkBytes = fine.chunkBytes;
  const pages = wind.pages + fine.pages + overviews.reduce((sum, item) => sum + item.pages, 0) + lifts.reduce((sum, item) => sum + item.pages, 0) + fieldPages;
  const objects = capacity.mapFrames * (2 * pages + 1) + 1;
  if ((capacity.shardMapFrames ?? capacity.mapFrames) * (2 * pages + 1) > MAX_FORECAST_RECEIPT_ENTRIES) throw new Error('Wind objects exceed receipt budget');
  const frameDescriptorBytes = 1024 + fieldCount * 256 + pages * 192 + (windSel.mask?.length ?? 0) + (fineSel.mask?.length ?? 0) + lifts.reduce((sum, item) => sum + item.mask, 0) + fieldMasks;
  const rootDescriptorBytes = 1024 + capacity.mapFrames * 256;
  const encodedBytes = capacity.mapFrames * (windSel.count * windChunkBytes + fineSel.count * fineChunkBytes + (windSel.count + fineSel.count) * 32 + overviewBytes + liftBytes + fieldBytes + frameDescriptorBytes) + rootDescriptorBytes;
  const shardBytes = Math.max(Math.min(windSel.count, WIND_INDEX_ENTRIES) * windChunkBytes, Math.min(fineSel.count, WIND_INDEX_ENTRIES) * fineChunkBytes, ...overviews.map(item => Math.min(item.count, WIND_INDEX_ENTRIES) * item.chunkBytes), ...lifts.map(item => Math.min(item.count, WIND_INDEX_ENTRIES) * item.chunkBytes), Math.min(fieldChunks, WIND_INDEX_ENTRIES) * FIELD_CHUNK_BYTES);
  const uploadBytes = 2 * shardBytes;
  // Sequential post-loop wind upload runs after archivesAndValidation frees its buffers.
  const postLoopOverlap = Math.min(uploadBytes, capacity.workingSet?.archivesAndValidation ?? 0);
  const scalarOffsets = plan.native.width * plan.native.height * Uint32Array.BYTES_PER_ELEMENT;
  const peakWithWindBytes = capacity.estimatedPeakBytes + scalarOffsets + 8 * 1024 * 1024 + uploadBytes - postLoopOverlap;
  if (windChunkBytes > WIND_CHUNK_LIMIT || shardBytes > MAX_V5_SHARD_BYTES || frameDescriptorBytes > WIND_FRAME_LIMIT || rootDescriptorBytes > WIND_ROOT_LIMIT || !Number.isSafeInteger(encodedBytes) || !Number.isSafeInteger(capacity.numericBytes + encodedBytes) || capacity.numericBytes + encodedBytes > BUILD_BUDGETS.numericBytes || peakWithWindBytes > BUILD_BUDGETS.workingSetBytes) throw new Error('Wind data exceeds build capacity');
  return { tileSize, encodedBytes, objects, shardBytes, peakWithWindBytes, frameDescriptorBytes, fieldPages, fieldMasks };
}

interface WindLift { msl: GridField; agl: GridField }

const INT16_MIN = -32768, INT16_MAX = 32767;
/** Stored lift and flags for one layer; a value the uint16 encoding cannot hold is unavailable. */
function liftCell(field: GridField, offset: number | undefined): { stored: number; flags: number } {
  if (offset === undefined) return { stored: 0, flags: STATUS_OUTSIDE };
  const value = field.values[offset]!, flags = field.flags[offset]!, status = flags & STATUS_MASK;
  const stored = Number.isFinite(value) ? Math.round(value) + LIFT_VALUE_OFFSET : -1;
  if (stored < 0 || stored > 0xffff) return { stored: 0, flags: (flags & SUPPORT_MASK) | STATUS_UNAVAILABLE };
  return { stored: status >= STATUS_UNAVAILABLE ? 0 : stored, flags };
}

/** One fine tile: int16 terrain, uint16 MSL and AGL lift, both flag bytes and the packed terrain status. */
export function encodeFineTargets(prepared: Pick<WholeDomainPrepared, 'plan' | 'fine'>, terrain: WindTerrain, lift: WindLift, x0: number, y0: number): Uint8Array {
  const grid = prepared.plan.fine, size = WIND_FINE_TILE_SIZE, data = new Uint8Array(size * size * WIND_FINE_CELL_BYTES);
  const view = new DataView(data.buffer);
  for (let i = 0; i < size * size; i++) {
    const x = x0 + i % size, y = y0 + Math.floor(i / size);
    const cell = x < grid.width && y < grid.height ? sparseCoverageLookup(prepared.fine.mask.coverage, x, y) : undefined;
    const pos = i * WIND_FINE_CELL_BYTES, elevation = cell == null ? Number.NaN : Math.round(terrain.elevationM[cell.offset]!);
    const valid = cell != null && terrain.valid[cell.offset] === 1 && elevation >= INT16_MIN && elevation <= INT16_MAX;
    const terrainStatus = cell == null ? STATUS_OUTSIDE : valid ? STATUS_VALID : STATUS_UNAVAILABLE;
    const msl = liftCell(lift.msl, cell?.offset), agl = liftCell(lift.agl, cell?.offset);
    view.setInt16(pos + FINE_CELL.terrain, valid ? elevation : 0, true);
    view.setUint16(pos + FINE_CELL.liftMsl, msl.stored, true);
    view.setUint16(pos + FINE_CELL.liftAgl, agl.stored, true);
    view.setUint8(pos + FINE_CELL.mslFlags, msl.flags);
    view.setUint8(pos + FINE_CELL.aglFlags, agl.flags);
    view.setUint8(pos + FINE_CELL.packed, terrainStatus | (cell?.output ? FINE_CELL_OUTPUT : 0));
  }
  return data;
}

/** One lift layer of a pyramid cell: decoded metres and the flags byte. */
interface LiftCell { value: number; flags: number }
const SUPPORT_SCRATCH = new Uint8Array(8);

/**
 * Aggregates up to four inputs of one lift layer. Outside or missing inputs win when they
 * outnumber covered ones, then unavailable when it outnumbers valid and no-lift together;
 * valid wins ties with no-lift, no-lift wins ties with unavailable.
 */
export function aggregateLift(inputs: readonly LiftCell[], count = inputs.length): LiftCell {
  let valid = 0, noLift = 0, unavailable = 0, outside = 0, validSum = 0, noLiftSum = 0;
  const support = SUPPORT_SCRATCH.fill(0);
  for (let i = 0; i < count; i++) {
    const input = inputs[i]!;
    const status = input.flags & STATUS_MASK;
    if (status === STATUS_VALID) {
      valid++; validSum += input.value;
      for (let bit = 2; bit < 8; bit++) if (input.flags & (1 << bit)) support[bit]++;
    } else if (status === STATUS_NO_LIFT) { noLift++; noLiftSum += input.value; }
    else if (status === STATUS_UNAVAILABLE) unavailable++;
    else outside++;
  }
  const covered = valid + noLift + unavailable;
  if (covered === 0 || covered < outside) return { value: 0, flags: STATUS_OUTSIDE };
  // Mostly unknown children say too little to stand for the parent.
  if (unavailable > valid + noLift) return { value: 0, flags: STATUS_UNAVAILABLE };
  if (valid > 0 && valid >= noLift) {
    let flags = STATUS_VALID;
    for (let bit = 2; bit < 8; bit++) if (support[bit]! >= Math.ceil(valid / 2)) flags |= 1 << bit;
    return { value: Math.round(validSum / valid), flags: flags & (STATUS_MASK | SUPPORT_MASK) };
  }
  if (noLift > 0 && noLift >= unavailable) return { value: Math.round(noLiftSum / noLift), flags: STATUS_NO_LIFT };
  return { value: 0, flags: STATUS_UNAVAILABLE };
}

/** Level tiles that cover any stored fine tile; a level tile spans `stride / 2` fine tiles a side. */
function selectLiftTiles(fine: WholeDomainGrid['fine'], stride: number, fineSel: TileSelection): TileSelection {
  const layout = liftOverviewLayout(fine, stride);
  if (!fineSel.tiles) return { total: layout.total, count: layout.total };
  const fineColumns = Math.ceil(fine.width / WIND_FINE_TILE_SIZE), span = stride / 2, present = new Uint8Array(Math.ceil(layout.total / 8));
  for (const tile of fineSel.tiles) {
    const t = Math.floor(Math.floor(tile / fineColumns) / span) * layout.columns + Math.floor((tile % fineColumns) / span);
    present[t >> 3] |= 1 << (t & 7);
  }
  const tiles: number[] = [];
  for (let t = 0; t < layout.total; t++) if (present[t >> 3]! & (1 << (t & 7))) tiles.push(t);
  if (tiles.length === layout.total) return { total: layout.total, count: layout.total };
  return { total: layout.total, count: tiles.length, tiles, mask: encodeTileMask(present, layout.total) };
}

/** Storage slot of a logical tile, or -1; sparse selections list tiles in ascending order. */
function slotOf(sel: TileSelection, tile: number): number {
  const tiles = sel.tiles;
  if (!tiles) return tile < sel.total ? tile : -1;
  let lo = 0, hi = tiles.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (tiles[mid]! < tile) lo = mid + 1; else hi = mid; }
  return tiles[lo] === tile ? lo : -1;
}

const storedLift = (cell: LiftCell): number => (cell.flags & STATUS_MASK) < STATUS_UNAVAILABLE ? encodeLift(cell.value) : 0;
const OUTSIDE_CELL: LiftCell = { value: 0, flags: STATUS_OUTSIDE };

/** Writes one 6-byte pyramid cell. */
function setLiftCell(view: DataView, pos: number, msl: LiftCell, agl: LiftCell): void {
  view.setUint16(pos, storedLift(msl), true);
  view.setUint16(pos + 2, storedLift(agl), true);
  view.setUint8(pos + 4, msl.flags);
  view.setUint8(pos + 5, agl.flags);
}

const setOutside = (cell: LiftCell): void => { cell.value = 0; cell.flags = STATUS_OUTSIDE; };

/** Reads a fine cell's two lift layers into `msl` and `agl`; halo cells (no output bit) count as outside. */
function fineLift(view: DataView, pos: number, msl: LiftCell, agl: LiftCell): void {
  if ((view.getUint8(pos + FINE_CELL.packed) & FINE_CELL_OUTPUT) === 0) { setOutside(msl); setOutside(agl); return; }
  msl.value = decodeLift(view.getUint16(pos + FINE_CELL.liftMsl, true)); msl.flags = view.getUint8(pos + FINE_CELL.mslFlags);
  agl.value = decodeLift(view.getUint16(pos + FINE_CELL.liftAgl, true)); agl.flags = view.getUint8(pos + FINE_CELL.aglFlags);
}

function liftChild(view: DataView, pos: number, msl: LiftCell, agl: LiftCell): void {
  msl.value = decodeLift(view.getUint16(pos, true)); msl.flags = view.getUint8(pos + 4);
  agl.value = decodeLift(view.getUint16(pos + 2, true)); agl.flags = view.getUint8(pos + 5);
}

/**
 * One lift pyramid tile. Level 2 aggregates 2×2 cells of the one fine tile under it; higher
 * levels aggregate 2×2 cells of the level below. `read` returns a stored child tile or null.
 */
async function encodeLiftTile(fine: WholeDomainGrid['fine'], stride: number, tx: number, ty: number,
  read: (kind: string, tile: number) => Promise<DataView | null>, signal?: AbortSignal): Promise<Uint8Array> {
  const size = LIFT_OVERVIEW_TILE_SIZE, bytes = new Uint8Array(size * size * LIFT_OVERVIEW_CELL_BYTES), view = new DataView(bytes.buffer);
  const level = liftOverviewLayout(fine, stride);
  const child = stride === 2
    ? { kind: 'fine', size: WIND_FINE_TILE_SIZE, width: fine.width, height: fine.height, cellBytes: WIND_FINE_CELL_BYTES, decode: fineLift }
    : { kind: `lift-${stride / 2}`, size, ...liftOverviewLayout(fine, stride / 2), cellBytes: LIFT_OVERVIEW_CELL_BYTES, decode: liftChild };
  const columns = Math.ceil(child.width / child.size), rows = Math.ceil(child.height / child.size);
  const tiles = new Map<number, DataView | null>();
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const cx = stride === 2 ? tx : tx * 2 + dx, cy = stride === 2 ? ty : ty * 2 + dy;
    if (cx >= columns || cy >= rows) continue;
    const tile = cy * columns + cx;
    if (!tiles.has(tile)) tiles.set(tile, await read(child.kind, tile));
  }
  // Scratch cells reused for every output cell; the pyramid touches tens of millions per frame.
  const msl: LiftCell[] = Array.from({ length: 4 }, () => ({ value: 0, flags: 0 })), agl: LiftCell[] = Array.from({ length: 4 }, () => ({ value: 0, flags: 0 }));
  for (let i = 0; i < size * size; i++) {
    if ((i & 1023) === 0) signal?.throwIfAborted();
    const x = tx * size + i % size, y = ty * size + Math.floor(i / size), pos = i * LIFT_OVERVIEW_CELL_BYTES;
    if (x >= level.width || y >= level.height) { setLiftCell(view, pos, OUTSIDE_CELL, OUTSIDE_CELL); continue; }
    let n = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++, n++) {
      const cx = x * 2 + dx, cy = y * 2 + dy;
      const data = cx < child.width && cy < child.height ? tiles.get(Math.floor(cy / child.size) * columns + Math.floor(cx / child.size)) : null;
      if (data) child.decode(data, ((cy % child.size) * child.size + cx % child.size) * child.cellBytes, msl[n]!, agl[n]!);
      else { setOutside(msl[n]!); setOutside(agl[n]!); }
    }
    setLiftCell(view, pos, aggregateLift(msl, n), aggregateLift(agl, n));
  }
  return bytes;
}

// Scalar fields: native-grid layers published as numeric pyramids, stored as `FIELD_ENCODINGS` says.

/** Stored tiles of each field level: native tiles over acquired cells, then every level tile over a stored one below. */
function selectFieldLevels(native: WholeDomainGrid['native'], sparsity?: WindSparsity): TileSelection[] {
  const base = selectActiveTiles(native, FIELD_TILE_SIZE, 'wind', sparsity), levels = [base];
  for (const stride of fieldStrides(native).slice(1)) {
    const layout = fieldLayout(native, stride), below = fieldLayout(native, stride / 2);
    if (!base.tiles) { levels.push({ total: layout.total, count: layout.total }); continue; }
    const present = new Uint8Array(Math.ceil(layout.total / 8));
    for (const tile of levels.at(-1)!.tiles ?? Array.from({ length: below.total }, (_, i) => i)) {
      const t = Math.floor(Math.floor(tile / below.columns) / 2) * layout.columns + Math.floor((tile % below.columns) / 2);
      present[t >> 3] |= 1 << (t & 7);
    }
    const tiles: number[] = [];
    for (let t = 0; t < layout.total; t++) if (present[t >> 3]! & (1 << (t & 7))) tiles.push(t);
    levels.push(tiles.length === layout.total ? { total: layout.total, count: layout.total } : { total: layout.total, count: tiles.length, tiles, mask: encodeTileMask(present, layout.total) });
  }
  return levels;
}

const writeFieldCell = (view: DataView, pos: number, stored: number, flags: number): void => { view.setUint16(pos, stored, true); view.setUint8(pos + 2, flags); };

type ScalarIndex = ReturnType<typeof scalarIndex>;

/** One scratch table per writer. Zero marks halo, support and outside cells; packed offset zero is a valid output. */
export function scalarIndex(coverage: SparseCoverage, scratch?: Uint32Array) {
  const { width, height } = coverage;
  const offsets = scratch?.fill(0) ?? new Uint32Array(width * height);
  for (const index of sparseActiveIndices(coverage)) {
    const cell = sparseCoverageLookup(coverage, index % width, Math.floor(index / width));
    if (cell?.output) offsets[index] = cell.offset + 1;
  }
  return { coverage, offsets, offsetAt: (x: number, y: number) => x < width && y < height ? offsets[y * width + x]! - 1 : -1 };
}

// Read native contributors once per level. Averaging rounded child percentages loses small patches.
function encodeCoverTile({ coverage, offsetAt }: ScalarIndex, field: GridField & { coverage?: SparseCoverage },
  stride: number, tx: number, ty: number): Uint8Array {
  if (field.coverage && field.coverage !== coverage) throw new Error('Cloud cover needs native coverage');
  const size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  for (let i = 0; i < size * size; i++) {
    const x0 = (tx * size + i % size) * stride, y0 = (ty * size + Math.floor(i / size)) * stride;
    const x1 = Math.min(coverage.width, x0 + stride), y1 = Math.min(coverage.height, y0 + stride);
    let sum = 0, max = 0, count = 0, coveredCount = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const offset = offsetAt(x, y);
      if (offset < 0) continue;
      coveredCount++;
      const at = field.coverage ? offset : y * coverage.width + x, raw = field.values[at]!;
      if ((field.flags[at]! & STATUS_MASK) !== STATUS_VALID || !(raw >= -1e-4 && raw <= 100 + 1e-4)) continue;
      const value = Math.min(100, Math.max(0, raw));
      sum += value; max = Math.max(max, value); count++;
    }
    const pos = i * FIELD_CELL_BYTES;
    if (!coveredCount) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    const area = (x1 - x0) * (y1 - y0);
    const majorityCovered = coveredCount * 2 >= area;
    if (!count || (majorityCovered && count * 2 < area)) {
      writeFieldCell(view, pos, 0, majorityCovered ? STATUS_UNAVAILABLE : STATUS_OUTSIDE);
      continue;
    }
    const share = count === area ? 63 : Math.max(1, Math.min(62, Math.round(63 * count / area)));
    writeFieldCell(view, pos, Math.round(sum / count) | (Math.round(max) << 8), STATUS_VALID | (share << 2));
  }
  return bytes;
}

/**
 * One native field tile; cells outside the output coverage are outside, and values the encoding
 * cannot hold are unavailable. A field packed on the coverage (it carries `coverage`) is read at
 * the cell's packed offset; a dense field (`deriveFrame`'s precip-rate) at y × width + x. A valid cell
 * carries the field's `storm` level in its flags.
 */
function encodeFieldBase({ coverage, offsetAt }: ScalarIndex, field: GridField & { coverage?: SparseCoverage }, encoding: FieldEncoding, tx: number, ty: number): Uint8Array {
  if (field.coverage && field.coverage !== coverage) throw new Error('A packed native field must use the native output coverage');
  const packed = field.coverage !== undefined;
  if (!packed && field.values.length !== coverage.width * coverage.height) throw new Error('A dense native field must cover the whole native grid');
  const size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  for (let i = 0; i < size * size; i++) {
    const x = tx * size + i % size, y = ty * size + Math.floor(i / size), pos = i * FIELD_CELL_BYTES;
    const offset = offsetAt(x, y);
    if (offset < 0) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    const at = packed ? offset : y * coverage.width + x, flags = field.flags[at]!, status = flags & STATUS_MASK;
    if (status >= STATUS_UNAVAILABLE) { writeFieldCell(view, pos, 0, flags & (STATUS_MASK | SUPPORT_MASK)); continue; }
    const stored = Math.round(field.values[at]! * encoding.scale) + encoding.offset;
    if (!Number.isFinite(stored) || stored < 0 || stored > 0xffff) writeFieldCell(view, pos, 0, (flags & SUPPORT_MASK) | STATUS_UNAVAILABLE);
    else writeFieldCell(view, pos, stored, (flags & (STATUS_MASK | SUPPORT_MASK)) | ((field.storm?.[at] ?? 0) << PRECIP_STORM_SHIFT));
  }
  return bytes;
}

/** Levels whose cells span at most this many native cells keep a lone star hazard (as one fifteenth) and a lone Cloud base hilltop. */
const FLOOR_CELLS = 64;
/** Hazard-critical scalar fields whose coarse overviews propagate any covered `STATUS_UNAVAILABLE` child within `FLOOR_CELLS` (`stride <= 8`) rather than majority-voting. */
const CONSERVATIVE_UNAVAILABLE_FIELDS: ReadonlySet<string> = new Set([
  'surface-lcl-msl', 'wind-gust-10m', 'precip-rate', 'star-rating', 'cape-jkg'
]);

/**
 * One star rating tile at `stride` (1 is native), from the native cells under each cell: outside when
 * outside cells outnumber covered ones, the hazard share of rated cells in bits 2–5 (no-lift at half),
 * and the second-best valid stars, so one stray cell does not set the area's best.
 */
function encodeStarTile(
  { coverage, offsetAt }: ScalarIndex,
  field: GridField & { coverage?: SparseCoverage },
  encoding: FieldEncoding,
  stride: number,
  tx: number,
  ty: number,
  reason?: GridField & { coverage?: SparseCoverage },
  anyUnavailable = stride * stride <= FLOOR_CELLS
): Uint8Array {
  if (!field.coverage || field.coverage !== coverage) throw new Error('The star rating must be packed on the native output coverage');
  const useReason = Boolean(reason && (!reason.coverage || reason.coverage === coverage));
  const size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  for (let i = 0; i < size * size; i++) {
    const x0 = (tx * size + i % size) * stride, y0 = (ty * size + Math.floor(i / size)) * stride, pos = i * FIELD_CELL_BYTES;
    let valid = 0, hazard = 0, unavailable = 0, outside = 0, best = -1, second = -1, missingHazard = 0;
    for (let y = y0; y < y0 + stride; y++) for (let x = x0; x < x0 + stride; x++) {
      const offset = offsetAt(x, y);
      if (offset < 0) { outside++; continue; }
      const status = field.flags[offset]! & STATUS_MASK, value = field.values[offset]!;
      if (useReason) {
        const rOff = reason!.coverage ? offset : y * coverage.width + x;
        const rSt = reason!.flags[rOff]! & STATUS_MASK, rVal = reason!.values[rOff]!;
        const code = Number.isFinite(rVal) ? Math.round(rVal) : -1;
        const dec = code >= 0 ? decodeStarReason(code) : null;
        if (rSt >= STATUS_UNAVAILABLE || !dec || dec.factor === 'hazard-data-missing'
          || (dec.checks & (STAR_CHECK_HAZARD_INPUT_MISSING | STAR_CHECK_WIND_PROFILE_MISSING)) !== 0) {
          missingHazard = STAR_HAZARD_MISSING;
        }
      }
      if (status === STATUS_NO_LIFT) hazard++;
      else if (status === STATUS_VALID && Number.isFinite(value)) {
        const stored = Math.round(value * encoding.scale) + encoding.offset;
        if (stored < 0 || stored > 0xffff) unavailable++;
        else {
          valid++;
          if (value > best) { second = best; best = value; } else if (value > second) second = value;
        }
      } else unavailable++;
    }
    const covered = valid + hazard + unavailable;
    if (covered === 0 || covered < outside) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    const share = valid + hazard > 0 ? hazard / (valid + hazard) : 0;
    let fifteenths = Math.round(share * STAR_HAZARD_MAX);
    if (share > 0 && fifteenths === 0 && stride * stride <= FLOOR_CELLS) fifteenths = 1;
    // Hazard-critical: any unavailable covered child within `FLOOR_CELLS` marks the cell unavailable while preserving hazard share and missing-reason bits; continental strides fall back to majority-unavailable.
    if (valid + hazard === 0 || (anyUnavailable ? unavailable > 0 : unavailable > valid + hazard)) {
      writeFieldCell(view, pos, 0, STATUS_UNAVAILABLE | (fifteenths << STAR_HAZARD_SHIFT) | missingHazard);
      continue;
    }
    const value = second >= 0 ? second : Math.max(0, best);
    writeFieldCell(view, pos, Math.round(value * encoding.scale) + encoding.offset, (share >= STAR_NO_LIFT_SHARE ? STATUS_NO_LIFT : STATUS_VALID) | (fifteenths << STAR_HAZARD_SHIFT) | missingHazard);
  }
  return bytes;
}

/**
 * One Cloud base (surface-LCL) tile at `stride` (1 is native), from the native cells under each cell and their `cloud` bits:
 * outside when outside cells outnumber covered ones, unavailable when any covered cell is unavailable within `FLOOR_CELLS`
 * (or unavailable cells outnumber valid ones at coarser strides). Tier: cumulus when at least half the valid cells have it
 * (spreads out when half of those spread), else maybe when cumulus and maybe reach half, else blue.
 * Hilltops: any cell while a cell spans at most `FLOOR_CELLS` native cells, then a quarter of the valid cells.
 * Land: half the valid cells, or wherever the hilltop bit is kept, so a coastal range keeps its hatch. The base is the mean of
 * the cells of the chosen tier and above (all valid cells for blue). Stable air (`STABLE_SHIFT`): unknown unless half the valid
 * cells know it, then the strongest class half of those reach.
 */
export function encodeCloudTile(
  { coverage, offsetAt }: ScalarIndex,
  field: GridField & { coverage?: SparseCoverage },
  encoding: FieldEncoding,
  stride: number,
  tx: number,
  ty: number,
  anyUnavailable = stride * stride <= FLOOR_CELLS
): Uint8Array {
  if (!field.coverage || field.coverage !== coverage) throw new Error('The Cloud base field must be packed on the native output coverage');
  const cloud = field.cloud;
  if (!cloud) throw new Error('The Cloud base field needs its cloud bits (the star pass)');
  const size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  const count = new Int32Array(4), sum = new Float64Array(4), stable = new Int32Array(4);
  for (let i = 0; i < size * size; i++) {
    const x0 = (tx * size + i % size) * stride, y0 = (ty * size + Math.floor(i / size)) * stride, pos = i * FIELD_CELL_BYTES;
    let valid = 0, unavailable = 0, outside = 0, hills = 0, land = 0;
    count.fill(0); sum.fill(0); stable.fill(0);
    for (let y = y0; y < y0 + stride; y++) for (let x = x0; x < x0 + stride; x++) {
      const offset = offsetAt(x, y);
      if (offset < 0) { outside++; continue; }
      const status = field.flags[offset]! & STATUS_MASK, value = field.values[offset]!;
      const cellStored = Number.isFinite(value) ? Math.round(value * encoding.scale) + encoding.offset : -1;
      if (status !== STATUS_VALID || cellStored < 0 || cellStored > 0xffff) { unavailable++; continue; }
      const bits = cloud[offset]!, tier = (bits & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT;
      valid++; count[tier]!++; sum[tier]! += value;
      if (bits & CLOUD_HILLS) hills++;
      if (bits & CLOUD_LAND) land++;
      stable[(bits & STABLE_MASK) >> STABLE_SHIFT]!++;
    }
    const covered = valid + unavailable;
    if (covered === 0 || covered < outside) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    // Hazard-critical within `FLOOR_CELLS`: any unavailable covered child marks the cell unavailable; continental strides fall back to majority-unavailable.
    if (valid === 0 || (anyUnavailable ? unavailable > 0 : unavailable > valid)) { writeFieldCell(view, pos, 0, STATUS_UNAVAILABLE); continue; }
    const drawn = count[CLOUD_CUMULUS]! + count[CLOUD_SPREADS]!, maybe = count[CLOUD_MAYBE]!;
    const tier = drawn * 2 >= valid ? (count[CLOUD_SPREADS]! * 2 >= drawn ? CLOUD_SPREADS : CLOUD_CUMULUS) : (drawn + maybe) * 2 >= valid ? CLOUD_MAYBE : 0;
    let n = 0, total = 0;
    for (let t = tier === CLOUD_SPREADS ? CLOUD_CUMULUS : tier; t < 4; t++) { n += count[t]!; total += sum[t]!; }
    const keepHills = stride * stride <= FLOOR_CELLS ? hills > 0 : hills * 4 >= valid;
    // Stable air: the strongest class that at least half the cells of known stability reach.
    const known = valid - stable[STABLE_UNKNOWN]!;
    let stableClass = STABLE_UNKNOWN;
    for (let k = STABLE_STRONG, reach = 0; k > STABLE_UNKNOWN && known * 2 >= valid; k--) if ((reach += stable[k]!) * 2 >= known) { stableClass = k; break; }
    const flags = STATUS_VALID | (tier << CLOUD_TIER_SHIFT) | (keepHills ? CLOUD_HILLS : 0) | (keepHills || land * 2 >= valid ? CLOUD_LAND : 0) | (stableClass << STABLE_SHIFT);
    const stored = Math.round(total / n * encoding.scale) + encoding.offset;
    if (!Number.isFinite(stored) || stored < 0 || stored > 0xffff) writeFieldCell(view, pos, 0, STATUS_UNAVAILABLE);
    else writeFieldCell(view, pos, stored, flags);
  }
  return bytes;
}

/**
 * Aggregates up to four stored field cells by `encoding.aggregate`. Status and support follow
 * `aggregateLift`, except hazard-critical fields within `FLOOR_CELLS` (`anyUnavailable`) propagate
 * `STATUS_UNAVAILABLE` from any covered child; `max` keeps the largest valid stored value; `min`
 * keeps the smallest; `rain` keeps the mean and gives a covered cell the strongest storm level of
 * its covered children.
 */
function aggregateField(inputs: readonly LiftCell[], encoding: FieldEncoding, count = inputs.length, anyUnavailable = false): LiftCell {
  const cell = aggregateLift(inputs, count);
  if (anyUnavailable && (cell.flags & STATUS_MASK) !== STATUS_OUTSIDE) {
    for (let i = 0; i < count; i++) {
      if ((inputs[i]!.flags & STATUS_MASK) === STATUS_UNAVAILABLE) {
        cell.value = 0;
        cell.flags = STATUS_UNAVAILABLE;
        break;
      }
    }
  }
  if (encoding.aggregate === 'rain') {
    if ((cell.flags & STATUS_MASK) === STATUS_OUTSIDE) return cell;
    let level = 0;
    for (let i = 0; i < count; i++) if ((inputs[i]!.flags & STATUS_MASK) !== STATUS_OUTSIDE) level = Math.max(level, inputs[i]!.flags & PRECIP_STORM_MASK);
    cell.flags = (cell.flags & ~PRECIP_STORM_MASK) | level;
    return cell;
  }
  if (encoding.aggregate === 'mean' || (cell.flags & STATUS_MASK) !== STATUS_VALID) return cell;
  if (encoding.aggregate === 'min') {
    let min = Infinity;
    for (let i = 0; i < count; i++) {
      const input = inputs[i]!;
      if ((input.flags & STATUS_MASK) === STATUS_VALID && input.value < min) { min = input.value; cell.value = input.value; }
    }
    return cell;
  }
  let max = -1;
  for (let i = 0; i < count; i++) {
    const input = inputs[i]!;
    if ((input.flags & STATUS_MASK) === STATUS_VALID && input.value > max) { max = input.value; cell.value = input.value; }
  }
  return cell;
}

/**
 * One native overview-terrain tile: the terrain elevation (m MSL) that `encodeOverview` adds
 * `WIND_HEIGHTS` to at each native cell, outside wherever `encodeOverview` marks a cell outside.
 */
function encodeOverviewTerrainBase(plan: WindGrids, fineCoverage: SparseCoverage, terrain: WindTerrain, slotFor: (index: number) => number, tx: number, ty: number): Uint8Array {
  const { native, fine } = plan, size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  const factor = native.kind === 'lambert-conformal' && fine.kind === 'lambert-conformal' ? native.dxM / fine.dxM
    : native.kind !== 'lambert-conformal' && fine.kind !== 'lambert-conformal' ? native.dx / fine.dx : 1;
  for (let i = 0; i < size * size; i++) {
    const x = tx * size + i % size, y = ty * size + Math.floor(i / size), pos = i * FIELD_CELL_BYTES;
    const slot = x < native.width && y < native.height ? slotFor(y * native.width + x) : -1;
    const fxCenter = Math.round(x * factor), fyCenter = Math.round(y * factor);
    const target = slot < 0 ? null : sparseCoverageLookup(fineCoverage, fxCenter, fyCenter);
    if (!target?.output) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    const centerM = terrain.elevationM[target.offset]!;
    const valid = terrain.valid[target.offset] === 1 && Number.isFinite(centerM);
    const stored = valid ? Math.round(centerM * OVERVIEW_TERRAIN_ENCODING.scale) + OVERVIEW_TERRAIN_ENCODING.offset : -1;
    if (!valid || stored < 0 || stored > 0xffff) { writeFieldCell(view, pos, 0, STATUS_UNAVAILABLE); continue; }
    let maxFineM = centerM;
    if (factor > 1) {
      const fx0 = Math.max(0, Math.floor((x - 0.5) * factor + 0.5)), fx1 = Math.min(fine.width - 1, Math.ceil((x + 0.5) * factor));
      const fy0 = Math.max(0, Math.floor((y - 0.5) * factor + 0.5)), fy1 = Math.min(fine.height - 1, Math.ceil((y + 0.5) * factor));
      for (let fy = fy0; fy <= fy1; fy++) for (let fx = fx0; fx <= fx1; fx++) {
        const sub = sparseCoverageLookup(fineCoverage, fx, fy);
        if (sub && terrain.valid[sub.offset] === 1) {
          const elev = terrain.elevationM[sub.offset]!;
          if (elev > maxFineM) maxFineM = elev;
        }
      }
    }
    const reliefBins = maxFineM > centerM ? Math.min(63, Math.ceil((maxFineM - centerM) / OVERVIEW_TERRAIN_CREST_STEP_M)) : 0;
    writeFieldCell(view, pos, stored, STATUS_VALID | (reliefBins << OVERVIEW_TERRAIN_CREST_SHIFT));
  }
  return bytes;
}

/** One field level tile: each cell aggregates 2×2 stored cells of the level below (`aggregateField`). */
async function encodeFieldLevel(native: WholeDomainGrid['native'], encoding: FieldEncoding, stride: number, tx: number, ty: number, read: (tile: number) => Promise<DataView | null>, signal?: AbortSignal, anyUnavailable = false): Promise<Uint8Array> {
  const size = FIELD_TILE_SIZE, bytes = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(bytes.buffer);
  const level = fieldLayout(native, stride), child = fieldLayout(native, stride / 2), tiles = new Map<number, DataView | null>();
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const cx = tx * 2 + dx, cy = ty * 2 + dy;
    if (cx < child.columns && cy < child.rows && !tiles.has(cy * child.columns + cx)) tiles.set(cy * child.columns + cx, await read(cy * child.columns + cx));
  }
  const inputs: LiftCell[] = Array.from({ length: 4 }, () => ({ value: 0, flags: 0 }));
  for (let i = 0; i < size * size; i++) {
    if ((i & 1023) === 0) signal?.throwIfAborted();
    const x = tx * size + i % size, y = ty * size + Math.floor(i / size), pos = i * FIELD_CELL_BYTES;
    if (x >= level.width || y >= level.height) { writeFieldCell(view, pos, 0, STATUS_OUTSIDE); continue; }
    let n = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++, n++) {
      const cx = x * 2 + dx, cy = y * 2 + dy, input = inputs[n]!;
      const data = cx < child.width && cy < child.height ? tiles.get(Math.floor(cy / size) * child.columns + Math.floor(cx / size)) : null;
      if (!data) { input.value = 0; input.flags = STATUS_OUTSIDE; continue; }
      const at = ((cy % size) * size + cx % size) * FIELD_CELL_BYTES;
      input.value = data.getUint16(at, true); input.flags = data.getUint8(at + 2);
    }
    const cell = aggregateField(inputs, encoding, n, anyUnavailable);
    writeFieldCell(view, pos, (cell.flags & STATUS_MASK) < STATUS_UNAVAILABLE ? cell.value : 0, cell.flags);
  }
  return bytes;
}

function columnWind(column: ReturnType<typeof normalizedWindColumn>, height: number | 'surface') {
  if (height === 'surface') return column.surface;
  for (let i = 0; i < column.levels.length; i++) {
    const a = column.levels[i], b = column.levels[i + 1];
    if (!a) continue;
    if (height === a.height) return a.wind;
    if (b && height > a.height && height < b.height) {
      const t = (height - a.height) / (b.height - a.height);
      return { u: a.wind.u + t * (b.wind.u - a.wind.u), v: a.wind.v + t * (b.wind.v - a.wind.v) };
    }
  }
  return null;
}

/** True when `height` lies below an intact wind column's lowest valid level (`samplePackedWindColumns`). */
function belowWindColumn(column: ReturnType<typeof normalizedWindColumn>, height: number, modelGroundM: number): boolean {
  if (!column.surface) return false;
  const j = column.levels.findIndex(level => level !== null);
  if (j < 0 || height >= column.levels[j]!.height) return false;
  if (j <= 1 || (Number.isFinite(modelGroundM) && height <= modelGroundM)) return true;
  const a = column.levels[j]!.wind;
  return column.levels[j + 1] != null && a.u === column.surface.u && a.v === column.surface.v;
}

/** Per mode and cell: float64 sumU, sumV and uint32 valid, noLift, unavailable, outside counts. */
const OVERVIEW_SCRATCH_CELL_BYTES = 32;
const OVERVIEW_SCRATCH_PLANE_BYTES = WIND_OVERVIEW_CELLS * OVERVIEW_SCRATCH_CELL_BYTES;
const OVERVIEW_SCRATCH_TILE_BYTES = WIND_OVERVIEW_MODES * OVERVIEW_SCRATCH_PLANE_BYTES;

function overviewModeChunk(view: DataView): Uint8Array {
  const u = new Float32Array(WIND_OVERVIEW_CELLS), v = new Float32Array(WIND_OVERVIEW_CELLS), status = new Uint8Array(WIND_OVERVIEW_CELLS);
  for (let cell = 0; cell < WIND_OVERVIEW_CELLS; cell++) {
    const pos = cell * OVERVIEW_SCRATCH_CELL_BYTES;
    const valid = view.getUint32(pos + 16, true), noLift = view.getUint32(pos + 20, true);
    const unavail = view.getUint32(pos + 24, true), outside = view.getUint32(pos + 28, true);
    const covered = valid + noLift + unavail;
    if (valid > 0) {
      if (noLift > valid && covered >= outside) status[cell] = STATUS_NO_LIFT;
      else {
        status[cell] = STATUS_VALID;
        u[cell] = view.getFloat64(pos, true) / valid;
        v[cell] = view.getFloat64(pos + 8, true) / valid;
      }
    } else if (covered > 0 && covered >= outside) {
      status[cell] = noLift > 0 && noLift >= unavail ? STATUS_NO_LIFT : STATUS_UNAVAILABLE;
    } else {
      status[cell] = STATUS_OUTSIDE;
    }
  }
  return encodeOverviewMode(u, v, status);
}

async function encodeOverview(reader: (name: string) => Promise<FileHandle>, stride: number, x0: number, y0: number, frame: NormalizedFrame,
  prepared: WholeDomainPrepared, terrain: WindTerrain, lift: GridField, slotFor: (index: number) => number, signal?: AbortSignal): Promise<Uint8Array> {
  const size = WIND_OVERVIEW_TILE_SIZE, bytes = new Uint8Array(OVERVIEW_SCRATCH_TILE_BYTES), view = new DataView(bytes.buffer);
  const { native, fine } = prepared.plan, grid = windOverviewLayout(native, stride);
  const previous = stride > 2 ? windOverviewLayout(native, stride / 2) : undefined;
  const children = new Map<number, DataView>();
  if (previous) {
    const width = Math.ceil(previous.width / size);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      const tx = x0 * 2 / size + x, ty = y0 * 2 / size + y;
      if (tx >= width || ty >= Math.ceil(previous.height / size)) continue;
      const tile = ty * width + tx, data = new Uint8Array(OVERVIEW_SCRATCH_TILE_BYTES);
      const result = await (await reader(`overview-${stride / 2}.scratch`)).read(data, 0, data.length, tile * data.length);
      if (result.bytesRead !== data.length) throw new Error('Wind overview child missing');
      children.set(tile, new DataView(data.buffer));
    }
  }
  const factor = native.kind === 'lambert-conformal' && fine.kind === 'lambert-conformal' ? native.dxM / fine.dxM
    : native.kind !== 'lambert-conformal' && fine.kind !== 'lambert-conformal' ? native.dx / fine.dx : 1;
  const sumU = new Float64Array(WIND_OVERVIEW_MODES), sumV = new Float64Array(WIND_OVERVIEW_MODES);
  const counts = new Uint32Array(WIND_OVERVIEW_MODES), noLift = new Uint32Array(WIND_OVERVIEW_MODES), unavail = new Uint32Array(WIND_OVERVIEW_MODES);
  for (let i = 0; i < size * size; i++) {
    signal?.throwIfAborted();
    const x = x0 + i % size, y = y0 + Math.floor(i / size), pos = i * OVERVIEW_SCRATCH_CELL_BYTES;
    if (x >= grid.width || y >= grid.height) continue;
    if (previous) {
      const childCols = Math.ceil(previous.width / size);
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        let u = 0, v = 0, validCount = 0, noLiftCount = 0, unavailCount = 0, outsideCount = 0;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const cx = x * 2 + dx, cy = y * 2 + dy;
          if (cx >= previous.width || cy >= previous.height) continue;
          const child = children.get(Math.floor(cy / size) * childCols + Math.floor(cx / size))!;
          const offset = ((cy % size) * size + cx % size) * OVERVIEW_SCRATCH_CELL_BYTES + mode * OVERVIEW_SCRATCH_PLANE_BYTES;
          u += child.getFloat64(offset, true);
          v += child.getFloat64(offset + 8, true);
          validCount += child.getUint32(offset + 16, true);
          noLiftCount += child.getUint32(offset + 20, true);
          unavailCount += child.getUint32(offset + 24, true);
          outsideCount += child.getUint32(offset + 28, true);
        }
        const offset = pos + mode * OVERVIEW_SCRATCH_PLANE_BYTES;
        view.setFloat64(offset, u, true);
        view.setFloat64(offset + 8, v, true);
        view.setUint32(offset + 16, validCount, true);
        view.setUint32(offset + 20, noLiftCount, true);
        view.setUint32(offset + 24, unavailCount, true);
        view.setUint32(offset + 28, outsideCount, true);
      }
      continue;
    }
    sumU.fill(0); sumV.fill(0); counts.fill(0); noLift.fill(0); unavail.fill(0);
    let outsideCells = 0;
    for (let dy = 0; dy < stride; dy++) for (let dx = 0; dx < stride; dx++) {
      const nx = x * stride + dx, ny = y * stride + dy;
      if (nx >= native.width || ny >= native.height) continue;
      const slot = slotFor(ny * native.width + nx);
      const target = slot < 0 ? null : sparseCoverageLookup(prepared.fine.mask.coverage, Math.round(nx * factor), Math.round(ny * factor));
      if (!target?.output) { outsideCells++; continue; }
      const column = normalizedWindColumn(frame, slot);
      const fineGroundValid = terrain.valid[target.offset] === 1 && Number.isFinite(terrain.elevationM[target.offset]);
      const fineGroundM = terrain.elevationM[target.offset]!;
      const modelGroundM = frame.missing.terrain[slot] ? NaN : frame.terrainM[slot]!;
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        let status: number, height: number | 'surface' = 'surface';
        if (mode === 0) {
          status = STATUS_VALID;
        } else if (mode === WIND_LIFT_MODE) {
          status = Number.isFinite(lift.values[target.offset]) ? lift.flags[target.offset]! & STATUS_MASK : STATUS_UNAVAILABLE;
          height = lift.values[target.offset]!;
        } else if (mode > WIND_LIFT_MODE) {
          height = WIND_MSL_HEIGHTS[mode - WIND_LIFT_MODE - 1]!;
          status = !fineGroundValid ? STATUS_UNAVAILABLE : height <= fineGroundM ? STATUS_NO_LIFT : STATUS_VALID;
        } else {
          status = fineGroundValid ? STATUS_VALID : STATUS_UNAVAILABLE;
          height = fineGroundM + WIND_HEIGHTS[mode - 1]!;
        }
        const wind = status === STATUS_VALID ? columnWind(column, height) : null;
        if (status === STATUS_VALID && !wind) {
          status = mode > WIND_LIFT_MODE && belowWindColumn(column, height as number, modelGroundM) ? STATUS_NO_LIFT : STATUS_UNAVAILABLE;
        }
        if (status === STATUS_NO_LIFT) noLift[mode]++;
        else if (wind) { sumU[mode] += wind.u; sumV[mode] += wind.v; counts[mode]++; }
        else unavail[mode]++;
      }
    }
    for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
      const offset = pos + mode * OVERVIEW_SCRATCH_PLANE_BYTES;
      view.setFloat64(offset, sumU[mode]!, true);
      view.setFloat64(offset + 8, sumV[mode]!, true);
      view.setUint32(offset + 16, counts[mode]!, true);
      view.setUint32(offset + 20, noLift[mode]!, true);
      view.setUint32(offset + 24, unavail[mode]!, true);
      view.setUint32(offset + 28, outsideCells, true);
    }
  }
  return bytes;
}

/** Stream bounded wind chunks and retain their publication receipts until finish. */
export function createWindDataWriter(root: string, model: string, buildId: string, maxLevels: number, plan: WindGrids, capacity: WindCapacity, signalOuter?: AbortSignal, sparsity?: WindSparsity) {
  const { tileSize } = estimateWindData(maxLevels + 1, plan, capacity, sparsity);
  const prefix = `builds/${model}/${buildId}/map-data`, directory = resolve(root, prefix);
  const frames: Array<{ id: string; bytes: number; sha256: string }> = [];
  const layouts: ReturnType<typeof layoutOf>[] = [];
  const objects: WindObject[] = [];
  let indexed: ScalarIndex | undefined;
  const outputs = (coverage: SparseCoverage) => {
    if (indexed?.coverage !== coverage) {
      if (coverage.width !== plan.native.width || coverage.height !== plan.native.height) throw new Error('Invalid native coverage dimensions');
      indexed = scalarIndex(coverage, indexed?.offsets);
    }
    return indexed;
  };
  async function writeFrame(frame: NormalizedFrame, id: string, lift: WindLift, prepared: WholeDomainPrepared, terrain: WindTerrain, frameSignal?: AbortSignal, native?: Partial<Record<string, GridField>>) {
    const signal = frameSignal && signalOuter ? AbortSignal.any([signalOuter, frameSignal]) : frameSignal ?? signalOuter;
    signal?.throwIfAborted();
    if (frames.length >= capacity.mapFrames || frame.hgtM.length < 1 || frame.hgtM.length > maxLevels || !sameGrid(prepared.plan.native, plan.native) || !sameGrid(prepared.plan.fine, plan.fine)) throw new Error('Wind frame exceeds admitted capacity');
    const frameSparsity: WindSparsity = sparsity ?? { activeIndices: frame.activeIndices, fineCoverage: prepared.fine?.mask.coverage };
    const windSel = selectActiveTiles(prepared.plan.native, tileSize, 'wind', frameSparsity);
    const fineSel = selectActiveTiles(prepared.plan.fine, WIND_FINE_TILE_SIZE, 'fine', frameSparsity);
    const frameObjects: typeof objects = [];
    await mkdir(resolve(directory, id), { recursive: true });
    const slots = frame.activeIndices;
    const slotFor = (index: number) => {
      let lo = 0, hi = slots.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (slots[mid] < index) lo = mid + 1; else hi = mid; }
      return slots[lo] === index ? lo : -1;
    };
    const liftSels = new Map(liftOverviewStrides(plan.fine).map(stride => [stride, selectLiftTiles(plan.fine, stride, fineSel)] as const));
    // Read handles for pyramid children, closed when the frame ends.
    const readers = new Map<string, Promise<FileHandle>>();
    const reader = (name: string): Promise<FileHandle> => {
      let handle = readers.get(name);
      if (!handle) { handle = open(resolve(directory, id, name), 'r'); readers.set(name, handle); }
      return handle;
    };
    /** Reads a written byte-plane chunk back, interleaved, or null when `sel` does not store `tile`. */
    const readStored = async (kind: string, sel: TileSelection, tile: number, chunkBytes: number, cellBytes: number): Promise<DataView | null> => {
      const slot = slotOf(sel, tile);
      return slot < 0 ? null : readChunk(kind, slot, chunkBytes, cellBytes);
    };
    /** Reads written chunk `slot` of `kind` back, interleaved; a pyramid writes children before parents, so it is on disk. */
    const readChunk = async (kind: string, slot: number, chunkBytes: number, cellBytes: number): Promise<DataView> => {
      const data = new Uint8Array(chunkBytes), { bytesRead } = await (await reader(`${kind}-${Math.floor(slot / WIND_INDEX_ENTRIES)}.bin`)).read(data, 0, chunkBytes, slot % WIND_INDEX_ENTRIES * chunkBytes);
      if (bytesRead !== chunkBytes) throw new Error('Pyramid child missing');
      return new DataView(fromBytePlanes(data, cellBytes).buffer);
    };
    const readChild = (kind: string, tile: number): Promise<DataView | null> => kind === 'fine'
      ? readStored(kind, fineSel, tile, WIND_FINE_TILE_SIZE ** 2 * WIND_FINE_CELL_BYTES, WIND_FINE_CELL_BYTES)
      : readStored(kind, liftSels.get(Number(kind.slice(5)))!, tile, LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_CELL_BYTES);
    /** Parents read whole tiles. Publication reads one contiguous mode plane at a time. */
    const writeOverviewScratch = async (stride: number): Promise<void> => {
      const layout = windOverviewLayout(plan.native, stride), size = WIND_OVERVIEW_TILE_SIZE, width = Math.ceil(layout.width / size);
      const file = await open(resolve(directory, id, `overview-${stride}.scratch`), 'wx');
      try {
        for (let tile = 0; tile < layout.tiles; tile++) {
          signal?.throwIfAborted();
          await file.writeFile(await encodeOverview(reader, stride, (tile % width) * size, Math.floor(tile / width) * size, frame, prepared, terrain, lift.msl, slotFor, signal));
        }
      } finally { await file.close(); }
    };
    const scratch = new Uint8Array(OVERVIEW_SCRATCH_PLANE_BYTES), plane = new DataView(scratch.buffer);
    const readOverviewMode = async (stride: number, tiles: number, chunk: number): Promise<Uint8Array> => {
      const offset = (chunk % tiles) * OVERVIEW_SCRATCH_TILE_BYTES + Math.floor(chunk / tiles) * OVERVIEW_SCRATCH_PLANE_BYTES;
      const { bytesRead } = await (await reader(`overview-${stride}.scratch`)).read(scratch, 0, scratch.length, offset);
      if (bytesRead !== scratch.length) throw new Error('Wind overview scratch tile missing');
      return overviewModeChunk(plane);
    };
    const writeGrid = async (kind: 'wind' | 'fine' | `overview-${number}` | `lift-${number}`, stride?: number): Promise<WindFrame['wind']> => {
      const liftLayout = kind.startsWith('lift-') ? liftOverviewLayout(plan.fine, stride!, liftSels.get(stride!)!.count) : undefined;
      const overview = stride === undefined || liftLayout ? undefined : windOverviewLayout(plan.native, stride);
      const sel = overview ? undefined : liftLayout ? liftSels.get(stride!) : kind === 'wind' ? windSel : fineSel;
      const size = overview || liftLayout ? WIND_OVERVIEW_TILE_SIZE : kind === 'wind' ? tileSize : WIND_FINE_TILE_SIZE;
      const grid = liftLayout ?? overview ?? (kind === 'wind' ? prepared.plan.native : prepared.plan.fine);
      const width = Math.ceil(grid.width / size);
      const { count } = liftLayout ?? overview ?? windLayout(grid.width, grid.height, size, kind === 'wind' ? frame.hgtM.length + 1 : undefined, sel?.count);
      return writeShards(kind, count, async slot => {
            const logicalTile = sel?.tiles ? sel.tiles[slot]! : slot;
            const x0 = (logicalTile % width) * size, y0 = Math.floor(logicalTile / width) * size;
            const cells = liftLayout ? await encodeLiftTile(plan.fine, stride!, logicalTile % width, Math.floor(logicalTile / width), readChild, signal)
              : overview ? await readOverviewMode(stride!, overview.tiles, logicalTile) : kind === 'wind' ? encodeWindColumns(Array.from({ length: size * size }, (_, i) => {
              const x = x0 + i % size, y = y0 + Math.floor(i / size);
              const slot = x < grid.width && y < grid.height ? slotFor(y * grid.width + x) : -1;
              return slot < 0 ? null : normalizedWindColumn(frame, slot);
            }), frame.hgtM.length + 1) : encodeFineTargets(prepared, terrain, lift, x0, y0);
            // Fine and lift chunks are stored as byte planes.
            return liftLayout ? toBytePlanes(cells, LIFT_OVERVIEW_CELL_BYTES) : kind === 'fine' ? toBytePlanes(cells, WIND_FINE_CELL_BYTES) : cells;
      });
    };
    /** Writes `count` chunks of `kind`, from `chunk(slot)`, as pages of shards with digest indexes. */
    const writeShards = async (kind: string, count: number, chunk: (slot: number) => Promise<Uint8Array>): Promise<WindFrame['wind']> => {
      const shards: WindFrame['wind'] = [];
      for (let first = 0, page = 0; first < count; first += WIND_INDEX_ENTRIES, page++) {
        signal?.throwIfAborted();
        const length = Math.min(WIND_INDEX_ENTRIES, count - first), indexes = Buffer.alloc(length * 32), digest = length > 1 ? createHash('sha256') : undefined;
        const file = await open(resolve(directory, id, `${kind}-${page}.bin`), 'wx');
        let bytes = 0, singleSha = '';
        try {
          for (let n = 0; n < length; n++) {
            signal?.throwIfAborted();
            const data = await chunk(first + n);
            if (data.length > WIND_CHUNK_LIMIT) throw new Error('Wind chunk exceeds byte budget');
            const chunkDigest = createHash('sha256').update(data).digest();
            chunkDigest.copy(indexes, n * 32);
            if (digest) digest.update(data); else singleSha = chunkDigest.toString('hex');
            await file.writeFile(data); bytes += data.length;
          }
        } finally { await file.close(); }
        signal?.throwIfAborted();
        await writeFile(resolve(directory, id, `${kind}-${page}.idx`), indexes, { flag: 'wx' });
        const dataSha256 = digest ? digest.digest('hex') : singleSha, indexSha256 = sha256(indexes);
        shards.push({ sha256: dataSha256, bytes, indexSha256, count: length });
        frameObjects.push({ key: `${prefix}/${id}/${kind}-${page}.bin`, bytes, sha256: dataSha256, contentType: 'application/octet-stream' },
          { key: `${prefix}/${id}/${kind}-${page}.idx`, bytes: indexes.length, sha256: indexSha256, contentType: 'application/octet-stream' });
      }
      return shards;
    };
    const fieldSels = selectFieldLevels(plan.native, frameSparsity), fieldStrideList = fieldStrides(plan.native);
    const fieldLevelList = fieldStrideList.map((stride, index) => ({ stride, ...(fieldSels[index]!.mask ? { mask: fieldSels[index]!.mask } : {}) }));
    const fieldOffsets = fieldLevelOffsets(plan.native, fieldLevelList);
    /**
     * Writes one scalar field's pyramid as one chunk kind: native tiles from the field, then each
     * level from the one below. Chunk ids run level after level, so each level reads its children
     * back from the chunks already written.
     */
    const writeField = async (layer: string, field: GridField | undefined, encoding: FieldEncoding) => {
      const kind = fieldKind(layer), conservative = CONSERVATIVE_UNAVAILABLE_FIELDS.has(layer);
      const shards = await writeShards(kind, fieldOffsets.at(-1)!, async chunk => {
        let index = 0;
        while (chunk >= fieldOffsets[index + 1]!) index++;
        const stride = fieldStrideList[index]!, sel = fieldSels[index]!, slot = chunk - fieldOffsets[index]!;
        const columns = fieldLayout(plan.native, stride).columns, tile = sel.tiles ? sel.tiles[slot]! : slot, tx = tile % columns, ty = Math.floor(tile / columns);
        const withinFloor = stride * stride <= FLOOR_CELLS, anyUnavailable = conservative && withinFloor;
        // `cape-jkg` stays `'mean'` in `FIELD_ENCODINGS` while retained v6 mean-pooled builds remain live so preview
        // does not mislabel them `≤`; batch max-pools it at XC strides (`stride² <= FLOOR_CELLS`) and averages above.
        const levelEncoding = layer === 'cape-jkg' && withinFloor ? { ...encoding, aggregate: 'max' as const } : encoding;
        const cells = !field
          ? (stride === 1 ? encodeOverviewTerrainBase(plan, prepared.fine.mask.coverage, terrain, slotFor, tx, ty)
            : await encodeFieldLevel(plan.native, levelEncoding, stride, tx, ty, async child => {
              const childSlot = slotOf(fieldSels[index - 1]!, child);
              return childSlot < 0 ? null : readChunk(kind, fieldOffsets[index - 1]! + childSlot, FIELD_CHUNK_BYTES, FIELD_CELL_BYTES);
            }, signal))
          : levelEncoding.aggregate === 'cover' ? encodeCoverTile(outputs(prepared.native.mask.coverage), field, stride, tx, ty)
          : levelEncoding.aggregate === 'stars' ? encodeStarTile(outputs(prepared.native.mask.coverage), field, levelEncoding, stride, tx, ty, native?.['star-rating-reason'], anyUnavailable)
          : levelEncoding.aggregate === 'cloud-base' ? encodeCloudTile(outputs(prepared.native.mask.coverage), field, levelEncoding, stride, tx, ty, anyUnavailable)
          : stride === 1 ? encodeFieldBase(outputs(prepared.native.mask.coverage), field, levelEncoding, tx, ty)
          : await encodeFieldLevel(plan.native, levelEncoding, stride, tx, ty, async child => {
            const childSlot = slotOf(fieldSels[index - 1]!, child);
            return childSlot < 0 ? null : readChunk(kind, fieldOffsets[index - 1]! + childSlot, FIELD_CHUNK_BYTES, FIELD_CELL_BYTES);
          }, signal, anyUnavailable);
        return toBytePlanes(cells, FIELD_CELL_BYTES);
      });
      return { levels: fieldLevelList, shards };
    };
    const wind = await writeGrid('wind'), fine = await writeGrid('fine'), overview = [], liftLevels = [], fields: NonNullable<WindFrame['fields']> = [];
    const strides = overviewStrides(plan.native);
    try {
      for (const stride of strides) {
        await writeOverviewScratch(stride);
        overview.push({ stride, shards: await writeGrid(`overview-${stride}`, stride) });
      }
      for (const [stride, sel] of liftSels) liftLevels.push({ stride, ...(sel.mask && stride !== 2 ? { mask: sel.mask } : {}), shards: await writeGrid(`lift-${stride}`, stride) });
      for (const [layer, encoding] of Object.entries(FIELD_ENCODINGS)) {
        const field = native?.[layer];
        if (field) fields.push({ layer, scale: encoding.scale, offset: encoding.offset, ...await writeField(layer, field, encoding) });
      }
      if (strides.length) {
        fields.push({
          layer: OVERVIEW_TERRAIN_FIELD, scale: OVERVIEW_TERRAIN_ENCODING.scale, offset: OVERVIEW_TERRAIN_ENCODING.offset,
          ...await writeField(OVERVIEW_TERRAIN_FIELD, undefined, OVERVIEW_TERRAIN_ENCODING)
        });
      }
    } finally {
      await Promise.all([...readers.values()].map(handle => handle.then(file => file.close(), () => undefined)));
      // Scratch tiles are never published.
      await Promise.all(strides.map(stride => rm(resolve(directory, id, `overview-${stride}.scratch`), { force: true })));
    }
    const data = windFrameSchema.parse({
      version: WIND_FRAME_VERSION, frame: id, levels: frame.hgtM.length + 1, tileSize, fineTileSize: WIND_FINE_TILE_SIZE,
      ...(windSel.mask ? { windMask: windSel.mask } : {}), ...(fineSel.mask ? { fineMask: fineSel.mask } : {}),
      wind, fine, overview, lift: liftLevels, ...(fields.length ? { fields } : {})
    });
    signal?.throwIfAborted();
    const bytes = encodeBoundedJson(data, WIND_FRAME_LIMIT);
    await writeFile(resolve(directory, `${id}.json`), bytes, { flag: 'wx' });
    signal?.throwIfAborted();
    const frameSha256 = sha256(bytes);
    frames.push({ id, bytes: bytes.length, sha256: frameSha256 });
    layouts.push(layoutOf(data));
    objects.push(...frameObjects, { key: `${prefix}/${id}.json`, bytes: bytes.length, sha256: frameSha256, contentType: 'application/json' });
  }
  function finishShard(expectedFrames = capacity.mapFrames) {
    if (!Number.isSafeInteger(expectedFrames) || expectedFrames < 1 || expectedFrames > capacity.mapFrames || frames.length !== expectedFrames) throw new Error('Wind frame count differs from admitted capacity');
    return { frames, objects };
  }
  async function finish(expectedFrames = capacity.mapFrames) {
    finishShard(expectedFrames);
    const layoutBytes = sharedLayoutBytes(layouts);
    const layout = layoutBytes ? { bytes: layoutBytes.length, sha256: sha256(layoutBytes) } : 'heterogeneous' as const;
    if (layoutBytes) await writeFile(resolve(directory, 'layout.json'), layoutBytes, { flag: 'wx' });
    const bytes = encodeBoundedJson(windDataSchema.parse({ version: 1, model, buildId, frames, layout }), WIND_ROOT_LIMIT);
    await writeFile(resolve(root, `builds/${model}/${buildId}/map-data.json`), bytes, { flag: 'wx' });
    return { bytes: bytes.length, sha256: sha256(bytes) };
  }
  return { writeFrame, finish, finishShard };
}

/** The layout omits digests. Compare the terrain shards too so readers may reuse them across the build. */
function layoutOf(frame: WindFrame) {
  const terrain = frame.fields?.find(field => field.layer === OVERVIEW_TERRAIN_FIELD);
  return { text: JSON.stringify(windFrameLayout(frame)), terrain: terrain?.shards.map(shard => shard.sha256).join('') };
}

function sharedLayoutBytes(layouts: ReturnType<typeof layoutOf>[]): Uint8Array | null {
  const first = layouts[0];
  return first && layouts.every(item => item.text === first.text && item.terrain === first.terrain) ? new TextEncoder().encode(first.text) : null;
}

/** Shared layout bytes when every layout and its overview terrain match. */
export function sharedWindLayoutBytes(descriptors: readonly WindFrame[]): Uint8Array | null {
  return sharedLayoutBytes(descriptors.map(layoutOf));
}

/** Checks a wind root against its manifest and returns its frames and the grids their descriptors must match. */
export function parseWindRoot(bytes: Uint8Array, manifest: Pick<ManifestV5, 'model' | 'buildId' | 'frames' | 'mapFrameCount' | 'surfaces'>) {
  const data = windDataSchema.parse(parseBoundedJson(bytes)), expected = renderedFrames(manifest);
  if (data.model !== manifest.model || data.buildId !== manifest.buildId || data.frames.length !== expected.length || data.frames.some((frame, i) => frame.id !== expected[i]!.id)) throw new Error('Wind root identity mismatch');
  const native = manifest.surfaces.find(surface => surface.kind === 'native'), fine = manifest.surfaces.find(surface => surface.kind === 'fine');
  if (!native || !fine) throw new Error('Wind surface missing');
  return { frames: data.frames, layout: data.layout, grids: { native: native.grid, fine: fine.grid } };
}

/** Layout object key and receipt when the root names a shared layout; otherwise empty. */
export function windLayoutObjects(prefix: string, layout: ReturnType<typeof parseWindRoot>['layout'], bytes?: Uint8Array): WindObject[] {
  if (layout === 'heterogeneous') return [];
  if (!bytes || bytes.length !== layout.bytes || sha256(bytes) !== layout.sha256) throw new Error('Wind layout digest mismatch');
  return [{ key: `${prefix}/map-data/layout.json`, sha256: layout.sha256, bytes: layout.bytes, contentType: 'application/json' }];
}

/** Checks one frame descriptor and lists its objects: the descriptor, then each page's index and data. */
export function windFrameObjects(prefix: string, frame: { id: string; bytes: number; sha256: string }, bytes: Uint8Array, grids: WindGrids, shared?: FrameLayout): WindObject[] {
  if (bytes.length !== frame.bytes || sha256(bytes) !== frame.sha256) throw new Error('Wind frame digest mismatch');
  const descriptor = parseWindFrame(bytes);
  if (descriptor.frame !== frame.id) throw new Error('Wind frame identity mismatch');
  assertWindFrameLayout(descriptor, grids);
  if (shared && !sameJsonValue(windFrameLayout(descriptor), shared)) throw new Error('Wind frame layout mismatch');
  return [{ key: `${prefix}/map-data/${frame.id}.json`, sha256: frame.sha256, bytes: frame.bytes, contentType: 'application/json' },
    ...windFrameParts(descriptor).flatMap(({ kind, shards }) => shards.flatMap((shard, page) => {
      const base = `${prefix}/map-data/${frame.id}/${kind}-${page}`;
      return [{ key: `${base}.idx`, sha256: shard.indexSha256, bytes: shard.count * 32, contentType: 'application/octet-stream' },
        { key: `${base}.bin`, sha256: shard.sha256, bytes: shard.bytes, contentType: 'application/octet-stream' }];
    }))];
}

export async function localWindData(root: string, manifest: ManifestV5, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prefix = `builds/${manifest.model}/${manifest.buildId}`, rootKey = `${prefix}/map-data.json`;
  const rootBytes = await readLocalFile(resolve(root, rootKey), WIND_ROOT_LIMIT).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (!rootBytes) return null;
  const { frames, layout, grids } = parseWindRoot(rootBytes, manifest), objects: WindObject[] = [];
  const layoutKey = `${prefix}/map-data/layout.json`;
  const layoutBytes = layout !== 'heterogeneous'
    ? await readLocalFile(resolve(root, layoutKey), WIND_FRAME_LIMIT, layout.bytes)
    : undefined;
  objects.push(...windLayoutObjects(prefix, layout, layoutBytes));
  const shared = layoutBytes ? parseFrameLayout(layoutBytes) : undefined;
  for (const frame of frames) {
    signal?.throwIfAborted();
    const frameBytes = await readLocalFile(resolve(root, `${prefix}/map-data/${frame.id}.json`), WIND_FRAME_LIMIT, frame.bytes);
    const [descriptor, ...parts] = windFrameObjects(prefix, frame, frameBytes, grids, shared);
    objects.push(descriptor!);
    for (let part = 0; part < parts.length; part += 2) {
      signal?.throwIfAborted();
      const idx = parts[part]!, data = parts[part + 1]!, count = idx.bytes / 32, chunkBytes = data.bytes / count;
      const index = await readLocalFile(resolve(root, idx.key), WIND_INDEX_ENTRIES * 32, idx.bytes);
      if (sha256(index) !== idx.sha256) throw new Error('Wind index digest mismatch');
      const file = await open(resolve(root, data.key), 'r'), digest = count > 1 ? createHash('sha256') : undefined, buffer = Buffer.alloc(chunkBytes);
      let singleSha = '';
      try {
        const before = await file.stat();
        if (!before.isFile() || before.size !== data.bytes) throw new Error('Wind shard size mismatch');
        for (let i = 0; i < count; i++) {
          signal?.throwIfAborted();
          const { bytesRead } = await file.read(buffer, 0, chunkBytes, i * chunkBytes);
          const chunkHex = sha256(buffer);
          if (bytesRead !== chunkBytes || chunkHex !== index.subarray(i * 32, (i + 1) * 32).toString('hex')) throw new Error('Wind chunk digest mismatch');
          if (digest) digest.update(buffer); else singleSha = chunkHex;
        }
        const after = await file.stat();
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('Wind shard changed during read');
      } finally { await file.close(); }
      if ((digest ? digest.digest('hex') : singleSha) !== data.sha256) throw new Error('Wind shard digest mismatch');
      objects.push(idx, data);
    }
  }
  const reference = { bytes: rootBytes.length, sha256: sha256(rootBytes) };
  signal?.throwIfAborted();
  objects.push({ key: rootKey, ...reference, contentType: 'application/json' });
  return { reference, objects };
}
