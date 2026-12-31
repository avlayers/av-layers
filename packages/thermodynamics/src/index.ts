/** Dry-air thermodynamic kernels. Inputs and outputs use the units in each name. */
import { CLOUD_PHASE_SPAN_C, GFS_PHASE_SPAN_C, BOLTON_LCL, BOUNDARY_LAYER, DEWPOINT_MIN_RH_PERCENT, POTENTIAL_TEMPERATURE_REFERENCE_HPA, THERMODYNAMIC_CONSTANTS } from './constants.js';
export { THERMODYNAMIC_CONSTANTS } from './constants.js';

const {
  saturationVaporPressureScaleHpa: SATURATION_SCALE_HPA,
  saturationExponent: SATURATION_EXPONENT,
  saturationTemperatureOffsetC: SATURATION_OFFSET_C,
  kelvinOffset: ZERO_CELSIUS_K,
  gravityMps2: GRAVITY_MPS2,
  dryAirGasConstantJkgK: DRY_AIR_GAS_CONSTANT,
  dryAirHeatCapacityJkgK: DRY_AIR_CP,
  waterDryAirMolarMassRatio: WATER_DRY_AIR_MOLAR_MASS_RATIO,
  pascalsPerHectopascal: PASCALS_PER_HECTOPASCAL,
  latentHeatVaporizationJkg: LATENT_HEAT_VAPORIZATION,
  dryLapseRateKperM: DRY_LAPSE_RATE_K_PER_M
} = THERMODYNAMIC_CONSTANTS;
const POISSON_EXPONENT_DRY_AIR = DRY_AIR_GAS_CONSTANT / DRY_AIR_CP;

export const kelvinToCelsius = (kelvin: number): number => kelvin - ZERO_CELSIUS_K;

/**
 * Potential temperature θ (K) from temperature T (K) and pressure P (hPa).
 */
export const potentialTemperatureK = (temperatureK: number, pressureHpa: number): number => {
  if (!Number.isFinite(temperatureK) || !Number.isFinite(pressureHpa) || pressureHpa <= 0) {
    return NaN;
  }
  return temperatureK * (POTENTIAL_TEMPERATURE_REFERENCE_HPA / pressureHpa) ** POISSON_EXPONENT_DRY_AIR;
};

/**
 * Virtual potential temperature θ_v (K) from temperature T (K), pressure P (hPa),
 * and water-vapor mixing ratio r (kg/kg).
 */
const virtualPotentialTemperatureK = (
  temperatureK: number,
  pressureHpa: number,
  mixingRatioKgKg = 0
): number => {
  const theta = potentialTemperatureK(temperatureK, pressureHpa);
  if (!Number.isFinite(theta)) {
    return NaN;
  }
  const r = Number.isFinite(mixingRatioKgKg) && mixingRatioKgKg > 0 ? mixingRatioKgKg : 0;
  return theta * (1 + BOUNDARY_LAYER.virtualTemperatureCoefficient * r);
};

/**
 * Bolton (1980) saturation vapor pressure e_s (hPa) over liquid water from temperature (°C),
 * using the shared thermodynamic constants.
 */
export const saturationVaporPressureHpa = (tempC: number): number => {
  if (!Number.isFinite(tempC)) {
    return NaN;
  }
  return (
    SATURATION_SCALE_HPA *
    Math.exp((SATURATION_EXPONENT * tempC) / (tempC + SATURATION_OFFSET_C))
  );
};

/** Murphy & Koop (2005), eq. 7, doi:10.1256/qj.04.94. Log pressure in Pa for temperature in K. */
const ICE_FIT = { intercept: 9.550426, inverseK: 5723.265, logK: 3.53068, linearK: 0.00728332 } as const;

/** Saturation over ice alone, hPa. The caller chooses where to switch to liquid water. */
export function overIceHpa(tempC: number): number {
  const tk = tempC + ZERO_CELSIUS_K;
  const lnPa = ICE_FIT.intercept - ICE_FIT.inverseK / tk + ICE_FIT.logK * Math.log(tk) - ICE_FIT.linearK * tk;
  return Math.exp(lnPa) / PASCALS_PER_HECTOPASCAL;
}

/**
 * Murphy & Koop (2005) saturation vapor pressure e_si (hPa) over hexagonal ice for T <= 0 °C,
 * joining liquid-water saturation continuously at 0 °C.
 */
