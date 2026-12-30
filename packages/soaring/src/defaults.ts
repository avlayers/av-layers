const LENSCHOW_SHAPE = 0.8;

/** Dry-column validation and Lenschow defaults shared with method descriptors. */
export const DEFAULT_SOARING_PARAMETERS = /* @__PURE__ */ Object.freeze({
  sinkRateMps: 1.2,
  minimumThermalVelocityMps: 0,
  lenschowScale: 4,
  lenschowShape: LENSCHOW_SHAPE,
  /** Height fraction of the profile's peak, 1/(4b): published so the descriptor states it. */
  lenschowPeakZeta: 1 / (4 * LENSCHOW_SHAPE),
  saturationRelativeTolerance: 1e-6,
  minimumSurfaceTemperatureC: -100,
  maximumSurfaceTemperatureC: 60,
  minimumSurfacePressureHpa: 100,
  maximumSurfacePressureHpa: 1100,
  minimumProfileTemperatureC: -120,
  maximumProfileTemperatureC: 60,
  maximumProfileGapM: 1000,
  crossingFloat32UnitRoundoff: 2 ** -24,
  crossingEpsilonMultiplier: 8,
  /** Root-solve iteration cap for `usableLiftDepthM`; the published key keeps its name so reader digests hold. */
  maximumBisectionIterations: 60
} as const);
