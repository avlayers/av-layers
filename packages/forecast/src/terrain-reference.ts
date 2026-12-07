/**
 * Terrain reference for the star rating: for each native cell, the high and low elevation percentiles of the fine
 * terrain over a disc around it, so "near the ridges" and relief mean the same thing on every grid spacing.
 */
import { prepareGridGeometry, sparseCoverageLookup, type SparseCoverage, type WholeDomainGrid } from '@av/contracts';
import { STAR_RATING_PARAMETERS as P } from '@av/soaring';
import type { TerrainReference } from './star-rating.js';

/** Samples per disc axis at most; wider discs are strided. */
const MAX_SAMPLES_PER_AXIS = 17;

/** Nearest-rank percentile of ascending `sorted`. */
const percentile = (sorted: Float64Array, p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;

/**
 * Builds a `TerrainReference` for the native cells in `nativeIndices` from sparse fine terrain (`elevationM` and
 * `valid` in fine-coverage offset order). A cell whose disc has fine terrain over less than
 * `terrainReferenceMinimumShare` of its samples stays NaN, so the star pass falls back to model terrain.
 */
export function terrainReference(plan: WholeDomainGrid, fine: SparseCoverage, elevationM: Float32Array, valid: Uint8Array, nativeIndices: Iterable<number>): TerrainReference {
  const { native, k } = plan, cells = native.width * native.height;
  const ridgeM = new Float32Array(cells).fill(NaN), floorM = new Float32Array(cells).fill(NaN);
  const geometry = prepareGridGeometry(native);
  const values = new Float64Array(MAX_SAMPLES_PER_AXIS * MAX_SAMPLES_PER_AXIS);
  for (const index of nativeIndices) {
    const x = index % native.width, y = Math.floor(index / native.width);
    const point = geometry.gridToGeographic(x, y), metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!metrics || !(metrics.metersPerColumn > 0) || !(metrics.metersPerRow > 0)) continue;
    const radius = Math.max(P.terrainReferenceRadiusM, P.terrainReferenceSpacings * Math.sqrt(metrics.metersPerColumn * metrics.metersPerRow));
    const fx = metrics.metersPerColumn / k, fy = metrics.metersPerRow / k;
    const hx = Math.ceil(radius / fx), hy = Math.ceil(radius / fy);
    const sx = Math.max(1, Math.ceil((2 * hx + 1) / MAX_SAMPLES_PER_AXIS)), sy = Math.max(1, Math.ceil((2 * hy + 1) / MAX_SAMPLES_PER_AXIS));
    let inside = 0, count = 0;
    for (let dy = -Math.floor(hy / sy) * sy; dy <= hy; dy += sy) {
      for (let dx = -Math.floor(hx / sx) * sx; dx <= hx; dx += sx) {
        if ((dx * fx) ** 2 + (dy * fy) ** 2 > radius ** 2) continue;
        inside++;
        const hit = sparseCoverageLookup(fine, x * k + dx, y * k + dy);
        if (!hit || !valid[hit.offset]) continue;
        values[count++] = elevationM[hit.offset]!;
      }
    }
    if (count === 0 || count < P.terrainReferenceMinimumShare * inside) continue;
    const sorted = values.subarray(0, count).sort();
    ridgeM[index] = percentile(sorted, P.terrainReferenceHighPercentile);
    floorM[index] = percentile(sorted, P.terrainReferenceLowPercentile);
  }
  return { ridgeM, floorM };
}
