import { open, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mapFrameCount, PRODUCTS } from '@av/contracts/models';
import { packedTerrainColumnBudget } from '@av/forecast/refinement';
import { loadCoverage } from './coverage.js';
import { getForecastProvider } from './providers.js';
import { wholeDomainPlan, loadBundledFineCoverage, acquisitionSupport, nativeSparseMask } from './whole-domain/coverage.js';
import { admitWholeDomain, MAX_PACKED_COLUMN_BYTES, forecastShardGroups, wholeDomainCapacityInput } from './whole-domain/capacity.js';
import { planWholeDomainGrid, sparseCoverageFromDense, sparseCoverageLookup, type ManifestV5, type RegularLatLonGrid, type SparseCoverage } from '@av/contracts';
import { decodeLift, decodeTileMask, FIELD_CHUNK_BYTES, FIELD_ENCODINGS, FINE_CELL, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, LIFT_VALUE_OFFSET, liftOverviewLayout, liftOverviewStrides, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_FIELD,
  parseWindFrame, WIND_FINE_CELL_BYTES, WIND_FRAME_VERSION, WIND_LIFT_MODE, WIND_MSL_HEIGHTS, WIND_OVERVIEW_CELLS, WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_MODES, overviewChunkId, overviewMode, overviewStatus, overviewU, overviewV, PRECIP_LIGHTNING, PRECIP_STORM, STAR_HAZARD_MISSING, windOverviewLayout, CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS } from '@av/contracts/layers';
import type { NormalizedFrame } from '@av/forecast/inputs';
import { useTempDirs } from '~tests/temp-dirs.js';
import type { WholeDomainPrepared } from './whole-domain/prepare.js';
import { BUILD_BUDGETS } from './capacity.js';
import { aggregateLift, createWindDataWriter, estimateWindData, encodeFineTargets, localWindData, sharedWindLayoutBytes } from './wind-data.js';

const temp = useTempDirs();
const latlon = (width: number, height: number, more: Partial<RegularLatLonGrid> = {}): RegularLatLonGrid =>
  ({ kind: 'regular-latlon', width, height, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false, ...more });
/** The fine 300 × 200 grid at 0.25° over a 1° native grid of `nativeWidth × nativeHeight`. */
const pyramidPlan = (nativeWidth = 75, nativeHeight = 50, fineHeight = 200) =>
  ({ native: latlon(nativeWidth, nativeHeight), fine: latlon(300, fineHeight, { dx: 0.25, dy: 0.25 }) });
type Cells = (x: number, y: number) => boolean;
/** Sparse coverage whose output (and halo) cells are those `inside` (and `halo`) selects. */
function dense(width: number, height: number, inside: Cells, halo: Cells = () => false, hash = 'c'): SparseCoverage {
  const output = new Uint8Array(Math.ceil(width * height / 8)), haloBits = new Uint8Array(output.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (inside(x, y)) output[i >> 3] |= 1 << (i & 7);
    if (halo(x, y)) haloBits[i >> 3] |= 1 << (i & 7);
  }
  return sparseCoverageFromDense({ width, height, wrapLongitude: false, gridHash: hash.repeat(64), output, halo: haloBits });
}
const indices = (length: number, at: (i: number) => number = i => i) => Uint32Array.from({ length }, (_, i) => at(i));
/** A one-level normalized frame over `activeIndices` with constant surface and level winds `[u10, v10, u, v]`. */
function frameOf(activeIndices: Uint32Array, [u10, v10, u, v] = [1, 1, 1, 1]) {
  const n = activeIndices.length, values = (value: number) => new Float32Array(n).fill(value), zeros = () => new Uint8Array(n);
  const aux = (value: number) => ({ values: values(value), missing: zeros() });
  return { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
    missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(u10), v10mMps: aux(v10) },
    auxLevels: { uWindMps: [aux(u)], vWindMps: [aux(v)] } } as unknown as NormalizedFrame;
}
const prepare = (plan: { native: RegularLatLonGrid; fine: RegularLatLonGrid }, coverage: SparseCoverage, nativeCoverage?: SparseCoverage) =>
  ({ plan, fine: { mask: { coverage } }, ...nativeCoverage ? { native: { mask: { coverage: nativeCoverage } } } : {} }) as unknown as WholeDomainPrepared;
const lift = (count: number, value: number, flag = 0) => ({ values: new Float32Array(count).fill(value), flags: new Uint8Array(count).fill(flag) });
const stored = (coverage: SparseCoverage) => coverage.blockIds.length * 256;
const terrainOf = (cells: number) => ({ elevationM: new Float32Array(cells), valid: new Uint8Array(cells).fill(1) });
const oneFrame = { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 };
const writerAt = (root: string, plan: { native: RegularLatLonGrid; fine: RegularLatLonGrid }, sparsity?: { activeIndices: Uint32Array; fineCoverage: SparseCoverage },
  create = createWindDataWriter) => create(root, 'gfs', 'build', 1, plan, oneFrame, undefined, sparsity);
const mapData = (root: string, file: string) => readFile(join(root, 'builds/gfs/build/map-data', file));
const descriptorAt = async (root: string) => JSON.parse((await mapData(root, 'f1.json')).toString('utf8'));
/** Byte-plane chunks of `cellBytes`-byte cells, interleaved again as v4 stored them. */
function unplane(bytes: Uint8Array, chunkBytes: number, cellBytes: number): DataView {
  const out = new Uint8Array(bytes.length);
  for (let at = 0; at < bytes.length; at += chunkBytes) out.set(fromBytePlanes(bytes.subarray(at, at + chunkBytes), cellBytes), at);
  return new DataView(out.buffer);
}
const liftShard = async (root: string, stride: number) => unplane(await mapData(root, `f1/lift-${stride}-0.bin`), 32 * 32 * LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_CELL_BYTES);
const fieldShard = async (root: string, layer: string) => unplane(await mapData(root, `f1/field-${layer}-0.bin`), FIELD_CHUNK_BYTES, 3);
/** Finishes the writer and expects the local map-data reader to return the same reference. */
async function expectReadBack(root: string, writer: ReturnType<typeof createWindDataWriter>, plan: { native: RegularLatLonGrid; fine: RegularLatLonGrid }) {
  const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }], surfaces: [{ kind: 'native', grid: plan.native }, { kind: 'fine', grid: plan.fine }] } as ManifestV5;
  writer.finishShard();
  const reference = await writer.finish();
  expect((await localWindData(root, manifest))!.reference).toEqual(reference);
}

it.each([0, 100])('shares a layout across changing winds only with identical terrain (change %i m)', async change => {
  const root = await temp.dir('av-static-terrain-'), grid = latlon(2, 2), plan = { native: grid, fine: grid };
  const coverage = dense(2, 2, () => true), cells = stored(coverage), msl = lift(cells, 1500);
  const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { ...oneFrame, mapFrames: 2 });
  for (const hour of [1, 2]) {
    const terrain = terrainOf(cells);
    terrain.elevationM.fill((hour - 1) * change);
    await writer.writeFrame(frameOf(indices(4), [hour, 1, 1, 1]), `f${hour}`, { msl, agl: msl }, prepare(plan, coverage), terrain);
  }
  await writer.finish();
  const serial = JSON.parse((await mapData(root, '../map-data.json')).toString('utf8'));
  const parallel = sharedWindLayoutBytes([parseWindFrame(await mapData(root, 'f1.json')), parseWindFrame(await mapData(root, 'f2.json'))]);
  expect(serial.layout === 'heterogeneous').toBe(change !== 0);
  expect(parallel === null).toBe(change !== 0);
});

it('admits the complete encoded, index and descriptor estimate before creating artifacts', async () => {
  const root = await temp.dir('av-wind-budget-'), grid = latlon(2, 2), plan = { native: grid, fine: grid }, frames = 2, levels = 3;
  const chunkBytes = 12 + 16 * 16 * (9 + 13 * (levels + 1)), fineBytes = 64 * 64 * WIND_FINE_CELL_BYTES;
  // The overview publishes one chunk per mode, all in one shard.
  const overview = windOverviewLayout(grid, 2), overviewBytes = overview.count * overview.chunkBytes, liftBytes = liftOverviewLayout(grid, 2).chunkBytes;
  // Every scalar field plus the overview terrain datum is one chunk on one page.
  const fields = Object.keys(FIELD_ENCODINGS).length + 1, fieldBytes = fields * (FIELD_CHUNK_BYTES + 32);
  const estimate = frames * (chunkBytes + fineBytes + overviewBytes + liftBytes + fieldBytes + (3 + overview.count) * 32 + 1024 + fields * 256 + (4 + fields) * 192) + 1024 + frames * 256;
  const capacity = { mapFrames: frames, numericBytes: BUILD_BUDGETS.numericBytes - estimate, estimatedPeakBytes: 0 };
  const create = (change: Partial<typeof capacity>) => () => createWindDataWriter(root, 'gfs', 'build', levels, plan, { ...capacity, ...change });
  const reserved = grid.width * grid.height * Uint32Array.BYTES_PER_ELEMENT + 8 * 1024 * 1024 + 2 * Math.max(chunkBytes, fineBytes, overviewBytes, liftBytes);
  expect(create({})).not.toThrow();
  expect(create({ numericBytes: capacity.numericBytes + 1 })).toThrow('Wind data exceeds build capacity');
  expect(create({ estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes })).toThrow('Wind data exceeds build capacity');
  expect(create({ estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes - reserved })).not.toThrow();
  expect(create({ estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes - reserved + 1 })).toThrow('Wind data exceeds build capacity');
  expect(await readdir(root)).toEqual([]);
});

it.each(PRODUCTS)('admits actual full and partial shard pages for $modelId', product => {
  const plan = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor!), levels = product.capabilities.maxVerticalLevels;
  // A dense GFS frame (every fine tile, nine lift levels) needs about 34 KiB of descriptor; its
  // configured sparse coverage needs 22 KiB (see the sparse admission test below).
  if (product.modelId === 'gfs') expect(() => estimateWindData(levels, plan, oneFrame)).toThrow('Wind data exceeds build capacity');
  else expect(() => createWindDataWriter('.', product.modelId, 'build', levels, plan, oneFrame)).not.toThrow();
});

