import { createHash } from 'node:crypto';
import { mkdir, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sparseCoverageLookup, type SparseCoverage } from '@av/contracts/sparse-coverage';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK } from '@av/contracts/layers';
import { FINE_CELL, LIFT_VALUE_OFFSET, fromBytePlanes, toBytePlanes, WIND_FRAME_VERSION, decodeLift, encodeLift, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, liftOverviewLayout, liftOverviewStrides, WIND_CHUNK_LIMIT, WIND_FINE_CELL_BYTES, WIND_HEIGHTS, WIND_OVERVIEW_CELLS, WIND_OVERVIEW_MODES, WIND_OVERVIEW_TILE_SIZE, encodeOverviewMode, overviewStrides, windOverviewLayout, windFrameParts, WIND_FRAME_LIMIT, WIND_FRAME_MAX_PAGES, WIND_INDEX_ENTRIES, WIND_ROOT_LIMIT, assertWindFrameLayout, encodeTileMask, windFrameSchema, parseWindFrame, windDataSchema, windLayout, type WindFrame } from '@av/contracts/wind-data';
import { SAMPLE_BLOCK_SIZE, encodeBoundedJson, parseBoundedJson, sameGrid, type ManifestV5, type WholeDomainGrid } from '@av/contracts';
import { encodeWindColumns, normalizedWindColumn } from '@av/forecast/wind';
import type { NormalizedFrame } from '@av/forecast/inputs';
import type { GridField } from '@av/forecast/sampler';
import type { WholeDomainPrepared } from './whole-domain/prepare.js';
import { BUILD_BUDGETS, MAX_FORECAST_RECEIPT_ENTRIES, MAX_V5_SHARD_BYTES } from './capacity.js';
import { readLocalFile } from './local-file.js';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type WindGrids = Pick<WholeDomainGrid, 'native' | 'fine'>;
interface WindCapacity { mapFrames: number; numericBytes: number; estimatedPeakBytes: number; workingSet?: Record<string, number> }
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

