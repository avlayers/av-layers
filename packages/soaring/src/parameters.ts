import {
  CLEAR_GALE_KMH, EXTREME_ALOFT_KMH, GALE_KMH, GUST_HAZARD_KMH, MIXED_LAYER_CAPE_FACTOR, MOUNTAIN_GALE_REDUCTION_KMH,
  PARAMETERISED_CAPE_JKG, PARAMETERISED_TWO_STAR_MM_H, RAIN_HAZARD_MM_H, RESOLVING_CAPE_JKG,
  RESOLVING_TWO_STAR_MM_H, STORM_BOLT_RAIN_MM_H, STORM_DILATION_RADIUS_M, STORM_RING_RADIUS_M
} from './thresholds.js';
import { LENSCHOW_SCALE, LENSCHOW_SHAPE, LENSCHOW_PEAK_ZETA, MAX_ROOT_ITERATIONS, SINK_RATE_MPS } from './velocity.js';
export * from './thresholds.js';
export { STORED_STEPS_PER_STAR } from './scales.js';

/** Dry-column validation and Lenschow defaults shared with method descriptors. */
export const DEFAULT_SOARING_PARAMETERS = /* @__PURE__ */ Object.freeze({
  sinkRateMps: SINK_RATE_MPS,
  minimumThermalVelocityMps: 0,
  lenschowScale: LENSCHOW_SCALE,
  lenschowShape: LENSCHOW_SHAPE,
  /** Height fraction of the profile's peak, 1/(4b): published so the descriptor states it. */
  lenschowPeakZeta: LENSCHOW_PEAK_ZETA,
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
  maximumBisectionIterations: MAX_ROOT_ITERATIONS
} as const);

const OVERDEVELOPMENT_RH_PERCENT = 85;

/** Native Windgrams V2 closures; source moments belong to one normalized frame. */
export const NATIVE_DIAGNOSTIC_PARAMETERS = /* @__PURE__ */ Object.freeze({
  minimumLevelAglM: 20,
  minimumThermalLevels: 3,
  /** Windgrams parcel-depth.ts, pinned in packages/forecast/provenance.json. */
  shallowLatentHeatCoefficient: 245268e-9,
  shallowTemperaturePerFlux: 0.012,
  maximumShallowTemperatureC: 1.5,
  mixedLayerPoissonExponent: 0.2854,
  nearSaturationSpreadC: 0.5,
  overdevelopmentRelativeHumidityPercent: OVERDEVELOPMENT_RH_PERCENT,
  minimumShearMps: 0.2,
  cloudCapSinkRateMps: 1
} as const);

/** Grids at or under this row spacing resolve convection, so their rain sits in cells. */
export const CONVECTION_RESOLVING_SPACING_M = 4500;

/** BL convergence. The aloft wind and relief gates protect deep convection on light-wind days (#195). */
export const CONVERGENCE_PARAMETERS = /* @__PURE__ */ Object.freeze({
  lowerDepthFraction: 0.25,
  minimumDepthM: 300,
  showerRateMmPerHour: 1,
  filterWidthCells: 1,
  minimumFilterSigmaM: 1500,
  windConvergenceFilterSigmaM: 6000,
  filterTruncationSigmas: 3,
  minimumFilterWeight: 0.5,
  terrainDecayCells: 1,
  minimumTerrainDecayM: 1500,
  aloftBaseAboveLayerM: 1000,
  aloftDepthM: 1500,
  minimumAloftSpanM: 1000,
  aloftCalmWindMps: 5,
  aloftWaveWindMps: 10,
  aloftReliefBlockM: 20000,
  aloftFlatReliefM: 200,
  aloftWaveReliefM: 500,
  aloftReachCells: 1,
  maximumAloftRemovalSpacingM: 4500
} as const);

/** Wind speeds that cap lift quality, paired with the cap in stars. */
export const STAR_WIND_ANCHORS = [[15, 5], [20, 4], [25, 2.5], [30, 1], [36, 0.5]] as const;
/** The star rating's launch-gust anchors (km/h): a launch fit reads the same speeds. */
export const STAR_GUST_ANCHORS = [[24, 5], [30, 3], [36, 1], [40, 0.5]] as const;
/** km/h an interval-maximum gust exceeds the gust at an instant, by the hours its window spans. */
export const STAR_GUST_SUPPORT_ANCHORS = [[0, 0], [1, 3], [3, 6]] as const;