it.each(PRODUCTS)('admits sparse wind alongside configured whole-domain and shard capacity for $modelId', async product => {
  const plan = wholeDomainPlan(product)!, provider = getForecastProvider(product.modelId, { numericWind: true });
  const [mask, fine] = await Promise.all([loadCoverage(product), loadBundledFineCoverage(product, plan)]);
  const { active } = acquisitionSupport(plan, fine.mask.coverage, mask);
  const columns = packedTerrainColumnBudget(plan, fine.mask.coverage, active, provider.maxLevels,
    { maxBytes: MAX_PACKED_COLUMN_BYTES, clearanceFallback: 'unsupported', expectedGridHash: fine.descriptor.gridHash });
  const geometry = { plan, native: { mask: nativeSparseMask(mask) }, nativeMask: mask, fine, acquisitionActive: active, columns };
  const groups = forecastShardGroups(product), sparsity = { activeIndices: active, fineCoverage: fine.mask.coverage };
  const admits = (capacity: ReturnType<typeof admitWholeDomain>) => {
    expect(capacity.violations).toEqual([]);
    if (capacity.mapFrames > 0) expect(() => createWindDataWriter('.', product.modelId, 'build', provider.maxLevels, plan, capacity, undefined, sparsity)).not.toThrow();
  };
  const total = admitWholeDomain(wholeDomainCapacityInput(product, provider, geometry, groups, true));
  admits(total);
  if (product.modelId === 'gfs') {
    // One frame per map shard sets the peak. Native-only tail groups add profile and sample bytes.
    const mapFrames = mapFrameCount(product);
    const maps = admitWholeDomain(wholeDomainCapacityInput(product, provider, geometry, groups.slice(0, mapFrames), true));
    expect(total).toMatchObject({ frames: product.frameHours.length, mapFrames, shardMapFrames: 1,
      fineSampleBytes: maps.fineSampleBytes, prefetchFrameCount: 0, workingSet: maps.workingSet, estimatedPeakBytes: maps.estimatedPeakBytes });
    expect(total.nativeSampleBytes * mapFrames).toBe(maps.nativeSampleBytes * total.frames);
    expect(total.profileBytes * mapFrames).toBe(maps.profileBytes * total.frames);
    expect(() => createWindDataWriter('.', 'gfs', 'build', product.capabilities.maxVerticalLevels + 15, plan,
      { mapFrames: 40, numericBytes: 11_696_592_960 + 35 * 1024 ** 3, estimatedPeakBytes: 0 }, undefined, sparsity)).not.toThrow();
  }
  // A shard's capacity input depends only on its frame and map-frame counts, so one group per distinct pair stands for the rest.
  const checked = new Set<string>();
  for (const group of groups) {
    const input = wholeDomainCapacityInput(product, provider, geometry, [group], true), key = `${input.frames}/${input.mapFrames}`;
    if (!checked.has(key)) { checked.add(key); admits(admitWholeDomain(input)); }
  }
});

it('rejects an encoded object set that cannot fit its receipt before creating artifacts', () => {
  const grid = latlon(16 * 512 * 32, 16), plan = { native: grid, fine: grid };
  expect(() => createWindDataWriter('.', 'gfs', 'build', 1, plan, { mapFrames: 120, numericBytes: 0, estimatedPeakBytes: 0 })).toThrow('Wind objects exceed receipt budget');
  // A shard receipt lists only its own frames.
  const write = (mapFrames: number, shardMapFrames: number) => () => createWindDataWriter('.', 'gfs', 'build', 1, plan, { mapFrames, shardMapFrames, numericBytes: 0, estimatedPeakBytes: 0 });
  expect(write(120, 1)).not.toThrow('Wind objects exceed receipt budget');
  expect(write(1, 120)).toThrow('Wind objects exceed receipt budget');
});

it('encodes fine cells with both lift layers, statuses, support and coverage', () => {
  const grid = latlon(8, 1), prepared = prepare({ native: grid, fine: grid }, dense(8, 1, x => x < 6, x => x === 6, 'a'));
  // 0 valid, 1 no-lift (MSL = terrain, AGL = 0), 2 unavailable (NaN), 3 lift beyond uint16, 4 terrain beyond int16, 5 invalid terrain, 6 halo, 7 outside.
  const terrain = { elevationM: Float32Array.of(123.4, 845.6, 10, 10, 40000, 21, 30), valid: Uint8Array.of(1, 1, 1, 1, 1, 0, 1) };
  const msl = { values: Float32Array.of(1345.4, 845.6, NaN, 70000, 500, 600, 700), flags: Uint8Array.of(SUPPORT_CUMULUS, STATUS_NO_LIFT, SUPPORT_CUMULUS, 0, 0, 0, STATUS_UNAVAILABLE) };
  const agl = { values: Float32Array.of(1222, 0, NaN, -2000, 490, 579, 0), flags: Uint8Array.of(0, STATUS_NO_LIFT, 0, 0, 0, 0, STATUS_UNAVAILABLE) };
  const bytes = encodeFineTargets(prepared, terrain, { msl, agl }, 0, 0);
  expect(bytes.length).toBe(64 * 64 * WIND_FINE_CELL_BYTES);
  const view = new DataView(bytes.buffer), at = (i: number, field: keyof typeof FINE_CELL) => i * WIND_FINE_CELL_BYTES + FINE_CELL[field];
  const cell = (i: number) => ({ terrain: view.getInt16(at(i, 'terrain'), true), msl: decodeLift(view.getUint16(at(i, 'liftMsl'), true)), agl: decodeLift(view.getUint16(at(i, 'liftAgl'), true)),
    mslFlags: view.getUint8(at(i, 'mslFlags')), aglFlags: view.getUint8(at(i, 'aglFlags')), packed: view.getUint8(at(i, 'packed')), reserved: view.getUint8(i * WIND_FINE_CELL_BYTES + 9) });
  expect(cell(0)).toEqual({ terrain: 123, msl: 1345, agl: 1222, mslFlags: SUPPORT_CUMULUS, aglFlags: 0, packed: 16, reserved: 0 });
  expect(cell(1)).toEqual({ terrain: 846, msl: 846, agl: 0, mslFlags: STATUS_NO_LIFT, aglFlags: STATUS_NO_LIFT, packed: 16, reserved: 0 });
  expect(cell(2)).toMatchObject({ msl: -1000, agl: -1000, mslFlags: SUPPORT_CUMULUS | STATUS_UNAVAILABLE, aglFlags: STATUS_UNAVAILABLE });
  expect(cell(3)).toMatchObject({ msl: -1000, agl: -1000, mslFlags: STATUS_UNAVAILABLE, aglFlags: STATUS_UNAVAILABLE });
  expect(cell(4)).toMatchObject({ terrain: 0, msl: 500, agl: 490, packed: 16 | STATUS_UNAVAILABLE });
  expect(cell(5)).toMatchObject({ terrain: 0, msl: 600, agl: 579, packed: 16 | STATUS_UNAVAILABLE });
  expect(cell(6)).toEqual({ terrain: 30, msl: -1000, agl: -1000, mslFlags: STATUS_UNAVAILABLE, aglFlags: STATUS_UNAVAILABLE, packed: 0, reserved: 0 });
  expect(cell(7)).toEqual({ terrain: 0, msl: -1000, agl: -1000, mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE, packed: STATUS_OUTSIDE, reserved: 0 });
  expect(cell(64)).toMatchObject({ mslFlags: STATUS_OUTSIDE, packed: STATUS_OUTSIDE });
});

it('writes and verifies a v6 frame through the local map-data reader', async () => {
  const root = await temp.dir('av-wind-fine-'), grid = latlon(8, 1), plan = { native: grid, fine: grid };
  const prepared = prepare(plan, dense(8, 1, x => x < 6, x => x === 6, 'a'));
  const terrain = { elevationM: new Float32Array(7).fill(100), valid: new Uint8Array(7).fill(1) }, field = lift(7, 900);
  const writer = writerAt(root, plan), frame = { hgtM: [new Float32Array()], activeIndices: new Uint32Array() } as unknown as NormalizedFrame;
  await writer.writeFrame(frame, 'f1', { msl: field, agl: field }, prepared, terrain);
  expect((await descriptorAt(root)).version).toBe(WIND_FRAME_VERSION);
  expect(writer.finishShard().frames).toHaveLength(1);
  const reference = await writer.finish(), controller = new AbortController();
  const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }], surfaces: [{ kind: 'native', grid }, { kind: 'fine', grid }] } as ManifestV5;
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  vi.spyOn(controller.signal, 'throwIfAborted').mockImplementation(() => {
    if (++checks === 4) controller.abort(new Error('verification cancelled'));
    check();
  });
  await expect(localWindData(root, manifest, controller.signal)).rejects.toThrow('verification cancelled');
  expect((await localWindData(root, manifest))!.reference).toEqual(reference);
});

it('aborts mid-frame without registering partial objects', async () => {
  const root = await temp.dir('av-wind-abort-'), grid = latlon(33, 1), plan = { native: grid, fine: grid };
  const controller = new AbortController(), local = new AbortController(), combined = AbortSignal.any([controller.signal, local.signal]);
  const check = AbortSignal.prototype.throwIfAborted;
  let calls = 0;
  const spy = vi.spyOn(AbortSignal.prototype, 'throwIfAborted').mockImplementation(function (this: AbortSignal) { if (++calls === 4) local.abort(new Error('cancelled')); check.call(this); });
  const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, oneFrame, controller.signal);
  const frame = { hgtM: [new Float32Array()], activeIndices: new Uint32Array() } as unknown as NormalizedFrame;
  await expect(writer.writeFrame(frame, 'f1', { msl: lift(0, 0), agl: lift(0, 0) }, { plan } as WholeDomainPrepared, terrainOf(0), combined)).rejects.toThrow('cancelled');
  expect((await stat(join(root, 'builds/gfs/build/map-data/f1/wind-0.bin'))).size).toBeGreaterThan(0);
  expect(() => writer.finishShard()).toThrow('Wind frame count differs');
  spy.mockRestore();
});

it('reads at most one scratch tile to publish all modes of a single-tile overview', async () => {
  const root = await temp.dir('av-overview-reads-'), grid = latlon(4, 4), plan = { native: grid, fine: grid };
  const coverage = dense(4, 4, () => true), field = lift(stored(coverage), 500);
  const file = await open(join(root, 'probe'), 'wx'), prototype = Object.getPrototypeOf(file);
  await file.close();
  const reads = vi.spyOn(prototype, 'read');
  try {
    await writerAt(root, plan).writeFrame(frameOf(indices(16)), 'f1', { msl: field, agl: field }, prepare(plan, coverage), terrainOf(stored(coverage)));
    // Include the single fine tile read by the lift pyramid.
    const bytes = reads.mock.calls.reduce((sum, args) => sum + Number(args[2]), 0);
    expect(bytes).toBeLessThanOrEqual(WIND_OVERVIEW_MODES * WIND_OVERVIEW_CELLS * 32 + 64 * 64 * WIND_FINE_CELL_BYTES);
  } finally { reads.mockRestore(); }
});

