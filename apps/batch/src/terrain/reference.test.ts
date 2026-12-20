import { describe, expect, it, vi } from 'vitest';
import { canonicalGridJson, planWholeDomainGrid, setBit, sparseCoverageFromDense, type RegularLatLonGrid } from '@av/contracts';
import { terrainReference } from '@av/forecast';
import { describeSparseCoverage } from '../coverage.js';
import { sha256 } from '../local-file.js';
import { TERRAIN_SOURCE } from './contract.js';
import { writeSparsePreparedTerrain } from './sparse.js';
import {
  loadTerrainReference,
  prepareTerrainReference,
  validateStoredTerrainReference,
  terrainReferenceIdentity,
  validateTerrainReference,
  writeTerrainReference
} from './reference.js';
import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { useTempDirs } from '~tests/temp-dirs.js';

const temp = useTempDirs();

async function fixture() {
  const out = await temp.dir('av-terrain-reference-');
  const native: RegularLatLonGrid = {
    kind: 'regular-latlon', width: 5, height: 4, earthRadiusM: 6371229,
    lon0: 6.0, lat0: 46.5, dx: 0.1, dy: -0.1, wrapLongitude: false
  };
  const plan = planWholeDomainGrid(native, 2);
  const product = { ...INDEXED_PRODUCT, grid: native, terrainSubdivisionFactor: 2, bounds: [5.9, 46.0, 6.6, 46.6] as [number, number, number, number], maxNativeZoom: 0 };
  const fineCells = plan.fine.width * plan.fine.height;
  const output = new Uint8Array(Math.ceil(fineCells / 8));
  for (let i = 0; i < fineCells; i++) setBit(output, i);
  const fineGridHash = sha256(canonicalGridJson(plan.fine));
  const fineCoverage = sparseCoverageFromDense({ ...plan.fine, gridHash: fineGridHash, output, halo: new Uint8Array(output.length) });
  const fineMask = { grid: plan.fine, bounds: product.bounds, maxZoom: 0, tiles: Uint8Array.of(1), coverage: fineCoverage };
  const fine = describeSparseCoverage(fineMask, product);
  const stored = fineCoverage.offsets[fineCoverage.blockIds.length]!;
  const elevationM = new Float32Array(stored);
  const valid = new Uint8Array(stored);
  const heights = new Uint8Array(stored * 4);
  const view = new DataView(heights.buffer);
  for (let i = 0; i < stored; i++) {
    // Leave the south-east corner invalid so some native cells produce NaN ridgeM/floorM.
    const x = i % plan.fine.width, y = Math.floor(i / plan.fine.width);
    if (x >= plan.fine.width - 3 && y >= plan.fine.height - 3) {
      valid[i] = 0;
      elevationM[i] = 0;
      view.setFloat32(i * 4, 0, true);
    } else {
      const h = Math.fround(400 + x * 45 + y * 30 + ((x * 7 + y * 13) % 19) * 12.5);
      valid[i] = 1;
      elevationM[i] = h;
      view.setFloat32(i * 4, h, true);
    }
  }
  const storage = new MemoryStorage();
  const terrain = await writeSparsePreparedTerrain({
    storage,
    grid: plan.fine,
    coverage: fineCoverage,
    coverageDescriptor: fine.bytes,
    dataId: 'a'.repeat(64),
    source: TERRAIN_SOURCE,
    heights,
    valid
  });
  // Omit cell 0 and cell 19 from activeIndices so both inactive-NaN and sparse-invalid-NaN cells are covered.
  const activeIndices = Uint32Array.from({ length: native.width * native.height - 2 }, (_, i) => i + 1);
  return { out, storage, plan, fineCoverage, fineCoverageDescriptor: fine.bytes, fineGridHash, terrain, elevationM, valid, activeIndices };
}