/**
 * Star rating anchors, each `[x, score]` and piecewise-linear between, constant beyond the ends.
 * Speeds are km/h, heights m, CAPE J/kg, rain mm/h. Sources and rationale: docs/science.md "Star rating".
 */
export const STAR_RATING_ANCHORS = /* @__PURE__ */ Object.freeze({
  climb: [[0.8, 0], [1.2, 1], [1.6, 2], [2, 3], [2.6, 4], [3.4, 5]],
  height: [[200, 0], [500, 1], [800, 2], [1200, 3], [1700, 4], [2400, 5]],
  strongThermal: [[3.6, 5], [4.2, 4], [5, 3]],
  /** Strong thermals in flat country, blended in as relief falls. */
  strongThermalFlat: [[4.2, 5], [5, 4], [6, 3]],
  wind: STAR_WIND_ANCHORS,
  /** Lenient curves for strong days away from terrain: 0–500 m above ground, and the climb. */
  lowWindLenient: [[18, 5], [25, 3.5], [32, 2.5], [38, 1]],
  climbWindLenient: [[22, 5], [30, 4], [36, 2.5], [42, 1]],
  gust: STAR_GUST_ANCHORS,
  gustSupport: STAR_GUST_SUPPORT_ANCHORS,
  stormCape: [[200, 5], [400, 3], [800, 1.5], [1200, 1]],
  stormCapeWeight: [[600, 0], [1200, 0.4]],
  spreadingHumidity: [[80, 5], [90, 2]],
  rainParameterised: [[0.2, 5], [PARAMETERISED_TWO_STAR_MM_H, 2], [1, 1]],
  rainResolving: [[0.1, 5], [RESOLVING_TWO_STAR_MM_H, 2], [0.6, 1]],
  lowCloud: [[60, 5], [80, 2], [95, 1]],
  saturatedLayer: [[300, 1], [1000, 5]]
} as const);

/** Score and display resolution from #202. Kept separate from the published parameter dictionary. */
export const SHOWN_STEPS_PER_STAR = 2;
export const STAR_ROUNDING_EPSILON = 1e-6;
export const MAX_STARS = 5;
/** The weaker of climb and height counts twice (docs/science.md#quality). */
export const WEAKER_SCORE_WEIGHT = 2;

/** A low deck needs cover and saturation (#899). Keep the flag off the cumulus base (#1007). */
export const STAR_LOW_CLOUD = /* @__PURE__ */ Object.freeze({
  maximumAglM: 1500,
  lclMarginM: 150,
  minimumCuLclAboveReferenceM: 500,
  minimumLowCoverPercent: 75,
  fallbackTotalCoverPercent: 85,
  fallbackSaturatedLevels: 2
} as const);