it('keeps useful overview coverage around a no-lift island and preserves wholly missing regions', async () => {
  const root = await temp.dir('av-wind-overview-'), grid = latlon(259, 2, { lon0: -130 }), plan = { native: grid, fine: grid }, cells = grid.width * grid.height;
  const frame = frameOf(indices(cells), [1, 2, 10, 20]);
  for (let y = 0; y < grid.height; y++) for (let x = 256; x < grid.width; x++) frame.auxSurface!.u10mMps!.values[y * grid.width + x] = x;
  const coverage = dense(grid.width, grid.height, () => true, undefined, 'a'), field = lift(cells, 500);
  field.flags[0] = STATUS_NO_LIFT;
  for (let y = 0; y < grid.height; y++) for (const x of [8, 9, 10, 11, 12, 13, 14, 15, 20, 21, 22]) field.flags[sparseCoverageLookup(coverage, x, y)!.offset] = STATUS_NO_LIFT;
  await writerAt(root, plan).writeFrame(frame, 'f1', { msl: field, agl: field }, prepare(plan, coverage), { elevationM: new Float32Array(cells), valid: new Uint8Array(cells).fill(1) });
  const layout = windOverviewLayout(grid, 4), bytes = await mapData(root, 'f1/overview-4-0.bin');
  expect(layout.tiles).toBe(3);
  expect(bytes.length).toBe(layout.count * WIND_OVERVIEW_CHUNK_BYTES);
  // One published chunk per mode and tile; tiles of one mode are consecutive.
  const chunk = (mode: number, tile = 0) => new DataView(bytes.buffer, bytes.byteOffset + overviewChunkId(mode, tile, layout.tiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
  const liftMode = chunk(WIND_LIFT_MODE), surface = chunk(0);
  expect(overviewStatus(liftMode, 0)).toBe(0);
  expect(overviewU(liftMode, 0)).toBeGreaterThan(1);
  expect(overviewStatus(liftMode, 2)).toBe(STATUS_NO_LIFT);
  expect(overviewStatus(liftMode, 5)).toBe(STATUS_NO_LIFT);
  expect(overviewU(liftMode, 5)).toBe(0);
  expect(overviewStatus(surface, 2)).toBe(0);
  expect(overviewU(surface, 2)).toBe(1);
  expect(overviewStatus(chunk(1), 0)).toBe(0);
  expect(overviewStatus(chunk(overviewMode(4000)), 0)).toBe(STATUS_UNAVAILABLE);
  expect(overviewU(chunk(overviewMode(4000)), 0)).toBe(0);
  expect(overviewStatus(chunk(overviewMode(100, 'msl')), 0)).toBe(STATUS_VALID);
  expect(overviewU(chunk(overviewMode(100, 'msl')), 0)).toBeCloseTo(1.82, 2);
  expect(overviewStatus(chunk(overviewMode(250, 'msl')), 0)).toBe(STATUS_VALID);
  expect(overviewU(chunk(overviewMode(250, 'msl')), 0)).toBeCloseTo(3.18, 2);
  expect(overviewStatus(chunk(overviewMode(500, 'msl')), 0)).toBe(STATUS_VALID);
  expect(overviewU(chunk(overviewMode(500, 'msl')), 0)).toBeCloseTo(5.45, 2);
  expect(overviewStatus(chunk(overviewMode(5500, 'msl')), 0)).toBe(STATUS_UNAVAILABLE);
  expect(overviewU(chunk(overviewMode(5500, 'msl')), 0)).toBe(0);
  expect(overviewU(chunk(0, 2), 0)).toBe(257);
  // Scratch tiles must be removed after the pyramid is complete.
  expect((await readdir(join(root, 'builds/gfs/build/map-data/f1'))).filter(name => name.endsWith('.scratch'))).toEqual([]);
});

it('encodes v6 MSL overview modes on fixed MSL surfaces and masks underground ridges without polluting valley averages', async () => {
  const root = await temp.dir('av-wind-overview-msl-'), grid = latlon(4, 4), plan = { native: grid, fine: grid }, cells = grid.width * grid.height;
  const coverage = dense(4, 4, () => true, undefined, 'd'), fineCells = stored(coverage);
  const activeIndices = indices(cells), n = activeIndices.length, zeros = () => new Uint8Array(n);
  const terrainM = new Float32Array(cells), fineElev = new Float32Array(fineCells);
  // Stride-2 cell (0,0) covers native (0,0),(1,0),(0,1),(1,1): two 400 m valley cells and two 2200 m ridge cells.
  // Stride-2 cell (1,0) covers four 2400 m plateau cells (underground at 500..2000 m MSL, valid at 2500..5500 m MSL).
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const idx = y * 4 + x;
    const elev = x >= 2 ? 2400 : (x + y) % 2 === 0 ? 400 : 2200;
    terrainM[idx] = elev;
    fineElev[sparseCoverageLookup(coverage, x, y)!.offset] = elev;
  }
  const h0 = Float32Array.from(terrainM, g => g + 600), h1 = new Float32Array(n).fill(6000);
  // Wind speed increases purely with true MSL height: u(z_msl) = z_msl / 100, v(z_msl) = -z_msl / 200.
  const u10 = Float32Array.from(terrainM, g => (g + 10) / 100), v10 = Float32Array.from(terrainM, g => -(g + 10) / 200);
  const uH0 = Float32Array.from(h0, z => z / 100), vH0 = Float32Array.from(h0, z => -z / 200);
  const uH1 = Float32Array.from(h1, z => z / 100), vH1 = Float32Array.from(h1, z => -z / 200);
  const frame = {
    activeIndices, terrainM, surfacePressurePa: new Float32Array(n).fill(100000),
    pressureLevelsHpa: [800, 450], hgtM: [h0, h1],
    missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros(), zeros()] },
    auxSurface: { u10mMps: { values: u10, missing: zeros() }, v10mMps: { values: v10, missing: zeros() } },
    auxLevels: { uWindMps: [{ values: uH0, missing: zeros() }, { values: uH1, missing: zeros() }], vWindMps: [{ values: vH0, missing: zeros() }, { values: vH1, missing: zeros() }] }
  } as unknown as NormalizedFrame;
  const field = lift(fineCells, 3000);
  const writer = createWindDataWriter(root, 'gfs', 'build', 2, plan, oneFrame);
  await writer.writeFrame(frame, 'f1', { msl: field, agl: field }, prepare(plan, coverage), { elevationM: fineElev, valid: new Uint8Array(fineCells).fill(1) });
  const layout2 = windOverviewLayout(grid, 2), bytes2 = await mapData(root, 'f1/overview-2-0.bin');
  expect(bytes2.length).toBe(WIND_OVERVIEW_MODES * WIND_OVERVIEW_CHUNK_BYTES);
  const chunk2 = (mode: number) => new DataView(bytes2.buffer, bytes2.byteOffset + overviewChunkId(mode, 0, layout2.tiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
  // At 1500 m MSL: cell 0 (2/4 valley @ 400 m, 2/4 ridge @ 2200 m) averages only the 2 open-air valley cells -> u = 15, v = -7.5; cell 1 (2400 m plateau) is underground (STATUS_NO_LIFT).
  const msl1500 = chunk2(overviewMode(1500, 'msl'));
  expect(overviewStatus(msl1500, 0)).toBe(STATUS_VALID);
  expect(overviewU(msl1500, 0)).toBeCloseTo(15, 2);
  expect(overviewV(msl1500, 0)).toBeCloseTo(-7.5, 2);
  expect(overviewStatus(msl1500, 1)).toBe(STATUS_NO_LIFT);
  expect(overviewU(msl1500, 1)).toBe(0);
  // By contrast, 1500 m AGL in cell 0 averages (400+1500)=1900 m and (2200+1500)=3700 m -> u = 28 m/s (proving MSL and AGL modes stay distinct).
  const agl1500 = chunk2(overviewMode(1500, 'agl'));
  expect(overviewU(agl1500, 0)).toBeCloseTo(28, 2);
  // Below 400 m (100 m and 250 m MSL), both the 400 m valley and 2200–2400 m ridges are underground.
  for (const msl of [100, 250] as const) {
    const view = chunk2(overviewMode(msl, 'msl'));
    expect([overviewStatus(view, 0), overviewStatus(view, 1)]).toEqual([STATUS_NO_LIFT, STATUS_NO_LIFT]);
  }
  // Every configured MSL height above 2400 m (2500, 3000, 3500, 4500, 5500 m) is valid across both cells at its exact MSL wind speed.
  for (const msl of WIND_MSL_HEIGHTS.filter(h => h >= 2500)) {
    const view = chunk2(overviewMode(msl, 'msl'));
    expect([overviewStatus(view, 0), overviewStatus(view, 1)]).toEqual([STATUS_VALID, STATUS_VALID]);
    expect(overviewU(view, 0)).toBeCloseTo(msl / 100, 2);
    expect(overviewU(view, 1)).toBeCloseTo(msl / 100, 2);
  }
  await expectReadBack(root, writer, plan);
});

it('preserves exact native-cell majorities, valley means, <10 m model levels, and missing-anchor unavailability across multi-stride MSL overviews', async () => {
  // 256 × 8 native grid produces overview strides 2, 4, and 8 (stride 8 has 32 × 1 cells).
  const root = await temp.dir('av-wind-overview-msl-strides-'), grid = latlon(256, 8), plan = { native: grid, fine: grid }, cells = grid.width * grid.height;
  const coverage = dense(grid.width, grid.height, () => true, undefined, 'e'), fineCells = stored(coverage);
  const activeIndices = indices(cells), n = activeIndices.length, zeros = () => new Uint8Array(n);
  const terrainM = new Float32Array(cells).fill(2400), fineElev = new Float32Array(fineCells).fill(2400);
  const setFine = (x: number, y: number, value: number) => { fineElev[sparseCoverageLookup(coverage, x, y)!.offset] = value; };
  const h0 = new Float32Array(n).fill(3000), h1 = new Float32Array(n).fill(6000);
  const u10 = new Float32Array(n).fill(5), v10 = new Float32Array(n).fill(0);
  const uH0 = new Float32Array(n).fill(15), vH0 = new Float32Array(n).fill(0);
  const uH1 = new Float32Array(n).fill(15), vH1 = new Float32Array(n).fill(0);
  const missingSurfacePressure = zeros(), missingHgt0 = zeros();
  // Stride-8 cell 0 (x = 0..7, y = 0..7 = 64 cells): 16 open-air gorge cells (400 m) arranged as 8/16 ties in two stride-4 children, 48 underground plateau cells (2400 m) -> stride 8 must be STATUS_NO_LIFT (48 > 16).
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    if ((x + y) % 2 === 0) {
      for (const ox of [0, 4]) {
        const idx = y * grid.width + ox + x;
        terrainM[idx] = 400; setFine(ox + x, y, 400); h0[idx] = 1000;
      }
    }
  }
  // Stride-8 cell 1 (x = 8..15, y = 0..7 = 64 cells): child (2,0) has 15/16 open-air cells at u = 10 m/s; the other three stride-4 children each have 7/16 open-air cells at u = 22 m/s (each minority -> STATUS_NO_LIFT at stride 4).
  // Total open-air = 15 + 21 = 36/64 (> 28 underground) -> stride 8 must resolve to STATUS_VALID with exact mean (15*10 + 21*22)/36 = 17 m/s.
  const childBoxes = [[8, 0, 15, 10], [12, 0, 7, 22], [8, 4, 7, 22], [12, 4, 7, 22]] as const;
  for (const [bx, by, openCount, windU] of childBoxes) {
    let placed = 0;
    for (let dy = 0; dy < 4 && placed < openCount; dy++) for (let dx = 0; dx < 4 && placed < openCount; dx++, placed++) {
      const idx = (by + dy) * grid.width + bx + dx;
      terrainM[idx] = 400; setFine(bx + dx, by + dy, 400); h0[idx] = 1000;
      u10[idx] = windU; uH0[idx] = windU; uH1[idx] = windU;
    }
  }
  // Stride-2 cell at ox = 8 (x = 16..17, y = 0..1): valid <10 m AGL model level (fineElev = 485 m, modelGround = 493 m, h0 = 498 m @ u = 12, h1 = 600 m @ u = 24) -> 500 m MSL is STATUS_VALID.
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const idx = dy * grid.width + 16 + dx;
    setFine(16 + dx, dy, 485); terrainM[idx] = 493; h0[idx] = 498; h1[idx] = 600;
    u10[idx] = 6; uH0[idx] = 12; uH1[idx] = 24;
  }
  // Stride-2 cell at ox = 9 (x = 18..19, y = 0..1): fineElev = 200 m, modelGround = 600 m, missing surfacePressure -> 500 m MSL is STATUS_UNAVAILABLE (corrupt column, matching samplePackedWindColumns).
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const idx = dy * grid.width + 18 + dx;
    setFine(18 + dx, dy, 200); terrainM[idx] = 600; missingSurfacePressure[idx] = 1;
  }
  // Stride-2 cell at ox = 10 (x = 20..21, y = 0..1): fineElev = 200 m, modelGround = 0 m, missing lowest above-ground level hgt[0] -> 500 m MSL is STATUS_UNAVAILABLE.
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const idx = dy * grid.width + 20 + dx;
    setFine(20 + dx, dy, 200); terrainM[idx] = 0; missingHgt0[idx] = 1; h1[idx] = 1000;
  }
  const frame = {
    activeIndices, terrainM, surfacePressurePa: new Float32Array(n).fill(100000),
    pressureLevelsHpa: [850, 500], hgtM: [h0, h1],
    missing: { terrain: zeros(), surfacePressure: missingSurfacePressure, hgt: [missingHgt0, zeros()] },
    auxSurface: { u10mMps: { values: u10, missing: zeros() }, v10mMps: { values: v10, missing: zeros() } },
    auxLevels: { uWindMps: [{ values: uH0, missing: zeros() }, { values: uH1, missing: zeros() }], vWindMps: [{ values: vH0, missing: zeros() }, { values: vH1, missing: zeros() }] }
  } as unknown as NormalizedFrame;
  const field = lift(fineCells, 3000);
  const writer = createWindDataWriter(root, 'gfs', 'build', 2, plan, oneFrame);
  await writer.writeFrame(frame, 'f1', { msl: field, agl: field }, prepare(plan, coverage), { elevationM: fineElev, valid: new Uint8Array(fineCells).fill(1) });
  const readMode = async (stride: number, msl: number) => {
    const layout = windOverviewLayout(grid, stride), bytes = await mapData(root, `f1/overview-${stride}-0.bin`);
    return new DataView(bytes.buffer, bytes.byteOffset + overviewChunkId(overviewMode(msl, 'msl'), 0, layout.tiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
  };
  const msl1500Stride4 = await readMode(4, 1500), msl1500Stride8 = await readMode(8, 1500);
  // At stride 4, children (0,0) and (1,0) had 8/16 ties (STATUS_VALID), while children (3,0), (2,1), (3,1) had 7/16 open-air (STATUS_NO_LIFT).
  expect([overviewStatus(msl1500Stride4, 0), overviewStatus(msl1500Stride4, 1)]).toEqual([STATUS_VALID, STATUS_VALID]);
  expect([overviewStatus(msl1500Stride4, 2), overviewStatus(msl1500Stride4, 3)]).toEqual([STATUS_VALID, STATUS_NO_LIFT]);
  // At stride 8, exact native counts resolve cell 0 (16 valid vs 48 underground) to STATUS_NO_LIFT and cell 1 (36 valid vs 28 underground) to STATUS_VALID at 17 m/s.
  expect(overviewStatus(msl1500Stride8, 0)).toBe(STATUS_NO_LIFT);
  expect(overviewStatus(msl1500Stride8, 1)).toBe(STATUS_VALID);
  expect(overviewU(msl1500Stride8, 1)).toBeCloseTo(17, 2);
  // Stride-2 cells 8, 9, 10 at 500 m MSL verify <10 m AGL model level, missing surfacePressure, and missing lowest level parity.
  const msl500Stride2 = await readMode(2, 500);
  expect(overviewStatus(msl500Stride2, 8)).toBe(STATUS_VALID);
  expect(overviewU(msl500Stride2, 8)).toBeCloseTo(12 + (2 / 102) * 12, 2);
  expect(overviewStatus(msl500Stride2, 9)).toBe(STATUS_UNAVAILABLE);
  expect(overviewStatus(msl500Stride2, 10)).toBe(STATUS_UNAVAILABLE);
  await expectReadBack(root, writer, plan);
});

