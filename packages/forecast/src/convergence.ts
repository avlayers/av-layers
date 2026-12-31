/**
 * Boundary-layer convergence over one native frame: each column's layer-mean w (`boundaryLayerW`)
 * and the neighbourhood work around it. The 3×3 maximum PBL depth sets the layer, a shallow,
 * dark-and-stable or showery 3×3 is not evaluated, the ground carries the 10 m wind's
 * terrain-following w, and every output is Gaussian-filtered over evaluated cells.
 * Each column's mean loses the larger of two explained parts (`unexplainedW`): the level winds'
 * flow over the terrain slope (`terrainForcedW`), and motion that continues with the same sign
 * above the layer (`aloftW`: wave, read as the strongest value within `aloftReachCells`) on grids
 * fine enough to resolve a lee wave (`maximumAloftRemovalSpacingM`), where the wind aloft and the
 * terrain relief around can raise one. `bl-convergence` is that kept part filtered at about one
 * cell, bounded by the filtered mean; `bl-terrain-w` is the rest of the filtered mean and `bl-w` the filtered mean itself.
 * `bl-wind-convergence` is the 10 m wind's convergence, −div V with the grid's map factors, under a wider filter.
 * Used by `prepareNativeFields`.
 */
import {
  CONVERGENCE_LAYER_IDS, earthVectorToGrid, gridSpacingM, gridVectorToEarth, prepareGridGeometry, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type Grid, type LayerId
} from '@av/contracts';
import { aloftW, boundaryLayerW, CONVERGENCE_PARAMETERS as P, terrainForcedW, unexplainedW, type VerticalMotionLevel } from '@av/soaring';
import type { AuxField, NormalizedFrame } from './inputs.js';

type ConvergenceLayer = (typeof CONVERGENCE_LAYER_IDS)[number];

/** Per-cell geometry and filter scratch shared by every frame of one grid and active set. */
interface Neighbourhood {
  readonly activeIndices: Uint32Array;
  /** Active ordinal of each grid cell, or -1. */
  readonly ordinal: Int32Array;
  /** Grid-basis rotation (NaN without metrics) and metres per column and row, per active cell. */
  readonly cos: Float32Array; readonly sin: Float32Array; readonly mx: Float32Array; readonly my: Float32Array;
  /** Filter kernel ids (`KERNELS`) along x and y, per active cell: the vertical-motion filter, then the wider wind-convergence one. */
  readonly kx: Uint16Array; readonly ky: Uint16Array; readonly wideKx: Uint16Array; readonly wideKy: Uint16Array;
  /** Storage step signs along x and y. */
  readonly sx: number; readonly sy: number;
  /** Row-pass weighted sums and weights, per grid cell. */
  readonly rowSum: Float32Array; readonly rowWeight: Float32Array;
  /** Row-pass weight of the acquired cells in reach, whatever their value, per grid cell. */
  readonly rowReach: Float32Array;
}

const neighbourhoods = new WeakMap<Grid, Neighbourhood>();
/** Bytes `convergencePass` and its slot cache in `prepareNativeFields` keep for a grid of `cells` with `active` acquired cells. */
export const convergenceWorkingBytes = (cells: number, active: number): number => cells * 16 + active * (12 * 4 + 4 + 4 + 2 + 4);