export const STAR_RATING_PARAMETERS = /* @__PURE__ */ Object.freeze({
  sinkRateMps: SINK_RATE_MPS,
  minimumStars: 0.5,
  cloudBonusStars: 0.25,
  cloudScaleM: 300,
  cloudBonusFullHeightM: 1000,
  cloudBonusRampM: 400,
  heightReferenceRidgeShare: 0.5,
  mountainReliefStartM: 200,
  mountainReliefRampM: 200,
  galeKmh: GALE_KMH,
  mountainGaleReductionKmh: MOUNTAIN_GALE_REDUCTION_KMH,
  /** Caution for wind in the climb more than `ridgeClearanceM` above the terrain reference: 45 flat, 40 at full relief. */
  clearGaleKmh: CLEAR_GALE_KMH,
  mountainClearGaleReductionKmh: 5,
  /** Upper-level wind at or above this speed stays a hard hazard even high in a deep climb or above an inversion. */
  extremeAloftKmh: EXTREME_ALOFT_KMH,
  ridgeClearanceM: 500,
  /** Usable top this far above the ridge clearance eases wind clear of mountain ridges fully. */
  ridgeClearFullM: 1500,
  /** Wind leniency grows with w* from none at the start to full over the ramp. */
  windLeniencyStartMps: 1.5,
  windLeniencyRampMps: 1.5,
  /** Terrain reference: elevation percentiles over a disc of at least this radius (or `terrainReferenceSpacings` grid spacings). */
  terrainReferenceRadiusM: 10000,
  terrainReferenceSpacings: 0.75,
  terrainReferenceHighPercentile: 0.9,
  terrainReferenceLowPercentile: 0.1,
  terrainReferenceMinimumShare: 0.25,
  lowWindHazardKmh: 50,
  gustHazardKmh: GUST_HAZARD_KMH,
  columnGaleKmh: 38,
  convectiveGustKmhPerMps: 4.3,
  maximumConvectiveGustKmh: 8,
  stormCuOffsetM: 500,
  stormCuRampM: 800,
  stormGrowthMinimum: 0.6,
  stormCapeJkg: 1200,
  stormRainMmPerHour: 0.3,
  stormMoistRainMmPerHour: 0.1,
  /** A moist top meets the overdevelopment threshold when thermals reach the mixed-layer LCL. */
  stormTopHumidityPercent: OVERDEVELOPMENT_RH_PERCENT,
  showersCapeJkg: 400,
  showersRainMmPerHour: 0.5,
  rainHazardMmPerHour: RAIN_HAZARD_MM_H,
  unstableStars: 1.5,
  wetStars: 1,
  spreadingOffsetM: 200,
  spreadingRampM: 400,
  blueCuRampM: 200,
  weakThermalMps: 1.4,
  weakThermalRampMps: 0.4,
  lowCloudPressureRampHpa: 50,
  missingHazardDataStars: 3,
  rainRadiusM: 5000,
  stormDilationRadiusM: STORM_DILATION_RADIUS_M,
  stormRingRadiusM: STORM_RING_RADIUS_M,
  stormRingStars: 1,
  mixedLayerCapeFactor: MIXED_LAYER_CAPE_FACTOR
} as const);

/** Wind bands and Richardson denominator floor used in the v19 wind replay (#1487). */
export const STAR_WIND_BANDS = /* @__PURE__ */ Object.freeze({
  lowDepthM: 500,
  crestHeightM: 1000,
  minimumInversionShearM2S2: 1e-4
} as const);

/** Near-ridge flight margin, capping-inversion stability gates, and deep-climb reach floor (quoted in the v19 star-rating caveat). */
export const STAR_WIND_SOFTENING_PARAMETERS = /* @__PURE__ */ Object.freeze({
  ridgeFlightMarginM: 300,
  clearSoftMinAglM: 1000,
  inversionMinLidAglM: 200,
  inversionMinRiseC: 1,
  inversionMinRib: 0.25,
  inversionMinGradientCPerM: 0.002
} as const);

/**
 * Storm bolts on the rain field and the `storm-level` layer: rain at the cell (the `rainRadiusM` neighbourhood
 * maximum on convection-resolving grids) with most-unstable CAPE where the model has it (else the declared parcel ×
 * its factor) somewhere within `capeRadiusM` marks level 2; model lightning (RRFS LTNG) at least `ltngMinimum` within
 * `lightningRadiusM` raises it to level 3 (half LTNG's 0.01 packing step, so Float32 0.01 passes and zero fails).
 * Below `rainMmPerHour`, model lightning at least `dryLtngMinimum` (passes packed 0.02, filters 0.01 anvil-tail noise)
 * within `lightningRadiusM` with CAPE at least `dryCapeJkg` within `capeRadiusM` marks level 1 (dry lightning).
 * Scores in docs/science.md#storm-bolts.
 */
export const STORM_BOLT_PARAMETERS = /* @__PURE__ */ Object.freeze({
  rainMmPerHour: STORM_BOLT_RAIN_MM_H,
  parameterisedCapeJkg: PARAMETERISED_CAPE_JKG,
  resolvingCapeJkg: RESOLVING_CAPE_JKG,
  capeRadiusM: 15000,
  lightningRadiusM: 5000,
  ltngMinimum: 0.005,
  dryLtngMinimum: 0.015,
  dryCapeJkg: 400
} as const);