it('omits all-outside wind and fine tiles with sparse masks and preserves coastal outside status', async () => {
  const root = await temp.dir('av-wind-sparse-'), native = latlon(272, 16), fine = latlon(1088, 64, { dx: 0.25, dy: 0.25 }), plan = { native, fine };
  // Activate only logical tile 1 out of 17 (fine x=64..71, native x=16..17), leaving 16 tiles outside.
  const coverage = dense(fine.width, fine.height, (x, y) => y < 8 && x >= 64 && x < 72, undefined, 'b');
  const activeIndices = indices(16 * 16, i => Math.floor(i / 16) * native.width + 16 + (i % 16)), field = lift(stored(coverage), 0, STATUS_NO_LIFT);
  const writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage });
  await writer.writeFrame(frameOf(activeIndices, [3, 4, 6, 8]), 'f1', { msl: field, agl: field }, prepare(plan, coverage), terrainOf(fine.width * fine.height));
  const descriptor = await descriptorAt(root);
  expect(descriptor.wind).toHaveLength(1);
  expect(descriptor.wind[0].count).toBe(1);
  expect(descriptor.fine).toHaveLength(1);
  expect(descriptor.fine[0].count).toBe(1);
  const expectedMask = Buffer.from([0b10, 0, 0]).toString('base64');
  expect(descriptor.windMask).toBe(expectedMask);
  expect(descriptor.fineMask).toBe(expectedMask);
  // Stride-4 coastal cell ox=4 (native x=16..19, y=0..3) has only 4/16 no-lift cells and 12/16 outside ocean cells -> stays STATUS_OUTSIDE.
  const overview = await mapData(root, 'f1/overview-4-0.bin'), tiles = windOverviewLayout(native, 4).tiles;
  const ov = new DataView(overview.buffer, overview.byteOffset + overviewChunkId(WIND_LIFT_MODE, 0, tiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
  expect(overviewStatus(ov, 3)).toBe(STATUS_OUTSIDE);
  expect(overviewStatus(ov, 4)).toBe(STATUS_OUTSIDE);
  await expectReadBack(root, writer, plan);
});