const saturationVaporPressureIceHpa = (tempC: number): number => {
  if (!Number.isFinite(tempC)) return NaN;
  if (tempC >= 0) return saturationVaporPressureHpa(tempC);
  return tempC + ZERO_CELSIUS_K > 0 ? overIceHpa(tempC) : NaN;
};

/**
 * Mixed-phase saturation vapor pressure (hPa): pure liquid water at T >= 0 °C,
 * pure ice at T <= -23 °C, and quadratic mixed-phase ramp across -23 °C < T < 0 °C.
 */
const mixedPhaseSaturationVaporPressureHpa = (tempC: number): number => {
  if (!Number.isFinite(tempC)) return NaN;
  if (tempC >= 0) return saturationVaporPressureHpa(tempC);
  if (tempC <= -CLOUD_PHASE_SPAN_C) return saturationVaporPressureIceHpa(tempC);
  const liquidFraction = ((tempC + CLOUD_PHASE_SPAN_C) / CLOUD_PHASE_SPAN_C) ** 2;
  return (
    liquidFraction * saturationVaporPressureHpa(tempC) +
    (1 - liquidFraction) * saturationVaporPressureIceHpa(tempC)
  );
};

/** Relative humidity (%) over liquid water from temperature and dewpoint (°C). */
export function relativeHumidityFromTempAndDewpointPercent(temperatureC: number, dewPointC: number): number {
  return Math.max(0, Math.min(100, 100 * saturationVaporPressureHpa(dewPointC) / saturationVaporPressureHpa(temperatureC)));
}

/**
 * Phase-aware cloud relative humidity (%) comparing vapor pressure from Bolton dewpoint
 * against mixed-phase liquid/ice saturation at ambient temperature.
 */
export function effectiveCloudHumidityPercent(temperatureC: number, dewPointC: number): number {
  return Math.max(
    0,
    Math.min(100, (100 * saturationVaporPressureHpa(dewPointC)) / mixedPhaseSaturationVaporPressureHpa(temperatureC))
  );
}

/**
 * Saturation mixing ratio w_s (g/kg) from pressure (hPa) and temperature (°C),
 * using `1000 * WATER_DRY_AIR_MOLAR_MASS_RATIO` (622 g/kg).
 */
export const saturationMixingRatioGPerKg = (pressureHpa: number, tempC: number): number => {
  const es = saturationVaporPressureHpa(tempC);
  if (!Number.isFinite(es) || !Number.isFinite(pressureHpa) || pressureHpa <= es) {
    return NaN;
  }
  return (1000 * WATER_DRY_AIR_MOLAR_MASS_RATIO * es) / (pressureHpa - es);
};

/**
 * GFS v16 isobaric relative-humidity reference saturation vapor pressure (hPa):
 * pure liquid water at T >= 0 °C, pure ice at T <= -20 °C, and a linear ramp across -20 °C < T < 0 °C.
 */
export const gfsV16SaturationVaporPressureHpa = (tempC: number): number => {
  if (!Number.isFinite(tempC)) return NaN;
  if (tempC >= 0) return saturationVaporPressureHpa(tempC);
  if (tempC <= -GFS_PHASE_SPAN_C) return saturationVaporPressureIceHpa(tempC);
  const liquidWeight = (tempC + GFS_PHASE_SPAN_C) / GFS_PHASE_SPAN_C;
  return (
    liquidWeight * saturationVaporPressureHpa(tempC) +
    (1 - liquidWeight) * saturationVaporPressureIceHpa(tempC)
  );
};

const boltonDewpointFromVaporPressureC = (vaporPressureHpa: number): number => {
  if (!Number.isFinite(vaporPressureHpa) || vaporPressureHpa <= 0) return NaN;
  const lnRatio = Math.log(vaporPressureHpa / SATURATION_SCALE_HPA);
  return (SATURATION_OFFSET_C * lnRatio) / (SATURATION_EXPONENT - lnRatio);
};

const boltonDewpointFromEsAndRhC = (esHpa: number, rhPercent: number): number =>
  !Number.isFinite(esHpa) || esHpa <= 0 || !Number.isFinite(rhPercent) || rhPercent <= 0
    ? NaN
    : boltonDewpointFromVaporPressureC((esHpa * Math.min(100, Math.max(DEWPOINT_MIN_RH_PERCENT, rhPercent))) / 100);

