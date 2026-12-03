import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getProduct, PRODUCTS } from '@av/contracts/models';
import { planWholeDomainGrid, sparseCoverageFromDense, sparseCoverageLookup, type ManifestV5 } from '@av/contracts';
import { decodeLift, decodeTileMask, FIELD_CHUNK_BYTES, FIELD_ENCODINGS, FINE_CELL, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, liftOverviewLayout, liftOverviewStrides, WIND_FINE_CELL_BYTES, WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_MODES, overviewChunkId, overviewStatus, overviewU, windOverviewLayout } from '@av/contracts/wind-data';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS } from '@av/contracts/layers';
import type { NormalizedFrame } from '@av/forecast/inputs';
import type { WholeDomainPrepared } from './whole-domain/prepare.js';
import { BUILD_BUDGETS } from './capacity.js';
import { aggregateLift, createWindDataWriter, estimateWindData, encodeFineTargets, localWindData } from './wind-data.js';

/** A written lift shard with each byte-plane chunk interleaved again, as v4 stored it. */
function liftShard(bytes: Uint8Array): DataView {
  const chunk = 32 * 32 * LIFT_OVERVIEW_CELL_BYTES, out = new Uint8Array(bytes.length);
  for (let at = 0; at < bytes.length; at += chunk) out.set(fromBytePlanes(bytes.subarray(at, at + chunk), LIFT_OVERVIEW_CELL_BYTES), at);
  return new DataView(out.buffer);
}

it('admits the complete encoded, index and descriptor estimate before creating artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wind-budget-'));
  try {
    const grid = { kind: 'regular-latlon' as const, width: 2, height: 2, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
    const plan = { native: grid, fine: grid }, frames = 2, levels = 3;
    const chunkBytes = 12 + 16 * 16 * (9 + 13 * (levels + 1)), fineBytes = 64 * 64 * WIND_FINE_CELL_BYTES;
    // The overview publishes one chunk per mode, all in one shard.
    const overview = windOverviewLayout(grid, 2), overviewBytes = overview.count * overview.chunkBytes, liftBytes = liftOverviewLayout(grid, 2).chunkBytes;
    // Every scalar field is one chunk on one page.
    const fields = Object.keys(FIELD_ENCODINGS).length, fieldBytes = fields * (FIELD_CHUNK_BYTES + 32);
    const estimate = frames * (chunkBytes + fineBytes + overviewBytes + liftBytes + fieldBytes + (3 + overview.count) * 32 + 1024 + (4 + fields) * 256) + 1024 + frames * 256;
    const capacity = { mapFrames: frames, numericBytes: BUILD_BUDGETS.numericBytes - estimate, estimatedPeakBytes: 0 };
    expect(() => createWindDataWriter(root, 'gfs', 'build', levels, plan, capacity)).not.toThrow();
    expect(() => createWindDataWriter(root, 'gfs', 'build', levels, plan, { ...capacity, numericBytes: capacity.numericBytes + 1 })).toThrow('Wind data exceeds build capacity');
    expect(() => createWindDataWriter(root, 'gfs', 'build', levels, plan, { ...capacity, estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes })).toThrow('Wind data exceeds build capacity');
    const reserved = 8 * 1024 * 1024 + 2 * Math.max(chunkBytes, fineBytes, overviewBytes, liftBytes);
    expect(() => createWindDataWriter(root, 'gfs', 'build', levels, plan, { ...capacity, estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes - reserved })).not.toThrow();
    expect(() => createWindDataWriter(root, 'gfs', 'build', levels, plan, { ...capacity, estimatedPeakBytes: BUILD_BUDGETS.workingSetBytes - reserved + 1 })).toThrow('Wind data exceeds build capacity');
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

const cachedSupport = new Map<string, Promise<{
  mask: Awaited<ReturnType<typeof import('./coverage.js').loadCoverage>>;
  plan: NonNullable<ReturnType<typeof import('./whole-domain/coverage.js').wholeDomainPlan>>;
  fine: Awaited<ReturnType<typeof import('./whole-domain/coverage.js').loadBundledFineCoverage>>;
  active: Uint32Array;
}>>();
function loadProductSupport(product: (typeof PRODUCTS)[number]) {
  let pending = cachedSupport.get(product.modelId);
  if (!pending) {
    pending = (async () => {
      const [{ loadCoverage }, { wholeDomainPlan, loadBundledFineCoverage, acquisitionSupport }] = await Promise.all([
        import('./coverage.js'), import('./whole-domain/coverage.js')
      ]);
      const plan = wholeDomainPlan(product)!;
      const [mask, fine] = await Promise.all([loadCoverage(product), loadBundledFineCoverage(product, plan)]);
      const { active } = acquisitionSupport(plan, fine.mask.coverage, mask);
      return { mask, plan, fine, active };
    })();
    cachedSupport.set(product.modelId, pending);
  }
  return pending;
}

it('admits the GFS sparse wind estimate with multi-level headroom alongside existing numeric products', async () => {
  const product = getProduct('gfs')!;
  const { plan, fine, active } = await loadProductSupport(product);
  const sparsity = { activeIndices: active, fineCoverage: fine.mask.coverage };
  const existing = 11_696_592_960;
  // Admits +15 extra vertical levels within the 64 MiB shard cap while leaving >35 GiB of numericBytes free.
  expect(() => createWindDataWriter('.', 'gfs', 'build', product.capabilities.maxVerticalLevels + 15, plan,
    { mapFrames: 40, numericBytes: existing + 35 * 1024 ** 3, estimatedPeakBytes: 0 }, undefined, sparsity)).not.toThrow();
});

it.each(PRODUCTS)('admits actual full and partial shard pages for $modelId', product => {
  const plan = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor!);
  const admit = () => createWindDataWriter('.', product.modelId, 'build', product.capabilities.maxVerticalLevels, plan,
    { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 });
  // A dense GFS frame (every fine tile, nine lift levels) needs about 36 KiB of descriptor; its
  // configured sparse coverage needs 21 KiB (see the sparse admission test below).
  if (product.modelId === 'gfs') expect(() => estimateWindData(product.capabilities.maxVerticalLevels, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 })).toThrow('Wind data exceeds build capacity');
  else expect(admit).not.toThrow();
});

