import { CELL_BYTES } from './format.js';
import { getBit } from './bits.js';
import type { CoverageMask } from './coverage.js';
import type { LayerProperties, LayerSpec } from './layer-schemas.js';
export type { LayerSpec } from './layer-schemas.js';

/** Wire status codes (`STATUS_*`), by code, as the samples encode them. */
const SAMPLE_STATUSES = ['valid', 'no-usable-lift', 'unavailable', 'outside-domain'] as const;
/** Public statuses: the wire's, plus what layers report for their no-lift code: convergence `not-evaluated`, star rating `hazard`. */
export const PUBLIC_SAMPLE_STATUSES = [...SAMPLE_STATUSES, 'not-evaluated', 'hazard'] as const;
export const STATUS_VALID = 0, STATUS_NO_LIFT = 1, STATUS_UNAVAILABLE = 2, STATUS_OUTSIDE = 3, STATUS_MASK = 3;
export const SUPPORT_PARCEL_CROSSING = 4, SUPPORT_PROFILE_TOP = 8, SUPPORT_PBL_CLOSURE = 16;
export const SUPPORT_CUMULUS = 32, SUPPORT_OVERDEVELOPED = 64, SUPPORT_CLOUD_CAPPED = 128;
export const CLOUD_SUPPORT_MASK = SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED;
export const SUPPORT_MASK = SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP | SUPPORT_PBL_CLOSURE | CLOUD_SUPPORT_MASK;
type SampleStatus = (typeof PUBLIC_SAMPLE_STATUSES)[number];

export const LIFT_EDGES = [0,300,600,900,1200,1500,1850,2150,2450,2750,3050,3350,3650,3950,4250,4550,4900,5200,5500,5800,6100,6400,6700] as const;
export const LIFT_COLORS = ['#55184d','#b93b88','#8f7fac','#62cbff','#0168ff','#00345d','#036d00','#35cd34','#9dff64','#fefa02','#cbc939','#d59b99','#d3595a','#f92d2d','#9b0900','#d87400','#ffa50b','#f1cd5d','#a6a7a9','#516565','#1c4f4f','#003333'] as const;
/** @internal Historical step palette identifier for retained legend fixtures. */
export const LIFT_STEP_RENDER_STYLE = 'terrain-msl-step-v1' as const;
/** @internal Historical linear palette identifier for retained legend fixtures. */
export const LIFT_RENDER_STYLE = 'terrain-msl-linear-rgb-v1' as const;
export const RAIN_EDGES = [0.1,0.5,1,2,5,10,20,50] as const;
const RAIN_COLORS = ['#b9e5ff','#66b3ff','#2d78d2','#36a657','#f0dc43','#f09b32','#dc493c','#963f9c'] as const;
export const PALETTE_INTERPOLATIONS = ['step', 'linear-rgb'] as const;
export type PaletteInterpolation = typeof PALETTE_INTERPOLATIONS[number];
export function paletteInterpolation(palette: object | null | undefined): PaletteInterpolation {
  return palette != null && 'interpolation' in palette && palette.interpolation === 'linear-rgb' ? 'linear-rgb' : 'step';
}
const CLOUD_EDGES = [10, 25, 50, 75, 90] as const;
/** Total cloud % where map rings, legends and the Windgram sky strip call cover broken and overcast. */
export const SKY_COVER_TIERS = { broken: 65, overcast: 85 } as const;
const CLOUD_COLORS = ['#dce6f2', '#b8cce4', '#8eaadb', '#5b84c4', '#2f5597'] as const;
export const PALETTE_IDS = ['lift', 'rain', 'cloud'] as const;
type PaletteId = (typeof PALETTE_IDS)[number];
const PALETTE_ID_SET: ReadonlySet<string> = /* @__PURE__ */ new Set(PALETTE_IDS);
export const PALETTES = {
  lift: { id: 'lift', edges: LIFT_EDGES, colors: LIFT_COLORS, units: 'm', noLiftColor: '#00000000', interpolation: 'step' },
  rain: { id: 'rain', edges: RAIN_EDGES, colors: RAIN_COLORS, units: 'mm/h', transparentBelow: 0.1, provisional: true },
  cloud: { id: 'cloud', edges: CLOUD_EDGES, colors: CLOUD_COLORS, units: '%', transparentBelow: 10, provisional: true }
} as const satisfies Record<PaletteId, { id: string; edges: readonly number[]; colors: readonly string[]; units: string } & Record<string, unknown>>;