export function estimateWindData(maxLevels: number, plan: WindGrids, capacity: WindCapacity, sparsity?: WindSparsity) {
  const tileSize = maxLevels <= 77 ? 16 : 8;
  if (!Number.isSafeInteger(maxLevels) || maxLevels < 1 || maxLevels > 256 || !Number.isSafeInteger(capacity.mapFrames) || capacity.mapFrames < 1 || capacity.mapFrames > 256 || !Number.isSafeInteger(capacity.numericBytes) || capacity.numericBytes < 0 || !Number.isSafeInteger(capacity.estimatedPeakBytes) || capacity.estimatedPeakBytes < 0) throw new Error('Invalid wind capacity');
  const windSel = selectActiveTiles(plan.native, tileSize, 'wind', sparsity), fineSel = selectActiveTiles(plan.fine, 64, 'fine', sparsity);
  if (windSel.count > WIND_INDEX_ENTRIES * WIND_FRAME_MAX_PAGES || fineSel.count > WIND_INDEX_ENTRIES * WIND_FRAME_MAX_PAGES) throw new Error('Wind grid exceeds index budget');
  const wind = windLayout(plan.native.width, plan.native.height, tileSize, maxLevels, windSel.count);
  const fine = windLayout(plan.fine.width, plan.fine.height, 64, undefined, fineSel.count);
  const overviews = overviewStrides(plan.native).map(stride => windOverviewLayout(plan.native, stride));
  const overviewBytes = overviews.reduce((sum, item) => sum + item.count * (item.chunkBytes + 32), 0);
  const lifts = liftOverviewStrides(plan.fine).map(stride => {
    const sel = selectLiftTiles(plan.fine, stride, fineSel);
    return { ...liftOverviewLayout(plan.fine, stride, sel.count), mask: stride === 2 ? 0 : sel.mask?.length ?? 0 };
  });
  const liftBytes = lifts.reduce((sum, item) => sum + item.count * (item.chunkBytes + 32), 0);
  const windChunkBytes = wind.chunkBytes, fineChunkBytes = fine.chunkBytes;
  const pages = wind.pages + fine.pages + overviews.reduce((sum, item) => sum + item.pages, 0) + lifts.reduce((sum, item) => sum + item.pages, 0);
  const objects = capacity.mapFrames * (2 * pages + 1) + 1;
  if (capacity.mapFrames * (2 * pages + 1) > MAX_FORECAST_RECEIPT_ENTRIES) throw new Error('Wind objects exceed receipt budget');
  const frameDescriptorBytes = 1024 + pages * 256 + (windSel.mask?.length ?? 0) + (fineSel.mask?.length ?? 0) + lifts.reduce((sum, item) => sum + item.mask, 0);
  const rootDescriptorBytes = 1024 + capacity.mapFrames * 256;
  const encodedBytes = capacity.mapFrames * (windSel.count * windChunkBytes + fineSel.count * fineChunkBytes + (windSel.count + fineSel.count) * 32 + overviewBytes + liftBytes + frameDescriptorBytes) + rootDescriptorBytes;
  const shardBytes = Math.max(Math.min(windSel.count, WIND_INDEX_ENTRIES) * windChunkBytes, Math.min(fineSel.count, WIND_INDEX_ENTRIES) * fineChunkBytes, ...overviews.map(item => Math.min(item.count, WIND_INDEX_ENTRIES) * item.chunkBytes), ...lifts.map(item => Math.min(item.count, WIND_INDEX_ENTRIES) * item.chunkBytes));
  const uploadBytes = 2 * shardBytes;
  // Sequential post-loop wind upload runs after archivesAndValidation frees its buffers.
  const postLoopOverlap = Math.min(uploadBytes, capacity.workingSet?.archivesAndValidation ?? 0);
  const peakWithWindBytes = capacity.estimatedPeakBytes + 8 * 1024 * 1024 + uploadBytes - postLoopOverlap;
  if (windChunkBytes > WIND_CHUNK_LIMIT || shardBytes > MAX_V5_SHARD_BYTES || frameDescriptorBytes > WIND_FRAME_LIMIT || rootDescriptorBytes > WIND_ROOT_LIMIT || !Number.isSafeInteger(encodedBytes) || !Number.isSafeInteger(capacity.numericBytes + encodedBytes) || capacity.numericBytes + encodedBytes > BUILD_BUDGETS.numericBytes || peakWithWindBytes > BUILD_BUDGETS.workingSetBytes) throw new Error('Wind data exceeds build capacity');
  return { tileSize, encodedBytes, objects, shardBytes, peakWithWindBytes, frameDescriptorBytes };
}

function admitWindData(maxLevels: number, plan: WindGrids, capacity: WindCapacity, sparsity?: WindSparsity): number {
  return estimateWindData(maxLevels, plan, capacity, sparsity).tileSize;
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

/** One v4 fine tile: int16 terrain, uint16 MSL and AGL lift, both flag bytes and the packed terrain status. */
export function encodeFineTargets(prepared: Pick<WholeDomainPrepared, 'plan' | 'fine'>, terrain: WindTerrain, lift: WindLift, x0: number, y0: number): Uint8Array {
  const grid = prepared.plan.fine, size = 64, data = new Uint8Array(size * size * WIND_FINE_CELL_BYTES);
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
    view.setUint8(pos + FINE_CELL.packed, terrainStatus | (cell?.output ? 16 : 0));
  }
  return data;
}

/** One lift layer of a pyramid cell: decoded metres and the flags byte. */
interface LiftCell { value: number; flags: number }
const SUPPORT_SCRATCH = new Uint8Array(8);