describe('lift pyramid', () => {
  const cell = (status: number, value = 0, support = 0) => ({ value, flags: status | support });
  const valid = (value: number, support = 0) => cell(STATUS_VALID, value, support);
  /** Lift cell `(x, y)` of `tile` in a lift shard, with both layers' values and flags. */
  const liftAt = (view: DataView, tile: number, x: number, y: number) => {
    const pos = tile * 6144 + (y * 32 + x) * 6;
    return { msl: decodeLift(view.getUint16(pos, true)), agl: decodeLift(view.getUint16(pos + 2, true)), mslFlags: view.getUint8(pos + 4), aglFlags: view.getUint8(pos + 5) };
  };
  const fieldAt = (view: DataView) => (chunk: number, x: number, y: number) => {
    const pos = chunk * FIELD_CHUNK_BYTES + (y * 64 + x) * 3;
    return { stored: view.getUint16(pos, true), status: view.getUint8(pos + 2) };
  };
  /** Writes one frame whose only scalar field is `layer`, through a writer whose FIELD_ENCODINGS hold just `encoding`. */
  async function writeMockedField(
    layer: string,
    encoding: object,
    edit: (field: { values: Float32Array; flags: Uint8Array; cloud?: Uint8Array }, coverage: SparseCoverage) => void,
    nativeInclude: (x: number, y: number) => boolean = () => true
  ) {
    vi.resetModules();
    vi.doMock('@av/contracts/wind-data', async (importOriginal: () => Promise<object>) => ({ ...await importOriginal(), FIELD_ENCODINGS: { [layer]: encoding } }));
    try {
      const { createWindDataWriter: create } = await import('./wind-data.js');
      // Field strides 1, 2 and 4: 4, 2 and 1 tiles across.
      const root = await temp.dir(`av-field-${layer}-`), plan = pyramidPlan(200), { native, fine } = plan;
      const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, nativeInclude);
      const nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!, activeIndices = indices(native.width * native.height);
      const field = { ...lift(nativeStored, 0), coverage: nativeCoverage };
      edit(field, nativeCoverage);
      const msl = lift(stored(coverage), 1500);
      await writerAt(root, plan, { activeIndices, fineCoverage: coverage }, create).writeFrame(frameOf(activeIndices), 'f1', { msl, agl: msl },
        prepare(plan, coverage, nativeCoverage), terrainOf(fine.width * fine.height), undefined, { [layer]: field });
      return { descriptor: await descriptorAt(root), view: await fieldShard(root, layer) };
    } finally { vi.doUnmock('@av/contracts/wind-data'); vi.resetModules(); }
  }

  it.each([100, 103])('retains a 20 km cloud patch at x=%i on a 5 km native grid', async centre => {
    const { view } = await writeMockedField('cloud-cover-total', { scale: 1, offset: 0, aggregate: 'cover' }, (field, coverage) => {
      field.values.fill(0);
      for (let y = 23; y < 27; y++) for (let x = centre - 2; x < centre + 2; x++) {
        field.values[sparseCoverageLookup(coverage, x, y)!.offset] = 100;
      }
      field.flags[sparseCoverageLookup(coverage, 0, 0)!.offset] = STATUS_UNAVAILABLE;
    });
    const at = fieldAt(view);
    expect(at(0, 0, 0).status & 3).toBe(STATUS_UNAVAILABLE);
    expect(at(4, 0, 0).status >> 2).toBe(47);
    expect(at(6, 0, 0).status >> 2).toBe(59);
    const cell = at(6, Math.floor(centre / 4), 6);
    expect(cell.stored >> 8).toBe(100);
    expect(cell.stored & 255).toBe(centre === 100 ? 38 : 56);
    expect(cell.status >> 2).toBe(63);
  });

  it('aggregates each status branch, its ties and the support majority', () => {
    expect(aggregateLift([valid(100), valid(201), cell(STATUS_OUTSIDE), cell(STATUS_OUTSIDE)])).toEqual(valid(151));
    expect(aggregateLift([valid(100), cell(STATUS_OUTSIDE), cell(STATUS_OUTSIDE), cell(STATUS_OUTSIDE)])).toEqual(cell(STATUS_OUTSIDE));
    expect(aggregateLift([])).toEqual(cell(STATUS_OUTSIDE));
    expect(aggregateLift([valid(100), cell(STATUS_NO_LIFT, 50)])).toEqual(valid(100));
    expect(aggregateLift([valid(100), cell(STATUS_NO_LIFT, 50), cell(STATUS_NO_LIFT, 70)])).toEqual(cell(STATUS_NO_LIFT, 60));
    expect(aggregateLift([cell(STATUS_NO_LIFT, 40), cell(STATUS_UNAVAILABLE)])).toEqual(cell(STATUS_NO_LIFT, 40));
    expect(aggregateLift([cell(STATUS_NO_LIFT, 40), cell(STATUS_UNAVAILABLE), cell(STATUS_UNAVAILABLE)])).toEqual(cell(STATUS_UNAVAILABLE));
    expect(aggregateLift([cell(STATUS_UNAVAILABLE), cell(STATUS_OUTSIDE)])).toEqual(cell(STATUS_UNAVAILABLE));
    // One known child among mostly unknown ones does not stand for the parent; a tie still does.
    expect(aggregateLift([valid(300), cell(STATUS_UNAVAILABLE), cell(STATUS_UNAVAILABLE), cell(STATUS_UNAVAILABLE)])).toEqual(cell(STATUS_UNAVAILABLE));
    expect(aggregateLift([valid(300), valid(100), cell(STATUS_UNAVAILABLE), cell(STATUS_UNAVAILABLE)])).toEqual(valid(200));
    expect(aggregateLift([valid(1, SUPPORT_CUMULUS), valid(1, SUPPORT_CUMULUS), valid(1), valid(1, SUPPORT_CUMULUS)]).flags).toBe(SUPPORT_CUMULUS);
    expect(aggregateLift([valid(1, SUPPORT_CUMULUS), valid(1), valid(1)]).flags).toBe(STATUS_VALID);
    expect(aggregateLift([valid(1, SUPPORT_CUMULUS), valid(1)]).flags).toBe(SUPPORT_CUMULUS);
  });

  it('writes a sparse pyramid that decodes at every level and ends in one tile', async () => {
    const root = await temp.dir('av-lift-pyramid-'), plan = pyramidPlan(), { fine } = plan;
    // Output in fine tiles (0,0) and (1,0) only: x < 128, y < 64.
    const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), activeIndices = indices(32 * 16, i => Math.floor(i / 32) * plan.native.width + (i % 32));
    const writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage });
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl: lift(stored(coverage), 1500), agl: lift(stored(coverage), 700) }, prepare(plan, coverage), terrainOf(300 * 200));
    const descriptor = await descriptorAt(root);
    expect(descriptor.lift.map((level: { stride: number }) => level.stride)).toEqual(liftOverviewStrides(fine));
    // Level 2 tiles equal fine tiles: 2 of 5 × 4 stored. Level 4: 1 of 3 × 2. Level 8 and up: one tile.
    expect(descriptor.lift.map((level: { shards: { count: number }[] }) => level.shards[0]!.count)).toEqual([2, 1, 1, 1]);
    expect(descriptor.fineMask).toBeDefined(); expect(descriptor.lift[0].mask).toBeUndefined();
    const at = async (stride: number, x: number) => { const { msl, agl, mslFlags } = liftAt(await liftShard(root, stride), 0, x, 0); return { msl, agl, mslFlags }; };
    for (const stride of liftOverviewStrides(fine)) expect(await at(stride, 0)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID });
    // Level 8 cell 16 covers fine x 128..135: outside coverage.
    expect((await at(8, 16)).mslFlags).toBe(STATUS_OUTSIDE);
    await expectReadBack(root, writer, plan);
  });

  it('publishes native scalar fields as one byte-plane pyramid per layer, finest level first', async () => {
    const root = await temp.dir('av-field-pyramid-'), plan = pyramidPlan(), { native, fine } = plan;
    const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, x => x < 40);
    const nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!, activeIndices = indices(32 * 16, i => Math.floor(i / 32) * native.width + (i % 32));
    // As deriveFrame writes them: precip-rate dense on the whole native grid (y + 1 mm/h), climb packed on the coverage.
    const rain = { values: Float32Array.from({ length: native.width * native.height }, (_, i) => Math.floor(i / native.width) + 1), flags: new Uint8Array(native.width * native.height), storm: new Uint8Array(native.width * native.height) };
    rain.storm[2 * native.width + 5] = PRECIP_STORM;
    const climb = { ...lift(nativeStored, -0.5), coverage: nativeCoverage };
    climb.flags[0] = STATUS_UNAVAILABLE;
    climb.values[sparseCoverageLookup(nativeCoverage, 3, 2)!.offset] = 1;
    const writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage }), msl = lift(stored(coverage), 1500);
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl: msl }, prepare(plan, coverage, nativeCoverage), terrainOf(fine.width * fine.height), undefined,
      { 'precip-rate': rain, 'thermal-velocity': climb, 'cape-jkg': { values: rain.values.map(v => v * 100), flags: rain.flags }, 'bl-mean-wind-u': rain });
    const descriptor = await descriptorAt(root);
    // Only the layers map-data publishes plus the overview terrain datum; stride 1 stores native tile 0 of 2 × 1, stride 2 is one tile.
    expect(descriptor.fields.map((field: { layer: string }) => field.layer)).toEqual(['precip-rate', 'thermal-velocity', 'cape-jkg', OVERVIEW_TERRAIN_FIELD]);
    expect(descriptor.fields[0]).toMatchObject({ scale: 100, offset: 0, levels: [{ stride: 1, mask: expect.any(String) }, { stride: 2 }] });
    expect(descriptor.fields[0].shards[0].count).toBe(2);
    const precip = fieldAt(await fieldShard(root, 'precip-rate')), thermal = fieldAt(await fieldShard(root, 'thermal-velocity'));
    expect(precip(0, 0, 0)).toEqual({ stored: 100, status: STATUS_VALID });
    expect(precip(0, 5, 7)).toEqual({ stored: 800, status: STATUS_VALID });
    expect(precip(0, 39, 30)).toEqual({ stored: 3100, status: STATUS_VALID });
    expect(precip(0, 50, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
    // Stride 2 (chunk 1): cell 19 covers native x 38–39, cell 20 covers 40–41; rows 0–1 average 1.5 mm/h.
    expect(precip(1, 19, 0)).toEqual({ stored: 150, status: STATUS_VALID });
    expect(precip(1, 20, 0).status).toBe(STATUS_OUTSIDE);
    // The storm level rides on the rain's flags; coarser cells keep the mean rate and the strongest level.
    expect([precip(0, 5, 2), precip(0, 4, 2).status]).toEqual([{ stored: 300, status: STATUS_VALID | PRECIP_STORM << 2 }, STATUS_VALID]);
    expect(precip(1, 2, 1)).toEqual({ stored: 350, status: STATUS_VALID | PRECIP_STORM << 2 });
    // CAPE at 25 J/kg: 100 J/kg per row.
    expect(fieldAt(await fieldShard(root, 'cape-jkg'))(0, 0, 3)).toEqual({ stored: 16, status: STATUS_VALID });
    expect(thermal(0, 1, 0)).toEqual({ stored: 950, status: STATUS_VALID });
    expect(thermal(0, 3, 2)).toEqual({ stored: 1100, status: STATUS_VALID });
    expect(thermal(0, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    // Three valid inputs outvote one unavailable.
    expect(thermal(1, 0, 0)).toEqual({ stored: 950, status: STATUS_VALID });
    await expectReadBack(root, writer, plan);
  });

  it('reindexes native outputs across frames and preserves every scalar pyramid when only halo packing changes', async () => {
    const root = await temp.dir('av-field-offsets-'), plan = pyramidPlan(), { native, fine } = plan;
    native.wrapLongitude = true;
    const frame = frameOf(indices(native.width * native.height));
    const coverage = dense(fine.width, fine.height, () => true), msl = lift(stored(coverage), 1000);
    const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { ...oneFrame, mapFrames: 3 });
    const write = async (id: string, inside: Cells, halo?: Cells) => {
      const mask = dense(native.width, native.height, inside, halo);
      mask.wrapLongitude = true;
      const n = mask.offsets.at(-1)!, packed = { ...lift(n, 0), coverage: mask, cloud: new Uint8Array(n) };
      const rain = lift(native.width * native.height, 0);
      for (let y = 0; y < native.height; y++) for (let x = 0; x < native.width; x++) {
        const cell = sparseCoverageLookup(mask, x, y);
        if (!cell?.output) continue;
        const value = (x + y) % 5, i = cell.offset;
        rain.values[y * native.width + x] = packed.values[i] = value;
        packed.cloud[i] = value % 4 << CLOUD_TIER_SHIFT;
        if ((x + y) % 13 === 1) packed.flags[i] = STATUS_UNAVAILABLE;
      }
      const fields = Object.fromEntries(Object.keys(FIELD_ENCODINGS).map(layer => [layer, layer === 'precip-rate' ? rain : packed]));
      await writer.writeFrame(frame, id, { msl, agl: msl }, prepare(plan, coverage, mask), terrainOf(stored(coverage)), undefined, fields);
    };
    const inside = (x: number) => x % 3 !== 0;
    await write('full', () => true);
    await write('halo', inside, x => !inside(x));
    await write('sparse', inside);
    const shard = (id: string, layer: string) => mapData(root, `${id}/field-${layer}-0.bin`);
    for (const layer of Object.keys(FIELD_ENCODINGS)) {
      const full = await shard('full', layer), halo = await shard('halo', layer);
      expect(halo.equals(full), layer).toBe(false);
      expect(halo.equals(await shard('sparse', layer)), layer).toBe(true);
    }
    const rain = fieldAt(unplane(await shard('halo', 'precip-rate'), FIELD_CHUNK_BYTES, 3));
    expect(rain(0, 0, 0).status).toBe(STATUS_OUTSIDE);
    expect(rain(0, 1, 0)).toEqual({ stored: 100, status: STATUS_VALID });
    const full = fieldAt(unplane(await shard('full', 'precip-rate'), FIELD_CHUNK_BYTES, 3));
    expect(full(0, 0, 0).status).toBe(STATUS_VALID);
    expect(full(1, native.width - 64, 0).status).toBe(STATUS_OUTSIDE);
  });

  it('keeps the rain mean and lifts the strongest storm level through covered cells only', async () => {
    const { view } = await writeMockedField('precip-rate', FIELD_ENCODINGS['precip-rate']!, (rain, coverage) => {
      const field = rain as typeof rain & { storm: Uint8Array }, at = (x: number, y: number) => sparseCoverageLookup(coverage, x, y)!.offset;
      rain.values.fill(1); field.storm = new Uint8Array(rain.values.length);
      field.storm[at(5, 3)] = PRECIP_STORM; field.storm[at(4, 3)] = PRECIP_LIGHTNING;
      // Native (8, 2) and (9, 2) are unavailable and (8, 3) carries a level: their stride-2 parent is unavailable but keeps it.
      for (const [x, y] of [[8, 2], [9, 2], [9, 3]] as const) rain.flags[at(x, y)] = STATUS_UNAVAILABLE;
      field.storm[at(8, 3)] = PRECIP_STORM;
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y), storm = STATUS_VALID | PRECIP_STORM << 2, lightning = STATUS_VALID | PRECIP_LIGHTNING << 2;
    // Native (4, 3) has model lightning beside (5, 3)'s bolt: their parents keep level 3 over 2.
    expect([at(0, 5, 3), at(0, 4, 3), at(4, 2, 1), at(6, 1, 0)]).toEqual([storm, lightning, lightning, lightning].map(status => ({ stored: 100, status })));
    expect(at(4, 4, 1)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE | PRECIP_STORM << 2 });
    expect(at(4, 0, 0)).toEqual({ stored: 100, status: STATUS_VALID });
  });

  it('keeps a single ascent cell at every coarser level of a max-aggregated field, even beside a stronger sink', async () => {
    const { descriptor, view } = await writeMockedField('thermal-velocity', { scale: 100, offset: 1000, aggregate: 'max' }, (climb, coverage) => {
      climb.values.fill(0.5);
      climb.values[sparseCoverageLookup(coverage, 5, 3)!.offset] = 8;
      climb.values[sparseCoverageLookup(coverage, 4, 3)!.offset] = -9;
    });
    // The descriptor names no reducer.
    expect(descriptor.fields[0]).toMatchObject({ layer: 'thermal-velocity', scale: 100, offset: 1000, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] });
    expect(Object.keys(descriptor.fields[0])).not.toContain('aggregate');
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y).stored;
    // Chunks 0–3 are stride 1, 4–5 stride 2 and 6 stride 4.
    expect([at(0, 5, 3), at(4, 2, 1), at(6, 1, 0)]).toEqual([1800, 1800, 1800]);
    expect(at(0, 4, 3)).toBe(100);
    expect([at(0, 6, 3), at(4, 3, 1), at(6, 0, 0)]).toEqual([1050, 1050, 1050]);
  });

  it('stores the gust at 0.01 m/s, the strongest at coarser levels, and a negative or out-of-range gust as unavailable', async () => {
    const { view } = await writeMockedField('wind-gust-10m', FIELD_ENCODINGS['wind-gust-10m']!, (gust, coverage) => {
      gust.values.fill(5);
      const set = (x: number, y: number, value: number) => { gust.values[sparseCoverageLookup(coverage, x, y)!.offset] = value; };
      set(5, 3, 21.237); set(4, 3, 3); set(9, 3, -1); set(13, 3, 700);
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y);
    // The launch marks' upper bound, (stored + 0.5) / 100, holds the published gust.
    expect([at(0, 5, 3), at(4, 2, 1), at(6, 1, 0)].map(cell => cell.stored)).toEqual([2124, 2124, 2124]);
    expect([at(0, 9, 3).status, at(0, 13, 3).status]).toEqual([STATUS_UNAVAILABLE, STATUS_UNAVAILABLE]);
    // Conservative hazard propagation: one unavailable native gust cell marks its stride-2 and stride-4 parents unavailable.
    expect(at(4, 4, 1)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(at(6, 2, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(at(4, 0, 0)).toEqual({ stored: 500, status: STATUS_VALID });
  });

  it('publishes overview-terrain-m matching the terrain datum used by wind overviews', async () => {
    const root = await temp.dir('av-overview-terrain-'), plan = pyramidPlan(8, 8, 32), { native, fine } = plan;
    const coverage = dense(fine.width, fine.height, (x, y) => x < 16 && y < 16);
    const activeIndices = indices(native.width * native.height);
    const terrain = terrainOf(stored(coverage));
    const setTerrain = (nx: number, ny: number, value: number, valid = 1) => {
      const target = sparseCoverageLookup(coverage, nx * 4, ny * 4)!;
      terrain.elevationM[target.offset] = value;
      terrain.valid[target.offset] = valid;
    };
    setTerrain(0, 0, 1000); setTerrain(1, 0, 1400); setTerrain(0, 1, 1600); setTerrain(1, 1, 2000);
    setTerrain(2, 0, 900); setTerrain(3, 0, 900, 0);
    // Odd fine column fx = 9 (inside native cell nx = 2, center 900 m) holds a 3,500 m sub-cell ridge crest.
    terrain.elevationM[sparseCoverageLookup(coverage, 9, 0)!.offset] = 3500;
    const writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage }), msl = lift(stored(coverage), 2500);
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl: msl }, prepare(plan, coverage), terrain);
    const descriptor = await descriptorAt(root);
    const entry = descriptor.fields.find((item: { layer: string }) => item.layer === OVERVIEW_TERRAIN_FIELD);
    expect(entry).toMatchObject({ layer: OVERVIEW_TERRAIN_FIELD, scale: 1, offset: LIFT_VALUE_OFFSET, levels: [{ stride: 1 }] });
    const at = fieldAt(await fieldShard(root, OVERVIEW_TERRAIN_FIELD));
    expect(at(0, 0, 0)).toEqual({ stored: 1000 + LIFT_VALUE_OFFSET, status: STATUS_VALID });
    expect(at(0, 1, 1)).toEqual({ stored: 2000 + LIFT_VALUE_OFFSET, status: STATUS_VALID });
    const expectedCrestSteps = Math.ceil((3500 - 900) / OVERVIEW_TERRAIN_CREST_STEP_M);
    expect(at(0, 2, 0)).toEqual({ stored: 900 + LIFT_VALUE_OFFSET, status: STATUS_VALID | (expectedCrestSteps << OVERVIEW_TERRAIN_CREST_SHIFT) });
    expect(at(0, 3, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(at(0, 5, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
    // Also verify stride-2 mean aggregation on a larger grid where stride 2 is published.
    const wideRoot = await temp.dir('av-overview-terrain-wide-'), widePlan = pyramidPlan(), wideCov = dense(widePlan.fine.width, widePlan.fine.height, (x, y) => x < 32 && y < 32);
    const wideActive = indices(widePlan.native.width * widePlan.native.height), wideTerrain = terrainOf(stored(wideCov));
    for (const [nx, ny, elevation] of [[0, 0, 1000], [1, 0, 1400], [0, 1, 1600], [1, 1, 2000]] as const) {
      wideTerrain.elevationM[sparseCoverageLookup(wideCov, nx * 4, ny * 4)!.offset] = elevation;
    }
    const wideWriter = writerAt(wideRoot, widePlan, { activeIndices: wideActive, fineCoverage: wideCov }), wideLift = lift(stored(wideCov), 2500);
    await wideWriter.writeFrame(frameOf(wideActive), 'f1', { msl: wideLift, agl: wideLift }, prepare(widePlan, wideCov), wideTerrain);
    const wideAt = fieldAt(await fieldShard(wideRoot, OVERVIEW_TERRAIN_FIELD));
    // Stride 1 has 2 chunks (0, 1), so chunk 2 is stride 2 where cell (0, 0) averages (1000+1400+1600+2000)/4 = 1500.
    expect(wideAt(2, 0, 0)).toEqual({ stored: 1500 + LIFT_VALUE_OFFSET, status: STATUS_VALID });
    await expectReadBack(root, writer, plan);
    await expectReadBack(wideRoot, wideWriter, widePlan);
  });

  it('keeps a lone star rating hazard at regional levels and the second-best stars', async () => {
    const { view } = await writeMockedField('star-rating', { scale: 20, offset: 0, aggregate: 'stars' }, (stars, coverage) => {
      stars.values.fill(2);
      const set = (x: number, y: number, value: number, flags = STATUS_VALID) => { const o = sparseCoverageLookup(coverage, x, y)!.offset; stars.values[o] = value; stars.flags[o] = flags; };
      set(5, 3, 0, STATUS_NO_LIFT); set(6, 3, 5); set(7, 3, 4); set(9, 3, 4.5);
    });
    const at = (chunk: number, x: number, y: number) => { const { stored, status } = fieldAt(view)(chunk, x, y); return { stored, flags: status }; };
    // Native: the hazard is no-lift with a full share; stride 2 (chunk 4) cell (2,1) holds the hazard, 5, 2 and 2.
    expect(at(0, 5, 3)).toEqual({ stored: 0, flags: STATUS_NO_LIFT | (15 << 2) });
    expect(at(4, 2, 1)).toEqual({ stored: 40, flags: STATUS_VALID | (4 << 2) });
    // Stride 4 (chunk 6) spans 16 cells: one hazard rounds to 1/15 and the second-best is 4 under 5; a lone 4.5 gives way to 2.
    expect(at(6, 1, 0)).toEqual({ stored: 80, flags: STATUS_VALID | (1 << 2) });
    expect(at(6, 2, 0)).toEqual({ stored: 40, flags: STATUS_VALID });
  });

  it('propagates STAR_HAZARD_MISSING across star-rating pyramid levels for hazard-data-missing factor 12 and missing-check bits without flagging storm factor 14', async () => {
    const root = await temp.dir('av-star-missing-reason-'), plan = pyramidPlan(200), { native, fine } = plan;
    const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, () => true);
    const nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!, activeIndices = indices(native.width * native.height);
    const stars = { ...lift(nativeStored, 2.5), coverage: nativeCoverage };
    const reason = { ...lift(nativeStored, 0), coverage: nativeCoverage };
    // Factor 12 = 'hazard-data-missing'; factor 3 = 'climb' with STAR_CHECK_WIND_PROFILE_MISSING (8 << 8); factor 14 = 'storm' (must stay 0).
    reason.values[sparseCoverageLookup(nativeCoverage, 5, 3)!.offset] = 12;
    reason.values[sparseCoverageLookup(nativeCoverage, 9, 3)!.offset] = 3 | (8 << 8);
    reason.values[sparseCoverageLookup(nativeCoverage, 1, 1)!.offset] = 14;
    const msl = lift(stored(coverage), 1500), writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage });
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl: msl }, prepare(plan, coverage, nativeCoverage), terrainOf(fine.width * fine.height), undefined,
      { 'star-rating': stars, 'star-rating-reason': reason });
    const at = fieldAt(await fieldShard(root, 'star-rating'));
    expect(at(0, 5, 3)).toEqual({ stored: 50, status: STATUS_VALID | STAR_HAZARD_MISSING });
    expect(at(0, 9, 3)).toEqual({ stored: 50, status: STATUS_VALID | STAR_HAZARD_MISSING });
    expect(at(4, 2, 1).status & STAR_HAZARD_MISSING).toBe(STAR_HAZARD_MISSING);
    expect(at(4, 4, 1).status & STAR_HAZARD_MISSING).toBe(STAR_HAZARD_MISSING);
    expect(at(6, 1, 0).status & STAR_HAZARD_MISSING).toBe(STAR_HAZARD_MISSING);
    expect(at(6, 2, 0).status & STAR_HAZARD_MISSING).toBe(STAR_HAZARD_MISSING);
    expect(at(0, 1, 1).status & STAR_HAZARD_MISSING).toBe(0);
    expect(at(0, 0, 0).status & STAR_HAZARD_MISSING).toBe(0);
    await expectReadBack(root, writer, plan);
  });

  it('min-pools Visibility so a localized low-visibility fog pocket survives zoom-out', async () => {
    const { view } = await writeMockedField('visibility', FIELD_ENCODINGS.visibility!, (vis, coverage) => {
      vis.values.fill(20_000);
      const o = sparseCoverageLookup(coverage, 1, 1)!.offset;
      vis.values[o] = 600;
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y);
    expect(at(0, 1, 1)).toEqual({ stored: 600, status: STATUS_VALID });
    // Stride 2 (chunk 4) cell (0,0) covers (0..1, 0..1): min(20000, 20000, 20000, 600) = 600.
    expect(at(4, 0, 0)).toEqual({ stored: 600, status: STATUS_VALID });
    // Stride 4 (chunk 6) cell (0,0) still preserves the 600 m fog pocket.
    expect(at(6, 0, 0)).toEqual({ stored: 600, status: STATUS_VALID });
    // Neighbouring clear block remains 20,000 m.
    expect(at(4, 1, 0)).toEqual({ stored: 20_000, status: STATUS_VALID });
  });

  it('publishes sea-level pressure in 0.1 hPa steps and averages it at wider strides', async () => {
    const { view } = await writeMockedField('mslp-hpa', FIELD_ENCODINGS['mslp-hpa']!, (pressure, coverage) => {
      pressure.values.fill(1013.24);
      for (const [x, y, hpa] of [[0, 0, 981.66], [1, 0, 990], [0, 1, 1000], [1, 1, 1010]] as const) pressure.values[sparseCoverageLookup(coverage, x, y)!.offset] = hpa;
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y);
    expect(at(0, 0, 0)).toEqual({ stored: 9817, status: STATUS_VALID });
    expect(at(0, 5, 5)).toEqual({ stored: 10132, status: STATUS_VALID });
    // Stride 2 (chunk 4) cell (0,0): the mean of 981.7, 990, 1000 and 1010 hPa.
    expect(at(4, 0, 0)).toEqual({ stored: 9954, status: STATUS_VALID });
  });

  it('packs Cloud cover mean and peak percent with ±1e-4 GRIB quantization clamping across pyramid strides', async () => {
    const { view } = await writeMockedField('cloud-cover-total', FIELD_ENCODINGS['cloud-cover-total']!, (cover, coverage) => {
      cover.values.fill(-5e-5);
      const o1 = sparseCoverageLookup(coverage, 0, 0)!.offset;
      const o2 = sparseCoverageLookup(coverage, 1, 1)!.offset;
      cover.values[o1] = 100.00004;
      cover.values[o2] = 20;
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y);
    // Native: 100.00004 clamps to 100 (mean 100, peak 100), -5e-5 clamps to 0 (mean 0, peak 0), full 63/63 share.
    expect(at(0, 0, 0)).toEqual({ stored: 100 | (100 << 8), status: STATUS_VALID | (63 << 2) });
    expect(at(0, 1, 0)).toEqual({ stored: 0, status: STATUS_VALID | (63 << 2) });
    // Stride 2 (chunk 4) cell (0,0) covers (100, 0, 0, 20): mean = 30, peak = 100, share = 63.
    expect(at(4, 0, 0)).toEqual({ stored: 30 | (100 << 8), status: STATUS_VALID | (63 << 2) });
  });

  it('distinguishes inside-domain unavailable Cloud cover blocks from genuine domain edges', async () => {
    // Native domain covers x < 8, y < 2 plus minority-covered edge blocks (4, 0) & (5, 0) and a 2/4-covered tie block (7, 0) at x=14..15, y=0.
    const inside = (x: number, y: number) => (x < 8 && y < 2) || (x === 8 && y === 0) || (x === 10 && y === 0) || ((x === 14 || x === 15) && y === 0);
    const { view } = await writeMockedField('cloud-cover-total', FIELD_ENCODINGS['cloud-cover-total']!, (cover, coverage) => {
      const set = (x: number, y: number, value: number, flag = STATUS_VALID) => {
        const o = sparseCoverageLookup(coverage, x, y)!.offset;
        cover.values[o] = value; cover.flags[o] = flag;
      };
      // Stride-2 cell (0, 0) [x=0..1, y=0..1]: 4/4 covered, 1/4 valid (80%), 3/4 unavailable -> STATUS_UNAVAILABLE.
      set(0, 0, 80, STATUS_VALID); set(1, 0, 0, STATUS_UNAVAILABLE); set(0, 1, 0, STATUS_UNAVAILABLE); set(1, 1, 0, STATUS_UNAVAILABLE);
      // Stride-2 cell (1, 0) [x=2..3, y=0..1]: 4/4 covered, 0/4 valid -> STATUS_UNAVAILABLE.
      set(2, 0, 0, STATUS_UNAVAILABLE); set(3, 0, 0, STATUS_UNAVAILABLE); set(2, 1, 0, STATUS_UNAVAILABLE); set(3, 1, 0, STATUS_UNAVAILABLE);
      // Stride-2 cell (2, 0) [x=4..5, y=0..1]: 4/4 covered, 2/4 valid (40%, 80%), 2/4 unavailable -> tie stays STATUS_VALID with share 32.
      set(4, 0, 40, STATUS_VALID); set(5, 0, 80, STATUS_VALID); set(4, 1, 0, STATUS_UNAVAILABLE); set(5, 1, 0, STATUS_UNAVAILABLE);
      // Stride-2 cell (3, 0) [x=6..7, y=0..1]: 4/4 covered, 4/4 valid -> STATUS_VALID with share 63.
      set(6, 0, 50, STATUS_VALID); set(7, 0, 50, STATUS_VALID); set(6, 1, 50, STATUS_VALID); set(7, 1, 50, STATUS_VALID);
      // Stride-2 cell (4, 0) [x=8..9, y=0..1]: 1/4 covered (minority), 1/4 valid (70%) -> genuine edge feathering (STATUS_VALID, share 16).
      set(8, 0, 70, STATUS_VALID);
      // Stride-2 cell (5, 0) [x=10..11, y=0..1]: 1/4 covered (minority), 0/4 valid -> STATUS_OUTSIDE (not STATUS_UNAVAILABLE).
      set(10, 0, 0, STATUS_UNAVAILABLE);
      // Stride-2 cell (7, 0) [x=14..15, y=0..1]: 2/4 covered (majority tie), 1/2 valid (60%) + 1/2 unavailable -> STATUS_UNAVAILABLE (avoids share 16 -> STATUS_OUTSIDE).
      set(14, 0, 60, STATUS_VALID); set(15, 0, 0, STATUS_UNAVAILABLE);
    }, inside);
    const at = fieldAt(view);
    expect(at(4, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(at(4, 1, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(at(4, 2, 0)).toEqual({ stored: 60 | (80 << 8), status: STATUS_VALID | (32 << 2) });
    expect(at(4, 3, 0)).toEqual({ stored: 50 | (50 << 8), status: STATUS_VALID | (63 << 2) });
    expect(at(4, 4, 0)).toEqual({ stored: 70 | (70 << 8), status: STATUS_VALID | (16 << 2) });
    expect(at(4, 5, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
    // Completely outside block (6, 0): 0/4 covered -> STATUS_OUTSIDE.
    expect(at(4, 6, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
    expect(at(4, 7, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
  });

  it('aggregates Cloud base tiers from native cells and keeps a lone hilltop to stride 4 with its land', async () => {
    const tier = (t: number) => t << CLOUD_TIER_SHIFT;
    const { view } = await writeMockedField('surface-lcl-msl', FIELD_ENCODINGS['surface-lcl-msl']!, (lcl, coverage) => {
      lcl.values.fill(3000);
      const cloud = lcl.cloud = new Uint8Array(lcl.values.length).fill(CLOUD_LAND);
      const set = (x: number, y: number, value: number, bits: number) => { const o = sparseCoverageLookup(coverage, x, y)!.offset; lcl.values[o] = value; cloud[o] = bits; };
      // Stride 2 cell (0,0): three cumulus at 1,000 m, one blue at 3,000 m. Cell (1,0): two maybe, two blue.
      set(0, 0, 1000, tier(CLOUD_CUMULUS) | CLOUD_LAND); set(1, 0, 1000, tier(CLOUD_SPREADS) | CLOUD_LAND); set(0, 1, 1000, tier(CLOUD_SPREADS) | CLOUD_LAND);
      set(2, 0, 2000, tier(CLOUD_MAYBE) | CLOUD_LAND); set(3, 1, 2400, tier(CLOUD_MAYBE) | CLOUD_LAND);
      // A lone hilltop cell at sea-level land share: (9, 3) in a sea block x 8–15.
      for (let y = 0; y < 4; y++) for (let x = 8; x < 16; x++) set(x, y, 3000, 0);
      set(9, 3, 900, CLOUD_HILLS | CLOUD_LAND);
    });
    const at = (chunk: number, x: number, y: number) => fieldAt(view)(chunk, x, y);
    // Native keeps each cell's bits, the base at 1 m + 1,000.
    expect(at(0, 1, 0)).toEqual({ stored: 2000, status: STATUS_VALID | tier(CLOUD_SPREADS) | CLOUD_LAND });
    // Stride 2: cumulus wins at 3 of 4, spreads out at 2 of 3, base the mean of the cumulus; maybe and blue tie to maybe.
    expect(at(4, 0, 0)).toEqual({ stored: 2000, status: STATUS_VALID | tier(CLOUD_SPREADS) | CLOUD_LAND });
    expect(at(4, 1, 0)).toEqual({ stored: 3200, status: STATUS_VALID | tier(CLOUD_MAYBE) | CLOUD_LAND });
    // The lone hilltop survives at stride 2 and 4 (≤ 64 cells) with land, though 15 of 16 cells are sea.
    expect(at(4, 4, 1).status & (CLOUD_HILLS | CLOUD_LAND)).toBe(CLOUD_HILLS | CLOUD_LAND);
    expect(at(6, 2, 0)).toEqual({ stored: Math.round((15 * 3000 + 900) / 16) + 1000, status: STATUS_VALID | CLOUD_HILLS | CLOUD_LAND });
    expect(at(4, 5, 0).status).toBe(STATUS_VALID);
  });

  it('preserves a single unavailable cell and hazard flags in 2×2 and 4×4 coarse overviews for all hazard-critical fields (#1589)', async () => {
    const tier = (t: number) => t << CLOUD_TIER_SHIFT;
    // 1. surface-lcl-msl: single CLOUD_HILLS preserved (keeping tier mean for map overlays) and single STATUS_UNAVAILABLE preserved at stride 2 and 4.
    const lcl = await writeMockedField('surface-lcl-msl', FIELD_ENCODINGS['surface-lcl-msl']!, (field, coverage) => {
      field.values.fill(3000);
      const cloud = field.cloud = new Uint8Array(field.values.length).fill(CLOUD_LAND);
      const oHills = sparseCoverageLookup(coverage, 1, 1)!.offset;
      field.values[oHills] = 850;
      cloud[oHills] = tier(CLOUD_CUMULUS) | CLOUD_HILLS | CLOUD_LAND;
      const oUnav = sparseCoverageLookup(coverage, 5, 1)!.offset;
      field.flags[oUnav] = STATUS_UNAVAILABLE;
    });
    const lclAt = fieldAt(lcl.view);
    expect(lclAt(4, 0, 0)).toEqual({ stored: Math.round((3 * 3000 + 850) / 4) + 1000, status: STATUS_VALID | CLOUD_HILLS | CLOUD_LAND });
    expect(lclAt(6, 0, 0)).toEqual({ stored: Math.round((15 * 3000 + 850) / 16) + 1000, status: STATUS_VALID | CLOUD_HILLS | CLOUD_LAND });
    expect(lclAt(4, 2, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(lclAt(6, 1, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });

    // 2. precip-rate: keeps rain mean for map overlays + max storm level; single unavailable child preserves STATUS_UNAVAILABLE + storm level.
    const rain = await writeMockedField('precip-rate', FIELD_ENCODINGS['precip-rate']!, (field, coverage) => {
      const f = field as typeof field & { storm: Uint8Array };
      f.storm = new Uint8Array(field.values.length);
      field.values.fill(0);
      const oWet = sparseCoverageLookup(coverage, 1, 1)!.offset;
      field.values[oWet] = 6.4;
      f.storm[oWet] = PRECIP_STORM;
      const oUnav = sparseCoverageLookup(coverage, 5, 1)!.offset;
      const oStorm = sparseCoverageLookup(coverage, 4, 1)!.offset;
      field.flags[oUnav] = STATUS_UNAVAILABLE;
      f.storm[oStorm] = PRECIP_LIGHTNING;
    });
    const rainAt = fieldAt(rain.view);
    expect(rainAt(4, 0, 0)).toEqual({ stored: 160, status: STATUS_VALID | (PRECIP_STORM << 2) });
    expect(rainAt(6, 0, 0)).toEqual({ stored: 40, status: STATUS_VALID | (PRECIP_STORM << 2) });
    expect(rainAt(4, 2, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE | (PRECIP_LIGHTNING << 2) });
    expect(rainAt(6, 1, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE | (PRECIP_LIGHTNING << 2) });

    // 3. star-rating: single STATUS_UNAVAILABLE preserved; STATUS_NO_LIFT + STATUS_UNAVAILABLE preserves BOTH status and haz15.
    const stars = await writeMockedField('star-rating', FIELD_ENCODINGS['star-rating']!, (field, coverage) => {
      field.values.fill(4);
      field.flags[sparseCoverageLookup(coverage, 1, 1)!.offset] = STATUS_UNAVAILABLE;
      field.flags[sparseCoverageLookup(coverage, 5, 1)!.offset] = STATUS_UNAVAILABLE;
      field.flags[sparseCoverageLookup(coverage, 4, 1)!.offset] = STATUS_NO_LIFT;
    });
    const starAt = fieldAt(stars.view);
    expect(starAt(4, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(starAt(6, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(starAt(4, 2, 0).status & 3).toBe(STATUS_UNAVAILABLE);
    expect((starAt(4, 2, 0).status >> 2) & 15).toBeGreaterThanOrEqual(1);
    expect(starAt(6, 1, 0).status & 3).toBe(STATUS_UNAVAILABLE);
    expect((starAt(6, 1, 0).status >> 2) & 15).toBeGreaterThanOrEqual(1);

    // 4. cape-jkg: max-pooled convective pocket + conservative single-cell STATUS_UNAVAILABLE within FLOOR_CELLS (stride 2 and 4), while FIELD_ENCODINGS stays 'mean'.
    expect(FIELD_ENCODINGS['cape-jkg']!.aggregate).toBe('mean');
    const cape = await writeMockedField('cape-jkg', FIELD_ENCODINGS['cape-jkg']!, (field, coverage) => {
      field.values.fill(0);
      field.values[sparseCoverageLookup(coverage, 1, 1)!.offset] = 1200;
      field.flags[sparseCoverageLookup(coverage, 5, 1)!.offset] = STATUS_UNAVAILABLE;
    });
    const capeAt = fieldAt(cape.view);
    expect(capeAt(4, 0, 0)).toEqual({ stored: 48, status: STATUS_VALID });
    expect(capeAt(6, 0, 0)).toEqual({ stored: 48, status: STATUS_VALID });
    expect(capeAt(4, 2, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(capeAt(6, 1, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
  });

  it('respects domain borders and falls back to majority unavailability (and CAPE mean) at continental stride 16 > FLOOR_CELLS (#1589)', async () => {
    // Domain-border test on wind-gust-10m:
    // - Stride-2 cell (0, 0) [x=0..1, y=0..1]: 1 covered unavailable (0, 0) + 3 outside -> STATUS_OUTSIDE.
    // - Stride-2 cell (1, 0) [x=2..3, y=0..1]: 2 covered unavailable (2, 0),(3, 0) + 2 outside -> STATUS_UNAVAILABLE.
    const borderInside = (x: number, y: number) => (x === 0 && y === 0) || ((x === 2 || x === 3) && y === 0);
    const borderGust = await writeMockedField('wind-gust-10m', FIELD_ENCODINGS['wind-gust-10m']!, (gust, coverage) => {
      for (const [x, y] of [[0, 0], [2, 0], [3, 0]] as const) gust.flags[sparseCoverageLookup(coverage, x, y)!.offset] = STATUS_UNAVAILABLE;
    }, borderInside);
    const borderAt = fieldAt(borderGust.view);
    expect(borderAt(4, 0, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
    expect(borderAt(4, 1, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });

    // Continental stride 16 (513 × 16 native -> field strides [1, 2, 4, 8, 16]; chunk offsets: s1=0..8, s2=9..13, s4=14..16, s8=17..18, s16=19).
    const root = await temp.dir('av-field-stride16-'), plan = pyramidPlan(513, 16, 64), { native, fine } = plan;
    const fineCov = dense(fine.width, fine.height, (x, y) => x < 64 && y < 64);
    const nativeCov = dense(native.width, native.height, () => true);
    const nativeStored = nativeCov.offsets[nativeCov.offsets.length - 1]!, activeIndices = indices(native.width * native.height);
    const gust = { ...lift(nativeStored, 6), coverage: nativeCov };
    const stars = { ...lift(nativeStored, 4), coverage: nativeCov };
    const cape = { ...lift(nativeStored, 0), coverage: nativeCov };
    // Single unavailable cell at (0, 0) inside stride-16 cell (0, 0) [x=0..15, y=0..15]:
    // marks stride 2/4/8 unavailable, then recovers to STATUS_VALID at stride 16 (1/4 stride-8 children unavailable).
    const o0 = sparseCoverageLookup(nativeCov, 0, 0)!.offset;
    gust.flags[o0] = STATUS_UNAVAILABLE;
    stars.flags[o0] = STATUS_UNAVAILABLE;
    cape.flags[o0] = STATUS_UNAVAILABLE;
    // Single CAPE pocket (1000 J/kg -> stored 40) at (16, 0) inside stride-16 cell (1, 0) [x=16..31, y=0..15]:
    // max-pooled to 40 at strides 2/4/8, then averaged across the 4 stride-8 children (40 + 0 + 0 + 0) / 4 = 10 at stride 16.
    cape.values[sparseCoverageLookup(nativeCov, 16, 0)!.offset] = 1000;
    const msl = lift(stored(fineCov), 1500), writer = writerAt(root, plan, { activeIndices, fineCoverage: fineCov });
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl: msl }, prepare(plan, fineCov, nativeCov), terrainOf(fine.width * fine.height), undefined,
      { 'wind-gust-10m': gust, 'star-rating': stars, 'cape-jkg': cape });
    const gAt = fieldAt(await fieldShard(root, 'wind-gust-10m'));
    const sAt = fieldAt(await fieldShard(root, 'star-rating'));
    const cAt = fieldAt(await fieldShard(root, 'cape-jkg'));
    // Stride 8 (chunk 17) preserves single-cell unavailability and max CAPE; stride 16 (chunk 19) falls back to majority status and CAPE mean.
    expect(gAt(17, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(gAt(19, 0, 0)).toEqual({ stored: 600, status: STATUS_VALID });
    expect(sAt(17, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(sAt(19, 0, 0)).toEqual({ stored: 80, status: STATUS_VALID });
    expect(cAt(17, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
    expect(cAt(19, 0, 0)).toEqual({ stored: 0, status: STATUS_VALID });
    expect(cAt(17, 2, 0)).toEqual({ stored: 40, status: STATUS_VALID });
    expect(cAt(19, 1, 0)).toEqual({ stored: 10, status: STATUS_VALID });
  });

  it('treats halo cells as outside, keeps odd edge rows covered and aggregates each lift layer on its own', async () => {
    const root = await temp.dir('av-lift-halo-'), plan = pyramidPlan(75, 51, 201), { native, fine } = plan;
    // Output: fine tile 0 (x, y < 64) and the bottom rows y 192..200 of column 0. Halo: x 64..67 beside tile 0.
    const coverage = dense(fine.width, fine.height, (x, y) => x < 64 && (y < 64 || y >= 192), (x, y) => y < 64 && x >= 64 && x < 68);
    const msl = lift(stored(coverage), 1500), agl = lift(stored(coverage), 700);
    for (let y = 0; y < fine.height; y++) for (let x = 0; x < 32; x++) {
      const hit = sparseCoverageLookup(coverage, x, y);
      if (hit) { agl.values[hit.offset] = 0; agl.flags[hit.offset] = STATUS_NO_LIFT; }
    }
    const activeIndices = indices(native.width * native.height), writer = writerAt(root, plan, { activeIndices, fineCoverage: coverage });
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl }, prepare(plan, coverage), terrainOf(fine.width * fine.height));
    const fineTiles = decodeTileMask((await descriptorAt(root)).fineMask, 20)!, slot = (tile: number) => fineTiles.slot(tile);
    expect([slot(0), slot(1), slot(15)].every(value => value >= 0)).toBe(true);
    const lift2 = await liftShard(root, 2), lift4 = await liftShard(root, 4);
    // Fine tile 1 holds only halo cells with valid field flags: every level-2 cell over it is outside.
    expect(liftAt(lift2, slot(1), 0, 0)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
    expect(liftAt(lift2, slot(1), 1, 10)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
    // The last level-2 row covers fine row 200 and the missing row 201: two covered inputs win the tie.
    expect(liftAt(lift2, slot(15), 0, 4)).toEqual({ msl: 1500, agl: 0, mslFlags: STATUS_VALID, aglFlags: STATUS_NO_LIFT });
    expect(liftAt(lift2, slot(15), 20, 4)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
    // Each layer keeps its own status through level 4 (tile 0 covers fine x, y < 128).
    expect(liftAt(lift4, 0, 0, 0)).toEqual({ msl: 1500, agl: 0, mslFlags: STATUS_VALID, aglFlags: STATUS_NO_LIFT });
    expect(liftAt(lift4, 0, 10, 0)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
    expect(liftAt(lift4, 0, 16, 0)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
    writer.finishShard();
    await writer.finish();
  });

  it('reads stored children by slot when slots differ from tile indices', async () => {
    const root = await temp.dir('av-lift-slots-'), plan = pyramidPlan(), { native, fine } = plan;
    // Output in fine tiles 7 (2,1) and 14 (4,2) of a 5 × 4 grid: stored in slots 0 and 1.
    const tile = (x: number, y: number) => `${Math.floor(x / 64)},${Math.floor(y / 64)}`;
    const coverage = dense(fine.width, fine.height, (x, y) => tile(x, y) === '2,1' || tile(x, y) === '4,2');
    const msl = lift(stored(coverage), 0), agl = lift(stored(coverage), 700);
    for (let y = 0; y < fine.height; y++) for (let x = 0; x < fine.width; x++) {
      const hit = sparseCoverageLookup(coverage, x, y);
      if (hit) msl.values[hit.offset] = x < 256 ? 1000 : 2000;
    }
    const activeIndices = indices(native.width * native.height), sparsity = { activeIndices, fineCoverage: coverage }, writer = writerAt(root, plan, sparsity);
    await writer.writeFrame(frameOf(activeIndices), 'f1', { msl, agl }, prepare(plan, coverage), terrainOf(fine.width * fine.height));
    const descriptor = await descriptorAt(root);
    // Admission reserves a fixed header, 256 B per page and every mask the descriptor carries.
    const written = (await mapData(root, 'f1.json')).length;
    const levels: { mask?: string; shards: unknown[] }[] = [...(descriptor.overview ?? []), ...descriptor.lift];
    const pages = descriptor.wind.length + descriptor.fine.length + levels.reduce((sum, level) => sum + level.shards.length, 0);
    const masks = [descriptor.windMask, descriptor.fineMask, ...levels.map(level => level.mask)].reduce((sum: number, mask?: string) => sum + (mask?.length ?? 0), 0);
    const { frameDescriptorBytes: estimate, fieldPages, fieldMasks } = estimateWindData(1, plan, oneFrame, sparsity);
    expect(descriptor.lift[1].mask).toBeDefined();
    // Admission also reserves every scalar field the batch can publish, whether or not this frame has it.
    expect(estimate).toBe(1024 + (Object.keys(FIELD_ENCODINGS).length + 1) * 256 + (pages + fieldPages) * 192 + masks + fieldMasks);
    expect(written).toBeLessThanOrEqual(estimate);
    // Level 4 tiles 1 and 5 of 3 × 2; level 8 covers both of its 2 × 1 tiles, so it has no mask.
    expect(descriptor.lift.map((level: { shards: { count: number }[] }) => level.shards[0]!.count)).toEqual([2, 2, 2, 1]);
    expect(descriptor.lift[2].mask).toBeUndefined();
    const at = (view: DataView, slot: number, x: number, y: number) => { const { msl, mslFlags } = liftAt(view, slot, x, y); return { msl, mslFlags }; };
    const lift2 = await liftShard(root, 2), lift4 = await liftShard(root, 4), lift8 = await liftShard(root, 8);
    expect(at(lift2, 0, 0, 0)).toEqual({ msl: 1000, mslFlags: STATUS_VALID });
    expect(at(lift2, 1, 0, 0)).toEqual({ msl: 2000, mslFlags: STATUS_VALID });
    // Level 4 tile 1 starts at fine x 128: fine tile 7 is its cells y 16..31. Tile 5 starts at fine tile 14.
    expect(at(lift4, 0, 0, 16)).toEqual({ msl: 1000, mslFlags: STATUS_VALID });
    expect(at(lift4, 0, 0, 0).mslFlags).toBe(STATUS_OUTSIDE);
    expect(at(lift4, 1, 0, 0)).toEqual({ msl: 2000, mslFlags: STATUS_VALID });
    // Level 8 tile 0 spans fine x 0..255 (tile 7 at cells 16..23, 8..15); tile 1 has fine tile 14 at y 16.
    expect(at(lift8, 0, 16, 8)).toEqual({ msl: 1000, mslFlags: STATUS_VALID });
    expect(at(lift8, 1, 0, 16)).toEqual({ msl: 2000, mslFlags: STATUS_VALID });
    writer.finishShard();
    await writer.finish();
  });
});
