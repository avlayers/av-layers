/**
 * Terrain reference for the star rating: for each native cell, the high and low elevation percentiles of the fine
 * terrain over a disc around it, so "near the ridges" and relief mean the same thing on every grid spacing.
 */
import { prepareGridGeometry, SAMPLE_BLOCK_MASK_BYTES, SAMPLE_BLOCK_SIZE, type SparseCoverage, type WholeDomainGrid } from '@av/contracts';
import { STAR_RATING_PARAMETERS as P } from '@av/soaring';

/** Per native cell (dense, NaN where unknown): high (`ridgeM`) and low (`floorM`) fine-terrain percentiles over a disc. */
export interface TerrainReference { readonly ridgeM: Float32Array; readonly floorM: Float32Array }

// Local copy: the hot loop reads it per sample, and imported bindings can be getters.
const B: number = SAMPLE_BLOCK_SIZE, MASK_BYTES = SAMPLE_BLOCK_MASK_BYTES;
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

/** 0-based nearest-rank index for percentile `p` over `count` samples. */
const percentileRank = (count: number, p: number): number => Math.min(count - 1, Math.max(0, Math.ceil(p * count) - 1));

// Floyd–Rivest SELECT samples the partition only above this span.
const SELECT_SAMPLE_SPAN = 600;
const INITIAL_DISC_CAPACITY = 512;

function swap(values: Float32Array, i: number, j: number): void {
  const tmp = values[i]!;
  values[i] = values[j]!;
  values[j] = tmp;
}

/**
 * Partitions `values[left..right]` in place (Floyd-Rivest / Hoare quickselect) so `values[k]` holds the
 * `k`-th smallest value, with `[left..k-1] <= values[k] <= [k+1..right]`. Inputs must be finite.
 * @internal
 */
export function quickselect(values: Float32Array, k: number, left = 0, right = values.length - 1): number {
  while (right > left) {
    if (right - left > SELECT_SAMPLE_SPAN) {
      const n = right - left + 1, m = k - left + 1, z = Math.log(n), s = 0.5 * Math.exp((2 * z) / 3);
      const sd = 0.5 * Math.sqrt((z * s * (n - s)) / n) * (m - n / 2 < 0 ? -1 : 1);
      quickselect(values, k, Math.max(left, Math.floor(k - (m * s) / n + sd)), Math.min(right, Math.floor(k + ((n - m) * s) / n + sd)));
    }
    const t = values[k]!;
    let i = left, j = right;
    swap(values, left, k);
    if (values[right]! > t) swap(values, left, right);
    while (i < j) {
      swap(values, i, j);
      i++;
      j--;
      while (values[i]! < t) i++;
      while (values[j]! > t) j--;
    }
    if (values[left]! === t) swap(values, left, j);
    else { j++; swap(values, j, right); }
    if (j <= k) left = j + 1;
    if (k <= j) right = j - 1;
  }
  return values[k]!;
}

/**
 * Builds a `TerrainReference` for the native cells in `nativeIndices` from sparse fine terrain (`elevationM` and
 * `valid` in fine-coverage offset order). Samples every fine cell within the disc radius; a cell whose disc has
 * finite fine terrain over less than `terrainReferenceMinimumShare` of its samples stays NaN, so the star pass
 * falls back to model terrain.
 */
export function terrainReference(plan: WholeDomainGrid, fine: SparseCoverage, elevationM: Float32Array, valid: Uint8Array, nativeIndices: Iterable<number>, signal?: AbortSignal): TerrainReference {
  const { native, k } = plan, cells = native.width * native.height;
  const ridgeM = new Float32Array(cells).fill(NaN), floorM = new Float32Array(cells).fill(NaN);
  const geometry = prepareGridGeometry(native);
  let values = new Float32Array(INITIAL_DISC_CAPACITY);
  const lookup = offsetLookup(fine);
  let visited = 0;
  for (const index of nativeIndices) {
    if ((++visited & 0xffff) === 0) signal?.throwIfAborted();
    const x = index % native.width, y = Math.floor(index / native.width);
    const point = geometry.gridToGeographic(x, y), metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!metrics || !(metrics.metersPerColumn > 0) || !(metrics.metersPerRow > 0)) continue;
    const radius = Math.max(P.terrainReferenceRadiusM, P.terrainReferenceSpacings * Math.sqrt(metrics.metersPerColumn * metrics.metersPerRow));
    const radiusSq = radius * radius;
    const fx = metrics.metersPerColumn / k, fy = metrics.metersPerRow / k;
    const hx = Math.ceil(radius / fx), hy = Math.ceil(radius / fy);
    const maxSamples = (2 * hx + 1) * (2 * hy + 1);
    if (maxSamples > values.length) values = new Float32Array(maxSamples);
    let inside = 0, count = 0;
    const baseX = x * k, baseY = y * k;
    for (let dy = -hy; dy <= hy; dy++) {
      const dyM2 = (dy * fy) ** 2;
      if (dyM2 > radiusSq) continue;
      const fineY = baseY + dy;
      for (let dx = -hx; dx <= hx; dx++) {
        if ((dx * fx) ** 2 + dyM2 > radiusSq) continue;
        inside++;
        const offset = lookup(baseX + dx, fineY);
        if (offset < 0 || !valid[offset]) continue;
        const elevation = elevationM[offset]!;
        if (!Number.isFinite(elevation)) continue;
        values[count++] = elevation;
      }
    }
    if (count === 0 || count < P.terrainReferenceMinimumShare * inside) continue;
    const highRank = percentileRank(count, P.terrainReferenceHighPercentile);
    const lowRank = percentileRank(count, P.terrainReferenceLowPercentile);
    const ridge = quickselect(values, highRank, 0, count - 1);
    ridgeM[index] = ridge;
    floorM[index] = lowRank === highRank ? ridge : quickselect(values, lowRank, 0, highRank - 1);
  }
  return { ridgeM, floorM };
}
