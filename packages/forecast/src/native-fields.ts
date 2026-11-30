/** Map native arrays to sparse point channels and fixed-width profile records. */
import {
  getBit, MAX_GRID_CELLS, sparseCoverageLookup, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, acceptDirectScalar, isNativeThermalLayer,
  SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, SUPPORT_CLOUD_CAPPED,
  type CoverageMask, type LayerId, type SparseCoverage
} from '@av/contracts';
import { deriveNativeColumnDiagnostics, type NativeDiagnosticInput, type NativeDiagnosticLevel } from '@av/soaring';
import { dewpointFromGfsV16RhC, dewPointFromSpecificHumidityC, dewpointFromTempAndRhC } from '@av/thermodynamics';
import { directSurfaceBinding } from './direct-scalars.js';
import type { AuxField, AuxSurfaceId, NormalizedFrame } from './inputs.js';
import type { GridField } from './sampler.js';
import { profileRecordBytes, writeProfileRecord, type ProfileLevelInput } from './profile-pack.js';
import { readSurfaceSpecificHumidityKgKg } from './column-input.js';
import { CONVERGENCE_LAYERS, convergencePass, type ConvergenceLayer } from './convergence.js';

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
    const pressure = read(frame.surfacePressurePa, frame.missing.surfacePressure, i) / 100;
    const temperature = read(frame.temp2mK, frame.missing.temp2m, i) - 273.15;
    const aux = (id: AuxSurfaceId) => at(frame.auxSurface?.[id], i);
    const dewpoint = dewPointFromSpecificHumidityC(readSurfaceSpecificHumidityKgKg(frame, i), pressure);
    input.terrainM = terrain; input.surfaceTemperatureC = temperature; input.surfaceDewPointC = number(dewpoint); input.surfacePressureHpa = number(pressure);
    input.sensibleHeatFluxWm2 = number(read(frame.sensibleHeatFluxWm2, frame.missing.sensibleHeatFlux, i));
    input.latentHeatFluxWm2 = number(read(frame.latentHeatFluxWm2, frame.missing.latentHeatFlux, i));
    input.pblHeightM = aux('pblHeightM'); input.wind10mU = aux('u10mMps'); input.wind10mV = aux('v10mMps');
    let count = 0;
    for (let j = 0; includeLevels && j < maxLevels; j++) {
      const p = frame.pressurePa ? read(frame.pressurePa[j]!, frame.missing.pressure![j]!, i) / 100 : frame.pressureLevelsHpa![j]!;
      const height = read(frame.hgtM[j]!, frame.missing.hgt[j]!, i);
      if ((Number.isFinite(p) && p >= pressure) || (Number.isFinite(height) && height <= terrain)) continue;
      const t = read(frame.tempK[j]!, frame.missing.temp[j]!, i) - 273.15;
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

export function prepareNativeFields(frame: NormalizedFrame, mask: CoverageMask, layers: readonly LayerId[], coverage?: SparseCoverage) {
  const size = coverage ? coverage.offsets[coverage.offsets.length - 1]! : mask.grid.width * mask.grid.height;
  const fields: Partial<Record<LayerId, GridField>> = {};
  const rejections: Partial<Record<LayerId, number>> = {};
  const isConvergence = (layer: LayerId): layer is ConvergenceLayer => (CONVERGENCE_LAYERS as readonly LayerId[]).includes(layer);
  const channels = layers.map(layer => {
    const field = { values: new Float32Array(size).fill(NaN), flags: new Uint8Array(size).fill(STATUS_OUTSIDE), ...(coverage ? { coverage } : {}) };
    fields[layer] = field;
    return { layer, field, binding: directSurfaceBinding(layer), supportsLiftFlags: isNativeThermalLayer(layer) };
  }).filter(channel => !isConvergence(channel.layer));
  const convergence = layers.some(isConvergence) ? convergencePass(frame) : undefined;
  const wantsColumn = !!convergence || layers.some(layer => ['thermal-velocity', 'thermal-top-msl', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'].includes(layer));
  const readColumn = columnReader(frame, wantsColumn);
  const values: Partial<Record<LayerId, number | null>> = {};
  const slotOf = (i: number): number | undefined => {
    const index = frame.activeIndices[i]!;
    return coverage ? sparseCoverageLookup(coverage, index % mask.grid.width, Math.floor(index / mask.grid.width))?.offset : index;
  };
  function write(i: number, daylight: boolean) {
    const slot = slotOf(i);
    if (slot === undefined) return;
    const count = readColumn.read(i), input = readColumn.input;
    input.daylight = daylight;
    const diagnostic = wantsColumn ? deriveNativeColumnDiagnostics(input, count) : undefined;
    convergence?.column(i, { terrainM: input.terrainM, surfacePressureHpa: input.surfacePressureHpa, levels: levels(input), count, daylight,
      blMeanWindU: diagnostic?.blMeanWindU, blMeanWindV: diagnostic?.blMeanWindV });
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
      const field = fields[layer], slot = slotOf(i);
      if (!field || slot === undefined) return;
      field.values[slot] = value; field.flags[slot] = status;
    });
  }
  return { fields, write, finish, rejections };
}

const levels = (input: NativeDiagnosticInput) => input.levels as readonly NativeLevel[];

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