function sameIndices(a: Uint32Array, b: Uint32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The cached geometry of `grid` over `activeIndices`; the star rating's neighbourhood reads its ordinals and spacing. */
export function neighbourhood(grid: Grid, activeIndices: Uint32Array): Neighbourhood {
  const cached = neighbourhoods.get(grid);
  if (cached && sameIndices(cached.activeIndices, activeIndices)) return cached;
  const { width, height } = grid, n = activeIndices.length, geometry = prepareGridGeometry(grid);
  const ordinal = new Int32Array(width * height).fill(-1);
  const [cos, sin, mx, my] = Array.from({ length: 4 }, () => new Float32Array(n).fill(NaN));
  const kx = new Uint16Array(n), ky = new Uint16Array(n), wideKx = new Uint16Array(n), wideKy = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, point = geometry.gridToGeographic(index % width, Math.floor(index / width));
    ordinal[index] = i;
    const metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!point || !metrics) { kx[i] = ky[i] = wideKx[i] = wideKy[i] = kernelId(1); continue; }
    cos[i] = metrics.cos; sin[i] = metrics.sin; mx[i] = Math.abs(metrics.metersPerColumn); my[i] = Math.abs(metrics.metersPerRow);
    const cellM = P.filterWidthCells * Math.sqrt(mx[i]! * my[i]!), sigma = Math.max(cellM, P.minimumFilterSigmaM), wide = Math.max(cellM, P.windConvergenceFilterSigmaM);
    kx[i] = kernelId(mx[i]! / sigma); ky[i] = kernelId(my[i]! / sigma);
    wideKx[i] = kernelId(mx[i]! / wide); wideKy[i] = kernelId(my[i]! / wide);
  }
  const [dx, dy] = grid.kind === 'lambert-conformal' ? [grid.dxM, grid.dyM] : [grid.dx, grid.dy];
  const result = { activeIndices: activeIndices.slice(), ordinal, cos, sin, mx, my, kx, ky, wideKx, wideKy, sx: Math.sign(dx), sy: Math.sign(dy),
    rowSum: new Float32Array(width * height), rowWeight: new Float32Array(width * height), rowReach: new Float32Array(width * height) };
  neighbourhoods.set(grid, result);
  return result;
}

/** Kernel half-width cap in cells: 2 sigma of the wind-convergence filter on 1 km grids, and high-latitude rows of latitude-longitude grids. */
const MAX_RADIUS = 12;
const STEPS_PER_SIGMA = 256;
interface Kernel { readonly taps: Float32Array; readonly radius: number }
const KERNELS: Kernel[] = [], kernelIds = new Map<number, number>();
/** Id of the Gaussian with taps `step` sigmas apart (quantized to 1/256), truncated at `filterTruncationSigmas` and `MAX_RADIUS`. */
function kernelId(step: number): number {
  const key = Math.max(1, Math.round(step * STEPS_PER_SIGMA)), cached = kernelIds.get(key);
  if (cached !== undefined) return cached;
  const radius = Math.min(MAX_RADIUS, Math.ceil(P.filterTruncationSigmas * STEPS_PER_SIGMA / key)), taps = new Float32Array(2 * radius + 1);
  for (let k = -radius; k <= radius; k++) taps[k + radius] = Math.exp(-((k * key / STEPS_PER_SIGMA) ** 2) / 2);
  KERNELS.push({ taps, radius });
  kernelIds.set(key, KERNELS.length - 1);
  return KERNELS.length - 1;
}

const at = (field: AuxField | undefined, i: number): number => field && !field.missing[i] ? field.values[i]! : NaN;
const CONVECTIVE = 1, SHOWER = 2, UNKNOWN = 4, HEATED = 8, RAIN_UNKNOWN = 16, DAYLIGHT = 32, NOT_EVALUATED = 1, EVALUATED = 2;
/** A filtered cell whose evaluated neighbours carry too little weight: it borders unevaluated ground. */
const THIN = Number.POSITIVE_INFINITY;
/** Beyond the sample encoding's ±32.767 m/s: a bad input, not air motion. */
const MAX_W_MPS = 32;

/** The parts of a native column input (`NativeDiagnosticInput`) the pass reads. */
interface ConvergenceColumn {
  readonly terrainM: number;
  readonly surfacePressureHpa?: number | null;
  readonly levels: readonly VerticalMotionLevel[];
  readonly daylight?: boolean;
}