/** Dewpoint temperature (°C) over liquid water from ambient temperature (°C) and liquid-reference RH (%). */
export const dewpointFromTempAndRhC = (tempC: number, rhPercent: number): number =>
  boltonDewpointFromEsAndRhC(saturationVaporPressureHpa(tempC), rhPercent);

/** Liquid-vapor-pressure Bolton dewpoint (°C) from ambient temperature (°C) and GFS v16 mixed-phase RH (%). */
export const dewpointFromGfsV16RhC = (tempC: number, rhPercent: number): number =>
  boltonDewpointFromEsAndRhC(gfsV16SaturationVaporPressureHpa(tempC), rhPercent);

/** Bolton parcel LCL above its origin, in metres AGL. */
export function boltonLclHeightMetersAgl(temperatureC: number, dewPointC: number): number {
  const temperatureK = temperatureC + ZERO_CELSIUS_K, dewPointK = dewPointC + ZERO_CELSIUS_K;
  if (!Number.isFinite(temperatureK) || !Number.isFinite(dewPointK) || temperatureK <= 0 || dewPointK <= 0) return NaN;
  if (dewPointC >= temperatureC) return 0;
  const lclK = 1 / (1 / (dewPointK - BOLTON_LCL.offsetK) + Math.log(temperatureK / dewPointK) / BOLTON_LCL.logScaleK) + BOLTON_LCL.offsetK;
  return Math.max(0, (temperatureK - lclK) / DRY_LAPSE_RATE_K_PER_M);
}

/** Water-vapor mixing ratio in kg/kg from dewpoint and ambient pressure. */
export function mixingRatioFromDewPointKgKg(dewPointC: number, pressureHpa: number): number {
  const e = saturationVaporPressureHpa(dewPointC);
  return Number.isFinite(e) && e >= 0 && Number.isFinite(pressureHpa) && pressureHpa > e
    ? WATER_DRY_AIR_MOLAR_MASS_RATIO * e / (pressureHpa - e) : NaN;
}

/** Specific humidity in kg/kg from dewpoint and ambient pressure. */
export function specificHumidityFromDewPointKgKg(dewPointC: number, pressureHpa: number): number {
  const mixingRatio = mixingRatioFromDewPointKgKg(dewPointC, pressureHpa);
  return Number.isFinite(mixingRatio) ? mixingRatio / (1 + mixingRatio) : NaN;
}

export function dewPointFromMixingRatioC(mixingRatioKgKg: number, pressureHpa: number): number {
  if (!Number.isFinite(mixingRatioKgKg) || mixingRatioKgKg <= 0 || !Number.isFinite(pressureHpa) || pressureHpa <= 0) return NaN;
  return boltonDewpointFromVaporPressureC(mixingRatioKgKg * pressureHpa / (WATER_DRY_AIR_MOLAR_MASS_RATIO + mixingRatioKgKg));
}

export function dewPointFromSpecificHumidityC(specificHumidityKgKg: number, pressureHpa: number): number {
  return Number.isFinite(specificHumidityKgKg) && specificHumidityKgKg > 0 && specificHumidityKgKg < 1
    ? dewPointFromMixingRatioC(specificHumidityKgKg / (1 - specificHumidityKgKg), pressureHpa) : NaN;
}

/** Virtual temperature in K from temperature in K and mixing ratio in kg/kg. */
export const virtualTemperatureK = (temperatureK: number, mixingRatioKgKg: number): number =>
  temperatureK * (1 + mixingRatioKgKg / WATER_DRY_AIR_MOLAR_MASS_RATIO) / (1 + mixingRatioKgKg);

/** Surface kinematic virtual heat flux from upward sensible and latent heat fluxes. */
export function virtualHeatFluxKmPerS(temperatureK: number, mixingRatioKgKg: number, pressureHpa: number,
  sensibleHeatFluxWm2: number, latentHeatFluxWm2: number): number {
  const delta = (1 - WATER_DRY_AIR_MOLAR_MASS_RATIO) / WATER_DRY_AIR_MOLAR_MASS_RATIO, q = mixingRatioKgKg / (1 + mixingRatioKgKg);
  const density = pressureHpa * PASCALS_PER_HECTOPASCAL / (DRY_AIR_GAS_CONSTANT * virtualTemperatureK(temperatureK, mixingRatioKgKg));
  return (1 + delta * q) * sensibleHeatFluxWm2 / (density * DRY_AIR_CP) + delta * temperatureK * latentHeatFluxWm2 / (density * LATENT_HEAT_VAPORIZATION);
}