/** Top of a model's low-cloud layer: fixed pressure (hPa), or a fraction of surface pressure (`ofSurface`). */
interface LowCloudBandTop { readonly lowTop: number; readonly ofSurface?: true }
/** Pressure tops of a model's low and middle cloud layers (high is above `midTop`): hPa, or fractions of surface pressure (`ofSurface`). */
export interface CloudBandTops extends LowCloudBandTop { readonly midTop: number }
/**
 * Each model's own cloud-band tops: NCEP UPP 642/350 hPa (GFS publishes mid/high; RRFS low only); DWD and MeteoSwiss ICON 0.8/0.4 of
 * surface pressure (encoded as 800/400 hPa, but ICON-EU has low cloud over ground above 800 hPa); av-wrf 0.8 of
 * surface pressure (`sigma >= 0.8`, low only).
 */
const CLOUD_BAND_TOPS: Readonly<Record<string, LowCloudBandTop | CloudBandTops>> = {
  gfs: { lowTop: 642, midTop: 350 }, rrfs: { lowTop: 642 },
  'icon-eu': { lowTop: 0.8, midTop: 0.4, ofSurface: true }, icon: { lowTop: 0.8, midTop: 0.4, ofSurface: true },
  'icon-ch1': { lowTop: 0.8, midTop: 0.4, ofSurface: true }, 'icon-ch2': { lowTop: 0.8, midTop: 0.4, ofSurface: true },
  'av-wrf': { lowTop: 0.8, ofSurface: true }, 'wrf-va-1km': { lowTop: 0.8, ofSurface: true }, 'wrf-nz-alps-1p5km': { lowTop: 0.8, ofSurface: true }
};
export const lowCloudBandTop = (modelId: string): LowCloudBandTop | null => CLOUD_BAND_TOPS[modelId] ?? null;
export const cloudBandTops = (modelId: string): CloudBandTops | null => {
  const tops = CLOUD_BAND_TOPS[modelId];
  return tops && 'midTop' in tops ? tops : null;
};

export const LIFT_METHOD_ID = 'dry-lenschow-1p2-v2';
export const ALL_HOURS_PRECIP_METHOD_ID = 'trailing-precipitation-rate-v2';

export type NativeMethodGroup = 'soaring' | 'cloud' | 'surface' | 'wind' | 'convergence' | 'star-rating' | 'storm-level' | 'cloud-bands' | 'visibility';
/** The storm level, cloud bands and visibility read no profile, so one id serves both vertical coordinates. */
export const nativeMethodId = (group: NativeMethodGroup, coordinate: 'isobaric' | 'model-levels' = 'isobaric') => {
  const columnOnly = group === 'storm-level' || group === 'cloud-bands' || group === 'visibility';
  return `native-${group}${coordinate === 'model-levels' && !columnOnly ? '-model-levels' : ''}-v${group === 'convergence' ? CONVERGENCE_METHOD_VERSION
    : group === 'star-rating' ? STAR_RATING_METHOD_VERSION : group === 'storm-level' ? STORM_LEVEL_METHOD_VERSION : group === 'surface' || columnOnly ? 1 : NATIVE_PARCEL_METHOD_VERSION}`;
};
/**
 * Versions the soaring, cloud and wind groups, which all read the parcel's top. Version 3 caps the climb at the
 * surface LCL only; version 2 also capped it at the first near-saturated level. Version 2 keeps a level within
 * Float32 rounding of the parcel as neutral, so lift runs on through it; version 1 stopped there.
 */
