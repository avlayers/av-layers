/** Validate a resolved dry column and calculate its convective and usable depths. */
import { mixingRatioFromDewPointKgKg, saturationVaporPressureHpa, virtualHeatFluxKmPerS, virtualTemperatureK } from '@av/thermodynamics';
import { THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics/constants';
import { DEFAULT_SOARING_PARAMETERS } from './parameters.js';
import { usableLiftDepthM } from './velocity.js';

const {
  waterDryAirMolarMassRatio: EPSILON,
  gravityMps2: G,
  kelvinOffset: KELVIN_OFFSET,
  dryLapseRateKperM: DRY_LAPSE_RATE
} = THERMODYNAMIC_CONSTANTS;
const {
  saturationRelativeTolerance: SATURATION_RELATIVE_TOLERANCE,
  minimumSurfaceTemperatureC: MIN_SURFACE_TEMPERATURE,
  maximumSurfaceTemperatureC: MAX_SURFACE_TEMPERATURE,
  minimumSurfacePressureHpa: MIN_SURFACE_PRESSURE,
  maximumSurfacePressureHpa: MAX_SURFACE_PRESSURE,
  minimumProfileTemperatureC: MIN_PROFILE_TEMPERATURE,
  maximumProfileTemperatureC: MAX_PROFILE_TEMPERATURE,
  maximumProfileGapM: MAX_PROFILE_GAP,
  crossingFloat32UnitRoundoff: CROSSING_FLOAT32_UNIT_ROUNDOFF,
  crossingEpsilonMultiplier: CROSSING_EPSILON_MULTIPLIER
} = DEFAULT_SOARING_PARAMETERS;

/**
 * A donor's share at `height`: none at `bridgeM` below its ground, rising linearly to all of it at its ground, so
 * donors enter the blend without a step. Where every supporting donor sits exactly at its bound, that limit is
 * their plain weights (`BRIDGE_BOUND`).
 */
const BRIDGE_BOUND = -1;
/** Bridge spans per donor: the blend curves through the taper, so straight knot spans stay within ~1% of the donor spread. */
const BRIDGE_SPANS = 10;
/** Solver limit exercised by reconstructed-profile.test.ts. Forecasts request a shorter bridge via TERRAIN_COLUMN_PARAMETERS. */
const MAX_BRIDGE_M = 1500;
const DONOR_WEIGHT_TOLERANCE = 1e-12;
/** Profile knots one donor adds: its levels, ground, bound, the bridge's interior knots and one spare. */
export const reconstructedKnotsPerDonor = (maxLevels: number): number => maxLevels + 2 + BRIDGE_SPANS;
function bridgeTaper(height: number, ground: number, bridgeM: number): number {
  if (height >= ground) return 1;
  if (height < ground - bridgeM) return 0;
  return height === ground - bridgeM ? BRIDGE_BOUND : 1 - (ground - height) / bridgeM;
}
/** Weights `weight` by `taper` (from `bridgeTaper`); `atBound` takes the plain weight of donors at their bound. */
const taperedWeight = (weight: number, taper: number, atBound: boolean): number => taper === BRIDGE_BOUND ? (atBound ? weight : 0) : weight * taper;

/**
 * The parcel excess (K) within which a level counts as neutral: the rounding the normalized Float32
 * Kelvin temperatures and MSL heights carry, or a few double-precision ulps. Native and strict lift
 * share it, so one neutral layer gets one answer.
 */
export function parcelExcessTolerance(surfaceTemperatureK: number, parcelTemperatureC: number, levelTemperatureC: number,
  terrainM: number, levelHeightM: number): number {
  const inputRounding = CROSSING_FLOAT32_UNIT_ROUNDOFF * (Math.abs(surfaceTemperatureK) + Math.abs(levelTemperatureC + KELVIN_OFFSET) +
    DRY_LAPSE_RATE * (Math.abs(terrainM) + Math.abs(levelHeightM)));
  return Math.max(inputRounding, Number.EPSILON * CROSSING_EPSILON_MULTIPLIER * Math.max(1, Math.abs(parcelTemperatureC), Math.abs(levelTemperatureC)));
}

export interface ColumnInput {
  terrainM: number;
  surfaceTemperatureC: number;
  surfaceEnvironmentTemperatureC?: number;
  surfacePressureHpa: number;
  humidity: { specificHumidityKgKg: number } | { dewPointC: number };
  sensibleHeatFluxWm2: number;
  latentHeatFluxWm2: number;
  levels: readonly { heightM: number; temperatureC: number }[];
}

export type DepthBranch =
  | 'parcel-crossing'
  | 'profile-top'
  | 'surface-stable'
  | 'non-convective'
  | 'unavailable';

/** Physical lift result; publication status bits belong to the forecast boundary. */
export type LiftResult =
  | {
      status: 'unavailable';
      branch: 'unavailable';
      usableDepthM: null;
      depthM: null;
      thermalVelocityMps: null;
    }
  | {
      status: 'valid' | 'no-lift';
      branch: Exclude<DepthBranch, 'unavailable'>;
      usableDepthM: number;
      depthM: number;
      thermalVelocityMps: number;
    };

function dewPointMixingRatioKgKg(dewPointC: number, pressureHpa: number): number | null {
  if (
    !Number.isFinite(dewPointC) ||
    dewPointC < MIN_SURFACE_TEMPERATURE ||
    dewPointC > MAX_SURFACE_TEMPERATURE ||
    !Number.isFinite(pressureHpa) ||
    pressureHpa <= 0
  ) {
    return null;
  }
  const ratio = mixingRatioFromDewPointKgKg(dewPointC, pressureHpa);
  return Number.isFinite(ratio) ? ratio : null;
}

const UNAVAILABLE_LIFT: LiftResult = {
  status: 'unavailable',
  usableDepthM: null,
  branch: 'unavailable',
  depthM: null,
  thermalVelocityMps: null
};

const NON_CONVECTIVE_LIFT: LiftResult = {
  status: 'no-lift',
  usableDepthM: 0,
  branch: 'non-convective',
  depthM: 0,
  thermalVelocityMps: 0
};

function validateSurfaceMixingRatio(input: Omit<ColumnInput, 'levels'>): number | null {
  const { terrainM, surfaceTemperatureC: t, surfacePressureHpa: p, sensibleHeatFluxWm2: sh, latentHeatFluxWm2: lh } = input;
  if (
    !Number.isFinite(terrainM) || !Number.isFinite(t) || !Number.isFinite(p) ||
    !Number.isFinite(sh) || !Number.isFinite(lh) ||
    t < MIN_SURFACE_TEMPERATURE || t > MAX_SURFACE_TEMPERATURE ||
    p < MIN_SURFACE_PRESSURE || p > MAX_SURFACE_PRESSURE ||
    (input.surfaceEnvironmentTemperatureC !== undefined &&
      (!Number.isFinite(input.surfaceEnvironmentTemperatureC) || input.surfaceEnvironmentTemperatureC <= -KELVIN_OFFSET)) ||
    !input.humidity
  ) {
    return null;
  }
  let r: number | null;
  if ('specificHumidityKgKg' in input.humidity) {
    const q = input.humidity.specificHumidityKgKg;
    r = Number.isFinite(q) && q >= 0 && q < 1 ? q / (1 - q) : null;
  } else {
    r = dewPointMixingRatioKgKg(input.humidity.dewPointC, p);
  }
  if (r === null || (p * r) / (EPSILON + r) > saturationVaporPressureHpa(t) * (1 + SATURATION_RELATIVE_TOLERANCE)) {
    return null;
  }
  return r;
}

export function deriveLift(input: ColumnInput, levelCount: number): LiftResult {
  const {
    terrainM,
    surfaceTemperatureC: t,
    surfacePressureHpa: p,
    sensibleHeatFluxWm2: sh,
    latentHeatFluxWm2: lh,
    levels
  } = input;
  if (!Array.isArray(levels) || !Number.isSafeInteger(levelCount) || levelCount < 0 || levelCount > levels.length) {
    throw new RangeError('Invalid active profile level count');
  }
  if (!levelCount) return { ...UNAVAILABLE_LIFT };
  const r = validateSurfaceMixingRatio(input);
  if (r === null) return { ...UNAVAILABLE_LIFT };
  let previousHeight = terrainM;
  for (let i = 0; i < levelCount; i++) {
    const height = levels[i]!.heightM;
    const temperature = levels[i]!.temperatureC;
    if (
      !Number.isFinite(height) ||
      !Number.isFinite(temperature) ||
      temperature < MIN_PROFILE_TEMPERATURE || temperature > MAX_PROFILE_TEMPERATURE ||
      height <= previousHeight ||
      height - previousHeight > MAX_PROFILE_GAP
    ) {
      return { ...UNAVAILABLE_LIFT };
    }
    previousHeight = height;
  }
  const tk = t + KELVIN_OFFSET, tv = virtualTemperatureK(tk, r), virtualFlux = virtualHeatFluxKmPerS(tk, r, p, sh, lh);
  if (virtualFlux <= 0) return { ...NON_CONVECTIVE_LIFT };

  let depth = levels[levelCount - 1]!.heightM - terrainM;
  let branch: Exclude<DepthBranch, 'unavailable' | 'non-convective'> = 'profile-top';
  const groundEnvironment = input.surfaceEnvironmentTemperatureC;
  const groundExcess = groundEnvironment === undefined ? undefined : t - groundEnvironment;
  const groundTolerance = groundEnvironment === undefined ? 0
    : parcelExcessTolerance(tk, t, groundEnvironment, terrainM, terrainM);
  if (groundExcess !== undefined && groundExcess < -groundTolerance) {
    depth = 0;
    branch = 'surface-stable';
  }
  for (let i = 0; branch !== 'surface-stable' && i < levelCount; i++) {
    const levelHeight = levels[i]!.heightM;
    const levelTemperature = levels[i]!.temperatureC;
    const height = levelHeight - terrainM;
    const parcelTemperature = t - DRY_LAPSE_RATE * height;
    const excess = parcelTemperature - levelTemperature;
    const eps = parcelExcessTolerance(tk, parcelTemperature, levelTemperature, terrainM, levelHeight);
    if (excess >= -eps) {
      continue;
    }
    if (i === 0) {
      const lapse = levelCount > 1 && levels[1]!.heightM > levelHeight
        ? (levelTemperature - levels[1]!.temperatureC) / (levels[1]!.heightM - levelHeight)
        : DRY_LAPSE_RATE;
      const surfaceExcess = groundExcess ?? t - (levelTemperature + Math.max(0, Math.min(DRY_LAPSE_RATE, lapse)) * height);
      if (surfaceExcess <= eps) {
        depth = 0;
        branch = 'surface-stable';
      } else {
        depth = height * surfaceExcess / (surfaceExcess - excess);
        branch = 'parcel-crossing';
      }
    } else {
      const prevHeight = levels[i - 1]!.heightM - terrainM;
      const prevExcess = t - DRY_LAPSE_RATE * prevHeight - levels[i - 1]!.temperatureC;
      depth =
        prevHeight +
        ((height - prevHeight) * Math.max(0, prevExcess)) / (Math.max(0, prevExcess) - excess);
      branch = 'parcel-crossing';
    }
    break;
  }
  const velocity = Math.cbrt((G * depth * virtualFlux) / tv);
  const usable = usableLiftDepthM(depth, velocity);
  return {
    status: usable === null ? 'no-lift' : 'valid',
    usableDepthM: usable ?? 0,
    branch,
    depthM: depth,
    thermalVelocityMps: velocity
  };
}

export class ReconstructedProfileWorkspace {
  readonly byteLength: number;
  readonly #heights: Float64Array;
  readonly #temperatures: Float64Array;
  readonly #grounds: Float64Array;
  readonly #groundEnvironments: Float64Array;
  readonly #lowestLapses: Float64Array;
  readonly #surfaceExcesses: Float64Array;
  readonly #counts: Uint32Array;
  readonly #knots: Float64Array;
  readonly #knotTemperatures: Float64Array;
  readonly #knotSupport: Uint8Array;
  readonly #knotOrigin: Uint8Array;
  readonly #knotIndices: Uint8Array;
  readonly #knotSlots: Uint32Array;
  readonly #activeSlots: Uint32Array;
  readonly #activeWeights: Float64Array;
  readonly #cursors: Int32Array;
  readonly #mergeEnd: Int32Array;
  readonly #mergeHeight: Float64Array;
  readonly #maxLevels: number;
  #ready = false;
  #ground = NaN;
  #top = NaN;
  #groundEnvironment = NaN;
  #surfaceGroundEnvironment = NaN;
  #referenceGround = NaN;
  #groundWeightSum = 0;
  #groundAtBound = false;
  #bridgeBound = NaN;
  #bridgeUsed = false;
  #maximumBelowGroundDepth = NaN;
  #failure: 'unsupportedHeight' | 'belowGroundBridgeExceeded' | null = null;
  #activeCount = 0;
  #knotSlotCount = 0;
  #knotBridge = NaN;
  #knotCount = 0;
  #knotBuildCount = 0;

  constructor(donorCount: number, maxLevels: number) {
    if (!Number.isSafeInteger(donorCount) || donorCount < 0 || !Number.isSafeInteger(maxLevels) || maxLevels < 1 ||
        !Number.isSafeInteger(donorCount * maxLevels)) throw new RangeError('Invalid reconstructed profile capacity');
    this.#maxLevels = maxLevels;
    this.#heights = new Float64Array(donorCount * maxLevels);
    this.#temperatures = new Float64Array(donorCount * maxLevels);
    this.#grounds = new Float64Array(donorCount);
    this.#groundEnvironments = new Float64Array(donorCount);
    this.#lowestLapses = new Float64Array(donorCount);
    this.#surfaceExcesses = new Float64Array(donorCount);
    this.#counts = new Uint32Array(donorCount);
    this.#knots = new Float64Array(4 * reconstructedKnotsPerDonor(maxLevels));
    this.#knotTemperatures = new Float64Array(this.#knots.length * 4);
    this.#knotSupport = new Uint8Array(this.#knots.length);
    this.#knotOrigin = new Uint8Array(this.#knots.length);
    this.#knotIndices = new Uint8Array(4);
    this.#knotSlots = new Uint32Array(4);
    this.#activeSlots = new Uint32Array(4);
    this.#activeWeights = new Float64Array(4);
    this.#cursors = new Int32Array(4);
    this.#mergeEnd = new Int32Array(4);
    this.#mergeHeight = new Float64Array(4);
    this.byteLength = this.#heights.byteLength + this.#temperatures.byteLength + this.#grounds.byteLength +
      this.#groundEnvironments.byteLength + this.#lowestLapses.byteLength + this.#surfaceExcesses.byteLength +
      this.#counts.byteLength + this.#knots.byteLength + this.#knotTemperatures.byteLength + this.#knotSupport.byteLength +
      this.#knotOrigin.byteLength + this.#knotIndices.byteLength + this.#knotSlots.byteLength +
      this.#activeSlots.byteLength + this.#activeWeights.byteLength + this.#cursors.byteLength +
      this.#mergeEnd.byteLength + this.#mergeHeight.byteLength;
  }

  get referenceTerrainM(): number { return this.#referenceGround; }
  get environmentAtGroundC(): number { return this.#groundEnvironment; }
  get surfaceEnvironmentAtGroundC(): number { return this.#surfaceGroundEnvironment; }
  donorGroundEnvironmentC(slot: number): number { return this.#groundEnvironments[slot]!; }
  donorSurfaceExcessC(slot: number): number { return this.#surfaceExcesses[slot]!; }
  groundEnvironmentWeight(slot: number, weight: number): number {
    return taperedWeight(weight, bridgeTaper(this.#ground, this.#grounds[slot]!, this.#bridgeBound), this.#groundAtBound) / this.#groundWeightSum;
  }
  get bridgeUsed(): boolean { return this.#bridgeUsed; }
  get knotBuildCount(): number { return this.#knotBuildCount; }
  get maximumBelowGroundDepthM(): number { return this.#maximumBelowGroundDepth; }
  get failure(): 'unsupportedHeight' | 'belowGroundBridgeExceeded' | null { return this.#failure; }

  reset(): void {
    this.#counts.fill(0);
    this.#knotSlotCount = 0;
    this.#ready = false;
    this.#maximumBelowGroundDepth = NaN;
  }

  admit(slot: number, input: ColumnInput, count: number): boolean {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= this.#counts.length || !Number.isSafeInteger(count) || count < 0 || count > this.#maxLevels) {
      throw new RangeError('Invalid donor slot or level count');
    }
    this.#ready = false;
    this.#counts[slot] = 0;
    this.#knotSlotCount = 0;
    const levels = input.levels;
    if (!Array.isArray(levels) || count > levels.length) throw new RangeError('Invalid active profile level count');
    const base = slot * this.#maxLevels;
    for (let i = 0; i < count; i++) {
      const level = levels[i]!;
      this.#heights[base + i] = level.heightM;
      this.#temperatures[base + i] = level.temperatureC;
    }
    if (!count || validateSurfaceMixingRatio(input) === null) return false;
    let previousHeight = input.terrainM;
    for (let i = 0; i < count; i++) {
      const height = this.#heights[base + i]!;
      const temperature = this.#temperatures[base + i]!;
      if (
        !Number.isFinite(height) || !Number.isFinite(temperature) ||
        temperature < MIN_PROFILE_TEMPERATURE || temperature > MAX_PROFILE_TEMPERATURE ||
        height <= previousHeight || height - previousHeight > MAX_PROFILE_GAP
      ) {
        return false;
      }
      previousHeight = height;
    }
    this.#grounds[slot] = input.terrainM;
    const lapse = count > 1 ? Math.max(0, Math.min(DRY_LAPSE_RATE,
      (this.#temperatures[base]! - this.#temperatures[base + 1]!) / (this.#heights[base + 1]! - this.#heights[base]!))) : DRY_LAPSE_RATE;
    this.#lowestLapses[slot] = lapse;
    this.#groundEnvironments[slot] = this.#temperatures[base]! + lapse * (this.#heights[base]! - input.terrainM);
    this.#surfaceExcesses[slot] = input.surfaceTemperatureC - this.#groundEnvironments[slot]!;
    this.#counts[slot] = count;
    return true;
  }

  /** Donor temperature at `height`: dry-adiabatic over `belowGroundDz` below ground, the lowest lapse to the first level, then linear. */
  #donorTemperatureC(slot: number, height: number, belowGroundDz: number): number {
    const base = slot * this.#maxLevels, n = this.#counts[slot]!, ground = this.#grounds[slot]!;
    const first = this.#heights[base]!, t = this.#temperatures[base]!, lapse = this.#lowestLapses[slot]!;
    if (height < ground) return t + lapse * (first - ground) + DRY_LAPSE_RATE * belowGroundDz;
    if (height <= first) return t + lapse * (first - height);
    let j = 1;
    while (j < n && this.#heights[base + j]! < height) j++;
    const lower = this.#heights[base + j - 1]!, upper = this.#heights[base + j]!;
    return this.#temperatures[base + j - 1]! + (height - lower) / (upper - lower) * (this.#temperatures[base + j]! - this.#temperatures[base + j - 1]!);
  }

  #donorKnotHeight(slot: number, ground: number, bridgeM: number, index: number): number {
    if (index < BRIDGE_SPANS) return ground - bridgeM * (BRIDGE_SPANS - index) / BRIDGE_SPANS;
    if (index === BRIDGE_SPANS) return ground;
    return this.#heights[slot * this.#maxLevels + index - BRIDGE_SPANS - 1]!;
  }

  #ensureKnots(): number {
    const count = this.#activeCount, bridgeM = this.#bridgeBound;
    let cached = this.#knotBridge === bridgeM && this.#knotSlotCount >= count;
    let activeMask = 0;
    if (cached) {
      for (let i = 0; i < count; i++) {
        const slot = this.#activeSlots[i]!;
        let position = -1;
        for (let p = 0; p < this.#knotSlotCount; p++) {
          if (this.#knotSlots[p] === slot) { position = p; break; }
        }
        if (position < 0) { cached = false; break; }
        this.#knotIndices[i] = position;
        activeMask |= 1 << position;
      }
    }
    if (cached) return activeMask;
    this.#knotBuildCount++;
    this.#knotBridge = bridgeM;
    this.#knotSlotCount = count;
    const start = bridgeM === 0 ? BRIDGE_SPANS : 0;
    for (let i = 0; i < count; i++) {
      const slot = this.#activeSlots[i]!;
      this.#knotSlots[i] = slot;
      this.#knotIndices[i] = i;
      this.#cursors[i] = start;
      this.#mergeEnd[i] = BRIDGE_SPANS + 1 + this.#counts[slot]!;
      this.#mergeHeight[i] = this.#donorKnotHeight(slot, this.#grounds[slot]!, bridgeM, start);
    }
    let k = 0;
    for (;;) {
      let minHeight = Infinity;
      for (let i = 0; i < count; i++) {
        if (this.#cursors[i]! < this.#mergeEnd[i]! && this.#mergeHeight[i]! < minHeight) {
          minHeight = this.#mergeHeight[i]!;
        }
      }
      if (minHeight === Infinity) break;
      let origin = 0;
      for (let i = 0; i < count; i++) {
        let pos = this.#cursors[i]!;
        const end = this.#mergeEnd[i]!;
        if (pos < end && this.#mergeHeight[i] === minHeight) {
          origin |= 1 << i;
          const slot = this.#activeSlots[i]!, ground = this.#grounds[slot]!;
          do {
            pos++;
            if (pos >= end) break;
            this.#mergeHeight[i] = this.#donorKnotHeight(slot, ground, bridgeM, pos);
          } while (this.#mergeHeight[i] === minHeight);
          this.#cursors[i] = pos;
        }
      }
      this.#knots[k] = minHeight;
      this.#knotOrigin[k] = origin;
      this.#knotSupport[k] = 0;
      k++;
    }
    this.#knotCount = k;
    return (1 << count) - 1;
  }

  reconstruct(slots: Uint32Array, weights: Float64Array, offset: number, count: number,
    terrainM: number, bridgeM: number): boolean {
    this.#ready = false;
    this.#failure = null;
    this.#bridgeUsed = false;
    this.#maximumBelowGroundDepth = NaN;
    this.#surfaceGroundEnvironment = NaN;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) || count < 1 || count > 4 ||
        offset + count > slots.length || offset + count > weights.length || !Number.isFinite(terrainM) ||
        !Number.isFinite(bridgeM) || bridgeM < 0 || bridgeM > MAX_BRIDGE_M) return false;
    let top = Infinity, h0 = 0, weightSum = 0, maximumDepth = 0;
    for (let i = 0; i < count; i++) {
      const slot = slots[offset + i]!, weight = weights[offset + i]!, n = this.#counts[slot] ?? 0;
      if (!n || !Number.isFinite(weight) || weight <= 0) return false;
      const ground = this.#grounds[slot]!;
      weightSum += weight;
      h0 += weight * ground;
      top = Math.min(top, this.#heights[slot * this.#maxLevels + n - 1]!);
      maximumDepth = Math.max(maximumDepth, ground - terrainM);
    }
    this.#maximumBelowGroundDepth = maximumDepth;
    if (Math.abs(weightSum - 1) > DONOR_WEIGHT_TOLERANCE || terrainM >= top) {
      this.#failure = 'unsupportedHeight';
      return false;
    }
    const groundEnvironment = this.#environment(slots, weights, offset, count, terrainM, bridgeM, false);
    if (!Number.isFinite(groundEnvironment)) return false;
    const surfaceGroundEnvironment = this.#environment(slots, weights, offset, count, terrainM, bridgeM, true);
    for (let i = 0; i < count; i++) {
      this.#activeSlots[i] = slots[offset + i]!;
      this.#activeWeights[i] = weights[offset + i]!;
    }
    this.#activeCount = count;
    this.#ground = terrainM;
    this.#top = top;
    this.#bridgeBound = bridgeM;
    this.#referenceGround = h0;
    this.#groundEnvironment = groundEnvironment;
    this.#surfaceGroundEnvironment = surfaceGroundEnvironment;
    this.#ready = true;
    return true;
  }

  /** Donor-weighted environment temperature at the terrain, retried at the bridge bound when no donor supports it. */
  #environment(slots: Uint32Array, weights: Float64Array, offset: number, count: number, terrainM: number, bridgeM: number,
    dampBelowGround: boolean, atBound = false): number {
    let value = 0, supportedWeight = 0;
    for (let i = 0; i < count; i++) {
      const slot = slots[offset + i]!, ground = this.#grounds[slot]!;
      const weight = taperedWeight(weights[offset + i]!, bridgeTaper(terrainM, ground, bridgeM), atBound);
      if (!(weight > 0)) continue;
      if (terrainM > this.#heights[slot * this.#maxLevels + this.#counts[slot]! - 1]!) { this.#failure = 'unsupportedHeight'; return NaN; }
      const dz = ground - terrainM;
      if (terrainM < ground) this.#bridgeUsed = true;
      const temperature = this.#donorTemperatureC(slot, terrainM, dampBelowGround && bridgeM > 0 ? dz / (1 + dz / (0.5 * bridgeM)) : dz);
      value += weight * temperature;
      supportedWeight += weight;
    }
    if (supportedWeight === 0) {
      return atBound ? (this.#failure = 'belowGroundBridgeExceeded', NaN) : this.#environment(slots, weights, offset, count, terrainM, bridgeM, dampBelowGround, true);
    }
    value /= supportedWeight;
    this.#groundWeightSum = supportedWeight;
    this.#groundAtBound = atBound;
    if (!Number.isFinite(value) || value <= -KELVIN_OFFSET) { this.#failure = 'unsupportedHeight'; return NaN; }
    return value;
  }

  solve(input: Omit<ColumnInput, 'levels' | 'surfaceEnvironmentTemperatureC' | 'terrainM'>): LiftResult {
    if (!this.#ready) throw new Error('No reconstructed profile');
    const terrainM = this.#ground;
    const groundEnvironment = this.#groundEnvironment;
    const t = input.surfaceTemperatureC;
    const p = input.surfacePressureHpa;
    const sh = input.sensibleHeatFluxWm2;
    const lh = input.latentHeatFluxWm2;
    const r = validateSurfaceMixingRatio({ ...input, terrainM, surfaceEnvironmentTemperatureC: groundEnvironment });
    if (r === null) return { ...UNAVAILABLE_LIFT };
    const tk = t + KELVIN_OFFSET, tv = virtualTemperatureK(tk, r), virtualFlux = virtualHeatFluxKmPerS(tk, r, p, sh, lh);
    if (virtualFlux <= 0) return { ...NON_CONVECTIVE_LIFT };

    const groundExcess = t - groundEnvironment;
    const groundTolerance = parcelExcessTolerance(tk, t, groundEnvironment, terrainM, terrainM);
    if (groundExcess < -groundTolerance) {
      return { status: 'no-lift', usableDepthM: 0, branch: 'surface-stable', depthM: 0, thermalVelocityMps: 0 };
    }

    const activeMask = this.#ensureKnots();
    const count = this.#activeCount, bridgeM = this.#bridgeBound, top = this.#top;
    for (let i = 0; i < count; i++) this.#cursors[i] = 1;
    let lo = 0, hi = this.#knotCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.#knots[mid]! <= terrainM) lo = mid + 1; else hi = mid;
    }

    let depth = 0, lastHeight = 0, prevHeight = 0, prevExcess = 0, visited = 0;
    let branch: Exclude<DepthBranch, 'unavailable' | 'non-convective'> = 'profile-top';
    for (let k = lo; k < this.#knotCount; k++) {
      const levelHeight = this.#knots[k]!;
      if (!(this.#knotOrigin[k]! & activeMask)) continue;
      if (levelHeight > top) break;
      let support = this.#knotSupport[k]!;
      let value = 0, supportedWeight = 0;
      for (let i = 0; i < count; i++) {
        const slot = this.#activeSlots[i]!, ground = this.#grounds[slot]!;
        let weight: number;
        if (levelHeight >= ground) {
          weight = this.#activeWeights[i]!;
        } else if (levelHeight <= ground - bridgeM) {
          continue;
        } else {
          weight = this.#activeWeights[i]! * (1 - (ground - levelHeight) / bridgeM);
          if (!(weight > 0)) continue;
        }
        const position = this.#knotIndices[i]!;
        const computedBit = 16 << position;
        const supportBit = 1 << position;
        let donorTemp: number;
        if (support & computedBit) {
          if (!(support & supportBit)) continue;
          donorTemp = this.#knotTemperatures[k * 4 + position]!;
        } else {
          const base = slot * this.#maxLevels, n = this.#counts[slot]!;
          support |= computedBit;
          if (levelHeight < ground - bridgeM || levelHeight > this.#heights[base + n - 1]!) {
            this.#knotSupport[k] = support;
            continue;
          }
          const first = this.#heights[base]!, t0 = this.#temperatures[base]!, lapse = this.#lowestLapses[slot]!;
          if (levelHeight < ground) {
            donorTemp = t0 + lapse * (first - ground) + DRY_LAPSE_RATE * (ground - levelHeight);
          } else if (levelHeight <= first) {
            donorTemp = t0 + lapse * (first - levelHeight);
          } else {
            let j = this.#cursors[i]!;
            while (j < n && this.#heights[base + j]! < levelHeight) j++;
            this.#cursors[i] = j;
            const lower = this.#heights[base + j - 1]!, upper = this.#heights[base + j]!;
            donorTemp = this.#temperatures[base + j - 1]! + (levelHeight - lower) / (upper - lower) * (this.#temperatures[base + j]! - this.#temperatures[base + j - 1]!);
          }
          this.#knotTemperatures[k * 4 + position] = donorTemp;
          support |= supportBit;
          this.#knotSupport[k] = support;
        }
        if (levelHeight < ground) this.#bridgeUsed = true;
        value += weight * donorTemp;
        supportedWeight += weight;
      }
      if (supportedWeight === 0) return { ...UNAVAILABLE_LIFT };
      const levelTemperature = value / supportedWeight;
      if (!Number.isFinite(levelTemperature) || levelTemperature <= -KELVIN_OFFSET) return { ...UNAVAILABLE_LIFT };

      const height = levelHeight - terrainM;
      const parcelTemperature = t - DRY_LAPSE_RATE * height;
      const excess = parcelTemperature - levelTemperature;
      const eps = parcelExcessTolerance(tk, parcelTemperature, levelTemperature, terrainM, levelHeight);
      if (excess < -eps) {
        if (visited === 0) {
          if (groundExcess <= eps) {
            depth = 0;
            branch = 'surface-stable';
          } else {
            depth = height * groundExcess / (groundExcess - excess);
            branch = 'parcel-crossing';
          }
        } else {
          const prevPos = Math.max(0, prevExcess);
          depth = prevHeight + ((height - prevHeight) * prevPos) / (prevPos - excess);
          branch = 'parcel-crossing';
        }
        break;
      }
      prevHeight = height;
      prevExcess = excess;
      lastHeight = height;
      visited++;
    }
    if (branch === 'profile-top') {
      if (visited === 0) return { ...UNAVAILABLE_LIFT };
      depth = lastHeight;
    }
    const velocity = Math.cbrt((G * depth * virtualFlux) / tv);
    const usable = usableLiftDepthM(depth, velocity);
    return {
      status: usable === null ? 'no-lift' : 'valid',
      usableDepthM: usable ?? 0,
      branch,
      depthM: depth,
      thermalVelocityMps: velocity
    };
  }
}