describe('static terrainReference asset', () => {
  it('round-trips byte-identically to inline terrainReference() including NaN cells', async () => {
    const f = await fixture();
    const expected = terrainReference(f.plan, f.fineCoverage, f.elevationM, f.valid, f.activeIndices);
    // Confirm fixture exercises both finite values and NaN cells.
    expect(expected.ridgeM.some(Number.isFinite)).toBe(true);
    expect(expected.ridgeM.some(Number.isNaN)).toBe(true);

    const ref = await prepareTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fineCoverage,
      fineCoverageDescriptor: f.fineCoverageDescriptor,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices
    });
    expect(ref).toBeDefined();

    await validateStoredTerrainReference({
      ref: ref!,
      storage: f.storage,
      out: f.out,
      plan: f.plan,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices
    });

    const loaded = await loadTerrainReference({
      ref: ref!,
      out: f.out,
      plan: f.plan,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices
    });

    expect(Buffer.from(loaded.ridgeM.buffer)).toEqual(Buffer.from(expected.ridgeM.buffer));
    expect(Buffer.from(loaded.floorM.buffer)).toEqual(Buffer.from(expected.floorM.buffer));
    for (let i = 0; i < expected.ridgeM.length; i++) {
      expect(Object.is(loaded.ridgeM[i], expected.ridgeM[i])).toBe(true);
      expect(Object.is(loaded.floorM[i], expected.floorM[i])).toBe(true);
    }
  });

  it('returns undefined in cacheOnly mode when absent and hits cache without recomputing once populated', async () => {
    const f = await fixture();
    const readFineTerrain = vi.fn(async () => ({ elevationM: f.elevationM, valid: f.valid }));
    const writes = vi.spyOn(f.storage, 'put');

    const absent = await prepareTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fineCoverage,
      fineCoverageDescriptor: f.fineCoverageDescriptor,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices,
      cacheOnly: true,
      readFineTerrain
    });
    expect(absent).toBeUndefined();
    expect(readFineTerrain).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();

    const populated = await prepareTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fineCoverage,
      fineCoverageDescriptor: f.fineCoverageDescriptor,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices,
      readFineTerrain
    });
    expect(populated).toBeDefined();
    expect(readFineTerrain).toHaveBeenCalledOnce();

    readFineTerrain.mockClear();
    writes.mockClear();
    const cached = await prepareTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fineCoverage,
      fineCoverageDescriptor: f.fineCoverageDescriptor,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices,
      cacheOnly: true,
      readFineTerrain
    });
    expect(cached).toEqual(populated);
    expect(readFineTerrain).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it('invalidates cache identity when activeIndices or terrain digest changes and rejects corrupt or inconsistent cells', async () => {
    const f = await fixture();
    const id1 = terrainReferenceIdentity({ plan: f.plan, fineGridHash: f.fineGridHash, terrain: f.terrain, activeIndices: f.activeIndices });
    const id2 = terrainReferenceIdentity({ plan: f.plan, fineGridHash: f.fineGridHash, terrain: f.terrain, activeIndices: f.activeIndices.slice(0, -1) });
    const id3 = terrainReferenceIdentity({ plan: f.plan, fineGridHash: f.fineGridHash, terrain: { ...f.terrain, sha256: 'b'.repeat(64) }, activeIndices: f.activeIndices });
    expect(id1.manifestKey).not.toBe(id2.manifestKey);
    expect(id1.manifestKey).not.toBe(id3.manifestKey);

    const ref = (await prepareTerrainReference({
      storage: f.storage,
      plan: f.plan,
      fineCoverage: f.fineCoverage,
      fineCoverageDescriptor: f.fineCoverageDescriptor,
      fineGridHash: f.fineGridHash,
      terrain: f.terrain,
      activeIndices: f.activeIndices
    }))!;

    // Mismatched activeIndices fails identity verification.
    await expect(validateTerrainReference(
      ref,
      async asset => f.storage.bytes(asset.key)!,
      { plan: f.plan, fineGridHash: f.fineGridHash, terrain: f.terrain, activeIndices: f.activeIndices.slice(0, -1) }
    )).rejects.toThrow('Terrain reference identity mismatch');

    // Corrupted chunk byte fails integrity verification.
    const ridgeKey = ref.key.replace('manifest.json', 'ridge-0.f32');
    f.storage.bytes(ridgeKey)![0] ^= 1;
    await expect(validateTerrainReference(
      ref,
      async asset => f.storage.bytes(asset.key)!,
      { plan: f.plan, fineGridHash: f.fineGridHash, terrain: f.terrain, activeIndices: f.activeIndices }
    )).rejects.toThrow('integrity mismatch');

    // Inconsistent cell values (floor > ridge or mismatched NaN) are rejected even with valid SHA-256.
    const badStorage = new MemoryStorage();
    const badRidge = new Float32Array(id1.cells).fill(NaN);
    const badFloor = new Float32Array(id1.cells).fill(NaN);
    badRidge[1] = 500;
    badFloor[1] = 600; // invalid: floor > ridge
    const badRef = await writeTerrainReference({ storage: badStorage, target: id1, plan: f.plan, reference: { ridgeM: badRidge, floorM: badFloor } });
    await expect(validateTerrainReference(
      badRef,
      async asset => badStorage.bytes(asset.key)!,
      { plan: f.plan, fineGridHash: f.fineGridHash, terrain: f.terrain, activeIndices: f.activeIndices }
    )).rejects.toThrow('Invalid terrain reference cell');
  });
});