const NATIVE_PARCEL_METHOD_VERSION = 3;
/**
 * Bump with any change to the star rating's inputs, constants or outputs. Version 19 bounds near-terrain wind at
 * `min(ridge + ridgeClearanceM, max(usableTop, ridge + ridgeFlightMarginM))` (excluding the 1000 m crest above it),
 * removes neighbour `wind-aloft` propagation into no-lift columns, turns sub-50 km/h gale and 40–49.9 km/h gust
 * exceedances into valid cautions (`STAR_CHECK_WIND_*` with `minimumStars` cap), and softens 50–59.9 km/h low/ridge
 * wind above a `Ri_b >= inversionMinRib` capping inversion or clear-band wind first reaching `lowWindHazardKmh` at
 * least `clearSoftMinAglM` above both terrain and `ridgeM`. Version 18 keeps the low-cloud check off
 * cumulus bases by trimming the deck ceiling to 150 m below `surfaceLclM` on soarable cumulus days (`top !== null`,
 * `cuPot >= 0`) when `surfaceLclM` is at least 500 m above the height reference and at least 150 m above `ridgeM`. Version 17 triggers the storm hazard on dry
 * RRFS lightning (`lightningThreat >= dryLtngMinimum` within `lightningRadiusM` and CAPE `>= dryCapeJkg` within
 * `capeRadiusM` when rain `< rainMmPerHour`). Version 16 evaluates the terrain reference
 * over every fine DEM cell inside the disc without stride sampling. Version 15 tapers both interval-max gust
 * excess and convective gust allowance linearly over 24–36 km/h on raw gust, adds bit 13 (`STAR_CHECK_BOUNDARY_INCOMPLETE`)
 * for the 15 km hazard neighbourhood and bit 14 (`STAR_CHECK_HAZARD_INPUT_MISSING`) for missing CAPE/gust/rain, and
 * decouples bit 12 (`STAR_CHECK_LOW_CLOUD`) from `capF < 3` using profile+cover corroboration (including total-cover
 * fallback when low-cloud cover is unconfirmed). Version 14 samples both endpoints of
 * every non-empty wind band. Version 13 sets the low-cloud check bit
 * (bit 12 in the reason code) whenever corroborated low cloud caps the column below `missingHazardDataStars`, so lower
 * or tying caps and hazards preserve it. Version 12 evaluates wind, rain and storm
 * hazards, weather flags and check bits at every valid hour while gating thermal quality and stars on daylight
 * (preserving `factor: 'night'` and 0★ when no hazard is present). Version 11 replaces the shared 820 hPa
 * low-cloud cutoff with each provider's low-band top (`lowCloudBandTop`, ramping smoothly over
 * `lowCloudPressureRampHpa` above fixed-pressure tops and keeping terrain-following layers active) and withholds 5★
 * when saturated-layer deck evidence conflicts with unconfirmed low-band cover. Version 10 preserves observed in-column
 * wind maxima across incomplete bands for wind caps and hazards while keeping the wind-profile-missing check and
 * missing-data cap. Version 9 rates stars only with the sun up
 * at valid time (hazards kept after sunset inside a daylight interval). Version 8 adds every wind hazard as a
 * check bit in the reason code, reads an unknown wind band as missing data, and gives a column without lift the
 * wind-aloft hazard of its neighbours (wind holes). Version 7 makes a daytime bolt the storm and tapers the
 * launch-gust allowance (no 1.5★ floor). Version 6 rates height above model terrain raised, with relief, half way
 * to the ridge reference. Version 5 caps corroborated low cloud through strong thermals.
 * Version 4 splits wind by height above a fine-terrain reference and eases it on strong days away from terrain.
 * Version 3 reads daylight hazards before the thermal inputs, tests the source gust undiscounted, caps the climb at
 * the surface LCL only and drops low-cloud cover by its layer's pressure top (none for a terrain-following layer).
 * Version 2 caps a missing gust at 3 stars and counts the strongest level wind inside the climb; version 1 did
 * neither.
 */