it.each(PRODUCTS)('admits sparse wind alongside configured whole-domain and shard capacity for $modelId', async product => {
  const [{ getForecastProvider }, { nativeSparseMask }, { packedTerrainColumnBudget }, { admitWholeDomain, MAX_PACKED_COLUMN_BYTES, partitionForecastHours, wholeDomainCapacityInput }] = await Promise.all([
    import('./providers.js'), import('./whole-domain/coverage.js'),
    import('@av/forecast/refinement'), import('./whole-domain/capacity.js')
  ]);
  const { mask, plan, fine, active } = await loadProductSupport(product), provider = getForecastProvider(product.modelId);
  const columns = packedTerrainColumnBudget(plan, fine.mask.coverage, active, provider.maxLevels,
    { maxBytes: MAX_PACKED_COLUMN_BYTES, clearanceFallback: 'unsupported', expectedGridHash: fine.descriptor.gridHash });
  const geometry = { plan, native: { mask: nativeSparseMask(mask) }, nativeMask: mask, fine, acquisitionActive: active, columns };
  const groups = partitionForecastHours(product.frameHours, product.execution.shards);
  const sparsity = { activeIndices: active, fineCoverage: fine.mask.coverage };
  const fullCapacity = admitWholeDomain(wholeDomainCapacityInput(product, provider, geometry, groups, true));
  expect(fullCapacity.violations).toEqual([]);
  expect(() => createWindDataWriter('.', product.modelId, 'build', provider.maxLevels, plan, fullCapacity, undefined, sparsity)).not.toThrow();
  for (const group of groups) {
    const shardCapacity = admitWholeDomain(wholeDomainCapacityInput(product, provider, geometry, [group], true));
    expect(shardCapacity.violations).toEqual([]);
    if (shardCapacity.mapFrames > 0) {
      expect(() => createWindDataWriter('.', product.modelId, 'build', provider.maxLevels, plan, shardCapacity, undefined, sparsity)).not.toThrow();
    }
  }
});

