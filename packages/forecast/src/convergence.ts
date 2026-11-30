/**
 * Boundary-layer convergence over one native frame: each column's mean w (`blMeanUpwardVelocityMps`)
 * and the neighbourhood work around it. The 3×3 maximum PBL depth sets the layer, a shallow, dark
 * and stable or showery 3×3 is not evaluated, the ground carries the 10 m wind's terrain-following
 * w, and every output is Gaussian-filtered over evaluated cells. Used by `prepareNativeFields`.
 */
import {
  earthVectorToGrid, prepareGridGeometry, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type Grid, type LayerId
} from '@av/contracts';
import { blMeanUpwardVelocityMps, CONVERGENCE_PARAMETERS as P, type VerticalMotionLevel } from '@av/soaring';
import type { AuxField, NormalizedFrame } from './inputs.js';

export const CONVERGENCE_LAYERS = ['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence'] as const satisfies readonly LayerId[];
export type ConvergenceLayer = (typeof CONVERGENCE_LAYERS)[number];

/** Per-active-cell geometry shared by every frame of one acquisition. */
interface Neighbourhood {
  /** Active ordinal of each grid cell, or -1. */
  readonly ordinal: Int32Array;
  /** Grid-basis rotation and metres per column and row, per active cell. */
  readonly cos: Float32Array; readonly sin: Float32Array; readonly mx: Float32Array; readonly my: Float32Array;
  /** tan(latitude) / earth radius on regular latitude-longitude grids, else 0. */
  readonly curvature: Float32Array;
  /** Storage step signs along x and y. */
  readonly sx: number; readonly sy: number;
}

const neighbourhoods = new WeakMap<Uint32Array, Neighbourhood>();
/** Bytes `convergencePass` keeps for a grid of `cells` with `active` acquired cells. */
export const convergenceWorkingBytes = (cells: number, active: number): number => cells * 4 + active * (5 * 4 + 5 * 4 + 2);

function neighbourhood(grid: Grid, activeIndices: Uint32Array): Neighbourhood {
  const cached = neighbourhoods.get(activeIndices);
  if (cached) return cached;
  const { width, height } = grid, n = activeIndices.length, geometry = prepareGridGeometry(grid);
  const ordinal = new Int32Array(width * height).fill(-1);
  const cos = new Float32Array(n), sin = new Float32Array(n), mx = new Float32Array(n).fill(NaN), my = new Float32Array(n).fill(NaN), curvature = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, point = geometry.gridToGeographic(index % width, Math.floor(index / width));
    ordinal[index] = i;
    const metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!point || !metrics) continue;
    cos[i] = metrics.cos; sin[i] = metrics.sin; mx[i] = Math.abs(metrics.metersPerColumn); my[i] = Math.abs(metrics.metersPerRow);
    if (grid.kind === 'regular-latlon') curvature[i] = Math.tan(point.lat * Math.PI / 180) / grid.earthRadiusM;
  }
  const [dx, dy] = grid.kind === 'lambert-conformal' ? [grid.dxM, grid.dyM] : [grid.dx, grid.dy];
  const result = { ordinal, cos, sin, mx, my, curvature, sx: Math.sign(dx), sy: Math.sign(dy) };
  neighbourhoods.set(activeIndices, result);
  return result;
}

const at = (field: AuxField | undefined, i: number): number => field && !field.missing[i] ? field.values[i]! : NaN;
const CONVECTIVE = 1, SHOWER = 2;
/** Kernel half-width cap in cells, for high-latitude rows of latitude-longitude grids. */
const MAX_RADIUS = 8;

export interface ConvergenceColumn {
  readonly terrainM: number;
  readonly surfacePressureHpa: number | null | undefined;
  readonly levels: readonly VerticalMotionLevel[];
  readonly count: number;
  readonly daylight: boolean;
  readonly blMeanWindU: number | null | undefined;
  readonly blMeanWindV: number | null | undefined;
}