const STAR_RATING_METHOD_VERSION = 19;
/** Version 2 adds level 1 (`PRECIP_DRY_LIGHTNING`) for dry RRFS lightning with CAPE nearby; version 1 emitted only 0, 2 or 3. */
const STORM_LEVEL_METHOD_VERSION = 2;
/**
 * Version 4 leaves a cell unknown where rain or heat flux in a convective 3×3 is unknown, filters across rows
 * without a column, and takes the exact mass-weighted layer mean. Version 3 removes terrain-forced motion and wave
 * from each column and filters the rest at about one cell.
 */
const CONVERGENCE_METHOD_VERSION = 4;

type NativeSpecInput = Pick<LayerProperties, 'label' | 'quantity' | 'units' | 'verticalReference'> & Partial<Pick<LayerProperties, 'timeSupport' | 'supportsLiftFlags' | 'supportsNoLift'>>;
function nativeLayer<const P extends PaletteId>(methodGroup: NativeMethodGroup, spec: NativeSpecInput & { palette: P }): { surface: 'native'; methodGroup: NativeMethodGroup; spec: LayerProperties & { palette: P } };
function nativeLayer(methodGroup: NativeMethodGroup, spec: NativeSpecInput): { surface: 'native'; methodGroup: NativeMethodGroup; spec: LayerProperties & { delivery: 'samples-only' } };
function nativeLayer(methodGroup: NativeMethodGroup, spec: NativeSpecInput & { palette?: PaletteId }): { surface: 'native'; methodGroup: NativeMethodGroup; spec: LayerProperties } {
  const { label, quantity, units, verticalReference, timeSupport = 'valid-time', supportsLiftFlags = false, supportsNoLift = false, palette } = spec;
  const base = { label, quantity, units, verticalReference, kind: 'scalar' as const, timeSupport, methodId: nativeMethodId(methodGroup), supportsNoLift, supportsLiftFlags, noLiftSampleValue: null, zeroOnNoLiftInterpolation: false, hideNonPositiveValues: false };
  return { surface: 'native', methodGroup, spec: palette ? { ...base, palette } : { ...base, delivery: 'samples-only' } };
}

/** Layers of the boundary-layer convergence pass: up/down that terrain flow and deep motion leave unexplained, the part they explain, 10 m wind convergence, and the whole up/down (the first two summed). */
export const CONVERGENCE_LAYER_IDS = ['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence', 'bl-w'] as const;
/** Top edge of the convergence swatch (m/s, as drawn for grids up to 4.5 km) and its clear band about zero. */
export const CONVERGENCE_SWATCH_TOP = 1.46, CONVERGENCE_SWATCH_NEUTRAL = 0.1;
/** Grids coarser than this resolve only large-scale ascent, so they draw no lines. */
export const CONVERGENCE_LINE_MAX_SPACING_M = 12_000;
/** The swatch's top in m/s on a grid of `spacingM` metres: what a line at that resolution reaches. */
export const convergenceTopMps = (spacingM: number): number => spacingM <= 4500 ? CONVERGENCE_SWATCH_TOP : spacingM <= CONVERGENCE_LINE_MAX_SPACING_M ? 0.5 : 0.2;
/** m/s of `bl-convergence` per swatch unit on a grid of `spacingM` metres: the swatch and its lines scale to what a line there reaches. */
export const convergenceScale = (spacingM: number): number => convergenceTopMps(spacingM) / CONVERGENCE_SWATCH_TOP;
/** `bl-convergence` levels, in swatch units (`convergenceScale`), traced as Convergence lines: thin, then bold. */
export const CONVERGENCE_LINE_LEVELS = [0.49, 0.87] as const;
export const isConvergenceLayer = (layer: string): layer is (typeof CONVERGENCE_LAYER_IDS)[number] => (CONVERGENCE_LAYER_IDS as readonly string[]).includes(layer);
/** Star rating layers: stars, and the limiting factor with weather flags (`decodeStarReason` in `@av/soaring`). */
export const STAR_RATING_LAYER_IDS = ['star-rating', 'star-rating-reason'] as const;
export const isStarRatingLayer = (layer: string): layer is (typeof STAR_RATING_LAYER_IDS)[number] => (STAR_RATING_LAYER_IDS as readonly string[]).includes(layer);
/**
 * A sample's public status: a convergence layer's no-lift code means the cell was not evaluated
 * (shallow, stable or showery boundary layer), a star rating's means a forecast hazard; never "no usable lift".
 */
