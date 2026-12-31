// Each unit rounds once. Multiplying the per-metre double by 1000 can hide a marginal launch trigger.
const DRY_LAPSE_TENTHS_K_PER_KM = 98;
export const DRY_LAPSE_K_PER_KM = DRY_LAPSE_TENTHS_K_PER_KM / 10;

export const WATER_DRY_AIR_MOLAR_MASS_RATIO = 0.622;
export const DRY_AIR_GAS_CONSTANT = 287.05;
export const DRY_AIR_CP = 1004;
export const LATENT_HEAT_VAPORIZATION = 2501000;
export const GRAVITY_MPS2 = 9.80665;
export const ZERO_CELSIUS_K = 273.15;
export const PASCALS_PER_HECTOPASCAL = 100;
/** Conventional rounded dry lapse rate, distinct from exact g/c_p. */
export const DRY_LAPSE_RATE_K_PER_M = DRY_LAPSE_TENTHS_K_PER_KM / 10_000;
export const SATURATION_SCALE_HPA = 6.112;
export const SATURATION_EXPONENT = 17.67;
export const SATURATION_OFFSET_C = 243.5;

/** Physical constants used by the dry-air kernels and published method descriptors. */
export const THERMODYNAMIC_CONSTANTS = /* @__PURE__ */ Object.freeze({
  waterDryAirMolarMassRatio: WATER_DRY_AIR_MOLAR_MASS_RATIO,
  dryAirGasConstantJkgK: DRY_AIR_GAS_CONSTANT,
  dryAirHeatCapacityJkgK: DRY_AIR_CP,
  latentHeatVaporizationJkg: LATENT_HEAT_VAPORIZATION,
  gravityMps2: GRAVITY_MPS2,
  kelvinOffset: ZERO_CELSIUS_K,
  pascalsPerHectopascal: PASCALS_PER_HECTOPASCAL,
  dryLapseRateKperM: DRY_LAPSE_RATE_K_PER_M,
  saturationVaporPressureScaleHpa: SATURATION_SCALE_HPA,
  saturationExponent: SATURATION_EXPONENT,
  saturationTemperatureOffsetC: SATURATION_OFFSET_C
} as const);

/** Dry potential temperature and the native mixed parcel use the same reference pressure. */
export const POTENTIAL_TEMPERATURE_REFERENCE_HPA = 1000;
/** The original hourly conversion (6e6db5885) floors positive RH before taking the log. */
export const DEWPOINT_MIN_RH_PERCENT = 0.1;
/** Bolton (1980), eq. 15, as in Windgrams thermodynamics.ts (packages/forecast/provenance.json). */
export const BOLTON_LCL = /* @__PURE__ */ Object.freeze({ offsetK: 56, logScaleK: 800 } as const);
/** Seidel et al. (2012), doi:10.1029/2012JD018143. Keep the local calm-wind denominator floor. */
export const BOUNDARY_LAYER = /* @__PURE__ */ Object.freeze({
  criticalBulkRichardson: 0.25,
  minimumShearM2S2: 0.01,
  /** Rounded (1 / ε − 1) for the linear virtual-potential-temperature approximation. */
  virtualTemperatureCoefficient: 0.61
} as const);

/** ICAO standard troposphere. Keep these separate from the published parcel-method constants. */
export const ISA = {
  seaLevelHpa: 1013.25,
  seaLevelK: 288.15,
  lapseKPerM: 0.0065,
  pressureExponent: 5.25588,
  tropopauseM: 11_000
} as const;

/** Mixed-phase humidity (#144). The cloud blend is quadratic, GFS v16 uses a narrower linear blend. */
export const CLOUD_PHASE_SPAN_C = 23;
export const GFS_PHASE_SPAN_C = 20;
