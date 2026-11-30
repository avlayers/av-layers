/**
 * Boundary-layer convergence over one native frame: each column's layer-mean w and wind
 * (`boundaryLayerMotion`) and the neighbourhood work around them. The 3×3 maximum PBL depth sets
 * the layer, a shallow, dark-and-stable or showery 3×3 is not evaluated, the ground carries the
 * 10 m wind's terrain-following w, and every output is Gaussian-filtered over evaluated cells.
 * Used by `prepareNativeFields`.
 */
import {
  CONVERGENCE_LAYER_IDS, earthVectorToGrid, prepareGridGeometry, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type Grid
} from '@av/contracts';
import { boundaryLayerMotion, CONVERGENCE_PARAMETERS as P, type BoundaryLayerMotion, type VerticalMotionLevel } from '@av/soaring';
import type { AuxField, NormalizedFrame } from './inputs.js';

type ConvergenceLayer = (typeof CONVERGENCE_LAYER_IDS)[number];

/** Per-cell geometry and filter scratch shared by every frame of one grid and active set. */
interface Neighbourhood {
  readonly activeIndices: Uint32Array;
  /** Active ordinal of each grid cell, or -1. */
  readonly ordinal: Int32Array;
  /** Grid-basis rotation (NaN without metrics), metres per column and row, and filter sigma, per active cell. */
  readonly cos: Float32Array; readonly sin: Float32Array; readonly mx: Float32Array; readonly my: Float32Array; readonly sigma: Float32Array;
  /** tan(latitude) / earth radius on regular latitude-longitude grids, else 0. */
  readonly curvature: Float32Array;
  /** Storage step signs along x and y. */
  readonly sx: number; readonly sy: number;
  /** Row-pass weighted sums and weights, per grid cell. */
  readonly rowSum: Float32Array; readonly rowWeight: Float32Array;
}

const neighbourhoods = new WeakMap<Grid, Neighbourhood>();
/** Bytes `convergencePass` keeps for a grid of `cells` with `active` acquired cells. */
export const convergenceWorkingBytes = (cells: number, active: number): number => cells * 12 + active * (14 * 4 + 2);

const sameIndices = (a: Uint32Array, b: Uint32Array) => a === b || (a.length === b.length && a.every((value, i) => value === b[i]));

function neighbourhood(grid: Grid, activeIndices: Uint32Array): Neighbourhood {
  const cached = neighbourhoods.get(grid);
  if (cached && sameIndices(cached.activeIndices, activeIndices)) return cached;
  const { width, height } = grid, n = activeIndices.length, geometry = prepareGridGeometry(grid);
  const ordinal = new Int32Array(width * height).fill(-1), curvature = new Float32Array(n);
  const [cos, sin, mx, my, sigma] = Array.from({ length: 5 }, () => new Float32Array(n).fill(NaN));
  for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, point = geometry.gridToGeographic(index % width, Math.floor(index / width));
    ordinal[index] = i;
    const metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!point || !metrics) continue;
    cos[i] = metrics.cos; sin[i] = metrics.sin; mx[i] = Math.abs(metrics.metersPerColumn); my[i] = Math.abs(metrics.metersPerRow);
    sigma[i] = Math.max(P.filterWidthCells * Math.sqrt(mx[i]! * my[i]!), P.minimumFilterSigmaM);
    // Rotated grids omit their rotated-latitude term, negligible over a regional domain.
    if (grid.kind === 'regular-latlon') curvature[i] = Math.tan(point.lat * Math.PI / 180) / grid.earthRadiusM;
  }
  const [dx, dy] = grid.kind === 'lambert-conformal' ? [grid.dxM, grid.dyM] : [grid.dx, grid.dy];
  const result = { activeIndices: activeIndices.slice(), ordinal, cos, sin, mx, my, sigma, curvature, sx: Math.sign(dx), sy: Math.sign(dy),
    rowSum: new Float32Array(width * height), rowWeight: new Float32Array(width * height) };
  neighbourhoods.set(grid, result);
  return result;
}