export function sampleStatusName(code: number, layer: string): SampleStatus {
  if (code !== STATUS_NO_LIFT) return SAMPLE_STATUSES[code & STATUS_MASK]!;
  return isConvergenceLayer(layer) ? 'not-evaluated' : layer === 'star-rating' ? 'hazard' : 'no-usable-lift';
}

export const LAYER_IDS = [
  'usable-lift-msl', 'usable-lift-agl', 'precip-rate',
  'thermal-velocity', 'thermal-top-msl', 'pbl-height-agl', 'sensible-heat-flux', 'latent-heat-flux',
  'surface-lcl-msl', 'cape-jkg', 'cloud-cover-total', 'cloud-cover-low', 'sfc-temp-c', 'sfc-dewpoint-c', 'mslp-hpa',
  'wind-10m-u', 'wind-10m-v', 'wind-gust-10m', 'bl-mean-wind-u', 'bl-mean-wind-v',
  ...CONVERGENCE_LAYER_IDS, ...STAR_RATING_LAYER_IDS, 'storm-level', 'cloud-cover-mid', 'cloud-cover-high', 'visibility'
] as const;
export type LayerId = (typeof LAYER_IDS)[number];
const LAYER_ID_SET: ReadonlySet<string> = /* @__PURE__ */ new Set(LAYER_IDS);