/** Collects each active column, then `finish` writes the filtered `layers` through `write`. */
export function convergencePass(frame: NormalizedFrame, layers: readonly LayerId[] = CONVERGENCE_LAYER_IDS) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const hood = neighbourhood(grid, activeIndices), { ordinal, cos, sin, mx, my, sx, sy } = hood;
  const [rawW, terrainW, aloft, depth, windU, windV, terrain] = Array.from({ length: 7 }, () => new Float32Array(n).fill(NaN));
  const state = new Uint8Array(n);
  // One answer per grid from its row spacing: a per-cell test would switch the method along a parallel of a latitude-longitude grid.
  const spacingM = gridSpacingM(grid), removesAloft = spacingM <= P.maximumAloftRemovalSpacingM;
  const pbl = frame.auxSurface?.pblHeightM, u10 = frame.auxSurface?.u10mMps, v10 = frame.auxSurface?.v10mMps;
  const rain = frame.precipitationMmPerHour, rainMissing = frame.missing.precipitation;
  // The gate's frame inputs, known before any column: a 3×3 with showers or no heated ground is never evaluated.
  for (let i = 0; i < n; i++) {
    if (!frame.missing.terrain[i]) terrain[i] = frame.terrainM[i]!;
    const shf = frame.missing.sensibleHeatFlux[i] ? NaN : frame.sensibleHeatFluxWm2[i]!;
    // Missing flux or rain leaves the gate unknown, which marks the cell unavailable; unknown rain does so for its 3×3 too.
    const rainUnknown = !rain || !rainMissing || rainMissing[i] !== 0;
    state[i] = (shf > 0 ? HEATED : 0) | (!rainUnknown && rain[i]! > P.showerRateMmPerHour ? SHOWER : 0)
      | (Number.isNaN(shf) ? UNKNOWN : 0) | (rainUnknown ? RAIN_UNKNOWN : 0);
  }

  // Terrain's lowest and highest cell per block of about `aloftReliefBlockM`, read by `relief`.
  const block = Math.max(1, Math.round(P.aloftReliefBlockM / spacingM)), blocksX = Math.ceil(width / block), blocksY = Math.ceil(height / block);
  const blockLow = new Float32Array(removesAloft ? blocksX * blocksY : 0).fill(Infinity), blockHigh = new Float32Array(blockLow.length).fill(-Infinity);
  if (removesAloft) for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, x = index % width, b = Math.floor((index - x) / width / block) * blocksX + Math.floor(x / block), z = terrain[i]!;
    if (z < blockLow[b]!) blockLow[b] = z;
    if (z > blockHigh[b]!) blockHigh[b] = z;
  }
  /** Terrain relief in m around grid cell (x, y): highest less lowest cell over its block and the eight around it; 0 without terrain. */
  const relief = (x: number, y: number): number => {
    const bx = Math.floor(x / block), by = Math.floor(y / block);
    let low = Infinity, high = -Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      let cx = bx + dx; const cy = by + dy;
      if (wrapLongitude) cx = ((cx % blocksX) + blocksX) % blocksX;
      if (cx < 0 || cx >= blocksX || cy < 0 || cy >= blocksY) continue;
      low = Math.min(low, blockLow[cy * blocksX + cx]!); high = Math.max(high, blockHigh[cy * blocksX + cx]!);
    }
    return high > low ? high - low : 0;
  };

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
    let h = NaN, heated = false, showers = false, rainUnknown = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = cell(x + dx, y + dy);
      if (j < 0) continue;
      const value = at(pbl, j);
      if (Number.isFinite(value) && !(value <= h)) h = value;
      heated ||= (state[j]! & HEATED) !== 0; showers ||= (state[j]! & SHOWER) !== 0; rainUnknown ||= (state[j]! & RAIN_UNKNOWN) !== 0;
    }
    if (input.daylight) state[i] = state[i]! | DAYLIGHT | (state[i]! & HEATED ? CONVECTIVE : 0);
    depth[i] = h;
    const wind = earthVectorToGrid(at(u10, i), at(v10, i), { cos: cos[i]!, sin: sin[i]! });
    windU[i] = wind.u; windV[i] = wind.v;
    // A 3×3 with no heated ground or with showers is never evaluated, so its layer means are never read.
    if (!(h >= P.minimumDepthM) || !heated || showers || rainUnknown || state[i]! & UNKNOWN) return;
    const slopeX = derivative(terrain, i, true), slopeY = derivative(terrain, i, false), groundW = wind.u * slopeX + wind.v * slopeY;
    const w = boundaryLayerW(input.levels, count, input.terrainM, input.surfacePressureHpa, h, groundW);
    rawW[i] = Math.abs(w) <= MAX_W_MPS ? w : NaN;
    // Level winds are earth-relative, so the slope turns to the earth basis once.
    const slope = gridVectorToEarth(slopeX, slopeY, { cos: cos[i]!, sin: sin[i]! });
    const forced = terrainForcedW(input.levels, count, input.terrainM, input.surfacePressureHpa, h, groundW, slope.east, slope.north,
      Math.max(P.terrainDecayCells * spacingM, P.minimumTerrainDecayM));
    terrainW[i] = Math.abs(forced) <= MAX_W_MPS ? forced : NaN;
    // Coarser grids resolve no lee wave: same-sign motion above their boundary layer is large-scale ascent, which stays.
    // A column without the window removes nothing and dilutes its neighbours' removal in the filter.
    if (!removesAloft) return;
    // Wave needs terrain to raise it: over plains, motion that continues aloft is a front's or a dry line's own and stays.
    const raised = Math.min(1, Math.max(0, (relief(x, y) - P.aloftFlatReliefM) / (P.aloftWaveReliefM - P.aloftFlatReliefM)));
    const deep = raised > 0 ? raised * aloftW(input.levels, count, input.terrainM, input.surfacePressureHpa, h) : 0;
    aloft[i] = Math.abs(deep) <= MAX_W_MPS ? deep : 0;
  }

  /**
   * 0 without a depth or with an unknown gate; evaluated when deep enough, convective somewhere in the 3×3 and showery
   * nowhere in it. A known shower in the 3×3 excludes the cell; otherwise unknown rain in a convective 3×3, or unknown
 * flux in a daylight one without known convection, leaves the gate unknown.
   */
  function gateOf(i: number): number {
    if (!Number.isFinite(depth[i]!) || state[i]! & UNKNOWN) return 0;
    if (!(depth[i]! >= P.minimumDepthM)) return NOT_EVALUATED;
    const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
    let convective = false, rainUnknown = false, fluxUnknown = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = cell(x + dx, y + dy);
      if (j < 0) continue;
      if (state[j]! & SHOWER) return NOT_EVALUATED;
      convective ||= (state[j]! & CONVECTIVE) !== 0; rainUnknown ||= (state[j]! & RAIN_UNKNOWN) !== 0; fluxUnknown ||= (state[j]! & UNKNOWN) !== 0;
    }
    // In daylight a neighbour of unknown flux may be the heated ground that would make the 3×3 convective.
    if (!convective) return state[i]! & DAYLIGHT && fluxUnknown ? 0 : NOT_EVALUATED;
    return rainUnknown ? 0 : EVALUATED;
  }

  /**
   * Masked separable Gaussian of `source` over evaluated cells into `out`: NaN where `source` is,
   * `THIN` where evaluated values carry under `minimumFilterWeight` of the kernel weight on acquired
   * cells, so the domain edge and cells outside the acquired mask do not thin it.
   */
  function filter(source: Float32Array, gate: Uint8Array, out: Float32Array, wide = false): void {
    const { rowSum, rowWeight, rowReach } = hood, kx = wide ? hood.wideKx : hood.kx, ky = wide ? hood.wideKy : hood.ky;
    // `out` first holds the masked source the row pass reads; the column pass then overwrites it cell by cell.
    for (let i = 0; i < n; i++) out[i] = gate[i] === EVALUATED ? source[i]! : NaN;
    for (let i = 0; i < n; i++) {
      const index = activeIndices[i]!, x = index % width, y = (index - x) / width, { taps, radius } = KERNELS[kx[i]!]!;
      let sum = 0, weight = 0, reach = 0;
      if (!wrapLongitude && x >= radius && x + radius < width) {
        for (let k = -radius, row = index - radius; k <= radius; k++, row++) {
          const j = ordinal[row]!, value = j >= 0 ? out[j]! : NaN;
          if (j >= 0) reach += taps[k + radius]!;
          if (value === value) { sum += taps[k + radius]! * value; weight += taps[k + radius]!; }
        }
      } else {
        for (let k = -radius; k <= radius; k++) {
          const j = cell(x + k, y), value = j >= 0 ? out[j]! : NaN;
          if (j >= 0) reach += taps[k + radius]!;
          if (value === value) { sum += taps[k + radius]! * value; weight += taps[k + radius]!; }
        }
      }
      rowSum[index] = sum; rowWeight[index] = weight; rowReach[index] = reach;
    }
    for (let i = 0; i < n; i++) {
      const own = out[i]!;
      out[i] = NaN;
      if (own !== own) continue;
      const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
      const { taps, radius } = KERNELS[ky[i]!]!;
      let sum = 0, weight = 0, reach = 0;
      for (let k = Math.max(-radius, -y), last = Math.min(radius, height - 1 - y); k <= last; k++) {
        const row = index + k * width, tap = taps[k + radius]!;
        if (ordinal[row]! >= 0) {
          sum += tap * rowSum[row]!; weight += tap * rowWeight[row]!; reach += tap * rowReach[row]!;
          continue;
        }
        // An unacquired row centre has no row pass, but acquired cells beside it are still in this cell's 2-D kernel.
        const along = KERNELS[kx[i]!]!;
        for (let j = -along.radius; j <= along.radius; j++) {
          const c = cell(x + j, y + k);
          if (c < 0) continue;
          const w = tap * along.taps[j + along.radius]!, value = gate[c] === EVALUATED ? source[c]! : NaN;
          reach += w;
          if (value === value) { sum += w * value; weight += w; }
        }
      }
      out[i] = weight >= P.minimumFilterWeight * reach ? sum / weight : THIN;
    }
  }

  /**
   * The motion aloft that can explain `w` at active cell `i`: the strongest value of `w`'s sign within `aloftReachCells`,
   * because a wave tilts with height and its band aloft sits a cell off the band in the boundary layer. 0 without one.
   */
  function aloftAround(i: number, w: number): number {
    const index = activeIndices[i]!, x = index % width, y = (index - x) / width, reach = P.aloftReachCells;
    let strongest = 0;
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const j = cell(x + dx, y + dy), value = j >= 0 ? aloft[j]! : 0;
      if (value * w > 0 && Math.abs(value) > Math.abs(strongest)) strongest = value;
    }
    return strongest;
  }

  /** 10 m wind convergence at active cell `i`: −(∂(my u)/∂x / my + ∂(mx v)/∂y / mx), exact on orthogonal grids. */
  function windConvergence(i: number, scaledU: Float32Array, scaledV: Float32Array): number {
    return -(derivative(scaledU, i, true) / my[i]! + derivative(scaledV, i, false) / mx[i]!);
  }

  function finish(write: (i: number, layer: ConvergenceLayer, value: number, status: number) => void): void {
    const gate = new Uint8Array(n);
    for (let i = 0; i < n; i++) gate[i] = gateOf(i);
    const emit = (layer: ConvergenceLayer, i: number, value: number) => {
      if (gate[i] === NOT_EVALUATED || value === THIN) write(i, layer, 0, STATUS_NO_LIFT);
      else write(i, layer, value, Number.isFinite(value) ? STATUS_VALID : STATUS_UNAVAILABLE);
    };
    // The depth and terrain arrays become the map-scaled 10 m wind, then filter outputs with the wind arrays.
    const scaledU = depth, scaledV = terrain, convergence = windU;
    for (let i = 0; i < n; i++) { scaledU[i] = my[i]! * windU[i]!; scaledV[i] = mx[i]! * windV[i]!; }
    for (let i = 0; i < n; i++) convergence[i] = gate[i] === EVALUATED ? windConvergence(i, scaledU, scaledV) : NaN;
    const lift = layers.includes('bl-convergence'), terrainLift = layers.includes('bl-terrain-w'), meanLift = layers.includes('bl-w');
    if (lift || terrainLift || meanLift) {
      // Each column's unexplained w, before any smoothing: a filter first would average a line into the wave or slope flow beside it.
      // `scratch` holds the kept w until its filter reads it, then the filtered mean w.
      const scratch = depth, filteredKept = terrain;
      for (let i = 0; i < n; i++) {
        const w = rawW[i]!, forced = terrainW[i]!;
        // A missing terrain part withholds the cell from both filtered fields, so the two keep one mask.
        if (Number.isNaN(forced)) rawW[i] = NaN;
        scratch[i] = Number.isNaN(forced) ? NaN : unexplainedW(w, forced, removesAloft ? aloftAround(i, w) : 0);
      }
      filter(scratch, gate, filteredKept); filter(rawW, gate, scratch);
      for (let i = 0; i < n; i++) {
        const w = scratch[i]!, own = filteredKept[i]!;
        // Neighbours of mixed sign can leave the filtered kept part opposed to the filtered mean or beyond it: the mean bounds it.
        const kept = w === THIN || own === THIN ? THIN : Number.isNaN(own * w) ? NaN : own * w > 0 ? Math.sign(w) * Math.min(Math.abs(own), Math.abs(w)) : 0;
        if (lift) emit('bl-convergence', i, kept);
        if (terrainLift) emit('bl-terrain-w', i, kept === THIN ? THIN : w - kept);
        if (meanLift) emit('bl-w', i, kept === THIN ? THIN : w);
      }
    }
    if (layers.includes('bl-wind-convergence')) {
      filter(convergence, gate, windV, true);
      for (let i = 0; i < n; i++) emit('bl-wind-convergence', i, windV[i]!);
    }
  }

  return { column, finish };
}
