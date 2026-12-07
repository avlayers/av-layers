import { describe, expect, it } from 'vitest';
import { planWholeDomainGrid, sparseCoverageFromDense, sparseCoverageLookup } from '@av/contracts';
import { cellMask, latlon } from '../../../tests/science-fixtures.js';
import { terrainReference } from './terrain-reference.js';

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
});