/** Publication channel order, descriptors and default storage surfaces. */
const LAYER_REGISTRY = /* @__PURE__ */ (() => ({
  'usable-lift-msl': { surface: 'fine', spec: {
    label: 'Usable lift top (MSL)', quantity: 'usable-lift-top', verticalReference: 'MSL',
    timeSupport: 'interval-flux-endpoint-profile', methodId: LIFT_METHOD_ID, kind: 'scalar', units: 'm MSL', palette: 'lift', delivery: 'samples-only',
    supportsNoLift: true, supportsLiftFlags: true, noLiftSampleValue: null, zeroOnNoLiftInterpolation: false, hideNonPositiveValues: false
  } },
  'usable-lift-agl': { surface: 'fine', spec: {
    label: 'Usable lift depth (model AGL)', quantity: 'usable-lift-top', verticalReference: 'model-AGL',
    timeSupport: 'interval-flux-endpoint-profile', methodId: LIFT_METHOD_ID, kind: 'scalar', units: 'm AGL', palette: 'lift', delivery: 'samples-only',
    supportsNoLift: true, supportsLiftFlags: true, noLiftSampleValue: 0, zeroOnNoLiftInterpolation: true, hideNonPositiveValues: true
  } },
  'precip-rate': { surface: 'native', spec: {
    label: 'Precipitation rate', quantity: 'precipitation-rate', verticalReference: 'surface',
    timeSupport: 'interval-mean', methodId: ALL_HOURS_PRECIP_METHOD_ID, kind: 'scalar', units: 'mm/h', delivery: 'samples-only',
    supportsNoLift: false, supportsLiftFlags: false, noLiftSampleValue: null, zeroOnNoLiftInterpolation: false, hideNonPositiveValues: false
  } },
  'thermal-velocity': nativeLayer('soaring', {
    label: 'Thermal velocity', quantity: 'thermal-velocity', units: 'm/s', verticalReference: 'model-AGL',
    timeSupport: 'interval-flux-endpoint-profile', supportsLiftFlags: true
  }),
  'thermal-top-msl': nativeLayer('soaring', {
    label: 'Thermal top', quantity: 'thermal-top', units: 'm MSL', verticalReference: 'MSL',
    timeSupport: 'interval-flux-endpoint-profile', supportsLiftFlags: true
  }),
  'pbl-height-agl': nativeLayer('soaring', { label: 'Boundary-layer height', quantity: 'boundary-layer-height', units: 'm AGL', verticalReference: 'model-AGL' }),
  'sensible-heat-flux': nativeLayer('soaring', {
    label: 'Sensible heat flux', quantity: 'upward-sensible-heat-flux', units: 'W/m2', verticalReference: 'surface', timeSupport: 'interval-mean'
  }),
  'latent-heat-flux': nativeLayer('soaring', {
    label: 'Latent heat flux', quantity: 'upward-latent-heat-flux', units: 'W/m2', verticalReference: 'surface', timeSupport: 'interval-mean'
  }),
  'surface-lcl-msl': nativeLayer('cloud', { label: 'Surface LCL', quantity: 'lifting-condensation-level', units: 'm MSL', verticalReference: 'MSL' }),
  'cape-jkg': nativeLayer('surface', { label: 'CAPE', quantity: 'convective-available-potential-energy', units: 'J/kg', verticalReference: 'surface' }),
  'cloud-cover-total': nativeLayer('surface', { label: 'Total cloud cover', quantity: 'cloud-cover-total', units: '%', verticalReference: 'surface' }),
  'cloud-cover-low': nativeLayer('surface', { label: 'Low cloud cover', quantity: 'cloud-cover-low', units: '%', verticalReference: 'surface' }),
  'sfc-temp-c': nativeLayer('surface', { label: 'Surface temperature', quantity: 'air-temperature', units: 'degC', verticalReference: 'surface' }),
  'sfc-dewpoint-c': nativeLayer('surface', { label: 'Surface dewpoint', quantity: 'dew-point-temperature', units: 'degC', verticalReference: 'surface' }),
  'mslp-hpa': nativeLayer('surface', { label: 'Mean sea-level pressure', quantity: 'air-pressure', units: 'hPa', verticalReference: 'MSL' }),
  'wind-10m-u': nativeLayer('wind', { label: '10 m eastward wind', quantity: 'eastward-wind', units: 'm/s', verticalReference: 'model-AGL' }),
  'wind-10m-v': nativeLayer('wind', { label: '10 m northward wind', quantity: 'northward-wind', units: 'm/s', verticalReference: 'model-AGL' }),
  'wind-gust-10m': nativeLayer('wind', { label: '10 m wind gust', quantity: 'wind-gust', units: 'm/s', verticalReference: 'model-AGL' }),
  'bl-mean-wind-u': nativeLayer('wind', { label: 'Boundary-layer mean eastward wind', quantity: 'eastward-wind', units: 'm/s', verticalReference: 'model-AGL' }),
  'bl-mean-wind-v': nativeLayer('wind', { label: 'Boundary-layer mean northward wind', quantity: 'northward-wind', units: 'm/s', verticalReference: 'model-AGL' }),
  // Status no-lift means "not evaluated": a shallow or non-convective boundary layer, or showers nearby.
  'bl-convergence': nativeLayer('convergence', { label: 'Convergence · BL up/down (experimental)', quantity: 'boundary-layer-unexplained-upward-air-velocity', units: 'm/s', verticalReference: 'model-AGL', supportsNoLift: true }),
  'bl-terrain-w': nativeLayer('convergence', { label: 'Terrain- and wave-forced BL up/down', quantity: 'boundary-layer-explained-upward-air-velocity', units: 'm/s', verticalReference: 'model-AGL', supportsNoLift: true }),
  'bl-wind-convergence': nativeLayer('convergence', { label: '10 m wind convergence', quantity: '10m-wind-convergence', units: '1/s', verticalReference: 'surface', supportsNoLift: true }),
  'bl-w': nativeLayer('convergence', { label: 'All BL up/down, terrain flow and wave included', quantity: 'boundary-layer-mean-upward-air-velocity', units: 'm/s', verticalReference: 'model-AGL', supportsNoLift: true }),
  // Status no-lift means a forecast hazard; value 0 is night or no thermals.
  'star-rating': nativeLayer('star-rating', { label: 'Star rating (experimental)', quantity: 'paraglider-thermal-star-rating', units: 'stars', verticalReference: 'surface', timeSupport: 'interval-flux-endpoint-profile', supportsNoLift: true }),
  'star-rating-reason': nativeLayer('star-rating', { label: 'Star rating reason', quantity: 'paraglider-thermal-star-rating-reason', units: 'code', verticalReference: 'surface', timeSupport: 'interval-flux-endpoint-profile' }),
  // The map's storm bolt at each cell: 0, 1 (`PRECIP_DRY_LIGHTNING`), 2 (`PRECIP_STORM`) or 3 (`PRECIP_LIGHTNING`), as map-data's rain flags carry it.
  'storm-level': nativeLayer('storm-level', { label: 'Storm level', quantity: 'storm-level', units: 'code', verticalReference: 'surface', timeSupport: 'interval-mean' }),
  // The source's own middle and high cloud layers; their pressure bounds are in each layer's definition.
  'cloud-cover-mid': nativeLayer('cloud-bands', { label: 'Middle cloud cover', quantity: 'cloud-cover-mid', units: '%', verticalReference: 'surface' }),
  'cloud-cover-high': nativeLayer('cloud-bands', { label: 'High cloud cover', quantity: 'cloud-cover-high', units: '%', verticalReference: 'surface' }),
  'visibility': nativeLayer('visibility', { label: 'Visibility', quantity: 'visibility', units: 'm', verticalReference: 'surface' }),
} as const satisfies Record<LayerId, { surface: 'native' | 'fine'; spec: LayerProperties; methodGroup?: NativeMethodGroup }>))();

