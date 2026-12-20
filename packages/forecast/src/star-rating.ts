/**
 * Star rating over one native frame: each column's rain-independent rating (`rateStarColumn`), then the
 * neighbourhood work: rain as the maximum within `rainRadiusM` on convection-resolving grids; storm bolts (`stormBolt`)
 * from the same rain and most-unstable CAPE (the declared parcel × `capeFactor` where a cell has none); storm and
 * showers hazards dilated to `stormDilationRadiusM` and ringed to `stormRingRadiusM` plus adjacent cells;
 * a daylight cell without lift inside a wind-aloft area taking that hazard where its own wind would be one (`windHole`); and
 * `finishStarRating`, where a bolt is the cell's storm. The storm level marks the bolts at any hour, level 3 with
 * model lightning nearby. Used by `prepareNativeFields`.
 */
import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import { acceptDirectScalar, gridSpacingM, lowCloudBandTop, sourceIntervalHours, weatherFieldDefinition, type Grid, type ProductDefinition } from '@av/contracts';
import { dryLightningBolt, finishStarRating, rainHazard, stormBolt, windHole, windHoleTop, STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_RATING_PARAMETERS as P, STORM_BOLT_PARAMETERS as B, type StarColumn, type StarModel, type StarRating } from '@av/soaring';
import { neighbourhood } from './convergence.js';
import type { TerrainReference } from './terrain-reference.js';
import type { AuxField, NormalizedFrame } from './inputs.js';

/** Grids at or under this row spacing resolve convection, so their rain sits in cells. */
const CONVECTION_RESOLVING_SPACING_M = 4500;

/**
 * A product's star model at forecast `hour`: rain class from its spacing, CAPE parcel, gust window and low-cloud band
 * top from its sources.
 */
export function starRatingModel(product: Pick<ProductDefinition, 'modelId' | 'grid' | 'intervalHours' | 'intervalChange'> & { readonly upstream?: unknown }, hour: number): StarModel {
  const cape = weatherFieldDefinition(product.modelId, 'cape-jkg');
  const lowBand = lowCloudBandTop(product.modelId);
  const gust = (product.upstream as { auxSurface?: { gust10mMps?: { statistic?: number } } } | undefined)?.auxSurface?.gust10mMps;
  return {
    convectionResolving: gridSpacingM(product.grid) <= CONVECTION_RESOLVING_SPACING_M,
    climbScale: 1,
    capeFactor: cape?.kind === 'cape' && cape.parcel === 'mixed-layer' ? P.mixedLayerCapeFactor : 1,
    gustWindowH: gust?.statistic === 2 ? sourceIntervalHours(product, hour) : 0,
    lowCloudTopHpa: lowBand && !lowBand.ofSurface ? lowBand.lowTop : null
  };
}

const READY = 1;
/** Even a dense frame can need the boundary masks and row minima when a column is missing. */
export function starRatingWorkingBytes(active: number, { width, height }: Pick<Grid, 'width' | 'height'>): number {
  const columns = active * (7 * 4 + 8);
  return columns + active + width * height + 2 * height * Float32Array.BYTES_PER_ELEMENT;
}

/** One cell's terrain for the star rating: the ridge reference (m MSL, never below model terrain) and relief (m). */
export interface StarTerrain { ridgeM: number; reliefM: number }