/**
 * Aggregates up to four inputs of one lift layer. Outside or missing inputs win when they
 * outnumber covered ones; valid wins ties with no-lift, no-lift wins ties with unavailable.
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
  const fineColumns = Math.ceil(fine.width / 64), span = stride / 2, present = new Uint8Array(Math.ceil(layout.total / 8));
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
  if ((view.getUint8(pos + FINE_CELL.packed) & 16) === 0) { setOutside(msl); setOutside(agl); return; }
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
    ? { kind: 'fine', size: 64, width: fine.width, height: fine.height, cellBytes: WIND_FINE_CELL_BYTES, decode: fineLift }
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

/** One scratch overview cell: every mode as float32 u, float32 v, uint8 status. The next coarser level reads it. */
const OVERVIEW_SCRATCH_CELL_BYTES = WIND_OVERVIEW_MODES * 9;
const OVERVIEW_SCRATCH_TILE_BYTES = WIND_OVERVIEW_CELLS * OVERVIEW_SCRATCH_CELL_BYTES;

/** The published chunk for `mode` of one scratch overview tile. */
function overviewModeChunk(tile: Uint8Array, mode: number): Uint8Array {
  if (tile.length !== OVERVIEW_SCRATCH_TILE_BYTES || !Number.isInteger(mode) || mode < 0 || mode >= WIND_OVERVIEW_MODES) throw new RangeError('Invalid overview scratch tile');
  const view = new DataView(tile.buffer, tile.byteOffset, tile.byteLength);
  const u = new Float32Array(WIND_OVERVIEW_CELLS), v = new Float32Array(WIND_OVERVIEW_CELLS), status = new Uint8Array(WIND_OVERVIEW_CELLS);
  for (let cell = 0; cell < WIND_OVERVIEW_CELLS; cell++) {
    const pos = cell * OVERVIEW_SCRATCH_CELL_BYTES + mode * 9;
    u[cell] = view.getFloat32(pos, true); v[cell] = view.getFloat32(pos + 4, true); status[cell] = view.getUint8(pos + 8);
  }
  return encodeOverviewMode(u, v, status);
}