it('rejects an encoded object set that cannot fit its receipt before creating artifacts', () => {
  const grid = { kind: 'regular-latlon' as const, width: 16 * 512 * 32, height: 16, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  expect(() => createWindDataWriter('.', 'gfs', 'build', 1, { native: grid, fine: grid },
    { mapFrames: 120, numericBytes: 0, estimatedPeakBytes: 0 })).toThrow('Wind objects exceed receipt budget');
  // A shard receipt lists only its own frames.
  const write = (mapFrames: number, shardMapFrames: number) => () => createWindDataWriter('.', 'gfs', 'build', 1, { native: grid, fine: grid }, { mapFrames, shardMapFrames, numericBytes: 0, estimatedPeakBytes: 0 });
  expect(write(120, 1)).not.toThrow('Wind objects exceed receipt budget');
  expect(write(1, 120)).toThrow('Wind objects exceed receipt budget');
});

it('encodes v4 fine cells with both lift layers, statuses, support and coverage', () => {
  const grid = { kind: 'regular-latlon' as const, width: 8, height: 1, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  const coverage = sparseCoverageFromDense({ width: 8, height: 1, wrapLongitude: false, gridHash: 'a'.repeat(64), output: Uint8Array.of(0x3f), halo: Uint8Array.of(0x40) });
  const prepared = { plan: { native: grid, fine: grid }, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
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

it('writes and verifies a v5 frame through the local map-data reader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wind-fine-'));
  try {
    const grid = { kind: 'regular-latlon' as const, width: 8, height: 1, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
    const plan = { native: grid, fine: grid };
    const coverage = sparseCoverageFromDense({ width: 8, height: 1, wrapLongitude: false, gridHash: 'a'.repeat(64), output: Uint8Array.of(0x3f), halo: Uint8Array.of(0x40) });
    const prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
    const terrain = { elevationM: new Float32Array(7).fill(100), valid: new Uint8Array(7).fill(1) };
    const field = { values: new Float32Array(7).fill(900), flags: new Uint8Array(7) };
    const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 });
    const frame = { hgtM: [new Float32Array()], activeIndices: new Uint32Array() } as unknown as NormalizedFrame;
    await writer.writeFrame(frame, 'f1', { msl: field, agl: field }, prepared, terrain);
    expect(JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8')).version).toBe(5);
    expect(writer.finishShard().frames).toHaveLength(1);
    const reference = await writer.finish(), controller = new AbortController();
    const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }],
      surfaces: [{ kind: 'native', grid }, { kind: 'fine', grid }] } as ManifestV5;
    const check = controller.signal.throwIfAborted.bind(controller.signal);
    let checks = 0;
    vi.spyOn(controller.signal, 'throwIfAborted').mockImplementation(() => {
      if (++checks === 4) controller.abort(new Error('verification cancelled'));
      check();
    });
    await expect(localWindData(root, manifest, controller.signal)).rejects.toThrow('verification cancelled');
    expect((await localWindData(root, manifest))!.reference).toEqual(reference);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('aborts mid-frame without registering partial objects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wind-abort-'));
  try {
    const grid = { kind: 'regular-latlon' as const, width: 33, height: 1, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
    const plan = { native: grid, fine: grid }, controller = new AbortController(), local = new AbortController();
    const combined = AbortSignal.any([controller.signal, local.signal]);
    const check = AbortSignal.prototype.throwIfAborted;
    let calls = 0;
    const spy = vi.spyOn(AbortSignal.prototype, 'throwIfAborted').mockImplementation(function (this: AbortSignal) { if (++calls === 4) local.abort(new Error('cancelled')); check.call(this); });
    const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, controller.signal);
    const frame = { hgtM: [new Float32Array()], activeIndices: new Uint32Array() } as unknown as NormalizedFrame;
    await expect(writer.writeFrame(frame, 'f1', { msl: { values: new Float32Array(), flags: new Uint8Array() }, agl: { values: new Float32Array(), flags: new Uint8Array() } }, { plan } as WholeDomainPrepared, { elevationM: new Float32Array(), valid: new Uint8Array() }, combined)).rejects.toThrow('cancelled');
    expect((await stat(join(root, 'builds/gfs/build/map-data/f1/wind-0.bin'))).size).toBeGreaterThan(0);
    expect(() => writer.finishShard()).toThrow('Wind frame count differs');
    spy.mockRestore();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps useful overview coverage around a no-lift island and preserves wholly missing regions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wind-overview-'));
  try {
    const grid = { kind: 'regular-latlon' as const, width: 259, height: 2, lon0: -130, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
    const cells = grid.width * grid.height, activeIndices = Uint32Array.from({ length: cells }, (_, i) => i);
    const values = (n: number) => new Float32Array(cells).fill(n), missing = () => new Uint8Array(cells);
    const aux = (n: number) => ({ values: values(n), missing: missing() });
    const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
      missing: { terrain: missing(), surfacePressure: missing(), hgt: [missing()] },
      auxSurface: { u10mMps: aux(1), v10mMps: aux(2) }, auxLevels: { uWindMps: [aux(10)], vWindMps: [aux(20)] }
    } as unknown as NormalizedFrame;
    for (let y = 0; y < grid.height; y++) for (let x = 256; x < grid.width; x++) frame.auxSurface!.u10mMps!.values[y * grid.width + x] = x;
    const output = new Uint8Array(Math.ceil(cells / 8)).fill(255); output[output.length - 1] = (1 << (cells % 8)) - 1;
    const coverage = sparseCoverageFromDense({ width: grid.width, height: grid.height, wrapLongitude: false, gridHash: 'a'.repeat(64), output, halo: new Uint8Array(output.length) });
    const plan = { native: grid, fine: grid }, prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
    const lift = { values: values(500), flags: missing() };
    lift.flags[0] = STATUS_NO_LIFT;
    for (let y = 0; y < grid.height; y++) for (let x = 8; x < 16; x++) lift.flags[sparseCoverageLookup(coverage, x, y)!.offset] = STATUS_NO_LIFT;
    for (let y = 0; y < grid.height; y++) for (let x = 20; x < 23; x++) lift.flags[sparseCoverageLookup(coverage, x, y)!.offset] = STATUS_NO_LIFT;
    const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 });
    await writer.writeFrame(frame, 'f1', { msl: lift, agl: lift }, prepared, { elevationM: values(0), valid: new Uint8Array(cells).fill(1) });
    const layout = windOverviewLayout(grid, 4), bytes = await readFile(join(root, 'builds/gfs/build/map-data/f1/overview-4-0.bin'));
    expect(layout.tiles).toBe(3);
    expect(bytes.length).toBe(layout.count * WIND_OVERVIEW_CHUNK_BYTES);
    // One published chunk per mode and tile; tiles of one mode are consecutive.
    const chunk = (mode: number, tile = 0) => new DataView(bytes.buffer, bytes.byteOffset + overviewChunkId(mode, tile, layout.tiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
    const liftMode = chunk(WIND_OVERVIEW_MODES - 1), surface = chunk(0);
    expect(overviewStatus(liftMode, 0)).toBe(0);
    expect(overviewU(liftMode, 0)).toBeGreaterThan(1);
    expect(overviewStatus(liftMode, 2)).toBe(STATUS_NO_LIFT);
    expect(overviewStatus(liftMode, 5)).toBe(STATUS_NO_LIFT);
    expect(overviewU(liftMode, 5)).toBe(0);
    expect(overviewStatus(surface, 2)).toBe(0);
    expect(overviewU(surface, 2)).toBe(1);
    expect(overviewStatus(chunk(1), 0)).toBe(0);
    expect(overviewStatus(chunk(WIND_OVERVIEW_MODES - 2), 0)).toBe(STATUS_UNAVAILABLE);
    expect(overviewU(chunk(WIND_OVERVIEW_MODES - 2), 0)).toBe(0);
    expect(overviewU(chunk(0, 2), 0)).toBe(257);
    // The interleaved scratch tiles the next level read are not left behind.
    expect((await readdir(join(root, 'builds/gfs/build/map-data/f1'))).filter(name => name.endsWith('.scratch'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('omits all-outside wind and fine tiles with sparse masks and preserves coastal outside status', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wind-sparse-'));
  try {
    const native = { kind: 'regular-latlon' as const, width: 272, height: 16, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
    const fine = { ...native, width: 1088, height: 64, dx: 0.25, dy: 0.25 }, plan = { native, fine };
    const fineCells = fine.width * fine.height, output = new Uint8Array(Math.ceil(fineCells / 8)), halo = new Uint8Array(output.length);
    // Activate only logical tile 1 out of 17 (fine x=64..71, native x=16..17), leaving 16 tiles outside.
    for (let y = 0; y < 8; y++) for (let x = 64; x < 72; x++) { const idx = y * fine.width + x; output[idx >> 3] |= 1 << (idx & 7); }
    const coverage = sparseCoverageFromDense({ width: fine.width, height: fine.height, wrapLongitude: false, gridHash: 'b'.repeat(64), output, halo });
    const activeIndices = Uint32Array.from({ length: 16 * 16 }, (_, i) => Math.floor(i / 16) * native.width + 16 + (i % 16));
    const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
    const aux = (v: number) => ({ values: values(v), missing: zeros() });
    const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
      missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] },
      auxSurface: { u10mMps: aux(3), v10mMps: aux(4) }, auxLevels: { uWindMps: [aux(6)], vWindMps: [aux(8)] }
    } as unknown as NormalizedFrame;
    const storedCount = coverage.blockIds.length * 256;
    const lift = { values: new Float32Array(storedCount), flags: new Uint8Array(storedCount).fill(STATUS_NO_LIFT) };
    const prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
    const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
    await writer.writeFrame(frame, 'f1', { msl: lift, agl: lift }, prepared, { elevationM: new Float32Array(fineCells), valid: new Uint8Array(fineCells).fill(1) });
    const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
    expect(descriptor.wind).toHaveLength(1);
    expect(descriptor.wind[0].count).toBe(1);
    expect(descriptor.fine).toHaveLength(1);
    expect(descriptor.fine[0].count).toBe(1);
    const expectedMask = Buffer.from([0b10, 0, 0]).toString('base64');
    expect(descriptor.windMask).toBe(expectedMask);
    expect(descriptor.fineMask).toBe(expectedMask);
    // Stride-4 coastal cell ox=4 (native x=16..19, y=0..3) has only 4/16 no-lift cells and 12/16 outside ocean cells -> stays STATUS_OUTSIDE.
    const overview = await readFile(join(root, 'builds/gfs/build/map-data/f1/overview-4-0.bin'));
    const ovTiles = windOverviewLayout(native, 4).tiles;
    const ov = new DataView(overview.buffer, overview.byteOffset + overviewChunkId(WIND_OVERVIEW_MODES - 1, 0, ovTiles) * WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_CHUNK_BYTES);
    expect(overviewStatus(ov, 3)).toBe(STATUS_OUTSIDE);
    expect(overviewStatus(ov, 4)).toBe(STATUS_OUTSIDE);
    const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }],
      surfaces: [{ kind: 'native', grid: native }, { kind: 'fine', grid: fine }] } as ManifestV5;
    writer.finishShard();
    const ref = await writer.finish();
    expect((await localWindData(root, manifest))!.reference).toEqual(ref);
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe('lift pyramid', () => {
  const cell = (status: number, value = 0, support = 0) => ({ value, flags: status | support });
  const valid = (value: number, support = 0) => cell(STATUS_VALID, value, support);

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
    const root = await mkdtemp(join(tmpdir(), 'av-lift-pyramid-'));
    try {
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 200, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      const native = { ...fine, width: 75, height: 50, dx: 1, dy: 1 }, plan = { native, fine };
      // Output in fine tiles (0,0) and (1,0) only: x < 128, y < 64.
      const cells = fine.width * fine.height, output = new Uint8Array(Math.ceil(cells / 8));
      for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) { const i = y * fine.width + x; output[i >> 3] |= 1 << (i & 7); }
      const coverage = sparseCoverageFromDense({ width: fine.width, height: fine.height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
      const stored = coverage.blockIds.length * 256;
      const msl = { values: new Float32Array(stored).fill(1500), flags: new Uint8Array(stored) };
      const agl = { values: new Float32Array(stored).fill(700), flags: new Uint8Array(stored) };
      const activeIndices = Uint32Array.from({ length: 32 * 16 }, (_, i) => Math.floor(i / 32) * native.width + (i % 32));
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
      const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl, agl }, prepared, { elevationM: new Float32Array(cells), valid: new Uint8Array(cells).fill(1) });
      const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
      expect(descriptor.lift.map((level: { stride: number }) => level.stride)).toEqual(liftOverviewStrides(fine));
      // Level 2 tiles equal fine tiles: 2 of 5 × 4 stored. Level 4: 1 of 3 × 2. Level 8 and up: one tile.
      expect(descriptor.lift.map((level: { shards: { count: number }[] }) => level.shards[0]!.count)).toEqual([2, 1, 1, 1]);
      expect(descriptor.fineMask).toBeDefined(); expect(descriptor.lift[0].mask).toBeUndefined();
      const read = async (stride: number) => liftShard(await readFile(join(root, `builds/gfs/build/map-data/f1/lift-${stride}-0.bin`)));
      const at = (view: DataView, tile: number, x: number, y: number) => ({ msl: decodeLift(view.getUint16(tile * 6144 + (y * 32 + x) * 6, true)),
        agl: decodeLift(view.getUint16(tile * 6144 + (y * 32 + x) * 6 + 2, true)), mslFlags: view.getUint8(tile * 6144 + (y * 32 + x) * 6 + 4) });
      for (const stride of liftOverviewStrides(fine)) expect(at(await read(stride), 0, 0, 0)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID });
      // Level 8 cell 16 covers fine x 128..135: outside coverage.
      expect(at(await read(8), 0, 16, 0).mslFlags).toBe(STATUS_OUTSIDE);
      const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }], surfaces: [{ kind: 'native', grid: native }, { kind: 'fine', grid: fine }] } as ManifestV5;
      writer.finishShard();
      const ref = await writer.finish();
      expect((await localWindData(root, manifest))!.reference).toEqual(ref);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('publishes native scalar fields as one byte-plane pyramid per layer, finest level first', async () => {
    const root = await mkdtemp(join(tmpdir(), 'av-field-pyramid-'));
    try {
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 200, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      const native = { ...fine, width: 75, height: 50, dx: 1, dy: 1 }, plan = { native, fine };
      const dense = (width: number, height: number, inside: (x: number, y: number) => boolean) => {
        const output = new Uint8Array(Math.ceil(width * height / 8));
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inside(x, y)) { const i = y * width + x; output[i >> 3] |= 1 << (i & 7); }
        return sparseCoverageFromDense({ width, height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
      };
      const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, x => x < 40);
      const stored = coverage.blockIds.length * 256, nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!;
      const lift = { values: new Float32Array(stored).fill(1500), flags: new Uint8Array(stored) };
      const activeIndices = Uint32Array.from({ length: 32 * 16 }, (_, i) => Math.floor(i / 32) * native.width + (i % 32));
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } }, native: { mask: { coverage: nativeCoverage } } } as unknown as WholeDomainPrepared;
      // As deriveFrame writes them: precip-rate dense on the whole native grid (y + 1 mm/h), climb packed on the coverage.
      const rain = { values: Float32Array.from({ length: native.width * native.height }, (_, i) => Math.floor(i / native.width) + 1), flags: new Uint8Array(native.width * native.height) };
      const climb = { values: new Float32Array(nativeStored).fill(-0.5), flags: new Uint8Array(nativeStored), coverage: nativeCoverage };
      climb.flags[0] = STATUS_UNAVAILABLE;
      climb.values[sparseCoverageLookup(nativeCoverage, 3, 2)!.offset] = 1;
      const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl: lift, agl: lift }, prepared, { elevationM: new Float32Array(fine.width * fine.height), valid: new Uint8Array(fine.width * fine.height).fill(1) }, undefined,
        { 'precip-rate': rain, 'thermal-velocity': climb, 'cape-jkg': rain });
      const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
      // Only the layers map-data publishes; stride 1 stores native tile 0 of 2 × 1, stride 2 is one tile.
      expect(descriptor.fields.map((field: { layer: string }) => field.layer)).toEqual(['precip-rate', 'thermal-velocity']);
      expect(descriptor.fields[0]).toMatchObject({ scale: 100, offset: 0, levels: [{ stride: 1, mask: expect.any(String) }, { stride: 2 }] });
      expect(descriptor.fields[0].shards[0].count).toBe(2);
      const chunks = async (layer: string) => {
        const bytes = await readFile(join(root, `builds/gfs/build/map-data/f1/field-${layer}-0.bin`)), out = new Uint8Array(bytes.length);
        for (let at = 0; at < bytes.length; at += FIELD_CHUNK_BYTES) out.set(fromBytePlanes(bytes.subarray(at, at + FIELD_CHUNK_BYTES), 3), at);
        const view = new DataView(out.buffer);
        return (chunk: number, x: number, y: number) => { const pos = chunk * FIELD_CHUNK_BYTES + (y * 64 + x) * 3; return { stored: view.getUint16(pos, true), status: view.getUint8(pos + 2) }; };
      };
      const precip = await chunks('precip-rate'), thermal = await chunks('thermal-velocity');
      expect(precip(0, 0, 0)).toEqual({ stored: 100, status: STATUS_VALID });
      expect(precip(0, 5, 7)).toEqual({ stored: 800, status: STATUS_VALID });
      expect(precip(0, 39, 30)).toEqual({ stored: 3100, status: STATUS_VALID });
      expect(precip(0, 50, 0)).toEqual({ stored: 0, status: STATUS_OUTSIDE });
      // Stride 2 (chunk 1): cell 19 covers native x 38–39, cell 20 covers 40–41; rows 0–1 average 1.5 mm/h.
      expect(precip(1, 19, 0)).toEqual({ stored: 150, status: STATUS_VALID });
      expect(precip(1, 20, 0).status).toBe(STATUS_OUTSIDE);
      expect(thermal(0, 1, 0)).toEqual({ stored: 950, status: STATUS_VALID });
      expect(thermal(0, 3, 2)).toEqual({ stored: 1100, status: STATUS_VALID });
      expect(thermal(0, 0, 0)).toEqual({ stored: 0, status: STATUS_UNAVAILABLE });
      // Three valid inputs outvote one unavailable.
      expect(thermal(1, 0, 0)).toEqual({ stored: 950, status: STATUS_VALID });
      const manifest = { model: 'gfs', buildId: 'build', frames: [{ id: 'f1' }], surfaces: [{ kind: 'native', grid: native }, { kind: 'fine', grid: fine }] } as ManifestV5;
      writer.finishShard();
      const ref = await writer.finish();
      expect((await localWindData(root, manifest))!.reference).toEqual(ref);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps a single ascent cell at every coarser level of a max-aggregated field, even beside a stronger sink', async () => {
    vi.resetModules();
    vi.doMock('@av/contracts/wind-data', async (importOriginal: () => Promise<object>) => ({
      ...await importOriginal(), FIELD_ENCODINGS: { 'thermal-velocity': { scale: 100, offset: 1000, aggregate: 'max' } }
    }));
    const root = await mkdtemp(join(tmpdir(), 'av-field-max-'));
    try {
      const { createWindDataWriter: writerFor } = await import('./wind-data.js');
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 200, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      // Field strides 1, 2 and 4: 4, 2 and 1 tiles across.
      const native = { ...fine, width: 200, height: 50, dx: 1, dy: 1 }, plan = { native, fine };
      const dense = (width: number, height: number, inside: (x: number, y: number) => boolean) => {
        const output = new Uint8Array(Math.ceil(width * height / 8));
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inside(x, y)) { const i = y * width + x; output[i >> 3] |= 1 << (i & 7); }
        return sparseCoverageFromDense({ width, height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
      };
      const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, () => true);
      const stored = coverage.blockIds.length * 256, nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!;
      const lift = { values: new Float32Array(stored).fill(1500), flags: new Uint8Array(stored) };
      const activeIndices = Uint32Array.from({ length: native.width * native.height }, (_, i) => i);
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } }, native: { mask: { coverage: nativeCoverage } } } as unknown as WholeDomainPrepared;
      const climb = { values: new Float32Array(nativeStored).fill(0.5), flags: new Uint8Array(nativeStored), coverage: nativeCoverage };
      climb.values[sparseCoverageLookup(nativeCoverage, 5, 3)!.offset] = 8;
      climb.values[sparseCoverageLookup(nativeCoverage, 4, 3)!.offset] = -9;
      const writer = writerFor(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl: lift, agl: lift }, prepared, { elevationM: new Float32Array(fine.width * fine.height), valid: new Uint8Array(fine.width * fine.height).fill(1) }, undefined,
        { 'thermal-velocity': climb });
      const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
      // The descriptor names no reducer.
      expect(descriptor.fields).toMatchObject([{ layer: 'thermal-velocity', scale: 100, offset: 1000, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] }]);
      expect(Object.keys(descriptor.fields[0])).not.toContain('aggregate');
      const bytes = await readFile(join(root, 'builds/gfs/build/map-data/f1/field-thermal-velocity-0.bin')), out = new Uint8Array(bytes.length);
      for (let at = 0; at < bytes.length; at += FIELD_CHUNK_BYTES) out.set(fromBytePlanes(bytes.subarray(at, at + FIELD_CHUNK_BYTES), 3), at);
      const view = new DataView(out.buffer), at = (chunk: number, x: number, y: number) => view.getUint16(chunk * FIELD_CHUNK_BYTES + (y * 64 + x) * 3, true);
      // Chunks 0–3 are stride 1, 4–5 stride 2 and 6 stride 4.
      expect([at(0, 5, 3), at(4, 2, 1), at(6, 1, 0)]).toEqual([1800, 1800, 1800]);
      expect(at(0, 4, 3)).toBe(100);
      expect([at(0, 6, 3), at(4, 3, 1), at(6, 0, 0)]).toEqual([1050, 1050, 1050]);
    } finally {
      vi.doUnmock('@av/contracts/wind-data'); vi.resetModules();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a lone star rating hazard at regional levels and the second-best stars', async () => {
    vi.resetModules();
    vi.doMock('@av/contracts/wind-data', async (importOriginal: () => Promise<object>) => ({
      ...await importOriginal(), FIELD_ENCODINGS: { 'star-rating': { scale: 20, offset: 0, aggregate: 'stars' } }
    }));
    const root = await mkdtemp(join(tmpdir(), 'av-field-stars-'));
    try {
      const { createWindDataWriter: writerFor } = await import('./wind-data.js');
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 200, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      const native = { ...fine, width: 200, height: 50, dx: 1, dy: 1 }, plan = { native, fine };
      const dense = (width: number, height: number, inside: (x: number, y: number) => boolean) => {
        const output = new Uint8Array(Math.ceil(width * height / 8));
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inside(x, y)) { const i = y * width + x; output[i >> 3] |= 1 << (i & 7); }
        return sparseCoverageFromDense({ width, height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
      };
      const coverage = dense(fine.width, fine.height, (x, y) => x < 128 && y < 64), nativeCoverage = dense(native.width, native.height, () => true);
      const stored = coverage.blockIds.length * 256, nativeStored = nativeCoverage.offsets[nativeCoverage.offsets.length - 1]!;
      const lift = { values: new Float32Array(stored).fill(1500), flags: new Uint8Array(stored) };
      const activeIndices = Uint32Array.from({ length: native.width * native.height }, (_, i) => i);
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } }, native: { mask: { coverage: nativeCoverage } } } as unknown as WholeDomainPrepared;
      const stars = { values: new Float32Array(nativeStored).fill(2), flags: new Uint8Array(nativeStored), coverage: nativeCoverage };
      const set = (x: number, y: number, value: number, flags = STATUS_VALID) => { const o = sparseCoverageLookup(nativeCoverage, x, y)!.offset; stars.values[o] = value; stars.flags[o] = flags; };
      set(5, 3, 0, STATUS_NO_LIFT); set(6, 3, 5); set(7, 3, 4); set(9, 3, 4.5);
      const writer = writerFor(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl: lift, agl: lift }, prepared, { elevationM: new Float32Array(fine.width * fine.height), valid: new Uint8Array(fine.width * fine.height).fill(1) }, undefined,
        { 'star-rating': stars });
      const bytes = await readFile(join(root, 'builds/gfs/build/map-data/f1/field-star-rating-0.bin')), out = new Uint8Array(bytes.length);
      for (let at = 0; at < bytes.length; at += FIELD_CHUNK_BYTES) out.set(fromBytePlanes(bytes.subarray(at, at + FIELD_CHUNK_BYTES), 3), at);
      const view = new DataView(out.buffer), at = (chunk: number, x: number, y: number) => ({
        stored: view.getUint16(chunk * FIELD_CHUNK_BYTES + (y * 64 + x) * 3, true), flags: view.getUint8(chunk * FIELD_CHUNK_BYTES + (y * 64 + x) * 3 + 2) });
      // Native: the hazard is no-lift with a full share; stride 2 (chunk 4) cell (2,1) holds the hazard, 5, 2 and 2.
      expect(at(0, 5, 3)).toEqual({ stored: 0, flags: STATUS_NO_LIFT | (15 << 2) });
      expect(at(4, 2, 1)).toEqual({ stored: 40, flags: STATUS_VALID | (4 << 2) });
      // Stride 4 (chunk 6) spans 16 cells: one hazard rounds to 1/15 and the second-best is 4 under 5; a lone 4.5 gives way to 2.
      expect(at(6, 1, 0)).toEqual({ stored: 80, flags: STATUS_VALID | (1 << 2) });
      expect(at(6, 2, 0)).toEqual({ stored: 40, flags: STATUS_VALID });
    } finally {
      vi.doUnmock('@av/contracts/wind-data'); vi.resetModules();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('treats halo cells as outside, keeps odd edge rows covered and aggregates each lift layer on its own', async () => {
    const root = await mkdtemp(join(tmpdir(), 'av-lift-halo-'));
    try {
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 201, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      const native = { ...fine, width: 75, height: 51, dx: 1, dy: 1 }, plan = { native, fine };
      // Output: fine tile 0 (x, y < 64) and the bottom rows y 192..200 of column 0. Halo: x 64..67 beside tile 0.
      const cells = fine.width * fine.height, output = new Uint8Array(Math.ceil(cells / 8)), halo = new Uint8Array(output.length);
      const set = (bits: Uint8Array, x: number, y: number) => { const i = y * fine.width + x; bits[i >> 3] |= 1 << (i & 7); };
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) set(output, x, y);
      for (let y = 192; y < 201; y++) for (let x = 0; x < 64; x++) set(output, x, y);
      for (let y = 0; y < 64; y++) for (let x = 64; x < 68; x++) set(halo, x, y);
      const coverage = sparseCoverageFromDense({ width: fine.width, height: fine.height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo });
      const stored = coverage.blockIds.length * 256;
      const msl = { values: new Float32Array(stored).fill(1500), flags: new Uint8Array(stored) }, agl = { values: new Float32Array(stored).fill(700), flags: new Uint8Array(stored) };
      for (let y = 0; y < fine.height; y++) for (let x = 0; x < 32; x++) {
        const hit = sparseCoverageLookup(coverage, x, y);
        if (hit) { agl.values[hit.offset] = 0; agl.flags[hit.offset] = STATUS_NO_LIFT; }
      }
      const activeIndices = Uint32Array.from({ length: native.width * native.height }, (_, i) => i);
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
      const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl, agl }, prepared, { elevationM: new Float32Array(cells), valid: new Uint8Array(cells).fill(1) });
      const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
      const fineTiles = decodeTileMask(descriptor.fineMask, 20)!, slot = (tile: number) => fineTiles.slot(tile);
      expect([slot(0), slot(1), slot(15)].every(value => value >= 0)).toBe(true);
      const read = async (stride: number) => liftShard(await readFile(join(root, `builds/gfs/build/map-data/f1/lift-${stride}-0.bin`)));
      const at = (view: DataView, tile: number, x: number, y: number) => { const pos = tile * 6144 + (y * 32 + x) * 6;
        return { msl: decodeLift(view.getUint16(pos, true)), agl: decodeLift(view.getUint16(pos + 2, true)), mslFlags: view.getUint8(pos + 4), aglFlags: view.getUint8(pos + 5) }; };
      const lift2 = await read(2), lift4 = await read(4);
      // Fine tile 1 holds only halo cells with valid field flags: every level-2 cell over it is outside.
      expect(at(lift2, slot(1), 0, 0)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
      expect(at(lift2, slot(1), 1, 10)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
      // The last level-2 row covers fine row 200 and the missing row 201: two covered inputs win the tie.
      expect(at(lift2, slot(15), 0, 4)).toEqual({ msl: 1500, agl: 0, mslFlags: STATUS_VALID, aglFlags: STATUS_NO_LIFT });
      expect(at(lift2, slot(15), 20, 4)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
      // Each layer keeps its own status through level 4 (tile 0 covers fine x, y < 128).
      expect(at(lift4, 0, 0, 0)).toEqual({ msl: 1500, agl: 0, mslFlags: STATUS_VALID, aglFlags: STATUS_NO_LIFT });
      expect(at(lift4, 0, 10, 0)).toEqual({ msl: 1500, agl: 700, mslFlags: STATUS_VALID, aglFlags: STATUS_VALID });
      expect(at(lift4, 0, 16, 0)).toMatchObject({ mslFlags: STATUS_OUTSIDE, aglFlags: STATUS_OUTSIDE });
      writer.finishShard();
      await writer.finish();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reads stored children by slot when slots differ from tile indices', async () => {
    const root = await mkdtemp(join(tmpdir(), 'av-lift-slots-'));
    try {
      const fine = { kind: 'regular-latlon' as const, width: 300, height: 200, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
      const native = { ...fine, width: 75, height: 50, dx: 1, dy: 1 }, plan = { native, fine };
      // Output in fine tiles 7 (2,1) and 14 (4,2) of a 5 × 4 grid: stored in slots 0 and 1.
      const cells = fine.width * fine.height, output = new Uint8Array(Math.ceil(cells / 8));
      const mark = (tx: number, ty: number) => { for (let y = ty * 64; y < Math.min(fine.height, ty * 64 + 64); y++) for (let x = tx * 64; x < Math.min(fine.width, tx * 64 + 64); x++) { const i = y * fine.width + x; output[i >> 3] |= 1 << (i & 7); } };
      mark(2, 1); mark(4, 2);
      const coverage = sparseCoverageFromDense({ width: fine.width, height: fine.height, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
      const stored = coverage.blockIds.length * 256;
      const msl = { values: new Float32Array(stored), flags: new Uint8Array(stored) }, agl = { values: new Float32Array(stored).fill(700), flags: new Uint8Array(stored) };
      for (let y = 0; y < fine.height; y++) for (let x = 0; x < fine.width; x++) {
        const hit = sparseCoverageLookup(coverage, x, y);
        if (hit) msl.values[hit.offset] = x < 256 ? 1000 : 2000;
      }
      const activeIndices = Uint32Array.from({ length: native.width * native.height }, (_, i) => i);
      const n = activeIndices.length, values = (v: number) => new Float32Array(n).fill(v), zeros = () => new Uint8Array(n);
      const aux = (v: number) => ({ values: values(v), missing: zeros() });
      const frame = { activeIndices, terrainM: values(0), surfacePressurePa: values(100000), pressureLevelsHpa: [900], hgtM: [values(1000)],
        missing: { terrain: zeros(), surfacePressure: zeros(), hgt: [zeros()] }, auxSurface: { u10mMps: aux(1), v10mMps: aux(1) }, auxLevels: { uWindMps: [aux(1)], vWindMps: [aux(1)] } } as unknown as NormalizedFrame;
      const prepared = { plan, fine: { mask: { coverage } } } as unknown as WholeDomainPrepared;
      const writer = createWindDataWriter(root, 'gfs', 'build', 1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, undefined, { activeIndices, fineCoverage: coverage });
      await writer.writeFrame(frame, 'f1', { msl, agl }, prepared, { elevationM: new Float32Array(cells), valid: new Uint8Array(cells).fill(1) });
      const descriptor = JSON.parse(await readFile(join(root, 'builds/gfs/build/map-data/f1.json'), 'utf8'));
      // Admission reserves a fixed header, 256 B per page and every mask the descriptor carries.
      const written = (await readFile(join(root, 'builds/gfs/build/map-data/f1.json'))).length;
      const levels: { mask?: string; shards: unknown[] }[] = [...(descriptor.overview ?? []), ...descriptor.lift];
      const pages = descriptor.wind.length + descriptor.fine.length + levels.reduce((sum, level) => sum + level.shards.length, 0);
      const masks = [descriptor.windMask, descriptor.fineMask, ...levels.map(level => level.mask)].reduce((sum: number, mask?: string) => sum + (mask?.length ?? 0), 0);
      const { frameDescriptorBytes: estimate, fieldPages, fieldMasks } = estimateWindData(1, plan, { mapFrames: 1, numericBytes: 0, estimatedPeakBytes: 0 }, { activeIndices, fineCoverage: coverage });
      expect(descriptor.lift[1].mask).toBeDefined();
      // Admission also reserves every scalar field the batch can publish, whether or not this frame has it.
      expect(estimate).toBe(1024 + (pages + fieldPages) * 256 + masks + fieldMasks);
      expect(written).toBeLessThanOrEqual(estimate);
      // Level 4 tiles 1 and 5 of 3 × 2; level 8 covers both of its 2 × 1 tiles, so it has no mask.
      expect(descriptor.lift.map((level: { shards: { count: number }[] }) => level.shards[0]!.count)).toEqual([2, 2, 2, 1]);
      expect(descriptor.lift[2].mask).toBeUndefined();
      const read = async (stride: number) => liftShard(await readFile(join(root, `builds/gfs/build/map-data/f1/lift-${stride}-0.bin`)));
      const at = (view: DataView, slot: number, x: number, y: number) => ({ msl: decodeLift(view.getUint16(slot * 6144 + (y * 32 + x) * 6, true)), mslFlags: view.getUint8(slot * 6144 + (y * 32 + x) * 6 + 4) });
      const lift2 = await read(2), lift4 = await read(4), lift8 = await read(8);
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
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