/** Kernel half-width cap in cells, for high-latitude rows of latitude-longitude grids. */
const MAX_RADIUS = 8;
const kernels = new Map<number, { taps: Float32Array; radius: number; sum: number }>();
/** Gaussian taps `step` sigmas apart (quantized to 1/256), truncated at `filterTruncationSigmas` and `MAX_RADIUS`. */
function kernel(step: number) {
  const key = Math.max(1, Math.round(step * 256)), cached = kernels.get(key);
  if (cached) return cached;
  const radius = Math.min(MAX_RADIUS, Math.ceil(P.filterTruncationSigmas * 256 / key)), taps = new Float32Array(2 * radius + 1);
  for (let k = -radius; k <= radius; k++) taps[k + radius] = Math.exp(-((k * key / 256) ** 2) / 2);
  const result = { taps, radius, sum: taps.reduce((a, b) => a + b, 0) };
  kernels.set(key, result);
  return result;
}

const at = (field: AuxField | undefined, i: number): number => field && !field.missing[i] ? field.values[i]! : NaN;
const CONVECTIVE = 1, SHOWER = 2, UNKNOWN = 4, NOT_EVALUATED = 1, EVALUATED = 2;
/** Beyond the sample encoding's ±32.767 m/s: a bad input, not air motion. */
const MAX_W_MPS = 32;

/** The parts of a native column input (`NativeDiagnosticInput`) the pass reads. */
interface ConvergenceColumn {
  readonly terrainM: number;
  readonly surfacePressureHpa?: number | null;
  readonly levels: readonly VerticalMotionLevel[];
  readonly daylight?: boolean;
}

