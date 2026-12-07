/**
 * Terrain reference for the star rating: for each native cell, the high and low elevation percentiles of the fine
 * terrain over a disc around it, so "near the ridges" and relief mean the same thing on every grid spacing.
 */
import { prepareGridGeometry, SAMPLE_BLOCK_SIZE, type SparseCoverage, type WholeDomainGrid } from '@av/contracts';
import { STAR_RATING_PARAMETERS as P } from '@av/soaring';

/** Per native cell (dense, NaN where unknown): high (`ridgeM`) and low (`floorM`) fine-terrain percentiles over a disc. */
export interface TerrainReference { readonly ridgeM: Float32Array; readonly floorM: Float32Array }

/** Samples per disc axis at most; wider discs are strided. */
const MAX_SAMPLES_PER_AXIS = 9;

// Local copy: the hot loop reads it per sample, and imported bindings can be getters.
const B: number = SAMPLE_BLOCK_SIZE, MASK_BYTES = B * B / 8;
const BITS = Uint8Array.from({ length: 256 }, (_, v) => { let c = 0; for (let x = v; x; x &= x - 1) c++; return c; });

/** Offset of fine cell (x, y) in `coverage`'s value order, or -1; remembers the last block for neighbouring calls. */
function offsetLookup(coverage: SparseCoverage) {
  const { width, height, wrapLongitude, blockIds, offsets, output, halo } = coverage, columns = Math.ceil(width / B);
  let lastId = -1, lastBlock = -1;
  const prefix = new Int32Array(MASK_BYTES);
  return (x: number, y: number): number => {
    if (y < 0 || y >= height) return -1;
    if (wrapLongitude) x = ((x % width) + width) % width;
    else if (x < 0 || x >= width) return -1;
    const id = Math.floor(y / B) * columns + Math.floor(x / B);
    if (id !== lastId) {
      let lo = 0, hi = blockIds.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (blockIds[mid]! < id) lo = mid + 1; else hi = mid; }
      lastId = id; lastBlock = lo < blockIds.length && blockIds[lo] === id ? lo : -1;
      if (lastBlock >= 0) for (let i = 0, sum = offsets[lastBlock]!, start = lastBlock * MASK_BYTES; i < MASK_BYTES; i++) {
        prefix[i] = sum; sum += BITS[output[start + i]! | halo[start + i]!]!;
      }
    }
    if (lastBlock < 0) return -1;
    const local = (y % B) * B + x % B, byte = local >> 3, bit = 1 << (local & 7), start = lastBlock * MASK_BYTES;
    if (((output[start + byte]! | halo[start + byte]!) & bit) === 0) return -1;
    return prefix[byte]! + BITS[(output[start + byte]! | halo[start + byte]!) & (bit - 1)]!;
  };
}

/** Nearest-rank percentile of ascending `sorted`. */
const percentile = (sorted: Float64Array, p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;

/**
 * Builds a `TerrainReference` for the native cells in `nativeIndices` from sparse fine terrain (`elevationM` and
 * `valid` in fine-coverage offset order). A cell whose disc has fine terrain over less than
 * `terrainReferenceMinimumShare` of its samples stays NaN, so the star pass falls back to model terrain.
 */
export function terrainReference(plan: WholeDomainGrid, fine: SparseCoverage, elevationM: Float32Array, valid: Uint8Array, nativeIndices: Iterable<number>, signal?: AbortSignal): TerrainReference {
  const { native, k } = plan, cells = native.width * native.height;
  const ridgeM = new Float32Array(cells).fill(NaN), floorM = new Float32Array(cells).fill(NaN);
  const geometry = prepareGridGeometry(native);
  const values = new Float64Array(MAX_SAMPLES_PER_AXIS * MAX_SAMPLES_PER_AXIS);
  const lookup = offsetLookup(fine);
  let visited = 0;
  for (const index of nativeIndices) {
    if ((++visited & 0xffff) === 0) signal?.throwIfAborted();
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
        const offset = lookup(x * k + dx, y * k + dy);
        if (offset < 0 || !valid[offset]) continue;
        values[count++] = elevationM[offset]!;
      }
    }
    if (count === 0 || count < P.terrainReferenceMinimumShare * inside) continue;
    const sorted = values.subarray(0, count).sort();
    ridgeM[index] = percentile(sorted, P.terrainReferenceHighPercentile);
    floorM[index] = percentile(sorted, P.terrainReferenceLowPercentile);
  }
  return { ridgeM, floorM };
}
