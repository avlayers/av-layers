/**
 * Star rating over one native frame: each column's rain-independent rating (`rateStarColumn`), then the
 * neighbourhood work: rain as the maximum within `rainRadiusM` on convection-resolving grids, storm and
 * showers hazards dilated to `stormDilationRadiusM` and ringed to `stormRingRadiusM` plus adjacent cells,
 * and `finishStarRating`. Used by `prepareNativeFields`.
 */
import { gridSpacingM, sourceIntervalHours, weatherFieldDefinition, type ProductDefinition } from '@av/contracts';
import { finishStarRating, rainHazard, STAR_RATING_PARAMETERS as P, type StarColumn, type StarModel, type StarRating } from '@av/soaring';
import { neighbourhood } from './convergence.js';
import type { NormalizedFrame } from './inputs.js';

/** Grids at or under this row spacing resolve convection, so their rain sits in cells. */
const CONVECTION_RESOLVING_SPACING_M = 4500;

/**
 * Pressure tops of the low-cloud layers bounded by pressure, by source parameter: ICON's CLCL runs from 800 hPa to the
 * surface. NCEP's LCDC low layer keeps that 800 hPa gate until its top is checked against NCEP. av-wrf's layer
 * (sigma >= 0.8) follows the terrain and has none.
 */
const LOW_CLOUD_PRESSURE_TOP_HPA: Readonly<Record<string, number>> = { CLCL: 800, LCDC: 800 };

/**
 * A product's star model at forecast `hour`: rain class from its spacing, CAPE parcel, gust window and low-cloud layer
 * from its sources.
 */
export function starRatingModel(product: Pick<ProductDefinition, 'modelId' | 'grid' | 'intervalHours' | 'intervalChange'> & { readonly upstream?: unknown }, hour: number): StarModel {
  const cape = weatherFieldDefinition(product.modelId, 'cape-jkg');
  const low = weatherFieldDefinition(product.modelId, 'cloud-cover-low');
  const gust = (product.upstream as { auxSurface?: { gust10mMps?: { statistic?: number } } } | undefined)?.auxSurface?.gust10mMps;
  return {
    convectionResolving: gridSpacingM(product.grid) <= CONVECTION_RESOLVING_SPACING_M,
    climbScale: 1,
    capeFactor: cape?.kind === 'cape' && cape.parcel === 'mixed-layer' ? P.mixedLayerCapeFactor : 1,
    gustWindowH: gust?.statistic === 2 ? sourceIntervalHours(product, hour) : 0,
    lowCloudPressureTopHpa: low ? LOW_CLOUD_PRESSURE_TOP_HPA[low.sourceParameter] ?? null : null
  };
}

const READY = 1;
/** Bytes `starRatingPass` keeps per acquired cell. */
export const starRatingWorkingBytes = (active: number): number => active * (4 * 4 + 6);

/** Collects each rated column, then `finish` writes every cell through `write`. */
export function starRatingPass(frame: NormalizedFrame, model: StarModel) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const { ordinal, mx, my } = neighbourhood(grid, activeIndices);
  const stars = new Float32Array(n), relief = new Float32Array(n), rain = new Float32Array(n).fill(NaN);
  const bits = new Uint8Array(n), factor = new Uint8Array(n), windHazard = new Int8Array(n), state = new Uint8Array(n);
  const at = (x: number, y: number): number => {
    if (wrapLongitude) x = ((x % width) + width) % width;
    return x < 0 || x >= width || y < 0 || y >= height ? -1 : ordinal[y * width + x]!;
  };
  // Relief: the terrain range over the 3×3 around each cell.
  for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, x = index % width, y = Math.floor(index / width);
    let low = Infinity, high = -Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = at(x + dx, y + dy);
      if (j < 0 || frame.missing.terrain[j]) continue;
      const z = frame.terrainM[j]!;
      if (z < low) low = z;
      if (z > high) high = z;
    }
    relief[i] = high > low ? high - low : 0;
  }
  const column: StarColumn = { bits: 0, stars: 0, factor: 0, windHazard: -1 };
  const load = (i: number): StarColumn => {
    column.bits = bits[i]!; column.stars = stars[i]!; column.factor = factor[i]!; column.windHazard = windHazard[i]!;
    return column;
  };

  function record(i: number, rated: StarColumn): void {
    bits[i] = rated.bits; stars[i] = rated.stars; factor[i] = rated.factor; windHazard[i] = rated.windHazard; state[i] = READY;
  }

  /** Visits cells within `radiusM` of cell `i` (and its 8 adjacent cells when `adjacent`). */
  function around(i: number, radiusM: number, adjacent: boolean, visit: (j: number) => void): void {
    const index = activeIndices[i]!, x = index % width, y = Math.floor(index / width);
    const sx = mx[i]!, sy = my[i]!;
    if (!(sx > 0) || !(sy > 0)) { if (adjacent) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = at(x + dx, y + dy); if (j >= 0) visit(j); } return; }
    const rx = Math.max(adjacent ? 1 : 0, Math.floor(radiusM / sx)), ry = Math.max(adjacent ? 1 : 0, Math.floor(radiusM / sy));
    for (let dy = -ry; dy <= ry; dy++) for (let dx = -rx; dx <= rx; dx++) {
      if ((dx * sx) ** 2 + (dy * sy) ** 2 > radiusM ** 2 && !(adjacent && Math.abs(dx) <= 1 && Math.abs(dy) <= 1)) continue;
      const j = at(x + dx, y + dy);
      if (j >= 0) visit(j);
    }
  }

  function finish(write: (i: number, rating: StarRating) => void): void {
    const source = frame.precipitationMmPerHour, missing = frame.missing.precipitation;
    for (let i = 0; i < n; i++) if (source && missing && !missing[i] && source[i]! >= 0) rain[i] = source[i]!;
    // Convection-resolving grids: the wettest cell within the radius, where the cell has rain data.
    let rainN = rain;
    if (model.convectionResolving) {
      rainN = new Float32Array(n).fill(NaN);
      for (let i = 0; i < n; i++) {
        if (Number.isNaN(rain[i]!)) continue;
        let wettest = rain[i]!;
        around(i, P.rainRadiusM, true, j => { const r = rain[j]!; if (r > wettest) wettest = r; });
        rainN[i] = wettest;
      }
    }
    const rainAt = (i: number): number | null => Number.isNaN(rainN[i]!) ? null : rainN[i]!;
    // Storm and showers cells, then their dilation (2) and ring (1). A source whose four neighbours are all sources
    // adds nothing its edge does not.
    const isSource = new Uint8Array(n), near = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (state[i] !== READY) continue;
      const hazard = rainHazard(load(i), rainAt(i));
      if (hazard === 'storm' || hazard === 'showers') isSource[i] = 1;
    }
    const ringM = Math.max(P.stormRingRadiusM, P.stormDilationRadiusM);
    for (let i = 0; i < n; i++) {
      if (!isSource[i]) continue;
      const index = activeIndices[i]!, x = index % width, y = Math.floor(index / width);
      if ([at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)].every(j => j >= 0 && isSource[j])) continue;
      around(i, ringM, true, j => { if (near[j]! < 1) near[j] = 1; });
      around(i, P.stormDilationRadiusM, false, j => { near[j] = 2; });
    }
    for (let i = 0; i < n; i++) {
      if (state[i] !== READY) continue;
      write(i, finishStarRating(load(i), rainAt(i), isSource[i] ? 0 : near[i] as 0 | 1 | 2));
    }
  }

  return { relief: (i: number): number => relief[i]!, record, finish };
}