async function encodeOverview(directory: string, id: string, stride: number, x0: number, y0: number, frame: NormalizedFrame,
  prepared: WholeDomainPrepared, terrain: WindTerrain, lift: GridField, slotFor: (index: number) => number, signal?: AbortSignal): Promise<Uint8Array> {
  const size = WIND_OVERVIEW_TILE_SIZE, bytes = new Uint8Array(size * size * OVERVIEW_SCRATCH_CELL_BYTES), view = new DataView(bytes.buffer);
  const { native, fine } = prepared.plan, grid = windOverviewLayout(native, stride);
  const previous = stride > 2 ? windOverviewLayout(native, stride / 2) : undefined;
  const children = new Map<number, DataView>();
  if (previous) {
    const width = Math.ceil(previous.width / size);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      const tx = x0 * 2 / size + x, ty = y0 * 2 / size + y;
      if (tx >= width || ty >= Math.ceil(previous.height / size)) continue;
      const tile = ty * width + tx, file = await open(resolve(directory, id, `overview-${stride / 2}.scratch`), 'r');
      const data = new Uint8Array(OVERVIEW_SCRATCH_TILE_BYTES);
      try {
        const result = await file.read(data, 0, data.length, tile * data.length);
        if (result.bytesRead !== data.length) throw new Error('Wind overview child missing');
      } finally { await file.close(); }
      children.set(tile, new DataView(data.buffer));
    }
  }
  const factor = native.kind === 'lambert-conformal' && fine.kind === 'lambert-conformal' ? native.dxM / fine.dxM
    : native.kind !== 'lambert-conformal' && fine.kind !== 'lambert-conformal' ? native.dx / fine.dx : 1;
  const sumU = new Float64Array(WIND_OVERVIEW_MODES), sumV = new Float64Array(WIND_OVERVIEW_MODES);
  const counts = new Uint16Array(WIND_OVERVIEW_MODES), noLift = new Uint16Array(WIND_OVERVIEW_MODES), unavail = new Uint16Array(WIND_OVERVIEW_MODES);
  for (let i = 0; i < size * size; i++) {
    signal?.throwIfAborted();
    const x = x0 + i % size, y = y0 + Math.floor(i / size), pos = i * OVERVIEW_SCRATCH_CELL_BYTES;
    for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) view.setUint8(pos + mode * 9 + 8, STATUS_OUTSIDE);
    if (x >= grid.width || y >= grid.height) continue;
    if (previous) {
      let exactNoLift = 0, exactValidLift = 0;
      for (let dy = 0; dy < stride; dy++) for (let dx = 0; dx < stride; dx++) {
        const nx = x * stride + dx, ny = y * stride + dy;
        if (nx >= native.width || ny >= native.height || slotFor(ny * native.width + nx) < 0) continue;
        const target = sparseCoverageLookup(prepared.fine.mask.coverage, Math.round(nx * factor), Math.round(ny * factor));
        if (!target?.output || !Number.isFinite(lift.values[target.offset])) continue;
        const st = lift.flags[target.offset] & STATUS_MASK;
        if (st === STATUS_NO_LIFT) exactNoLift++;
        else if (st === STATUS_VALID) exactValidLift++;
      }
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        let u = 0, v = 0, validWeight = 0, noLiftWeight = 0, unavailWeight = 0, outsideWeight = 0;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const cx = x * 2 + dx, cy = y * 2 + dy;
          if (cx >= previous.width || cy >= previous.height) continue;
          const tile = Math.floor(cy / size) * Math.ceil(previous.width / size) + Math.floor(cx / size);
          const child = children.get(tile)!, offset = ((cy % size) * size + cx % size) * OVERVIEW_SCRATCH_CELL_BYTES + mode * 9;
          const childStatus = child.getUint8(offset + 8);
          const weight = Math.min(stride / 2, native.width - cx * stride / 2) * Math.min(stride / 2, native.height - cy * stride / 2);
          if (childStatus === STATUS_NO_LIFT) noLiftWeight += weight;
          else if (childStatus === STATUS_VALID) {
            u += child.getFloat32(offset, true) * weight; v += child.getFloat32(offset + 4, true) * weight; validWeight += weight;
          } else if (childStatus === STATUS_UNAVAILABLE) unavailWeight += weight;
          else outsideWeight += weight;
        }
        const coveredWeight = validWeight + noLiftWeight + unavailWeight;
        const majorityNoLift = mode === WIND_OVERVIEW_MODES - 1 ? exactNoLift > exactValidLift : noLiftWeight > validWeight;
        const finalStatus = validWeight > 0
          ? (majorityNoLift && coveredWeight >= outsideWeight ? STATUS_NO_LIFT : STATUS_VALID)
          : coveredWeight === 0 || coveredWeight < outsideWeight
            ? STATUS_OUTSIDE
            : noLiftWeight > 0 && noLiftWeight >= unavailWeight ? STATUS_NO_LIFT : STATUS_UNAVAILABLE;
        const offset = pos + mode * 9;
        view.setUint8(offset + 8, finalStatus);
        if (finalStatus === STATUS_VALID && validWeight) { view.setFloat32(offset, u / validWeight, true); view.setFloat32(offset + 4, v / validWeight, true); }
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
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        let status = mode === 0 ? STATUS_VALID : mode === WIND_OVERVIEW_MODES - 1
          ? Number.isFinite(lift.values[target.offset]) ? lift.flags[target.offset] & STATUS_MASK : STATUS_UNAVAILABLE
          : terrain.valid[target.offset] === 1 && Number.isFinite(terrain.elevationM[target.offset]) ? STATUS_VALID : STATUS_UNAVAILABLE;
        const height = mode === 0 ? 'surface' : mode === WIND_OVERVIEW_MODES - 1 ? lift.values[target.offset] : terrain.elevationM[target.offset] + WIND_HEIGHTS[mode - 1];
        const wind = status === STATUS_VALID ? columnWind(column, height) : null;
        if (status === STATUS_VALID && !wind) status = STATUS_UNAVAILABLE;
        if (status === STATUS_NO_LIFT) noLift[mode]++;
        else if (wind) { sumU[mode] += wind.u; sumV[mode] += wind.v; counts[mode]++; }
        else unavail[mode]++;
      }
    }
    for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
      const offset = pos + mode * 9, covered = counts[mode]! + noLift[mode]! + unavail[mode]!;
      if (counts[mode]!) {
        if (noLift[mode]! > counts[mode]! && covered >= outsideCells) view.setUint8(offset + 8, STATUS_NO_LIFT);
        else {
          view.setUint8(offset + 8, STATUS_VALID);
          view.setFloat32(offset, sumU[mode]! / counts[mode]!, true);
          view.setFloat32(offset + 4, sumV[mode]! / counts[mode]!, true);
        }
      } else if (covered > 0 && covered >= outsideCells) {
        view.setUint8(offset + 8, noLift[mode]! > 0 && noLift[mode]! >= unavail[mode]! ? STATUS_NO_LIFT : STATUS_UNAVAILABLE);
      }
    }
  }
  return bytes;
}