/** Collects each active column, then `finish` writes the three filtered layers through `write`. */
export function convergencePass(frame: NormalizedFrame) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const hood = neighbourhood(grid, activeIndices), { ordinal, cos, sin, mx, my, sigma, sx, sy } = hood;
  const [rawW, groundW, depth, blU, blV] = Array.from({ length: 5 }, () => new Float32Array(n).fill(NaN));
  const state = new Uint8Array(n), motion: BoundaryLayerMotion = { wMps: NaN, uMps: NaN, vMps: NaN }, ground = { ...motion };
  const pbl = frame.auxSurface?.pblHeightM, u10 = frame.auxSurface?.u10mMps, v10 = frame.auxSurface?.v10mMps;
  const rain = frame.precipitationMmPerHour, rainMissing = frame.missing.precipitation;
  const terrain = Float32Array.from(frame.terrainM, (value, i) => frame.missing.terrain[i] ? NaN : value);

  /** Active ordinal of grid cell (x, y), or -1. */
  const cell = (x: number, y: number): number => {
    if (wrapLongitude) x = ((x % width) + width) % width;
    return x < 0 || x >= width || y < 0 || y >= height ? -1 : ordinal[y * width + x]!;
  };
  /** Physical-axis derivative of `values` at active cell `i`: centred, else one-sided, else NaN. */
  const derivative = (values: Float32Array, i: number, alongX: boolean): number => {
    const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
    const a = alongX ? cell(x - 1, y) : cell(x, y - 1), b = alongX ? cell(x + 1, y) : cell(x, y + 1);
    const va = a >= 0 ? values[a]! : NaN, vb = b >= 0 ? values[b]! : NaN, vi = values[i]!, span = alongX ? sx * mx[i]! : sy * my[i]!;
    if (Number.isFinite(va) && Number.isFinite(vb)) return (vb - va) / (2 * span);
    return Number.isFinite(vb) ? (vb - vi) / span : (vi - va) / span;
  };

  function column(i: number, input: ConvergenceColumn, count: number): void {
    const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
    let h = NaN;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = cell(x + dx, y + dy), value = j >= 0 ? at(pbl, j) : NaN;
      if (Number.isFinite(value) && !(value <= h)) h = value;
    }
    const shf = frame.missing.sensibleHeatFlux[i] ? NaN : frame.sensibleHeatFluxWm2[i]!;
    const showers = !!rain && !!rainMissing && !rainMissing[i] && rain[i]! > P.showerRateMmPerHour;
    // Missing flux or rain leaves the gate unknown, so the cell is unavailable rather than not evaluated.
    const unknown = Number.isNaN(shf) || !!rainMissing?.[i];
    state[i] = (input.daylight && shf > 0 ? CONVECTIVE : 0) | (showers ? SHOWER : 0) | (unknown ? UNKNOWN : 0);
    depth[i] = h;
    ground.uMps = at(u10, i); ground.vMps = at(v10, i);
    const wind = earthVectorToGrid(ground.uMps, ground.vMps, { cos: cos[i]!, sin: sin[i]! });
    ground.wMps = groundW[i] = wind.u * derivative(terrain, i, true) + wind.v * derivative(terrain, i, false);
    if (!(h >= P.minimumDepthM)) return;
    boundaryLayerMotion(input.levels, count, input.terrainM, input.surfacePressureHpa, h, ground, motion);
    rawW[i] = Math.abs(motion.wMps) <= MAX_W_MPS ? motion.wMps : NaN;
    const layer = earthVectorToGrid(motion.uMps, motion.vMps, { cos: cos[i]!, sin: sin[i]! });
    blU[i] = layer.u; blV[i] = layer.v;
  }

  /** 0 without a depth or with an unknown gate; evaluated when deep enough, convective somewhere in the 3×3 and showery nowhere in it. */
  function gateOf(i: number): number {
    if (!Number.isFinite(depth[i]!) || state[i]! & UNKNOWN) return 0;
    if (!(depth[i]! >= P.minimumDepthM)) return NOT_EVALUATED;
    const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
    let convective = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = cell(x + dx, y + dy);
      if (j < 0) continue;
      if (state[j]! & SHOWER) return NOT_EVALUATED;
      convective ||= (state[j]! & CONVECTIVE) !== 0;
    }
    return convective ? EVALUATED : NOT_EVALUATED;
  }

  /** Masked separable Gaussian of `source` over evaluated cells into `out`; NaN under `minimumFilterWeight` of the kernel. */
  function filter(source: Float32Array, gate: Uint8Array, out: Float32Array): void {
    const { rowSum, rowWeight } = hood;
    for (let i = 0; i < n; i++) {
      const index = activeIndices[i]!, x = index % width, y = (index - x) / width, { taps, radius } = kernel(mx[i]! / sigma[i]!);
      let sum = 0, weight = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = cell(x + k, y), value = j >= 0 && gate[j] === EVALUATED ? source[j]! : NaN;
        if (Number.isFinite(value)) { sum += taps[k + radius]! * value; weight += taps[k + radius]!; }
      }
      rowSum[index] = sum; rowWeight[index] = weight;
    }
    for (let i = 0; i < n; i++) {
      out[i] = NaN;
      if (gate[i] !== EVALUATED || !Number.isFinite(source[i]!)) continue;
      const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
      const along = kernel(mx[i]! / sigma[i]!), { taps, radius, sum: total } = kernel(my[i]! / sigma[i]!);
      let sum = 0, weight = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = cell(x, y + k);
        if (j < 0) continue;
        const row = activeIndices[j]!;
        sum += taps[k + radius]! * rowSum[row]!; weight += taps[k + radius]! * rowWeight[row]!;
      }
      if (weight >= P.minimumFilterWeight * total * along.sum) out[i] = sum / weight;
    }
  }

  function finish(write: (i: number, layer: ConvergenceLayer, value: number, status: number) => void): void {
    const gate = Uint8Array.from({ length: n }, (_, i) => gateOf(i));
    // Terrain w and wind convergence reuse the column arrays; each source is then filtered in turn.
    const terrainW = groundW, windConvergence = depth, filtered = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const on = gate[i] === EVALUATED;
      terrainW[i] = on ? P.terrainDecayMeanFactor * groundW[i]! : NaN;
      // Curvature is non-zero only on latitude-longitude grids, where grid v is northward.
      windConvergence[i] = on ? hood.curvature[i]! * blV[i]! - derivative(blU, i, true) - derivative(blV, i, false) : NaN;
    }
    ([rawW, terrainW, windConvergence] as const).forEach((source, s) => {
      const layer = CONVERGENCE_LAYER_IDS[s]!;
      filter(source, gate, filtered);
      for (let i = 0; i < n; i++) {
        const value = filtered[i]!;
        if (gate[i] === NOT_EVALUATED) write(i, layer, 0, STATUS_NO_LIFT);
        else write(i, layer, value, Number.isFinite(value) ? STATUS_VALID : STATUS_UNAVAILABLE);
      }
    });
  }

  return { column, finish };
}