type FineLayerId = { [K in LayerId]: (typeof LAYER_REGISTRY)[K]['surface'] extends 'fine' ? K : never }[LayerId];
type DefaultRenderedLayerId = { [K in LayerId]: (typeof LAYER_REGISTRY)[K]['spec'] extends { delivery: 'samples-only' } ? never : K }[LayerId];
const FINE_LAYERS = ['usable-lift-msl', 'usable-lift-agl'] as const satisfies readonly FineLayerId[];
const DEFAULT_RENDERED_LAYERS = [] as const satisfies readonly DefaultRenderedLayerId[];
const FINE_LAYER_SET: ReadonlySet<LayerId> = /* @__PURE__ */ new Set<FineLayerId>(FINE_LAYERS satisfies Exclude<FineLayerId, (typeof FINE_LAYERS)[number]> extends never ? readonly FineLayerId[] : never);
const DEFAULT_RENDERED_SET: ReadonlySet<LayerId> = /* @__PURE__ */ new Set<DefaultRenderedLayerId>(DEFAULT_RENDERED_LAYERS satisfies Exclude<DefaultRenderedLayerId, (typeof DEFAULT_RENDERED_LAYERS)[number]> extends never ? readonly DefaultRenderedLayerId[] : never);

export const LAYERS: Readonly<Record<LayerId, LayerSpec>> =
  /* @__PURE__ */ (() => Object.fromEntries(LAYER_IDS.map(id => [id, { id, ...LAYER_REGISTRY[id].spec }])) as Record<LayerId, LayerSpec>)();

export function nativeLayerMethodGroup(id: string): NativeMethodGroup | undefined {
  const entry = isLayerId(id) ? LAYER_REGISTRY[id] : undefined;
  return entry && 'methodGroup' in entry ? entry.methodGroup : undefined;
}

export function isNativeThermalLayer(id: string): boolean {
  const entry = isLayerId(id) ? LAYER_REGISTRY[id] : undefined;
  return entry?.surface === 'native' && entry.spec.supportsLiftFlags;
}