/** Stream bounded wind chunks and retain their publication receipts until finish. */
export function createWindDataWriter(root: string, model: string, buildId: string, maxLevels: number, plan: WindGrids, capacity: WindCapacity, signalOuter?: AbortSignal, sparsity?: WindSparsity) {
  const tileSize = admitWindData(maxLevels + 1, plan, capacity, sparsity);
  const prefix = `builds/${model}/${buildId}/map-data`, directory = resolve(root, prefix);
  const frames: Array<{ id: string; bytes: number; sha256: string }> = [];
  const objects: WindObject[] = [];
  async function writeFrame(frame: NormalizedFrame, id: string, lift: WindLift, prepared: WholeDomainPrepared, terrain: WindTerrain, frameSignal?: AbortSignal) {
    const signal = frameSignal && signalOuter ? AbortSignal.any([signalOuter, frameSignal]) : frameSignal ?? signalOuter;
    signal?.throwIfAborted();
    if (frames.length >= capacity.mapFrames || frame.hgtM.length < 1 || frame.hgtM.length > maxLevels || !sameGrid(prepared.plan.native, plan.native) || !sameGrid(prepared.plan.fine, plan.fine)) throw new Error('Wind frame exceeds admitted capacity');
    const frameSparsity: WindSparsity = sparsity ?? { activeIndices: frame.activeIndices, fineCoverage: prepared.fine?.mask.coverage };
    const windSel = selectActiveTiles(prepared.plan.native, tileSize, 'wind', frameSparsity);
    const fineSel = selectActiveTiles(prepared.plan.fine, 64, 'fine', frameSparsity);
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
    const readChild = async (kind: string, tile: number): Promise<DataView | null> => {
      const sel = kind === 'fine' ? fineSel : liftSels.get(Number(kind.slice(5)))!, slot = slotOf(sel, tile);
      if (slot < 0) return null;
      const chunkBytes = kind === 'fine' ? 64 * 64 * WIND_FINE_CELL_BYTES : LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES;
      const name = `${kind}-${Math.floor(slot / WIND_INDEX_ENTRIES)}.bin`;
      let handle = readers.get(name);
      if (!handle) { handle = open(resolve(directory, id, name), 'r'); readers.set(name, handle); }
      const data = new Uint8Array(chunkBytes), { bytesRead } = await (await handle).read(data, 0, chunkBytes, slot % WIND_INDEX_ENTRIES * chunkBytes);
      if (bytesRead !== chunkBytes) throw new Error('Lift pyramid child missing');
      return new DataView(fromBytePlanes(data, kind === 'fine' ? WIND_FINE_CELL_BYTES : LIFT_OVERVIEW_CELL_BYTES).buffer);
    };
    /** Writes every tile of one overview level, all modes interleaved, for the next level and the published chunks to read. */
    const writeOverviewScratch = async (stride: number): Promise<void> => {
      const layout = windOverviewLayout(plan.native, stride), size = WIND_OVERVIEW_TILE_SIZE, width = Math.ceil(layout.width / size);
      const file = await open(resolve(directory, id, `overview-${stride}.scratch`), 'wx');
      try {
        for (let tile = 0; tile < layout.tiles; tile++) {
          signal?.throwIfAborted();
          await file.writeFile(await encodeOverview(directory, id, stride, (tile % width) * size, Math.floor(tile / width) * size, frame, prepared, terrain, lift.msl, slotFor, signal));
        }
      } finally { await file.close(); }
    };
    const scratch = new Uint8Array(OVERVIEW_SCRATCH_TILE_BYTES);
    const readOverviewMode = async (stride: number, tiles: number, chunk: number): Promise<Uint8Array> => {
      const name = `overview-${stride}.scratch`;
      let handle = readers.get(name);
      if (!handle) { handle = open(resolve(directory, id, name), 'r'); readers.set(name, handle); }
      const { bytesRead } = await (await handle).read(scratch, 0, scratch.length, (chunk % tiles) * scratch.length);
      if (bytesRead !== scratch.length) throw new Error('Wind overview scratch tile missing');
      return overviewModeChunk(scratch, Math.floor(chunk / tiles));
    };
    const writeGrid = async (kind: 'wind' | 'fine' | `overview-${number}` | `lift-${number}`, stride?: number): Promise<WindFrame['wind']> => {
      const liftLayout = kind.startsWith('lift-') ? liftOverviewLayout(plan.fine, stride!, liftSels.get(stride!)!.count) : undefined;
      const overview = stride === undefined || liftLayout ? undefined : windOverviewLayout(plan.native, stride);
      const sel = overview ? undefined : liftLayout ? liftSels.get(stride!) : kind === 'wind' ? windSel : fineSel;
      const size = overview || liftLayout ? WIND_OVERVIEW_TILE_SIZE : kind === 'wind' ? tileSize : 64;
      const grid = liftLayout ?? overview ?? (kind === 'wind' ? prepared.plan.native : prepared.plan.fine);
      const width = Math.ceil(grid.width / size);
      const { count, pageCount } = liftLayout ?? overview ?? windLayout(grid.width, grid.height, size, kind === 'wind' ? frame.hgtM.length + 1 : undefined, sel?.count);
      const shards: WindFrame['wind'] = [];
      for (let first = 0, page = 0; first < count; first += WIND_INDEX_ENTRIES, page++) {
        signal?.throwIfAborted();
        const length = pageCount(page), indexes = Buffer.alloc(length * 32), digest = length > 1 ? createHash('sha256') : undefined;
        const file = await open(resolve(directory, id, `${kind}-${page}.bin`), 'wx');
        let bytes = 0, singleSha = '';
        try {
          for (let n = 0; n < length; n++) {
            signal?.throwIfAborted();
            const logicalTile = sel?.tiles ? sel.tiles[first + n]! : first + n;
            const x0 = (logicalTile % width) * size, y0 = Math.floor(logicalTile / width) * size;
            const cells = liftLayout ? await encodeLiftTile(plan.fine, stride!, logicalTile % width, Math.floor(logicalTile / width), readChild, signal)
              : overview ? await readOverviewMode(stride!, overview.tiles, logicalTile) : kind === 'wind' ? encodeWindColumns(Array.from({ length: size * size }, (_, i) => {
              const x = x0 + i % size, y = y0 + Math.floor(i / size);
              const slot = x < grid.width && y < grid.height ? slotFor(y * grid.width + x) : -1;
              return slot < 0 ? null : normalizedWindColumn(frame, slot);
            }), frame.hgtM.length + 1) : encodeFineTargets(prepared, terrain, lift, x0, y0);
            // Version 5 stores fine and lift chunks as byte planes.
            const data = liftLayout ? toBytePlanes(cells, LIFT_OVERVIEW_CELL_BYTES) : kind === 'fine' ? toBytePlanes(cells, WIND_FINE_CELL_BYTES) : cells;
            if (data.length > WIND_CHUNK_LIMIT) throw new Error('Wind chunk exceeds byte budget');
            const chunkDigest = createHash('sha256').update(data).digest();
            chunkDigest.copy(indexes, n * 32);
            if (digest) digest.update(data); else singleSha = chunkDigest.toString('hex');
            await file.writeFile(data); bytes += data.length;
          }
        } finally { await file.close(); }
        signal?.throwIfAborted();
        await writeFile(resolve(directory, id, `${kind}-${page}.idx`), indexes, { flag: 'wx' });
        const sha256 = digest ? digest.digest('hex') : singleSha, indexSha256 = hash(indexes);
        shards.push({ sha256, bytes, indexSha256, count: length });
        frameObjects.push({ key: `${prefix}/${id}/${kind}-${page}.bin`, bytes, sha256, contentType: 'application/octet-stream' },
          { key: `${prefix}/${id}/${kind}-${page}.idx`, bytes: indexes.length, sha256: indexSha256, contentType: 'application/octet-stream' });
      }
      return shards;
    };
    const wind = await writeGrid('wind'), fine = await writeGrid('fine'), overview = [], liftLevels = [];
    const strides = overviewStrides(plan.native);
    try {
      for (const stride of strides) {
        await writeOverviewScratch(stride);
        overview.push({ stride, shards: await writeGrid(`overview-${stride}`, stride) });
      }
      for (const [stride, sel] of liftSels) liftLevels.push({ stride, ...(sel.mask && stride !== 2 ? { mask: sel.mask } : {}), shards: await writeGrid(`lift-${stride}`, stride) });
    } finally {
      await Promise.all([...readers.values()].map(handle => handle.then(file => file.close(), () => undefined)));
      // Scratch tiles are never published.
      await Promise.all(strides.map(stride => rm(resolve(directory, id, `overview-${stride}.scratch`), { force: true })));
    }
    const data = windFrameSchema.parse({
      version: WIND_FRAME_VERSION, frame: id, levels: frame.hgtM.length + 1, tileSize, fineTileSize: 64,
      ...(windSel.mask ? { windMask: windSel.mask } : {}), ...(fineSel.mask ? { fineMask: fineSel.mask } : {}),
      wind, fine, overview, lift: liftLevels
    });
    signal?.throwIfAborted();
    const bytes = encodeBoundedJson(data, WIND_FRAME_LIMIT);
    await writeFile(resolve(directory, `${id}.json`), bytes, { flag: 'wx' });
    signal?.throwIfAborted();
    const sha256 = hash(bytes);
    frames.push({ id, bytes: bytes.length, sha256 });
    objects.push(...frameObjects, { key: `${prefix}/${id}.json`, bytes: bytes.length, sha256, contentType: 'application/json' });
  }
  function finishShard(expectedFrames = capacity.mapFrames) {
    if (!Number.isSafeInteger(expectedFrames) || expectedFrames < 1 || expectedFrames > capacity.mapFrames || frames.length !== expectedFrames) throw new Error('Wind frame count differs from admitted capacity');
    return { frames, objects };
  }
  async function finish(expectedFrames = capacity.mapFrames) {
    finishShard(expectedFrames);
    const bytes = encodeBoundedJson(windDataSchema.parse({ version: 1, model, buildId, frames }), WIND_ROOT_LIMIT);
    await writeFile(resolve(root, `builds/${model}/${buildId}/map-data.json`), bytes, { flag: 'wx' });
    return { bytes: bytes.length, sha256: hash(bytes) };
  }
  return { writeFrame, finish, finishShard };
}

