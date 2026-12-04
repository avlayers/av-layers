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
