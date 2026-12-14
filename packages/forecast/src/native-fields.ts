/** Map native arrays to sparse point channels and fixed-width profile records. */
import {
  getBit, MAX_GRID_CELLS, sparseCoverageLookup, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, acceptDirectScalar, isConvergenceLayer, isNativeThermalLayer, isStarRatingLayer,
  SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, SUPPORT_CLOUD_CAPPED,
  type CoverageMask, type LayerId, type SparseCoverage
} from '@av/contracts';
import {
  deriveNativeColumnDiagnostics, nativeColumnWindAtHeight, rateStarColumn, starLiftTopM, starReasonCode, STAR_RATING_PARAMETERS as STAR,
  type NativeColumnDiagnostics, type NativeDiagnosticInput, type NativeDiagnosticLevel, type StarModel, type StarRatingInput
} from '@av/soaring';
import { dewpointFromGfsV16RhC, dewPointFromSpecificHumidityC, dewpointFromTempAndRhC, THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics';
import {
  CLOUD_BLUE, CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_HILLS_MARGIN_M, CLOUD_HILLS_RELIEF_M, CLOUD_LAND, CLOUD_LAND_MIN_M, CLOUD_MAYBE, CLOUD_MAYBE_M, CLOUD_SPREADS, CLOUD_TIER_SHIFT
} from '@av/contracts/wind-data';
import { directSurfaceBinding } from './direct-scalars.js';
import type { AuxField, AuxSurfaceId, NormalizedFrame } from './inputs.js';
import type { GridField } from './sampler.js';
import { profileRecordBytes, writeProfileRecord, type ProfileLevelInput } from './profile-pack.js';
import { readSurfaceSpecificHumidityKgKg } from './column-input.js';
import { convergencePass } from './convergence.js';
import { starRatingPass, type StarTerrain } from './star-rating.js';
import type { TerrainReference } from './terrain-reference.js';

const { kelvinOffset: K, pascalsPerHectopascal: PA } = THERMODYNAMIC_CONSTANTS;
const number = (n: number): number | null => Number.isFinite(n) ? n : null;
const at = (field: AuxField | undefined, i: number): number | null => field && !field.missing[i] ? number(field.values[i]!) : null;
const read = (values: Float32Array, missing: Uint8Array, i: number): number => missing[i] ? NaN : values[i]!;

type NativeLevel = NativeDiagnosticLevel & { pressureHpa: number; omegaPaS: number | null };

function columnReader(frame: NormalizedFrame, includeLevels = true) {
  const maxLevels = frame.hgtM.length;
  const levels: NativeLevel[] = Array.from({ length: maxLevels }, () => ({
    heightM: NaN, temperatureC: NaN, pressureHpa: NaN, dewPointC: null,
    uMps: null, vMps: null, omegaPaS: null
  }));
  const input: NativeDiagnosticInput = { terrainM: NaN, surfaceTemperatureC: NaN, levels };
  const readColumn = (i: number): number => {
    const terrain = read(frame.terrainM, frame.missing.terrain, i);
    const pressure = read(frame.surfacePressurePa, frame.missing.surfacePressure, i) / PA;
    const temperature = read(frame.temp2mK, frame.missing.temp2m, i) - K;
    const aux = (id: AuxSurfaceId) => at(frame.auxSurface?.[id], i);
    const dewpoint = dewPointFromSpecificHumidityC(readSurfaceSpecificHumidityKgKg(frame, i), pressure);
    input.terrainM = terrain; input.surfaceTemperatureC = temperature; input.surfaceDewPointC = number(dewpoint); input.surfacePressureHpa = number(pressure);
    input.sensibleHeatFluxWm2 = number(read(frame.sensibleHeatFluxWm2, frame.missing.sensibleHeatFlux, i));
    input.latentHeatFluxWm2 = number(read(frame.latentHeatFluxWm2, frame.missing.latentHeatFlux, i));
    input.pblHeightM = aux('pblHeightM'); input.wind10mU = aux('u10mMps'); input.wind10mV = aux('v10mMps');
    let count = 0;
    for (let j = 0; includeLevels && j < maxLevels; j++) {
      const p = frame.pressurePa ? read(frame.pressurePa[j]!, frame.missing.pressure![j]!, i) / PA : frame.pressureLevelsHpa![j]!;
      const height = read(frame.hgtM[j]!, frame.missing.hgt[j]!, i);
      if ((Number.isFinite(p) && p >= pressure) || (Number.isFinite(height) && height <= terrain)) continue;
      const t = read(frame.tempK[j]!, frame.missing.temp[j]!, i) - K;
      const q = at(frame.auxLevels?.spfhKgKg?.[j], i), relativeHumidity = at(frame.auxLevels?.rhPercent?.[j], i);
      const td = q !== null
        ? dewPointFromSpecificHumidityC(q, p)
        : relativeHumidity !== null
          ? (frame.rhReference === 'gfs-v16-mixed' ? dewpointFromGfsV16RhC(t, relativeHumidity) : dewpointFromTempAndRhC(t, relativeHumidity))
          : NaN;
      const u = at(frame.auxLevels?.uWindMps?.[j], i), v = at(frame.auxLevels?.vWindMps?.[j], i);
      const level = levels[count++]!;
      level.heightM = height; level.temperatureC = t; level.pressureHpa = p; level.dewPointC = number(td);
      level.uMps = u; level.vMps = v; level.omegaPaS = at(frame.auxLevels?.omegaPaS?.[j], i);
    }
    return count;
  };
  return { input, read: readColumn };
}

const speed = (u: number | null | undefined, v: number | null | undefined): number | null =>
  u === null || u === undefined || v === null || v === undefined || !Number.isFinite(u) || !Number.isFinite(v) ? null : Math.hypot(u, v);
const LOW_WIND_DEPTH_M = 500, CREST_HEIGHT_M = 1000;

/**
 * The lowest height at or above `from` where the column's wind reaches `thresholdMps`, between levels where the wind
 * runs linearly in height (as `nativeColumnWindAtHeight`); Infinity where it never does, null without wind data.
 */
function windReach(input: NativeDiagnosticInput, count: number, from: number, thresholdMps: number): number | null {
  const start = nativeColumnWindAtHeight(input, from, count);
  if (start.blTopWindU === null || start.blTopWindV === null) return null;
  let z = from, u = start.blTopWindU, v = start.blTopWindV;
  const t2 = thresholdMps * thresholdMps;
  if (u * u + v * v >= t2) return from;
  for (let j = 0; j < count; j++) {
    const level = input.levels[j]!;
    if (level.heightM <= z) continue;
    const lu = level.uMps, lv = level.vMps;
    if (lu === null || lu === undefined || lv === null || lv === undefined || !Number.isFinite(lu) || !Number.isFinite(lv)) return null;
    // Smallest t in (0, 1] with |p + t d| = threshold.
    if (lu * lu + lv * lv >= t2) {
      const du = lu - u, dv = lv - v, a = du * du + dv * dv, b = 2 * (u * du + v * dv), c = u * u + v * v - t2;
      const t = a === 0 ? 1 : (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
      return z + Math.min(1, Math.max(0, t)) * (level.heightM - z);
    }
    z = level.heightM; u = lu; v = lv;
  }
  return Infinity;
}

/** The star rating's inputs from one read column, its diagnostics and the cell's terrain reference. */
function starInput(frame: NormalizedFrame, i: number, input: NativeDiagnosticInput, count: number, diagnostic: NativeColumnDiagnostics, terrain: StarTerrain, daylight: boolean): StarRatingInput {
  const aux = (layer: LayerId, id: AuxSurfaceId) => acceptDirectScalar(layer, at(frame.auxSurface?.[id], i)).value;
  const top = diagnostic.thermalTopM, limit = diagnostic.effectiveCloudLimitM;
  const windAt = (height: number | null) => { const w = nativeColumnWindAtHeight(input, height, count); return speed(w.blTopWindU, w.blTopWindV); };
  const ground = input.terrainM;
  let low = speed(input.wind10mU, input.wind10mV);
  for (let j = 0; j < count; j++) {
    const level = input.levels[j]!;
    if (level.heightM > ground + LOW_WIND_DEPTH_M) break;
    const s = speed(level.uMps, level.vMps);
    if (s !== null && (low === null || s > low)) low = s;
  }
  // A profile that does not reach 500 m above the ground leaves the low band without data.
  const lowTop = windAt(ground + LOW_WIND_DEPTH_M);
  low = lowTop === null ? null : low === null || lowTop > low ? lowTop : low;
  // Above 500 m: wind near the terrain up to the ridge clearance, whatever the climb top (it drives rotor), and wind
  // clear of the terrain up to where the pilot climbs (usable top) for the cap, or the thermal or cloud top for the hazard.
  const ridgeM = Number.isFinite(terrain.ridgeM) ? terrain.ridgeM : ground;
  const clearance = Math.max(ground + LOW_WIND_DEPTH_M, ridgeM + STAR.ridgeClearanceM);
  const hazardTop = top === null ? null : limit === null ? top : Math.min(top, limit);
  const view = { terrainM: ground, thermalTopM: top, thermalVelocityMps: diagnostic.thermalVelocityMps, effectiveCloudLimitM: limit };
  const usable = starLiftTopM(view);
  // A band with no depth is empty (0); one whose top wind is unknown has no data (null). `windAt` is null when any
  // level from the ground up is, so a gap inside the band reads as no data too.
  const strongest = (from: number, to: number | null): number | null => {
    if (to === null || !(to > from)) return 0;
    let best = windAt(to);
    if (best === null) return null;
    for (let j = 0; j < count; j++) {
      const level = input.levels[j]!;
      if (level.heightM <= from) continue;
      if (level.heightM >= to) break;
      const s = speed(level.uMps, level.vMps);
      if (s !== null && (best === null || s > best)) best = s;
    }
    return best;
  };
  return {
    daylight, terrainM: number(ground), reliefM: terrain.reliefM, ridgeM,
    thermalTopM: top, thermalVelocityMps: diagnostic.thermalVelocityMps, effectiveCloudLimitM: limit,
    surfaceLclM: diagnostic.surfaceLclM, mixedLayerLclM: diagnostic.mixedLayerLclM, saturatedLayerM: diagnostic.saturatedLayerM,
    thermalTopRhPercent: diagnostic.thermalTopRhPercent, surfacePressureHpa: input.surfacePressureHpa ?? null,
    wind10mMps: speed(input.wind10mU, input.wind10mV), gust10mMps: aux('wind-gust-10m', 'gust10mMps'),
    blMeanWindMps: speed(diagnostic.blMeanWindU, diagnostic.blMeanWindV),
    crestWindMps: windAt(ground + CREST_HEIGHT_M), lowWindMps: low,
    nearWindMps: strongest(ground + LOW_WIND_DEPTH_M, clearance),
    // No usable top: the cap band is empty. No hazard top comes only from an unknown parcel depth: no data.
    clearWindMps: strongest(clearance, usable), clearHazardWindMps: hazardTop === null ? null : strongest(clearance, hazardTop),
    clearWindReachM: thresholdMps => windReach(input, count, clearance, thresholdMps),
    capeJkg: aux('cape-jkg', 'capeJkg'), lowCloudPercent: aux('cloud-cover-low', 'cloudLowPct')
  };
}

/**
 * The Cloud base Field's bits for one column (`CLOUD_TIER_SHIFT`): the tier from the column's cloud diagnostics, the land bit
 * from the model terrain, and the hilltop bit where a daylight land column with thermals has its base below the ridge
 * reference plus a margin and real relief around it. Overdeveloped without cumulus is blue: its base is above the thermals.
 */
export function cloudBaseBits(diagnostic: Pick<NativeColumnDiagnostics, 'cumulus' | 'overdeveloped' | 'thermalVelocityMps' | 'thermalTopM' | 'surfaceLclM'>, daylight: boolean, terrainM: number, ridgeM: number): number {
  const { cumulus, overdeveloped, thermalVelocityMps: w, thermalTopM: top, surfaceLclM: lcl } = diagnostic;
  const thermals = daylight && w !== null && w > 0, short = top !== null && lcl !== null ? top - lcl : NaN;
  const tier = cumulus ? (overdeveloped ? CLOUD_SPREADS : CLOUD_CUMULUS) : thermals && short >= -CLOUD_MAYBE_M && short < 0 ? CLOUD_MAYBE : CLOUD_BLUE;
  const land = terrainM > CLOUD_LAND_MIN_M;
  const hills = land && thermals && lcl !== null && lcl < ridgeM + CLOUD_HILLS_MARGIN_M && ridgeM - terrainM >= CLOUD_HILLS_RELIEF_M;
  return (tier << CLOUD_TIER_SHIFT) | (hills ? CLOUD_HILLS : 0) | (land ? CLOUD_LAND : 0);
}

/** `storm`, by grid index, receives the star pass's storm bolt levels. With `cloudBits` the surface-LCL field gets its Cloud base bits, which need the star pass. */
export function prepareNativeFields(frame: NormalizedFrame, mask: CoverageMask, layers: readonly LayerId[], coverage?: SparseCoverage, starModel?: StarModel, terrainReference?: TerrainReference, storm?: Uint8Array, cloudBits = false) {
  const size = coverage ? coverage.offsets[coverage.offsets.length - 1]! : mask.grid.width * mask.grid.height;
  const fields: Partial<Record<LayerId, GridField>> = {};
  const rejections: Partial<Record<LayerId, number>> = {};
  const channels = layers.map(layer => {
    const field = { values: new Float32Array(size).fill(NaN), flags: new Uint8Array(size).fill(STATUS_OUTSIDE), ...(coverage ? { coverage } : {}) };
    fields[layer] = field;
    return { layer, field, binding: directSurfaceBinding(layer), supportsLiftFlags: isNativeThermalLayer(layer) };
  }).filter(channel => !isConvergenceLayer(channel.layer) && !isStarRatingLayer(channel.layer) && channel.layer !== 'storm-level');
  const cloudField = fields['surface-lcl-msl'];
  const convergence = layers.some(isConvergenceLayer) ? convergencePass(frame, layers) : undefined;
  const starPass = layers.some(layer => isStarRatingLayer(layer) || layer === 'storm-level');
  if (starPass && !starModel) throw new Error('Star rating and storm level layers need the product star model');
  const stars = starModel && starPass ? { pass: starRatingPass(frame, starModel, terrainReference), model: starModel } : undefined;
  // The hilltop bit reads the star pass's ridge reference.
  if (cloudBits && cloudField && !stars) throw new Error('Cloud base bits need the star pass');
  const cloud = cloudBits && cloudField ? (cloudField.cloud = new Uint8Array(size)) : undefined;
  // Each column's output slot, kept for the neighbourhood layers written after every column is read.
  const slots = convergence || stars ? new Int32Array(frame.activeIndices.length).fill(-1) : undefined;
  const wantsColumn = !!stars || layers.some(layer => ['thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'].includes(layer));
  const readColumn = columnReader(frame, wantsColumn || !!convergence);
  const values: Partial<Record<LayerId, number | null>> = {};
  const slotOf = (i: number): number | undefined => {
    const index = frame.activeIndices[i]!;
    return coverage ? sparseCoverageLookup(coverage, index % mask.grid.width, Math.floor(index / mask.grid.width))?.offset : index;
  };
  function write(i: number, daylight: boolean) {
    const slot = slotOf(i);
    if (slot === undefined) return;
    if (slots) slots[i] = slot;
    const count = readColumn.read(i), input = readColumn.input;
    input.daylight = daylight;
    const diagnostic = wantsColumn ? deriveNativeColumnDiagnostics(input, count) : undefined;
    convergence?.column(i, input, count);
    const terrain = stars ? stars.pass.terrain(i) : undefined;
    if (cloud && diagnostic) cloud[slot] = cloudBaseBits(diagnostic, daylight, input.terrainM, terrain!.ridgeM);
    if (stars && diagnostic) stars.pass.record(i, rateStarColumn(starInput(frame, i, input, count, diagnostic, terrain!, daylight), stars.model));
    const support = diagnostic ? (diagnostic.cumulus ? SUPPORT_CUMULUS : 0) | (diagnostic.overdeveloped ? SUPPORT_OVERDEVELOPED : 0) | (diagnostic.cloudCapped ? SUPPORT_CLOUD_CAPPED : 0) : 0;
    values['sfc-temp-c'] = number(input.surfaceTemperatureC); values['sfc-dewpoint-c'] = input.surfaceDewPointC ?? null;
    values['sensible-heat-flux'] = input.sensibleHeatFluxWm2 ?? null; values['latent-heat-flux'] = input.latentHeatFluxWm2 ?? null;
    values['thermal-velocity'] = diagnostic?.thermalVelocityMps ?? null; values['thermal-top-msl'] = diagnostic?.thermalTopM ?? null;
    values['surface-lcl-msl'] = diagnostic?.surfaceLclM ?? null;
    values['bl-mean-wind-u'] = diagnostic?.blMeanWindU ?? null; values['bl-mean-wind-v'] = diagnostic?.blMeanWindV ?? null;
    for (const { layer, field, binding, supportsLiftFlags } of channels) {
      let value = binding ? at(frame.auxSurface?.[binding.source], i) : values[layer] ?? null;
      if (value !== null && binding) value *= binding.scale;
      const accepted = binding ? acceptDirectScalar(layer, value) : { value, invalid: false };
      if (accepted.invalid && getBit(mask.output, frame.activeIndices[i]!)) rejections[layer] = (rejections[layer] ?? 0) + 1;
      const stored = accepted.value;
      field.values[slot] = stored ?? NaN;
      field.flags[slot] = stored === null || !Number.isFinite(stored) ? STATUS_UNAVAILABLE : STATUS_VALID | (supportsLiftFlags ? support : 0);
    }
    return support;
  }
  /** Writes the neighbourhood layers once every column has been read. */
  function finish(): void {
    convergence?.finish((i, layer, value, status) => {
      const field = fields[layer], slot = slots![i]!;
      if (!field || slot < 0) return;
      field.values[slot] = value; field.flags[slot] = status;
    });
    const rating = fields['star-rating'], reason = fields['star-rating-reason'], level = fields['storm-level'];
    const rain = frame.precipitationMmPerHour, rainMissing = frame.missing.precipitation;
    stars?.pass.finish((i, result) => {
      const slot = slots![i]!;
      if (slot < 0) return;
      const code = starReasonCode(result);
      if (rating) {
        rating.values[slot] = result.stars ?? NaN;
        rating.flags[slot] = result.status === 'unavailable' ? STATUS_UNAVAILABLE : result.status === 'hazard' ? STATUS_NO_LIFT : STATUS_VALID;
      }
      if (reason) { reason.values[slot] = code ?? NaN; reason.flags[slot] = code === null ? STATUS_UNAVAILABLE : STATUS_VALID; }
      // No bolt until `storm` names one; a cell without rain data, or rainy with no CAPE near, has no level.
      if (level) { const known = rain !== undefined && !rainMissing?.[i] && rain[i]! >= 0; level.values[slot] = known ? 0 : NaN; level.flags[slot] = known ? STATUS_VALID : STATUS_UNAVAILABLE; }
    }, storm || level ? (i, bolt) => {
      if (storm && bolt > 0) storm[frame.activeIndices[i]!] = bolt;
      const slot = slots![i]!;
      if (level && slot >= 0) { level.values[slot] = bolt; if (Number.isNaN(bolt)) level.flags[slot] = STATUS_UNAVAILABLE; }
    } : undefined);
  }
  return { fields, write, finish, rejections };
}

interface NativeProfileReader {
  readonly byteLength: number;
  readRecord(index: number): Uint8Array;
  /** Reuse the checked active-index map; each reader owns its borrowed record. */
  forFrame(frame: NormalizedFrame): NativeProfileReader;
}

/** Stream complete native columns through one borrowed record and a reusable grid-to-active index. */
export function prepareNativeProfiles(frame: NormalizedFrame, coverage: SparseCoverage): NativeProfileReader {
  const { width, height, wrapLongitude } = frame.grid, activeCount = frame.activeIndices.length, cells = width * height;
  if (!Number.isSafeInteger(cells) || cells < 1 || cells > MAX_GRID_CELLS || coverage.width !== frame.grid.width
    || coverage.height !== frame.grid.height || coverage.wrapLongitude !== frame.grid.wrapLongitude) throw new RangeError('Invalid native profile grid');
  const ordinals = new Int32Array(cells).fill(-1);
  for (let i = 0; i < frame.activeIndices.length; i++) {
    const index = frame.activeIndices[i]!;
    if (index >= cells || (i > 0 && index <= frame.activeIndices[i - 1]!)) throw new RangeError('Invalid native profile active indices');
    ordinals[index] = i;
  }
  const forFrame = (next: NormalizedFrame): NativeProfileReader => {
    if (next.grid.width !== width || next.grid.height !== height || next.grid.wrapLongitude !== wrapLongitude
      || next.activeIndices.length !== activeCount || next.activeIndices.some((index, i) => index >= cells || ordinals[index] !== i)) {
      throw new RangeError('Native profile frame differs from the prepared index');
    }
    const record = new Uint8Array(profileRecordBytes(next.hgtM.length)), readColumn = columnReader(next);
    const scratch = Array.from({ length: next.hgtM.length }, (): { -readonly [Key in keyof ProfileLevelInput]: ProfileLevelInput[Key] } => ({
      pressureHpa: null, heightM: null, temperatureC: null, dewPointC: null, uWindMps: null, vWindMps: null, omegaPaS: null
    }));
    const profile = { modelTerrainM: null as number | null, surfacePressureHpa: null as number | null,
      status: 'unavailable' as 'valid' | 'unavailable', levels: [] as ProfileLevelInput[] };
    return {
      byteLength: ordinals.byteLength + record.byteLength, forFrame,
      readRecord(index: number): Uint8Array {
        if (!Number.isSafeInteger(index) || index < 0 || index >= cells || ordinals[index]! < 0) throw new RangeError('Native profile cell was not acquired');
        const count = readColumn.read(ordinals[index]!), input = readColumn.input;
        profile.modelTerrainM = number(input.terrainM); profile.surfacePressureHpa = input.surfacePressureHpa ?? null;
        profile.status = profile.modelTerrainM === null ? 'unavailable' : 'valid';
        let outCount = 0;
        let prevRawH = Number.NEGATIVE_INFINITY, prevQuantH = Number.NEGATIVE_INFINITY;
        let prevRawP = Number.POSITIVE_INFINITY, prevQuantP = Number.POSITIVE_INFINITY;
        for (let j = 0; j < count; j++) {
          const level = input.levels[j] as NativeLevel;
          let p = number(level.pressureHpa), h = number(level.heightM);
          const qP = p === null ? null : Math.round(p * 10);
          const qH = h === null ? null : Math.round(h);
          const subStepH = h !== null && h > prevRawH && qH! <= prevQuantH;
          const subStepP = p !== null && p < prevRawP && qP! >= prevQuantP;
          if ((subStepH && (p === null || p < prevRawP)) || (subStepP && h === null)) {
            continue;
          }
          if (h !== null && (h <= prevRawH || qH! <= prevQuantH)) h = null;
          if (p !== null && (p >= prevRawP || qP! >= prevQuantP)) p = null;
          if (h !== null) { prevRawH = h; prevQuantH = qH!; }
          if (p !== null) { prevRawP = p; prevQuantP = qP!; }
          const target = scratch[outCount++]!;
          target.pressureHpa = p; target.heightM = h; target.temperatureC = number(level.temperatureC);
          target.dewPointC = level.dewPointC ?? null; target.uWindMps = level.uMps ?? null; target.vWindMps = level.vMps ?? null; target.omegaPaS = level.omegaPaS;
          profile.levels[outCount - 1] = target;
        }
        profile.levels.length = outCount;
        writeProfileRecord(record, profile);
        return record;
      }
    };
  };
  return forFrame(frame);
}
