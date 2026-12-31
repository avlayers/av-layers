/** Physical constants used by the dry-air kernels and published method descriptors. */
export const THERMODYNAMIC_CONSTANTS = Object.freeze({
  waterDryAirMolarMassRatio: 0.622,
  dryAirGasConstantJkgK: 287.05,
  dryAirHeatCapacityJkgK: 1004,
  latentHeatVaporizationJkg: 2501000,
  gravityMps2: 9.80665,
  kelvinOffset: 273.15,
  pascalsPerHectopascal: 100,
  /** Conventional rounded dry lapse rate; deliberately distinct from exact g/c_p. */
  dryLapseRateKperM: 0.0098,
  saturationVaporPressureScaleHpa: 6.112,
  saturationExponent: 17.67,
  saturationTemperatureOffsetC: 243.5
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