/** Collects each rated column, then `finish` writes every cell through `write`. */
/** Without `reference` the pass takes relief and ridge from the 3×3 model terrain. */
export function starRatingPass(frame: NormalizedFrame, model: StarModel, reference?: TerrainReference) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const { ordinal, mx, my } = neighbourhood(grid, activeIndices);
  const stars = new Float32Array(n), relief = new Float32Array(n), ridge = new Float32Array(n), rain = new Float32Array(n).fill(NaN), reach = new Float32Array(n).fill(NaN);
  const bits = new Uint8Array(n), factor = new Uint8Array(n), windHazard = new Int8Array(n), checks = new Uint8Array(n), state = new Uint8Array(n);
  const at = (x: number, y: number): number => {
    if (wrapLongitude) x = ((x % width) + width) % width;
    return x < 0 || x >= width || y < 0 || y >= height ? -1 : ordinal[y * width + x]!;
  };
  // Terrain reference: fine-terrain percentiles where known, else the 3×3 model-terrain range and maximum.
  for (let i = 0; i < n; i++) {
    const index = activeIndices[i]!, x = index % width, y = Math.floor(index / width);
    const own = frame.missing.terrain[i] ? NaN : frame.terrainM[i]!;
    const high = reference?.ridgeM[index], low = reference?.floorM[index];
    if (high !== undefined && low !== undefined && Number.isFinite(high) && Number.isFinite(low)) {
      ridge[i] = Number.isFinite(own) ? Math.max(high, own) : high;
      relief[i] = Math.max(0, high - low);
      continue;
    }
    let lo = Infinity, hi = -Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = at(x + dx, y + dy);
      if (j < 0 || frame.missing.terrain[j]) continue;
      const z = frame.terrainM[j]!;
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    }
    relief[i] = hi > lo ? hi - lo : 0;
    ridge[i] = hi > -Infinity ? hi : own;
  }
  const column: StarColumn = { bits: 0, stars: 0, factor: 0, windHazard: -1, checks: 0, reachM: NaN };
  const load = (i: number): StarColumn => {
    column.bits = bits[i]!; column.stars = stars[i]!; column.factor = factor[i]!; column.windHazard = windHazard[i]!; column.checks = checks[i]!; column.reachM = reach[i]!;
    return column;
  };

  function record(i: number, rated: StarColumn): void {
    bits[i] = rated.bits; stars[i] = rated.stars; factor[i] = rated.factor; windHazard[i] = rated.windHazard; checks[i] = rated.checks; reach[i] = rated.reachM; state[i] = READY;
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

  /** Writes every rated cell through `write`, then names each storm bolt cell and its level (`PRECIP_DRY_LIGHTNING`, `PRECIP_STORM`, `PRECIP_LIGHTNING`) through `storm`, or NaN where rain could make a bolt but no CAPE is within reach. */
  function finish(write: (i: number, rating: StarRating) => void, storm?: (i: number, level: number) => void): void {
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
    // Bolts first: a bolt is the cell's own storm hazard (`finishStarRating`). `bolt` holds 1 for a wet bolt, 2
    // where rain or dry lightning could make one but no CAPE is within reach, 3 for dry lightning, else 0.
    const surface = frame.auxSurface?.capeJkg, unstable = frame.auxSurface?.capeMostUnstableJkg;
    const accept = (field: AuxField | undefined, j: number): number =>
      !field || field.missing[j] ? NaN : acceptDirectScalar('cape-jkg', field.values[j]!).value ?? NaN;
    const cape = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const mu = accept(unstable, j);
      cape[j] = Number.isNaN(mu) ? accept(surface, j) * model.capeFactor : mu;
    }
    const bolt = new Uint8Array(n);
    const lightning = frame.auxSurface?.lightningThreat;
    for (let i = 0; i < n; i++) {
      if (state[i] !== READY) continue;
      const r = rainN[i]!;
      if (r >= B.rainMmPerHour) {
        let most = -Infinity;
        around(i, B.capeRadiusM, true, j => { if (cape[j]! > most) most = cape[j]!; });
        bolt[i] = most === -Infinity ? 2 : stormBolt(r, most, model) ? 1 : 0;
      } else if (lightning && r < B.rainMmPerHour) {
        let maxLtng = -Infinity;
        around(i, B.lightningRadiusM, true, j => { if (!lightning.missing[j] && lightning.values[j]! > maxLtng) maxLtng = lightning.values[j]!; });
        if (maxLtng >= B.dryLtngMinimum) {
          let most = -Infinity;
          around(i, B.capeRadiusM, true, j => { if (cape[j]! > most) most = cape[j]!; });
          bolt[i] = most === -Infinity ? 2 : dryLightningBolt(r, maxLtng, most) ? 3 : 0;
        }
      }
    }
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
    // A column without lift whose wind turns to a gale below where its wind-aloft neighbours climb takes their hazard.
    // Reads only rated neighbours, which never change here, so the order does not matter.
    // A frame without wind-aloft tops skips the search, and so does a column whose wind is not a gale below the highest.
    const top = (j: number) => state[j] === READY ? windHoleTop(bits[j]!, checks[j]!, reach[j]!) : NaN;
    let frameTop = -Infinity;
    for (let i = 0; i < n; i++) { const t = top(i); if (t > frameTop) frameTop = t; }
    for (let i = 0; i < n; i++) {
      if (state[i] !== READY || !(reach[i]! <= frameTop) || (bits[i]! & 3) === 3 /* rated */) continue;
      let highest = -Infinity;
      around(i, P.windHoleRadiusM, true, j => { const t = top(j); if (t > highest) highest = t; });
      const column = load(i);
      windHole(column, highest);
      windHazard[i] = column.windHazard; checks[i] = column.checks;
    }
    // Flag cells whose 15 km hazard neighbourhood clips a grid edge or an interior missing donor.
    let readyCount = 0;
    for (let i = 0; i < n; i++) if (state[i] === READY) readyCount++;
    const fullGrid = n === width * height && readyCount === n;
    const dilationR2 = P.stormDilationRadiusM ** 2;
    let incomplete: Uint8Array | null = null;
    if (!fullGrid) {
      incomplete = new Uint8Array(n);
      const notReady = new Uint8Array(width * height).fill(1);
      const rowMinSx = new Float32Array(height).fill(Infinity), rowMinSy = new Float32Array(height).fill(Infinity);
      let minSy = Infinity;
      for (let i = 0; i < n; i++) {
        if (state[i] !== READY) continue;
        const index = activeIndices[i]!, y = Math.floor(index / width);
        notReady[index] = 0;
        const sx = mx[i]!, sy = my[i]!;
        if (sx > 0 && sx < rowMinSx[y]!) rowMinSx[y] = sx;
        if (sy > 0) {
          if (sy < rowMinSy[y]!) rowMinSy[y] = sy;
          if (sy < minSy) minSy = sy;
        }
      }
      if (Number.isFinite(minSy)) {
        const maxRy = Math.floor(P.stormDilationRadiusM / minSy);
        const maxDx = wrapLongitude ? Math.floor(width / 2) : width - 1;
        const hasReadyNeighbour = (x: number, y: number): boolean => {
          const left = wrapLongitude ? (x - 1 + width) % width : x - 1;
          const right = wrapLongitude ? (x + 1) % width : x + 1;
          return (left >= 0 && !notReady[y * width + left])
            || (right < width && !notReady[y * width + right])
            || (y > 0 && !notReady[(y - 1) * width + x])
            || (y + 1 < height && !notReady[(y + 1) * width + x]);
        };
        for (let ey = 0; ey < height; ey++) {
          const rowOff = ey * width;
          for (let ex = 0; ex < width; ex++) {
            if (!notReady[rowOff + ex] || !hasReadyNeighbour(ex, ey)) continue;
            for (let dy = -maxRy; dy <= maxRy; dy++) {
              const ty = ey + dy;
              if (ty < 0 || ty >= height) continue;
              const sxMin = rowMinSx[ty]!, syMin = rowMinSy[ty]!;
              if (!Number.isFinite(sxMin) || !Number.isFinite(syMin)) continue;
              const rem2 = dilationR2 - (dy * syMin) ** 2;
              if (rem2 < 0) continue;
              const rx = Math.min(maxDx, Math.floor(Math.sqrt(rem2) / sxMin + 1e-9));
              for (let dx = -rx; dx <= rx; dx++) {
                const j = at(ex + dx, ty);
                if (j < 0 || incomplete[j] || state[j] !== READY) continue;
                const sx = mx[j]!, sy = my[j]!;
                if (sx > 0 && sy > 0 && (dx * sx) ** 2 + (dy * sy) ** 2 <= dilationR2) incomplete[j] = 1;
              }
            }
          }
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (state[i] !== READY) continue;
      const index = activeIndices[i]!, x = index % width, y = Math.floor(index / width);
      const sx = mx[i]!, sy = my[i]!;
      let boundaryIncomplete = false;
      if (sx > 0 && sy > 0) {
        const rx = Math.floor(P.stormDilationRadiusM / sx), ry = Math.floor(P.stormDilationRadiusM / sy);
        if (y - ry < 0 || y + ry >= height || (!wrapLongitude && (x - rx < 0 || x + rx >= width))) {
          boundaryIncomplete = true;
        } else if (incomplete?.[i]) {
          boundaryIncomplete = true;
        }
      }
      if (boundaryIncomplete) checks[i] = checks[i]! | STAR_CHECK_BOUNDARY_INCOMPLETE;
      write(i, finishStarRating(load(i), rainAt(i), isSource[i] ? 0 : near[i] as 0 | 1 | 2, bolt[i] === 1 || bolt[i] === 3));
    }
    if (!storm) return;
    for (let i = 0; i < n; i++) {
      // Rain enough for a bolt but no CAPE within reach: the level is unknown.
      if (bolt[i] === 2) { storm(i, NaN); continue; }
      if (bolt[i] === 3) { storm(i, PRECIP_DRY_LIGHTNING); continue; }
      if (bolt[i] !== 1) continue;
      let flash = false;
      if (lightning) around(i, B.lightningRadiusM, true, j => { if (!lightning.missing[j] && lightning.values[j]! >= B.ltngMinimum) flash = true; });
      storm(i, flash ? PRECIP_LIGHTNING : PRECIP_STORM);
    }
  }

  const terrain: StarTerrain = { ridgeM: NaN, reliefM: 0 };
  return { terrain: (i: number): StarTerrain => { terrain.ridgeM = ridge[i]!; terrain.reliefM = relief[i]!; return terrain; }, record, finish };
}
