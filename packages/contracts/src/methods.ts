import { THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics/constants';
import { CONVERGENCE_PARAMETERS, DEFAULT_SOARING_PARAMETERS, NATIVE_DIAGNOSTIC_PARAMETERS, STAR_LOW_CLOUD as DECK, STAR_WIND_BANDS, STAR_RATING_ANCHORS, STAR_RATING_PARAMETERS, STAR_WIND_SOFTENING_PARAMETERS, STORM_BOLT_PARAMETERS } from '@av/soaring/parameters';
import { DEFAULT_HORIZON_DEG } from '@av/solar';
import { ALL_HOURS_PRECIP_METHOD_ID, LIFT_METHOD_ID, LAYER_IDS, nativeLayerMethodGroup, nativeMethodId, type LayerId, type NativeMethodGroup } from './layers.js';
import type { ProductDefinition } from './product.js';

/** [quantity, units, dimensions, vertical reference, time support (default `valid-time`)]. */
const auxiliaryInputs = {
  mslpPa: ['mean-sea-level-pressure', 'Pa', 'cell', 'MSL'], u10mMps: ['eastward-wind', 'm/s', 'cell', '10 m model AGL'],
  v10mMps: ['northward-wind', 'm/s', 'cell', '10 m model AGL'], gust10mMps: ['wind-gust', 'm/s', 'cell', '10 m model AGL'],
  pblHeightM: ['boundary-layer-height', 'm', 'cell', 'model AGL'], capeJkg: ['convective-available-potential-energy', 'J/kg', 'cell', 'source parcel declared in provenance'],
  capeMostUnstableJkg: ['convective-available-potential-energy', 'J/kg', 'cell', 'most-unstable parcel (GRIB 255-0 mb above ground)'],
  lightningThreat: ['lightning-threat', '1', 'cell', 'atmospheric column', 'interval-maximum'], cloudTotalPct: ['cloud-cover-total', '%', 'cell', 'atmospheric column'],
  cloudLowPct: ['cloud-cover-low', '%', 'cell', 'source low-cloud layer'], cloudMidPct: ['cloud-cover-mid', '%', 'cell', 'source middle-cloud layer'],
  cloudHighPct: ['cloud-cover-high', '%', 'cell', 'source high-cloud layer'], visibilityM: ['horizontal-visibility', 'm', 'cell', 'surface'], spfhKgKg: ['specific-humidity', 'kg/kg', 'level-cell', 'native model levels'],
  rhPercent: ['relative-humidity', '%', 'level-cell', 'native model levels'], uWindMps: ['eastward-wind', 'm/s', 'level-cell', 'native model levels'],
  vWindMps: ['northward-wind', 'm/s', 'level-cell', 'native model levels'], omegaPaS: ['pressure-vertical-velocity', 'Pa/s', 'level-cell', 'native model levels']
} as const;
type AuxiliaryInput = keyof typeof auxiliaryInputs;
const auxiliaryDescriptors = Object.fromEntries(Object.entries(auxiliaryInputs).map(([id, [quantity, units, dimensions, verticalReference, timeSupport = 'valid-time']]) =>
  [id, { id, quantity, units, dimensions, verticalReference, timeSupport, missingness: 'explicit-cell-mask' }]
)) as { [Id in AuxiliaryInput]: { id: Id; quantity: (typeof auxiliaryInputs)[Id][0]; units: (typeof auxiliaryInputs)[Id][1]; dimensions: (typeof auxiliaryInputs)[Id][2]; verticalReference: (typeof auxiliaryInputs)[Id][3]; timeSupport: (typeof auxiliaryInputs)[Id] extends readonly [unknown, unknown, unknown, unknown, infer Time] ? Time : 'valid-time'; missingness: 'explicit-cell-mask' } };

/** Current adapter outputs only. Isobaric pressure levels are a shared coordinate;
 * terrain-following model levels supply per-column pressures with an explicit mask.
 * Missing cell values have an explicit mask; horizontal vectors are Earth-relative.
 */
export const NORMALIZED_INPUTS = {
  terrainM: { id: 'terrainM', quantity: 'geopotential-height', units: 'm', dimensions: 'cell', verticalReference: 'MSL', timeSupport: 'static', missingness: 'explicit-cell-mask' },
  surfacePressurePa: { id: 'surfacePressurePa', quantity: 'air-pressure', units: 'Pa', dimensions: 'cell', verticalReference: 'surface', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  temp2mK: { id: 'temp2mK', quantity: 'air-temperature', units: 'K', dimensions: 'cell', verticalReference: '2 m model AGL', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  specificHumidity2mKgKg: { id: 'specificHumidity2mKgKg', quantity: 'specific-humidity', units: 'kg/kg', dimensions: 'cell', verticalReference: '2 m model AGL', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  sensibleHeatFluxWm2: { id: 'sensibleHeatFluxWm2', quantity: 'upward-sensible-heat-flux', units: 'W/m2', dimensions: 'cell', verticalReference: 'surface', timeSupport: 'interval-mean', missingness: 'explicit-cell-mask' },
  latentHeatFluxWm2: { id: 'latentHeatFluxWm2', quantity: 'upward-latent-heat-flux', units: 'W/m2', dimensions: 'cell', verticalReference: 'surface', timeSupport: 'interval-mean', missingness: 'explicit-cell-mask' },
  precipitationMmPerHour: { id: 'precipitationMmPerHour', quantity: 'liquid-water-equivalent-precipitation-rate', units: 'mm/h', dimensions: 'cell', verticalReference: 'surface', timeSupport: 'interval-mean', missingness: 'explicit-cell-mask' },
  pressureLevelsHpa: { id: 'pressureLevelsHpa', quantity: 'air-pressure-coordinate', units: 'hPa', dimensions: 'level', verticalReference: 'strictly decreasing isobaric levels', timeSupport: 'static', missingness: 'all-levels-required' },
  pressurePa: { id: 'pressurePa', quantity: 'air-pressure', units: 'Pa', dimensions: 'level-cell', verticalReference: 'terrain-following model levels', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  hgtM: { id: 'hgtM', quantity: 'geopotential-height', units: 'm', dimensions: 'level-cell', verticalReference: 'MSL at profile levels (isobaric or model levels)', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  tempK: { id: 'tempK', quantity: 'air-temperature', units: 'K', dimensions: 'level-cell', verticalReference: 'profile levels (isobaric or model levels)', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' },
  ...auxiliaryDescriptors
} as const;
type NormalizedInputId = keyof typeof NORMALIZED_INPUTS;
for (const input of Object.values(NORMALIZED_INPUTS)) Object.freeze(input);
Object.freeze(NORMALIZED_INPUTS);

/** Descriptors publish the same defaults that the pure kernels consume. */
export const LIFT_METHOD_PARAMETERS = Object.freeze({
  ...THERMODYNAMIC_CONSTANTS,
  ...DEFAULT_SOARING_PARAMETERS,
  minimumSolarElevationDeg: DEFAULT_HORIZON_DEG,
  gribQuantizationRelativeHumidityLimit: 1.05
});
export const PRECIPITATION_METHOD_PARAMETERS = Object.freeze({
  minimumRateMmPerHour: 0
} as const);

const precipitationInputs = ['precipitationMmPerHour'] as const satisfies readonly NormalizedInputId[];
const liftCaveats = Object.freeze([
  'Dry parcel calculation; no moist parcel or cloud treatment.',
  'Clamps normalized surface humidity up to gribQuantizationRelativeHumidityLimit times saturation vapor pressure to saturation.',
  'Evaluated only for cells in daylight across the trailing flux interval or valid time (solar elevation above minimumSolarElevationDeg); nighttime cells emit no-lift without column evaluation.',
  'Interval-mean surface fluxes are paired with the endpoint profile, and usable lift requires Lenschow updraft velocity to exceed sinkRateMps (and w* above minimumThermalVelocityMps).',
  'A stable first resolved level uses a bounded lapse-rate extrapolation to ground; nonpositive surface excess gives zero depth.',
  'A profile without a resolved crossing is capped at its highest usable level and flagged.',
  'MSL and model-AGL outputs share one column evaluation; model terrain is not a high-resolution terrain correction.'
] as const);

function defineLiftMethod<const Id extends string>(id: Id, pressureInput: 'pressureLevelsHpa' | 'pressurePa') {
  const inputs = ['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', pressureInput, 'hgtM', 'tempK'] as const satisfies readonly NormalizedInputId[];
  return Object.freeze({
    id,
    requiredInputs: Object.freeze(inputs),
    inputs: Object.freeze(Object.fromEntries(inputs.map(id => [id, NORMALIZED_INPUTS[id]]))),
    outputs: Object.freeze(['usable-lift-msl', 'usable-lift-agl'] as const),
    spatialSupport: 'column',
    parameters: LIFT_METHOD_PARAMETERS,
    caveats: liftCaveats
  } as const);
}
export const LIFT_METHOD = defineLiftMethod(LIFT_METHOD_ID, 'pressureLevelsHpa');
export const MODEL_LEVEL_LIFT_METHOD = defineLiftMethod('dry-lenschow-1p2-model-levels-v2', 'pressurePa');

export const PRECIPITATION_ALL_HOURS_METHOD = Object.freeze({
  id: ALL_HOURS_PRECIP_METHOD_ID,
  requiredInputs: Object.freeze(precipitationInputs),
  inputs: Object.freeze(Object.fromEntries(precipitationInputs.map(id => [id, NORMALIZED_INPUTS[id]]))),
  outputs: Object.freeze(['precip-rate'] as const),
  spatialSupport: 'column',
  parameters: PRECIPITATION_METHOD_PARAMETERS,
  caveats: Object.freeze([
    'The adapter supplies liquid-water-equivalent rate for the declared trailing interval, including accumulation differencing.',
    'Evaluated at every retained forecast time. Negative, non-finite or explicitly missing rates are unavailable.'
  ])
} as const);
const CLOUD_SUPPORT_CAVEAT = 'Cloud support flags come from the native donor with the greatest weight, breaking ties by the lowest row-major index.';
export const TERRAIN_CLEARANCE_METHOD = Object.freeze({
  id: 'native-lift-terrain-clearance-v3',
  requiredInputs: Object.freeze(['convectiveDepthTopMslM', 'buoyancyM2S3', 'branch', 'terrainElevationM'] as const),
  inputs: Object.freeze({
    convectiveDepthTopMslM: Object.freeze({ id: 'convectiveDepthTopMslM', quantity: 'convective-depth-top', units: 'm', dimensions: 'cell', verticalReference: 'model MSL', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' }),
    buoyancyM2S3: Object.freeze({ id: 'buoyancyM2S3', quantity: 'buoyancy-velocity-cubed-per-depth', units: 'm2/s3', dimensions: 'cell', verticalReference: 'model column', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' }),
    branch: Object.freeze({ id: 'branch', quantity: 'convective-physical-support-branch', units: 'code', dimensions: 'cell', verticalReference: 'model column', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' }),
    terrainElevationM: Object.freeze({ id: 'terrainElevationM', quantity: 'surface-elevation', units: 'm', dimensions: 'cell', verticalReference: 'prepared DEM datum recorded in the patch', timeSupport: 'static', missingness: 'explicit-cell-mask' })
  }),
  outputs: Object.freeze(['usable-lift-msl', 'usable-lift-agl'] as const),
  spatialSupport: 'bilinear-neighborhood',
  parameters: Object.freeze({ ...DEFAULT_SOARING_PARAMETERS, minimumSolarElevationDeg: DEFAULT_HORIZON_DEG }),
  caveats: Object.freeze([
    'Interpolates native convective-depth top and buoyancy, then solves usable lift depth over the DEM for both MSL and AGL outputs.',
    'All positive-weight contributors must be convective with usable lift to interpolate; all no-lift contributors (non-convective, surface-stable, or sub-threshold) yield no lift, and mixed statuses are unavailable. Non-cloud support flags combine across donors.',
    CLOUD_SUPPORT_CAVEAT,
    'Uses the parent frame daylight interval. Nighttime with valid terrain and native geometric support emits no lift; missing terrain remains unavailable.',
    'Valley extrapolation is assumed for usable-lift donors and is not empirically validated.',
    'DEM vertical datum and surface type are recorded in each patch. No vertical-datum conversion is applied.'
  ])
} as const);
export const TERRAIN_COLUMN_PARAMETERS = Object.freeze({
  ...LIFT_METHOD_PARAMETERS,
  maximumBelowGroundExtrapolationM: 1000
} as const);

function defineTerrainColumnMethod<const Id extends string>(id: Id, nativeMethod: typeof LIFT_METHOD | typeof MODEL_LEVEL_LIFT_METHOD) {
  const nativeCloudSupport = Object.freeze({ id: 'nativeCloudSupport', quantity: 'native-cloud-support-flags', units: 'code',
    dimensions: 'cell', verticalReference: 'native model column', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' } as const);
  return Object.freeze({
    id,
    requiredInputs: Object.freeze([...nativeMethod.requiredInputs, ...TERRAIN_CLEARANCE_METHOD.requiredInputs, nativeCloudSupport.id]),
    inputs: Object.freeze({ ...Object.fromEntries([...Object.entries(nativeMethod.inputs), ...Object.entries(TERRAIN_CLEARANCE_METHOD.inputs)]), nativeCloudSupport }),
    outputs: Object.freeze(['usable-lift-msl', 'usable-lift-agl'] as const),
    spatialSupport: 'bilinear-neighborhood',
    parameters: TERRAIN_COLUMN_PARAMETERS,
    caveats: Object.freeze([
      'Reconstructs environmental temperature profiles at each DEM cell over height-supported bilinear donor columns (up to maximumBelowGroundExtrapolationM below native ground) and transfers horizontal donor-ground surface anomalies.',
      'Interpolates donor relative humidity and surface heat fluxes over height-supported weights, then reconstructs specific humidity at the fine temperature and hypsometric pressure. Clamps native supersaturation up to gribQuantizationRelativeHumidityLimit to saturation.',
      'Applies harmonic below-ground depth damping to the surface-environment ground diagnostic while lifting the dry parcel through the reconstructed profile.',
      `When fine terrain lies below every donor support bound (beyond maximumBelowGroundExtrapolationM), falls back to valid same-frame ${TERRAIN_CLEARANCE_METHOD.id} fields without inventing a local surface state.`,
      'Uses the parent frame daylight interval; DEM vertical datum and surface type are recorded in each patch with no vertical-datum conversion.',
      CLOUD_SUPPORT_CAVEAT
    ])
  } as const);
}
export const TERRAIN_COLUMN_METHOD = defineTerrainColumnMethod('supported-terrain-column-1p2-v4', LIFT_METHOD);
const MODEL_LEVEL_TERRAIN_COLUMN_METHOD = defineTerrainColumnMethod('supported-terrain-column-1p2-model-levels-v4', MODEL_LEVEL_LIFT_METHOD);
export const TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE = Object.freeze({
  isobaric: TERRAIN_COLUMN_METHOD,
  'model-levels': MODEL_LEVEL_TERRAIN_COLUMN_METHOD
} as const);
export function terrainColumnMethodForProduct(product: Pick<ProductDefinition, 'capabilities'>) {
  return TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE[product.capabilities.verticalCoordinate];
}
const nativeInputs = {
  soaring: ['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'hgtM', 'tempK', 'pblHeightM', 'spfhKgKg', 'rhPercent'],
  cloud: ['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg'],
  surface: ['temp2mK', 'specificHumidity2mKgKg', 'surfacePressurePa', 'mslpPa', 'capeJkg', 'cloudTotalPct', 'cloudLowPct'],
  wind: ['terrainM', 'surfacePressurePa', 'temp2mK', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'pblHeightM', 'hgtM', 'tempK', 'uWindMps', 'vWindMps', 'u10mMps', 'v10mMps', 'gust10mMps'],
  convergence: ['terrainM', 'surfacePressurePa', 'temp2mK', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'precipitationMmPerHour', 'pblHeightM', 'hgtM', 'tempK', 'spfhKgKg', 'omegaPaS', 'u10mMps', 'v10mMps', 'uWindMps', 'vWindMps'],
  'star-rating': ['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'precipitationMmPerHour', 'pblHeightM', 'hgtM', 'tempK', 'spfhKgKg', 'rhPercent',
    'uWindMps', 'vWindMps', 'u10mMps', 'v10mMps', 'gust10mMps', 'capeJkg', 'cloudLowPct', 'cloudTotalPct'],
  // `createProductDescriptors` adds the product's most-unstable CAPE and lightning inputs.
  'storm-level': ['precipitationMmPerHour', 'capeJkg'],
  'cloud-bands': ['cloudMidPct', 'cloudHighPct'],
  visibility: ['visibilityM']
} as const satisfies Record<NativeMethodGroup, readonly NormalizedInputId[]>;
export const NATIVE_METHOD_PARAMETERS = Object.freeze({ ...THERMODYNAMIC_CONSTANTS, ...NATIVE_DIAGNOSTIC_PARAMETERS,
  lenschowScale: DEFAULT_SOARING_PARAMETERS.lenschowScale,
  lenschowShape: DEFAULT_SOARING_PARAMETERS.lenschowShape,
  lenschowPeakZeta: DEFAULT_SOARING_PARAMETERS.lenschowPeakZeta,
  minimumSolarElevationDeg: DEFAULT_HORIZON_DEG });
/** Star rating constants with each anchor flattened to `<name><i>X` and `<name><i>Score`. */
const STAR_RATING_METHOD_PARAMETERS = Object.freeze({ ...NATIVE_METHOD_PARAMETERS, ...STAR_RATING_PARAMETERS,
  ...Object.fromEntries(Object.entries(STAR_RATING_ANCHORS).flatMap(([name, anchors]) =>
    anchors.flatMap(([x, score], i) => [[`${name}${i}X`, x], [`${name}${i}Score`, score]]))) });
const STORM_LEVEL_METHOD_PARAMETERS = Object.freeze({ ...STORM_BOLT_PARAMETERS, rainRadiusM: STAR_RATING_PARAMETERS.rainRadiusM,
  mixedLayerCapeFactor: STAR_RATING_PARAMETERS.mixedLayerCapeFactor });
const CONVERGENCE_METHOD_PARAMETERS = Object.freeze({ ...CONVERGENCE_PARAMETERS, minimumLevelAglM: NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM,
  minimumSolarElevationDeg: DEFAULT_HORIZON_DEG });
const nativeCaveats: Record<NativeMethodGroup, string> = {
  soaring: 'Native shallow-column model-PBL and heat-flux closures retain positive convection below the map sink threshold. Nighttime convection is zero.',
  cloud: 'Surface LCL uses the native surface parcel and Bolton condensation temperature.',
  surface: 'Source CAPE parcel and cloud-layer definitions are recorded in provenance. Instantaneous gust inputs retain their source diagnostic meaning.',
  wind: 'Earth-relative vectors integrate from model ground to resolved thermal top or model PBL top, with the 10 m vector anchored at ground; missing segments remain unavailable.',
  'star-rating': 'Paraglider thermal stars from w* (climb) and usable height above model terrain raised, with relief, heightReferenceRidgeShare of the way to the terrain reference ridge, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated at every valid hour. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.',
  'storm-level': 'Level 1 marks dry lightning: rain below rainMmPerHour with model lightning of at least dryLtngMinimum within lightningRadiusM and CAPE of at least dryCapeJkg within capeRadiusM. Level 2 marks rain of at least rainMmPerHour (the maximum within rainRadiusM on grids spaced up to 4.5 km) with CAPE of at least parameterisedCapeJkg (resolvingCapeJkg on those grids) somewhere within capeRadiusM; level 3 adds model lightning of at least ltngMinimum within lightningRadiusM; otherwise 0. Evaluated at every hour.',
  'cloud-bands': 'The source\'s own middle and high cloud layer cover at valid time, unchanged; each layer\'s pressure bounds are in its definition.',
  visibility: 'Surface horizontal visibility at valid time, clamped to 0–60,000 m; source diagnostic definitions are in the layer definition.',
  convergence: 'Model vertical motion as omega, converted to hydrostatic w and pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground; h is the 3x3 maximum PBL depth. A shallow, dark-and-stable or showery 3x3 is no-lift. Gaussian over evaluated cells, sigma = max(filterWidthCells cells, minimumFilterSigmaM), or windConvergenceFilterSigmaM for wind convergence, -div of the 10 m wind with map factors; under minimumFilterWeight of the in-domain kernel weight is no-lift.'
};
const STAR_RATING_TERRAIN_CAVEAT = 'Ridge and relief are the terrainReferenceHighPercentile and terrainReferenceLowPercentile of prepared terrain within max(terrainReferenceRadiusM, terrainReferenceSpacings grid spacings), the ridge never below model terrain; under terrainReferenceMinimumShare of that disc with terrain, the 3x3 model terrain stands in.';
const STAR_RATING_NEIGHBOURHOOD_CAVEAT = 'Rain on grids up to 4.5 km is the max within rainRadiusM. Storm or showers dilate to stormDilationRadiusM and ring to stormRingRadiusM (capped at stormRingStars). A storm bolt (wet or dry lightning) is itself a storm. Launch-gust excess and convective allowance taper linearly from gust0X to gust2X on raw gust. Missing donors within stormDilationRadiusM set the boundary-incomplete bit.';
const W = STAR_WIND_SOFTENING_PARAMETERS;
const STAR_RATING_ALOFT_SOFTENING_CAVEAT = `Near wind stops at min(ridge + ridgeClearanceM, max(usableTop, ridge + ${W.ridgeFlightMarginM} m)), omitting the ${STAR_WIND_BANDS.crestHeightM} m crest above it; clear wind stops at usableTop. Gales and >= gust3X gusts set valid-hour check bits and cap rated hours at minimumStars; hazard hours keep hard wind bits, firing at columnGaleKmh (10 m), galeKmh (column), lowWindHazardKmh, gustHazardKmh, incomplete-profile checks, or extremeAloftKmh above a >= ${W.inversionMinRiseC} C, Ri_b >= ${W.inversionMinRib} lid (>= ${W.inversionMinLidAglM} m AGL, >= ridge, >= usableTop) or >= ${W.clearSoftMinAglM} m above terrain/ridge.`;
const STAR_RATING_SUN_CAVEAT = 'Thermal stars require daylight across the flux interval and the sun above minimumSolarElevationDeg at valid time; dark hours keep wind, rain and storm hazards, checks and weather flags and are otherwise night.';
const STAR_RATING_INCOMPLETE_BAND_CAVEAT = `An incomplete wind band keeps observed wind maxima with the wind-profile-missing check and cap; missing CAPE, gust or rain sets hazard-input-missing. Fixed-pressure low-cloud bands ramp out over lowCloudPressureRampHpa; corroborated low-cloud decks (or total cover with a multi-level saturated deck when low cover is unconfirmed) set the low-cloud check bit, excluding cumulus bases within ${DECK.lclMarginM} m of surfaceLclM on soarable cumulus days (LCL >= the height reference + ${DECK.minimumCuLclAboveReferenceM} m and >= ridge + ${DECK.lclMarginM} m).`;
const STORM_LEVEL_INPUT_CAVEAT = 'Uses most-unstable CAPE where the product lists it and the cell has it, otherwise the declared CAPE (mixed-layer CAPE times mixedLayerCapeFactor). Levels 1 and 3 are written only where the product lists a lightning input; without one the level is 0 or 2. Missing rain is unavailable, and so is rain of at least rainMmPerHour or dry lightning of at least dryLtngMinimum with no CAPE within capeRadiusM; a cell missing CAPE or lightning drops out of its neighbours\' search.';
const CONVERGENCE_REMOVAL_CAVEAT = 'Before filtering, each column mean loses the larger of two same-sign parts, never past zero: the layer mean of level wind dot terrain slope times exp(-AGL / max(terrainDecayCells rows, minimumTerrainDecayM)), and, where rows are up to maximumAloftRemovalSpacingM apart, the strongest mean w within aloftReachCells over aloftDepthM above h + aloftBaseAboveLayerM (wave), weighted by wind speed there and by terrain relief around. bl-convergence is the filtered rest, bounded by the filtered mean.';
interface NativeMethod {
  id: string; requiredInputs: readonly NormalizedInputId[]; inputs: Readonly<Record<string, (typeof NORMALIZED_INPUTS)[NormalizedInputId]>>;
  outputs: readonly LayerId[]; spatialSupport: 'column' | 'bilinear-neighborhood' | 'gaussian-neighborhood'; parameters: Readonly<Record<string, number>>; caveats: readonly string[];
}
function nativeMethodsForCoordinate(coordinate: 'isobaric' | 'model-levels') {
  const pressure = coordinate === 'isobaric' ? 'pressureLevelsHpa' : 'pressurePa';
  return Object.freeze(Object.fromEntries((Object.keys(nativeInputs) as NativeMethodGroup[]).map(group => {
    const id = nativeMethodId(group, coordinate);
    const inputs: readonly NormalizedInputId[] = group === 'surface' || group === 'cloud' || group === 'storm-level' || group === 'cloud-bands' || group === 'visibility' ? nativeInputs[group] : [...nativeInputs[group], pressure];
    return [group, Object.freeze<NativeMethod>({ id, requiredInputs: Object.freeze(inputs),
      inputs: Object.freeze(Object.fromEntries(inputs.map(input => [input, NORMALIZED_INPUTS[input]]))),
      outputs: Object.freeze(LAYER_IDS.filter(layer => nativeLayerMethodGroup(layer) === group)),
      spatialSupport: group === 'convergence' ? 'gaussian-neighborhood' as const : group === 'star-rating' || group === 'storm-level' ? 'bilinear-neighborhood' as const : 'column' as const,
      parameters: group === 'convergence' ? CONVERGENCE_METHOD_PARAMETERS : group === 'star-rating' ? STAR_RATING_METHOD_PARAMETERS : group === 'storm-level' ? STORM_LEVEL_METHOD_PARAMETERS
        : group === 'cloud-bands' || group === 'visibility' ? {} : NATIVE_METHOD_PARAMETERS,
      caveats: Object.freeze(group === 'storm-level' ? [nativeCaveats[group], STORM_LEVEL_INPUT_CAVEAT] : group === 'cloud-bands' || group === 'visibility' ? [nativeCaveats[group]] : [
        'All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.',
        'Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.',
        nativeCaveats[group], ...(group === 'convergence' ? [CONVERGENCE_REMOVAL_CAVEAT] : group === 'star-rating' ? [STAR_RATING_TERRAIN_CAVEAT, STAR_RATING_NEIGHBOURHOOD_CAVEAT, STAR_RATING_ALOFT_SOFTENING_CAVEAT, STAR_RATING_SUN_CAVEAT, STAR_RATING_INCOMPLETE_BAND_CAVEAT] : [])
      ]) })];
  }))) as Readonly<Record<NativeMethodGroup, NativeMethod>>;
}
export const NATIVE_METHODS_BY_VERTICAL_COORDINATE = Object.freeze({
  isobaric: nativeMethodsForCoordinate('isobaric'),
  'model-levels': nativeMethodsForCoordinate('model-levels')
});
export function nativeMethodForLayer(layer: string, coordinate: 'isobaric' | 'model-levels') {
  const group = nativeLayerMethodGroup(layer);
  return group === undefined ? undefined : NATIVE_METHODS_BY_VERTICAL_COORDINATE[coordinate][group];
}
const nativeMethods = Object.fromEntries(Object.values(NATIVE_METHODS_BY_VERTICAL_COORDINATE).flatMap(groups =>
  Object.values(groups).map(method => [method.id, method])
));
export const METHODS = Object.freeze({
  [LIFT_METHOD.id]: LIFT_METHOD,
  [MODEL_LEVEL_LIFT_METHOD.id]: MODEL_LEVEL_LIFT_METHOD,
  [PRECIPITATION_ALL_HOURS_METHOD.id]: PRECIPITATION_ALL_HOURS_METHOD,
  [TERRAIN_CLEARANCE_METHOD.id]: TERRAIN_CLEARANCE_METHOD,
  [TERRAIN_COLUMN_METHOD.id]: TERRAIN_COLUMN_METHOD,
  [MODEL_LEVEL_TERRAIN_COLUMN_METHOD.id]: MODEL_LEVEL_TERRAIN_COLUMN_METHOD,
  ...nativeMethods
});
export const LIFT_METHODS_BY_VERTICAL_COORDINATE = Object.freeze({
  isobaric: LIFT_METHOD,
  'model-levels': MODEL_LEVEL_LIFT_METHOD
} as const);