export async function localWindData(root: string, manifest: ManifestV5, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prefix = `builds/${manifest.model}/${manifest.buildId}`, rootKey = `${prefix}/map-data.json`;
  const rootBytes = await readLocalFile(resolve(root, rootKey), WIND_ROOT_LIMIT).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (!rootBytes) return null;
  const data = windDataSchema.parse(parseBoundedJson(rootBytes)), expected = manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length);
  if (data.model !== manifest.model || data.buildId !== manifest.buildId || data.frames.length !== expected.length || data.frames.some((frame, i) => frame.id !== expected[i].id)) throw new Error('Wind root identity mismatch');
  const native = manifest.surfaces.find(surface => surface.kind === 'native'), fine = manifest.surfaces.find(surface => surface.kind === 'fine');
  if (!native || !fine) throw new Error('Wind surface missing');
  const objects: WindObject[] = [];
  for (const frame of data.frames) {
    signal?.throwIfAborted();
    const key = `${prefix}/map-data/${frame.id}.json`, bytes = await readLocalFile(resolve(root, key), WIND_FRAME_LIMIT, frame.bytes);
    if (hash(bytes) !== frame.sha256) throw new Error('Wind frame digest mismatch');
    const descriptor = parseWindFrame(bytes);
    if (descriptor.frame !== frame.id) throw new Error('Wind frame identity mismatch');
    assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid });
    objects.push({ key, sha256: frame.sha256, bytes: frame.bytes, contentType: 'application/json' });
    for (const { kind, shards } of windFrameParts(descriptor)) {
      for (const [page, shard] of shards.entries()) {
        signal?.throwIfAborted();
        const chunkBytes = shard.bytes / shard.count;
        const base = `${prefix}/map-data/${frame.id}/${kind}-${page}`, idxKey = `${base}.idx`, dataKey = `${base}.bin`;
        const index = await readLocalFile(resolve(root, idxKey), WIND_INDEX_ENTRIES * 32, shard.count * 32);
        if (hash(index) !== shard.indexSha256) throw new Error('Wind index digest mismatch');
        const file = await open(resolve(root, dataKey), 'r'), digest = shard.count > 1 ? createHash('sha256') : undefined, buffer = Buffer.alloc(chunkBytes);
        let singleSha = '';
        try {
          const before = await file.stat();
          if (!before.isFile() || before.size !== shard.bytes) throw new Error('Wind shard size mismatch');
          for (let i = 0; i < shard.count; i++) {
            signal?.throwIfAborted();
            const { bytesRead } = await file.read(buffer, 0, chunkBytes, i * chunkBytes);
            const chunkHex = hash(buffer);
            if (bytesRead !== chunkBytes || chunkHex !== index.subarray(i * 32, (i + 1) * 32).toString('hex')) throw new Error('Wind chunk digest mismatch');
            if (digest) digest.update(buffer); else singleSha = chunkHex;
          }
          const after = await file.stat();
          if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('Wind shard changed during read');
        } finally { await file.close(); }
        if ((digest ? digest.digest('hex') : singleSha) !== shard.sha256) throw new Error('Wind shard digest mismatch');
        objects.push({ key: idxKey, sha256: shard.indexSha256, bytes: index.length, contentType: 'application/octet-stream' }, { key: dataKey, sha256: shard.sha256, bytes: shard.bytes, contentType: 'application/octet-stream' });
      }
    }
  }
  const reference = { bytes: rootBytes.length, sha256: hash(rootBytes) };
  signal?.throwIfAborted();
  objects.push({ key: rootKey, ...reference, contentType: 'application/json' });
  return { reference, objects };
}
