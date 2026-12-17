import { describe, expect, it } from 'vitest';
import { planWholeDomainGrid, sparseCoverageFromDense, sparseCoverageLookup } from '@av/contracts';
import { cellMask, latlon } from '~tests/science-fixtures.js';
import { terrainReference, quickselect } from './terrain-reference.js';

/** A 9×3 native row 0.1° apart at the equator, subdivided `k` times, with fine terrain `z(lon)` where `covered(lon)`. */
function reference(k: number, z: (lon: number) => number, covered: (lon: number) => boolean = () => true) {
  const plan = planWholeDomainGrid(latlon({ width: 9, height: 3, lat0: 0.1, dx: 0.1, dy: -0.1 }), k);
  const { fine } = plan, mask = cellMask(fine, i => covered((i % fine.width) * 0.1 / k) ? 1 : 0);
  const coverage = sparseCoverageFromDense({ ...fine, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  const cells = coverage.offsets[coverage.offsets.length - 1]!, elevation = new Float32Array(cells), valid = new Uint8Array(cells);
  for (let y = 0; y < fine.height; y++) for (let x = 0; x < fine.width; x++) {
    const hit = sparseCoverageLookup(coverage, x, y);
    if (hit) { elevation[hit.offset] = z(x * 0.1 / k); valid[hit.offset] = 1; }
  }
  const middle = Array.from({ length: 9 }, (_, x) => 9 + x);
  const { ridgeM, floorM } = terrainReference(plan, coverage, elevation, valid, middle);
  return middle.map(index => ({ ridge: ridgeM[index]!, floor: floorM[index]! }));
}

describe('terrain reference', () => {
  it('finds a ridge within 10 km and ignores one farther away', () => {
    const cells = reference(4, lon => Math.abs(lon - 0.4) < 0.03 ? 1500 : 200);
    expect(cells[4]).toEqual({ ridge: 1500, floor: 200 });
    expect(cells[0]).toEqual({ ridge: 200, floor: 200 });
  });
  it('gives the same relief on coarse and fine subdivisions of a smooth slope', () => {
    const slope = (lon: number) => 1000 * lon;
    const [coarse, fine] = [2, 8].map(k => reference(k, slope)[4]!);
    expect(Math.abs((fine!.ridge - fine!.floor) - (coarse!.ridge - coarse!.floor))).toBeLessThan(40);
  });
  it('leaves cells unknown where too little of the disc has terrain', () => {
    const cells = reference(4, () => 300, lon => lon < 0.35);
    expect(cells[2]).toEqual({ ridge: 300, floor: 300 });
    expect([cells[5]!.ridge, cells[8]!.floor]).toEqual([NaN, NaN]);
  });
  it('reaches across the antimeridian on wrapped grids', () => {
    const plan = planWholeDomainGrid(latlon({ width: 3600, height: 3, lon0: -180, lat0: 0.1, dx: 0.1, dy: -0.1, wrapLongitude: true }), 2);
    const { fine } = plan, mask = cellMask(fine);
    const coverage = sparseCoverageFromDense({ ...fine, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
    const cells = coverage.offsets[coverage.offsets.length - 1]!, elevation = new Float32Array(cells).fill(100), valid = new Uint8Array(cells).fill(1);
    for (let y = 0; y < fine.height; y++) elevation[sparseCoverageLookup(coverage, fine.width - 1, y)!.offset] = 2000;
    const { ridgeM } = terrainReference(plan, coverage, elevation, valid, [3600 + 0, 3600 + 1800]);
    expect([ridgeM[3600], ridgeM[3600 + 1800]]).toEqual([2000, 100]);
  });
  it('preserves a 2-cell-wide 1 km ridge at adjacent cells without stride aliasing', () => {
    const width = 33, height = 25, midY = 12;
    const plan = planWholeDomainGrid(latlon({ width, height, lat0: 0.12, dx: 0.009, dy: -0.009 }), 1);
    const { fine } = plan, mask = cellMask(fine);
    const coverage = sparseCoverageFromDense({ ...fine, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
    const cells = coverage.offsets[coverage.offsets.length - 1]!, elevation = new Float32Array(cells), valid = new Uint8Array(cells).fill(1);
    for (let y = 0; y < fine.height; y++) {
      for (const rx of [15, 16]) elevation[sparseCoverageLookup(coverage, rx, y)!.offset] = 500;
    }
    const targets = [14, 15, 16, 17].map(x => midY * width + x);
    const { ridgeM, floorM } = terrainReference(plan, coverage, elevation, valid, targets);
    expect(targets.map(i => ridgeM[i])).toEqual([500, 500, 500, 500]);
    expect(targets.map(i => floorM[i])).toEqual([0, 0, 0, 0]);
  });
  it('treats NaN terrain cells as missing and handles empty discs', () => {
    const plan = planWholeDomainGrid(latlon({ width: 5, height: 5, lat0: 0.2, dx: 0.1, dy: -0.1 }), 2);
    const { fine } = plan, mask = cellMask(fine);
    const coverage = sparseCoverageFromDense({ ...fine, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
    const cells = coverage.offsets[coverage.offsets.length - 1]!, elevation = new Float32Array(cells).fill(NaN), valid = new Uint8Array(cells).fill(1);
    const center = 2 * 5 + 2;
    const allNan = terrainReference(plan, coverage, elevation, valid, [center]);
    expect([allNan.ridgeM[center], allNan.floorM[center]]).toEqual([NaN, NaN]);
    elevation.fill(400);
    // Mark one cell NaN inside a valid disc: still succeeds with exact finite percentiles.
    elevation[sparseCoverageLookup(coverage, 4, 4)!.offset] = NaN;
    const oneNan = terrainReference(plan, coverage, elevation, valid, [center]);
    expect([oneNan.ridgeM[center], oneNan.floorM[center]]).toEqual([400, 400]);
  });
});

describe('quickselect', () => {
  const checkAgainstSort = (input: readonly number[], ranks?: readonly number[]) => {
    const sorted = Float32Array.from(input).sort();
    const ks = ranks ?? Array.from({ length: input.length }, (_, k) => k);
    for (const k of ks) {
      const work = Float32Array.from(input);
      const selected = quickselect(work, k, 0, work.length - 1);
      expect(selected).toBe(sorted[k]);
      for (let i = 0; i < k; i++) expect(work[i]).toBeLessThanOrEqual(selected);
      for (let i = k + 1; i < work.length; i++) expect(work[i]).toBeGreaterThanOrEqual(selected);
    }
  };
  it('matches sort on sizes 1, 2, 3 and duplicate patterns', () => {
    checkAgainstSort([42]);
    checkAgainstSort([2, 1]);
    checkAgainstSort([1, 2]);
    checkAgainstSort([5, 5]);
    for (const perm of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) checkAgainstSort(perm);
    checkAgainstSort(Array.from({ length: 50 }, () => 7));
    checkAgainstSort(Array.from({ length: 64 }, (_, i) => (i % 3) * 100));
  });
  it('matches sort on 314-cell discs and large >600-cell Floyd-Rivest arrays', () => {
    let seed = 0x12345678;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 0xffffffff) * 3000 - 200; };
    const disc314 = Array.from({ length: 314 }, next);
    checkAgainstSort(disc314, [0, 1, 31, 157, 282, 313]);
    const large700 = Array.from({ length: 700 }, (_, i) => i % 7 === 0 ? 500 : next());
    checkAgainstSort(large700, [0, 69, 350, 629, 699]);
  });
});