/** Collects each active column, then `finish` writes the three filtered layers through `write`. */
export function convergencePass(frame: NormalizedFrame) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const hood = neighbourhood(grid, activeIndices), { ordinal, cos, sin, mx, my, sx, sy } = hood;
  const rawW = new Float32Array(n).fill(NaN), groundW = new Float32Array(n).fill(NaN), depth = new Float32Array(n).fill(NaN);
  const blU = new Float32Array(n).fill(NaN), blV = new Float32Array(n).fill(NaN), state = new Uint8Array(n);
  const pbl = frame.auxSurface?.pblHeightM, u10 = frame.auxSurface?.u10mMps, v10 = frame.auxSurface?.v10mMps;
  const terrain = (j: number) => frame.missing.terrain[j] ? NaN : frame.terrainM[j]!;

  /** Active ordinal of the cell (dx, dy) from active cell `i`, or -1. */
  const step = (i: number, dx: number, dy: number): number => {
    const index = activeIndices[i]!;
    let x = index % width + dx;
    const y = Math.floor(index / width) + dy;
    if (wrapLongitude) x = ((x % width) + width) % width;
    return x < 0 || x >= width || y < 0 || y >= height ? -1 : ordinal[y * width + x]!;
  };
  /** Physical-axis derivative of `value` at `i`: centred, else one-sided, else NaN. */
  const derivative = (i: number, value: (j: number) => number, axis: 'x' | 'y'): number => {
    const [a, b] = axis === 'x' ? [step(i, -1, 0), step(i, 1, 0)] : [step(i, 0, -1), step(i, 0, 1)];
    const va = a >= 0 ? value(a) : NaN, vb = b >= 0 ? value(b) : NaN, vi = value(i);
    const span = (axis === 'x' ? sx * mx[i]! : sy * my[i]!);
    if (Number.isFinite(va) && Number.isFinite(vb)) return (vb - va) / (2 * span);
    if (Number.isFinite(vb) && Number.isFinite(vi)) return (vb - vi) / span;
    if (Number.isFinite(va) && Number.isFinite(vi)) return (vi - va) / span;
    return NaN;
  };
  const shower = frame.precipitationMmPerHour && frame.missing.precipitation
    ? (j: number) => !frame.missing.precipitation![j] && frame.precipitationMmPerHour![j]! > P.showerRateMmPerHour : () => false;

  function column(i: number, input: ConvergenceColumn): void {
    let h = NaN;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = step(i, dx, dy), value = j >= 0 ? at(pbl, j) : NaN;
      if (Number.isFinite(value) && !(value <= h)) h = value;
    }
    const shf = frame.missing.sensibleHeatFlux[i] ? NaN : frame.sensibleHeatFluxWm2[i]!;
    state[i] = (input.daylight && shf > 0 ? CONVECTIVE : 0) | (shower(i) ? SHOWER : 0);
    blU[i] = input.blMeanWindU ?? NaN; blV[i] = input.blMeanWindV ?? NaN; depth[i] = h;
    const wind = earthVectorToGrid(at(u10, i), at(v10, i), { cos: cos[i]!, sin: sin[i]! });
    const ground = wind.u * derivative(i, terrain, 'x') + wind.v * derivative(i, terrain, 'y');
    groundW[i] = ground;
    if (h >= P.minimumDepthM) rawW[i] = blMeanUpwardVelocityMps(input.levels, input.count, input.terrainM, input.surfacePressureHpa, h, ground) ?? NaN;
  }

  /** 3×3 gates: deep enough, convective somewhere, showers nowhere. */
  function evaluated(i: number): boolean {
    if (!(depth[i]! >= P.minimumDepthM)) return false;
    let convective = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = step(i, dx, dy);
      if (j < 0) continue;
      if (state[j]! & SHOWER) return false;
      convective ||= (state[j]! & CONVECTIVE) !== 0;
    }
    return convective;
  }

  function finish(write: (i: number, layer: ConvergenceLayer, value: number, status: number) => void): void {
    // gate: 0 unavailable, 1 not evaluated, 2 evaluated. Then terrain w and grid-basis wind divergence reuse the column arrays.
    const gate = new Uint8Array(n), terrainW = groundW, windConvergence = depth;
    for (let i = 0; i < n; i++) gate[i] = evaluated(i) ? 2 : Number.isFinite(depth[i]!) ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const wind = earthVectorToGrid(blU[i]!, blV[i]!, { cos: cos[i]!, sin: sin[i]! });
      blU[i] = wind.u; blV[i] = wind.v;
    }
    // Curvature is non-zero only on latitude-longitude grids, where grid v is northward.
    for (let i = 0; i < n; i++) {
      const on = gate[i] === 2;
      terrainW[i] = on ? P.terrainDecayMeanFactor * groundW[i]! : NaN;
      windConvergence[i] = on ? hood.curvature[i]! * blV[i]! - derivative(i, j => blU[j]!, 'x') - derivative(i, j => blV[j]!, 'y') : NaN;
    }
    const sources = [rawW, terrainW, windConvergence] as const, sums = [0, 0, 0], weights = [0, 0, 0];
    const wx: number[] = [], wy: number[] = [];
    for (let i = 0; i < n; i++) {
      if (gate[i] !== 2) { for (const layer of CONVERGENCE_LAYERS) write(i, layer, NaN, gate[i] ? STATUS_NO_LIFT : STATUS_UNAVAILABLE); continue; }
      const sigma = Math.max(P.filterWidthCells * Math.sqrt(mx[i]! * my[i]!), P.minimumFilterSigmaM);
      const kernel = (out: number[], metres: number) => {
        const radius = Math.min(MAX_RADIUS, Math.ceil(P.filterTruncationSigmas * sigma / metres));
        out.length = 0;
        for (let k = -radius; k <= radius; k++) out.push(Math.exp(-((k * metres) ** 2) / (2 * sigma * sigma)));
        return radius;
      };
      const rx = kernel(wx, mx[i]!), ry = kernel(wy, my[i]!);
      const total = wx.reduce((a, b) => a + b, 0) * wy.reduce((a, b) => a + b, 0);
      sums.fill(0); weights.fill(0);
      for (let dy = -ry; dy <= ry; dy++) for (let dx = -rx; dx <= rx; dx++) {
        const j = step(i, dx, dy);
        if (j < 0 || gate[j] !== 2) continue;
        const weight = wx[dx + rx]! * wy[dy + ry]!;
        for (let s = 0; s < 3; s++) {
          const value = sources[s]![j]!;
          if (Number.isFinite(value)) { sums[s]! += weight * value; weights[s]! += weight; }
        }
      }
      CONVERGENCE_LAYERS.forEach((layer, s) => {
        if (!Number.isFinite(sources[s]![i]!)) write(i, layer, NaN, STATUS_UNAVAILABLE);
        else if (weights[s]! < P.minimumFilterWeight * total) write(i, layer, NaN, STATUS_NO_LIFT);
        else write(i, layer, sums[s]! / weights[s]!, STATUS_VALID);
      });
    }
  }

  return { column, finish };
}