export function isPaletteId(value: string): value is PaletteId {
  return PALETTE_ID_SET.has(value);
}
export function isLayerId(value: string): value is LayerId {
  return LAYER_ID_SET.has(value);
}
export function layerSurface(layer: LayerId): 'native' | 'fine' {
  return FINE_LAYER_SET.has(layer) ? 'fine' : 'native';
}
/** Native-method layers read model columns, so their builds publish native profile packs. */
export function publishesNativeProfiles(layers: readonly LayerId[]): boolean {
  return layers.some(id => 'methodGroup' in LAYER_REGISTRY[id]);
}
export function renderedLayers(layers: readonly LayerId[], descriptors?: Readonly<Record<string, Pick<LayerSpec, 'delivery'>>>): LayerId[] {
  return layers.filter(id => descriptors ? descriptors[id]?.delivery !== 'samples-only' : DEFAULT_RENDERED_SET.has(id));
}
function layerPalette(layer: LayerId): PaletteId {
  const palette = LAYERS[layer].palette;
  if (!palette) throw new RangeError(`Layer ${layer} has no raster palette`);
  return palette;
}
export function paletteBinLabel(edges: readonly number[], colorCount: number, index: number): string {
  const from = edges[index], to = edges[index + 1];
  if (to === undefined) return `≥ ${from}`;
  return index === colorCount - 1 ? `${from}–${to}+` : `${from}–${to}`;
}
export function paletteBinIndex(layer: LayerId, value: number | null, status: number, colorCount?: number): number {
  const code = status & STATUS_MASK;
  if (code >= STATUS_UNAVAILABLE) return -1;
  const spec = LAYERS[layer];
  if ((spec.supportsNoLift && code === STATUS_NO_LIFT) || value === null || !Number.isFinite(value) || (spec.hideNonPositiveValues && value <= 0)) return -1;
  const palette = PALETTES[layerPalette(layer)];
  const maxBin = Math.min(colorCount ?? palette.colors.length, palette.edges.length) - 1;
  for (let i = maxBin; i > 0; i--) if (value >= palette.edges[i]) return i;
  return 0;
}
/** @internal */
export function paletteColor(layer: LayerId, value: number | null, status: number): string | null {
  const palette = PALETTES[layerPalette(layer)];
  const bin = paletteBinIndex(layer, value, status, palette.colors.length);
  return bin < 0 ? null : palette.colors[bin];
}

/** @internal */
export function validateSampleFlags(bytes: Uint8Array, expectedLength: number, layer?: string, mask?: CoverageMask, key = 'samples'): void {
  if (bytes.length !== expectedLength) throw new Error(`samples length ${bytes.length}, expected ${expectedLength}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const spec = layer !== undefined && isLayerId(layer) ? LAYERS[layer] : null;
  for (let offset = 0; offset < bytes.length; offset += CELL_BYTES) {
    const index = offset / CELL_BYTES;
    validateSampleCell(view, offset, spec, key, mask ? getBit(mask.output, index) || getBit(mask.halo, index) : undefined);
  }
}

/** Validate one wire record; flat and block storage share the same value/flag rules. */
export function validateSampleCell(view: DataView, offset: number, spec: LayerSpec | null, key: string, active?: boolean): void {
  const flags = view.getUint8(offset + 4), status = flags & STATUS_MASK;
  if ((flags & ~(STATUS_MASK | SUPPORT_MASK)) !== 0) throw new Error(`invalid support bits at offset ${offset} in ${key}`);
  if (spec && ((!spec.supportsNoLift && status === STATUS_NO_LIFT) || (!spec.supportsLiftFlags && (flags & SUPPORT_MASK) !== 0))) throw new Error(`invalid ${spec.id} lift flags at offset ${offset} in ${key}`);
  if (status === STATUS_OUTSIDE && flags !== STATUS_OUTSIDE) throw new Error(`invalid outside-domain support bits at offset ${offset} in ${key}`);
  if (status < STATUS_UNAVAILABLE && !Number.isFinite(view.getFloat32(offset, true))) throw new Error(`non-finite sample value at offset ${offset} in ${key}`);
  if (active !== undefined && (status === STATUS_OUTSIDE) === active) throw new Error(`Sample coverage mismatch in ${key}`);
}

export const XC_MIN_KM = 10;
export const XC_POLARS = ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'] as const;
export type XcPolarId = (typeof XC_POLARS)[number];
export const DEFAULT_XC_POLAR = 'pg-sport' satisfies XcPolarId;
export const isXcPolar = (value: unknown): value is XcPolarId => (XC_POLARS as readonly unknown[]).includes(value);
export const XC_ROUTE_MODES = ['fai', 'flat', 'oar', 'open'] as const;
export type XcRouteMode = (typeof XC_ROUTE_MODES)[number];
export type XcShapeMode = 'open' | 'triangle';
export type XcWindowMode = 'hour' | 'day';