const specificHumidityVirtualTemperatureK = (temperatureK: number, specificHumidityKgKg: number) =>
  temperatureK * (1 + (1 / WATER_DRY_AIR_MOLAR_MASS_RATIO - 1) * specificHumidityKgKg);

/** Upward geometric velocity in m/s from pressure velocity omega in Pa/s and optional specific humidity. */
export function geometricWFromOmegaMps(omegaPaS: number, pressureHpa: number, temperatureC: number, specificHumidityKgKg = 0): number {
  const temperatureK = temperatureC + ZERO_CELSIUS_K;
  if (!Number.isFinite(omegaPaS) || !Number.isFinite(pressureHpa) || !Number.isFinite(temperatureK) || pressureHpa <= 0 || temperatureK <= 0
      || !(specificHumidityKgKg >= 0 && specificHumidityKgKg < 1)) return NaN;
  return omegaPaS === 0 ? 0 : -omegaPaS * DRY_AIR_GAS_CONSTANT * specificHumidityVirtualTemperatureK(temperatureK, specificHumidityKgKg) /
    (pressureHpa * PASCALS_PER_HECTOPASCAL * GRAVITY_MPS2);
}

/** Hydrostatic pressure velocity in Pa/s from upward geometric velocity and specific humidity. */
export function omegaFromGeometricWPaS(wMps: number, pressureHpa: number, temperatureC: number, specificHumidityKgKg = 0): number {
  const temperatureK = temperatureC + ZERO_CELSIUS_K;
  if (!Number.isFinite(wMps) || !Number.isFinite(pressureHpa) || !Number.isFinite(temperatureK) || pressureHpa <= 0 || temperatureK <= 0
      || !(specificHumidityKgKg >= 0 && specificHumidityKgKg < 1)) return NaN;
  return wMps === 0 ? 0 : -wMps * pressureHpa * PASCALS_PER_HECTOPASCAL * GRAVITY_MPS2 /
    (DRY_AIR_GAS_CONSTANT * specificHumidityVirtualTemperatureK(temperatureK, specificHumidityKgKg));
}

/**
 * Boundary-layer depth in metres above terrain: the height where the bulk Richardson number,
 * referenced to the lowest level's virtual potential temperature, first reaches 0.25
 * (Seidel et al. 2012, doi:10.1029/2012JD018143). Levels ascend in MSL height from the lowest
 * model level. A column that stays below 0.25 returns its top level; invalid input returns NaN.
 */
export function bulkRichardsonBoundaryLayerHeightM(terrainM: number, levels: readonly {
  heightM: number; temperatureK: number; pressureHpa: number; specificHumidityKgKg: number; uMps: number; vMps: number;
}[]): number {
  let referenceM = NaN, referenceTheta = NaN, previousM = NaN, previousRi = 0;
  for (const level of levels) {
    const q = level.specificHumidityKgKg, mixingRatio = q >= 0 && q < 1 ? q / (1 - q) : NaN;
    const theta = virtualPotentialTemperatureK(level.temperatureK, level.pressureHpa, mixingRatio), shear = level.uMps ** 2 + level.vMps ** 2;
    if (!Number.isFinite(mixingRatio) || !Number.isFinite(theta) || !Number.isFinite(shear) || !(level.heightM > (Number.isNaN(previousM) ? terrainM : previousM))) return NaN;
    if (Number.isNaN(referenceM)) { referenceM = previousM = level.heightM; referenceTheta = theta; continue; }
    const ri = GRAVITY_MPS2 * (theta - referenceTheta) * (level.heightM - referenceM) / (referenceTheta * Math.max(shear, BOUNDARY_LAYER.minimumShearM2S2));
    if (ri >= BOUNDARY_LAYER.criticalBulkRichardson) {
      return previousM + (BOUNDARY_LAYER.criticalBulkRichardson - previousRi) / (ri - previousRi) * (level.heightM - previousM) - terrainM;
    }
    previousM = level.heightM; previousRi = ri;
  }
  return previousM - terrainM;
}
