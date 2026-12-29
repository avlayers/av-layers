import {
  baseUnitSystem,
  formatAltitude,
  formatClimbRate,
  formatNumber,
  GUST_CAUTION_KMH,
  LOW_WIND_DEPTH_M,
  resolvedClimbUnit,
  type DisplayUnits
} from '@av/client';
import { CONVERGENCE_LINE_MAX_SPACING_M, SKY_COVER_TIERS } from '@av/contracts/layers';
import { LIGHTNING_MODELS, VISIBILITY_MODELS } from '@av/contracts/model-options';
import {
  displayedGustSpeed,
  displayedWindSpeed,
  formatPrecipitation,
  KPH_PER_MPS,
  METRES_PER_FOOT,
  METRES_PER_MILE,
  windSpeedUnitLabel
} from '@av/contracts/units';
import {
  CONVECTION_RESOLVING_SPACING_M,
  DEFAULT_SOARING_PARAMETERS,
  STAR_RATING_PARAMETERS,
  STORM_BOLT_PARAMETERS
} from '@av/soaring/parameters';
import type { Sky } from '@av/windgram/sky';
import { SNOWGLOBE_RADIUS_M } from '../../app/snowglobe-state';
import { fieldButton } from '../../layers/channels';
import { CLIMB_DRAWN_MPS, CLOUD_COVER_CLEAR_PCT, scalarLayer } from '../../layers/registry';
import { visibilityThresholds } from '../../layers/visibility';
import type { GlyphId } from '../../ui/glyphs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { LAYER_FIELDS } from '../controls/field-overlays';
import { modelLabel } from '../controls/topbar-model';
import { SATELLITE_TILES } from '../map/basemap';
import {
  RELIEF_MIN_M,
  RIDGE_WIND_AGL_M,
  SINK_MPS,
  TOO_STRONG_GUST_MPS,
  TOO_STRONG_MPS
} from '../ridge/ridge-rules';
import { RIDGE_EXPERIMENTAL_LABEL } from '../ridge/ridge-status';
import { ALOFT_M, GUST_CROSS_KMH, GUST_OFF_KMH, ROUGH_MPS, STRONG_MPS } from '../sites/launch-fit';
import {
  ISOBAR_MAJOR_STEP_HPA,
  ISOBAR_STEP_HPA,
  ISOBAR_SYNOPTIC_MAJOR_STEP_HPA,
  ISOBAR_SYNOPTIC_STEP_HPA
} from '../sky/isobars';
import { XC_MIN_KM } from '../xc/xc-status';

export type GuideTab = 'windgram' | 'examples' | 'symbols' | 'map' | 'accuracy' | 'controls';

export const GUIDE_TABS: readonly (readonly [id: GuideTab, label: string])[] = [
  ['windgram', 'Windgram'],
  ['examples', 'Examples'],
  ['symbols', 'Symbols'],
  ['map', 'Map'],
  ['accuracy', 'Accuracy'],
  ['controls', 'Controls']
];

export interface GuideRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly detail?: string;
  readonly badge?: string;
}

export interface MapFieldInfo extends GuideRow {
  readonly field: (typeof LAYER_FIELDS)[number];
}

interface ControlRow {
  readonly icon: GlyphId;
  readonly mouse: string;
  readonly touch: string;
}

interface ControlSection {
  readonly title: string;
  readonly rows: readonly ControlRow[];
}

/** Upper-air scenarios whose featured cloud/wave/storm structure extends above the soaring band. */
export const FULL_HEIGHT_SCENARIOS = new Set<string>([
  'mountain-wave',
  'cirrus-shield',
  'overdevelopment',
  'loaded-gun',
  'inverted-v'
]);

const SURFACE_WIND_M = 10;
const CAPE_MODERATE_JKG = scalarLayer('cape-jkg')?.bands?.[1]?.from ?? 250;
const CAPE_STRONG_JKG = 1000;
const CLOUD_VALIDATION_CEILING_FT = 12_000;
const CLOUD_BASE_MEDIAN_M = 378;
const CLOUD_BASE_BIAS_M = 242;
const CLOUD_BASE_LARGE_MISS_M = 500;
const GRID_EXAMPLE_M = 7000;

function altText(metres: number, units: DisplayUnits): string {
  const rounded = baseUnitSystem(units) === 'imperial'
    ? Math.round((metres / METRES_PER_FOOT) / 10) * 10 * METRES_PER_FOOT
    : metres;
  return formatAltitude(rounded, units);
}

function distText(metres: number, units: DisplayUnits): string {
  if (baseUnitSystem(units) === 'imperial') {
    const mi = metres / METRES_PER_MILE;
    return `${formatNumber(mi, mi < 10 ? 1 : 0)} mi`;
  }
  const km = metres / 1000;
  return `${formatNumber(km, km < 10 && km % 1 !== 0 ? 1 : 0)} km`;
}

/** Leads with model-picker `km` spacing and adds imperial `mi` in parentheses so grid thresholds stay comparable. */
function gridSpacingText(metres: number, units: DisplayUnits): string {
  const km = metres / 1000;
  const kmLabel = `${formatNumber(km, km < 10 && km % 1 !== 0 ? 1 : 0)} km`;
  return baseUnitSystem(units) === 'imperial' ? `${kmLabel} (${distText(metres, units)})` : kmLabel;
}

function windText(mps: number, units: DisplayUnits): string {
  return `${displayedWindSpeed(mps, units)} ${windSpeedUnitLabel(units)}`;
}

function gustText(mps: number, units: DisplayUnits): string {
  return `${displayedGustSpeed(mps, units)} ${windSpeedUnitLabel(units)}`;
}

function rainText(mmPerHr: number, units: DisplayUnits): string {
  const value = formatPrecipitation(mmPerHr, units);
  return baseUnitSystem(units) === 'imperial' ? `${value} in/h` : `${value} mm/h`;
}

/** Matches `windgram-key.ts` exact sink display (1.2 m/s / 236 ft/min) so Tab 1 and Tab 4 agree. */
function thermalSinkText(units: DisplayUnits): string {
  if (resolvedClimbUnit(units) === 'ft/min') {
    const fpm = Math.round(DEFAULT_SOARING_PARAMETERS.sinkRateMps * 60 / METRES_PER_FOOT);
    return `${formatNumber(fpm)} ft/min`;
  }
  return formatClimbRate(DEFAULT_SOARING_PARAMETERS.sinkRateMps, units);
}

/** Ridge key rounds imperial climb to 10 ft/min (`ridge-key.ts`); mirror it here so Key and Guide agree. */
function ridgeSinkText(units: DisplayUnits): string {
  if (resolvedClimbUnit(units) === 'ft/min') {
    const fpm = Math.round((SINK_MPS * 60 / METRES_PER_FOOT) / 10) * 10;
    return `${formatNumber(fpm)} ft/min`;
  }
  return formatClimbRate(SINK_MPS, units);
}

function joinModels(ids: readonly string[]): string {
  const names = ids.map(id => modelLabel(id as Parameters<typeof modelLabel>[0]));
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

export const GUIDE_COPY = {
  barbNote: 'Staff points into the wind; feathers show speed',
  recordedNote: 'Compare real recorded forecast days on the standalone gallery (requires connection)',
  recordedOffline: 'Recorded days gallery needs a connection',
  southernExampleNote: 'Synthetic sample site sits at 37.65° N (Northern Hemisphere barbs)',
  windRoseTitle: 'Ground wind and sectors',
  windRoseBody: 'Wedge sits upwind pointing downwind; solid green good, hatched possible',
  windRoseDetail: 'Dial tints by speed and gust; solid red face on tailwind, lee, or over limit; red ring on hazard or LEE aloft'
} as const;

/** All 20 offline synthetic scenarios grouped into four pilot-facing weather regimes. */
export const EXAMPLE_GROUPS: readonly (readonly [title: string, ids: readonly string[]])[] = [
  ['Thermals and blue sky', ['spring-thermic', 'blue-day', 'cumulus-streets', 'high-desert', 'humid-popcorn']],
  ['Capped, inverted, and clouded', ['inversion-cap', 'spread-out', 'cu-under-deck', 'fog-burnoff', 'stratus-overcast', 'stable-winter']],
  ['Wind, ridge, and wave', ['ridge-wind', 'shear-no-lift', 'mountain-wave', 'sea-breeze']],
  ['Storms and fronts', ['overdevelopment', 'loaded-gun', 'inverted-v', 'cirrus-shield', 'cold-front']]
];

export function launchMarkerRows(units: DisplayUnits): readonly GuideRow[] {
  const strong = windText(STRONG_MPS, units);
  const gustCheck = gustText(GUST_CROSS_KMH / KPH_PER_MPS, units);
  const gustOff = gustText(GUST_OFF_KMH / KPH_PER_MPS, units);
  const aloft = windText(ROUGH_MPS, units);
  const aloftH = altText(ALOFT_M, units);
  return [
    { id: 'wind-on', title: 'Wind on', body: 'Within a good launch sector and speed limits', detail: `Gusts below ${gustCheck} and wind aloft below ${aloft}` },
    { id: 'check', title: 'Check', body: 'Possible sector, estimated sector, or gusty', detail: `Gusts ${gustCheck} to under ${gustOff}, or wind caution` },
    { id: 'plain', title: 'Plain', body: 'Light wind, any-direction launch, or no sectors listed' },
    { id: 'wind-off', title: 'Wind off', body: 'Tailwind, lee aloft, or wind over limit', detail: `Surface wind ≥ ${strong}, gust ≥ ${gustOff}, or ${aloftH} AGL ≥ ${aloft}` },
    { id: 'hazard', title: 'Hazard', body: 'Storm, heavy rain, strong gusts, or gale aloft', detail: 'Red triangle overrides green wind fit' },
    { id: 'unchecked', title: 'Unchecked', body: 'Wind, gust, or hazard data still unread or missing', detail: 'Dashed ring until all wind, gust, and hazard checks load' }
  ];
}

export function pointSymbolRows(units: DisplayUnits): readonly GuideRow[] {
  const gustCaution = gustText(GUST_CAUTION_KMH / KPH_PER_MPS, units);
  const gustHazard = gustText(STAR_RATING_PARAMETERS.gustHazardKmh / KPH_PER_MPS, units);
  const sfcGale = windText(STAR_RATING_PARAMETERS.columnGaleKmh / KPH_PER_MPS, units);
  const lowWind = windText(STAR_RATING_PARAMETERS.lowWindHazardKmh / KPH_PER_MPS, units);
  const pairedGale = windText(STAR_RATING_PARAMETERS.galeKmh / KPH_PER_MPS, units);
  const extremeAloft = windText(STAR_RATING_PARAMETERS.extremeAloftKmh / KPH_PER_MPS, units);
  const roughAloft = windText(ROUGH_MPS, units);
  const lowDepth = altText(LOW_WIND_DEPTH_M, units);
  const aloftH = altText(ALOFT_M, units);
  const stormR = distText(STAR_RATING_PARAMETERS.stormDilationRadiusM, units);
  const stormRing = distText(STAR_RATING_PARAMETERS.stormRingRadiusM, units);
  const rainHaz = rainText(STAR_RATING_PARAMETERS.rainHazardMmPerHour, units);
  const showerRain = rainText(STAR_RATING_PARAMETERS.showersRainMmPerHour, units);
  const stormRain = rainText(STORM_BOLT_PARAMETERS.rainMmPerHour, units);
  const fineGrid = gridSpacingText(CONVECTION_RESOLVING_SPACING_M, units);
  const vis = visibilityThresholds(units);
  const visModels = joinModels(VISIBILITY_MODELS);
  const lightningModels = joinModels(LIGHTNING_MODELS);
  const minStars = '½';
  return [
    { id: 'stars', title: `Stars (${minStars}–5★)`, body: `${minStars} to 5★ soaring rating for comparing regions`, detail: 'Hazard hours replace stars with a warning badge (hatched on map); blank means night or no thermals' },
    { id: 'storm', title: 'Storm / Storm nearby', body: `Hard hazard at cell or within ${stormR}; ${STAR_RATING_PARAMETERS.stormRingStars}★ cap within ${stormRing}`, detail: `Rain ≥ ${stormRain} + CAPE ≥ ${STORM_BOLT_PARAMETERS.parameterisedCapeJkg} J/kg (${STORM_BOLT_PARAMETERS.resolvingCapeJkg} on ≤ ${fineGrid} grids), or dry lightning on ${lightningModels}` },
    { id: 'rain', title: 'Precip / Showers', body: `Hard hazard from ${rainHaz} rain, or ${showerRain} with CAPE ≥ ${STAR_RATING_PARAMETERS.showersCapeJkg} J/kg`, detail: `Light rain tapers stars down to ${STAR_RATING_PARAMETERS.wetStars}★ (wet badge once capped)` },
    { id: 'gust', title: 'Gusts', body: `Caution from ${gustCaution}, hard hazard from ${gustHazard}`, detail: `${SURFACE_WIND_M} m AGL gusts above model ground` },
    { id: 'wind-low', title: 'Low-level wind', body: `Strong wind from surface to ${lowDepth} AGL`, detail: `Hard hazard from ${sfcGale} at surface or ${lowWind} in layer` },
    { id: 'wind-aloft', title: 'Wind aloft / Rough aloft', body: `Checks span ${lowDepth} AGL to top of lift or near ridge; Rough aloft ≥ ${roughAloft} at ${aloftH} AGL`, detail: `Hard hazard ≥ ${lowWind} unshielded (≥ ${pairedGale} paired low + upper; ≥ ${extremeAloft} even shielded or high)` },
    { id: 'shear', title: 'Sheared lift', body: 'Vertical wind shear breaks up weak thermals', detail: 'Low buoyancy-to-shear ratio across the convective layer' },
    { id: 'airspace', title: 'Airspace · No-go', body: 'Controlled, caution, or restricted volume over the point', detail: 'Floor solid, ceiling dashed on the Windgram (both dashed for caution, TMZ, RMZ)' },
    { id: 'visibility', title: 'Low visibility', body: `Surface visibility below ${vis.reduced} (very low below ${vis.veryLow})`, detail: `Available on ${visModels}` },
    { id: 'no-storm-data', title: 'No storm data', body: 'Daytime storm input missing for this hour', detail: 'Shown as a warning triangle on the point card' },
    { id: 'incomplete', title: 'Incomplete checks', body: 'Some wind, gust, rain, CAPE, or storm inputs are missing', detail: `Stars cap at ${STAR_RATING_PARAMETERS.missingHazardDataStars}★ until all checks are available` },
    { id: 'grid-edge', title: 'Grid edge', body: `Within ${stormR} of a regional model border`, detail: 'Nearby storm or rain outside the grid may be missed' }
  ];
}

export const SKY_SYMBOL_GROUPS: readonly (readonly [title: string, skies: readonly Sky[]])[] = [
  ['Dry sky', ['clear', 'fair', 'high', 'partly', 'broken', 'overcast']],
  ['Rain and showers', ['drizzle', 'light-showers', 'rain', 'showers', 'heavy']],
  ['Winter precipitation', ['sleet', 'light-snow', 'snow-showers', 'snow', 'heavy-snow']],
  ['Storms and missing', ['dry-storm', 'thunder-showers', 'storm', 'unknown']]
];

export const CLOCK_ROWS: readonly GuideRow[] = [
  { id: 'ribbon', title: 'Star ribbon', body: 'Hour-by-hour colour bar along the Clock tape', detail: 'Hatched: hazard · Dashed: unavailable · Dark band: night' },
  { id: 'chips', title: 'Day chips and outlook', body: 'Tap a day to jump; arrows ↑ ↓ flag large run-to-run shifts', detail: 'Hollow chips open multi-day Windgram outlook; last chip switches to the next model' },
  { id: 'glide-route', title: 'Glide and Route', body: 'Glide traces terrain clearance from a pin; Route samples weather at arrival', detail: 'Triangles draw FAI sectors and 5% / 20% closing rings' }
];

export function mapFieldRows(units: DisplayUnits): readonly MapFieldInfo[] {
  const imperial = baseUnitSystem(units) === 'imperial';
  const thermalSink = thermalSinkText(units);
  const ridgeH = altText(RIDGE_WIND_AGL_M, units);
  const ridgeSink = ridgeSinkText(units);
  const ridgeWind = windText(TOO_STRONG_MPS, units);
  const ridgeGust = gustText(TOO_STRONG_GUST_MPS, units);
  const relief = altText(RELIEF_MIN_M, units);
  const climbMin = formatClimbRate(CLIMB_DRAWN_MPS, units);
  const xcMin = imperial ? `${Math.round(XC_MIN_KM * 1000 / METRES_PER_MILE)} mi` : `${XC_MIN_KM} km`;
  const vis = visibilityThresholds(units);
  const visModels = joinModels(VISIBILITY_MODELS);

  const copyByField: Readonly<Record<(typeof LAYER_FIELDS)[number], { readonly body: string; readonly detail?: string }>> = {
    lift: {
      body: `Dry usable thermal top in AGL or MSL after ${thermalSink} sink`,
      detail: 'Uncapped by cloud base · Clear where updrafts stay below sink'
    },
    ridge: {
      body: `Upslope net climb at ${ridgeH} AGL after ${ridgeSink} sink`,
      detail: `Too strong ≥ ${ridgeWind} or gust ≥ ${ridgeGust} · Clear under ${relief} relief · Hatches toggle in key`
    },
    'bl-convergence': {
      body: 'Boundary-layer rising and sinking air',
      detail: 'Terrain and wave toggle switches between convergence alone and all vertical motion'
    },
    'star-rating': {
      body: '½ to 5★ soaring rating for comparing regions',
      detail: 'Hatched cells mark hard hazards · Blank means night or no thermals'
    },
    'xc-distance': {
      body: 'Reachable Open or Triangle distance for 4 wings',
      detail: `Day peak or From hour · Arrows show best open course · Clear under ${xcMin}`
    },
    'thermal-velocity': {
      body: 'Peak net climb rate in dry thermals',
      detail: `Clear below ${climbMin}`
    },
    'cape-jkg': {
      body: 'Convective energy for deep storm clouds (J/kg)',
      detail: `Clear below ${CAPE_MODERATE_JKG} · Strong storm potential above ${formatNumber(CAPE_STRONG_JKG)} when uncapped`
    },
    'surface-lcl-msl': {
      body: 'Cumulus base altitude above sea level (MSL)',
      detail: 'Clear over blue sky without cumulus'
    },
    'cloud-cover-total': {
      body: 'Total sky cloud fraction across all heights',
      detail: `Clear below ${CLOUD_COVER_CLEAR_PCT}% · Both cirrus and low overcast read high`
    },
    visibility: {
      body: 'Surface horizontal visibility in fog, haze, or rain',
      detail: `Very low < ${vis.veryLow} · Reduced < ${vis.reduced} · Clear ≥ ${vis.clear} · ${visModels}`
    }
  };

  return LAYER_FIELDS.map(field => {
    const button = fieldButton(field);
    const copy = copyByField[field];
    return {
      id: field,
      field,
      title: button.title,
      body: copy.body,
      detail: copy.detail,
      badge: button.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined
    };
  });
}

export function mapOverlayRows(units: DisplayUnits): readonly GuideRow[] {
  const convMax = gridSpacingText(CONVERGENCE_LINE_MAX_SPACING_M, units);
  const lightningModels = joinModels(LIGHTNING_MODELS);
  return [
    { id: 'clouds', title: 'Clouds', body: `Shaded cloud veil with ${SKY_COVER_TIERS.broken}% BKN and ${SKY_COVER_TIERS.overcast}% OVC total-cover contours`, detail: 'Hidden while Cloud cover draws as the Field' },
    { id: 'rain', title: 'Precip and storms', body: 'Precipitation rate plus storm bolts', detail: `Diamond bolt marks storm with model lightning on ${lightningModels}` },
    { id: 'isobars', title: 'Isobars', body: `Sea-level pressure every ${ISOBAR_STEP_HPA} hPa (bold ${ISOBAR_MAJOR_STEP_HPA} hPa; ${ISOBAR_SYNOPTIC_STEP_HPA} / ${ISOBAR_SYNOPTIC_MAJOR_STEP_HPA} hPa zoomed out)`, detail: 'Tighter spacing means stronger gradient wind; H / L mark centres' },
    { id: 'convergence', title: 'Convergence lines', badge: RIDGE_EXPERIMENTAL_LABEL, body: 'Traced rising-air lines drawn over another Field', detail: `Available on fine grids ≤ ${convMax} (except HRDPS)` },
    ...(AIRSPACE_TAG ? [{ id: 'airspace', title: 'Airspace', body: 'Controlled, no-go, and dashed caution boundaries', detail: 'Open the point card airspace badge for a vertical cross-section' }] : []),
    ...(SATELLITE_TILES ? [{ id: 'satellite', title: 'Satellite', body: 'Aerial imagery with optional seasonal presets', detail: 'Needs a connection; stays off in offline areas' }] : [])
  ];
}

export function windControlRows(units: DisplayUnits): readonly GuideRow[] {
  const basin = distText(2 * SNOWGLOBE_RADIUS_M, units);
  return [
    { id: 'wind-style', title: 'Trails · Barbs · Both', body: 'Switch animated wind streams and WMO barbs in Layers', detail: 'Map barbs draw monochrome with speed labels' },
    { id: 'wind-column', title: 'Wind column', body: `Drag from TOL (top of lift) down through height rungs to SFC (${SURFACE_WIND_M} m)`, detail: 'Tap AGL / MSL to switch reference; underground MSL rungs dim' },
    { id: 'terrain-3d', title: '3D terrain and 3D view', body: `3D tilts terrain under the map; Point card ··· → 3D view opens the ${basin} launch basin`, detail: 'Basin shows thermal columns, clouds, ridge arrows, glide ring, and airspace' }
  ];
}

/** Validated GFS cloud tiers from `docs/science.md` (July 2025, 220 US airports). */
export const CLOUD_VALIDATION: readonly (readonly [tier: string, pct: number])[] = [
  ['Blue', 33],
  ['Maybe', 50],
  ['Cumulus', 57],
  ['Spreads out', 73]
];

export function accuracySummary(units: DisplayUnits): {
  readonly gridNote: string;
  readonly cloudLead: string;
  readonly cloudBase: string;
  readonly storms: string;
  readonly stormsDetail: string;
} {
  const imperial = baseUnitSystem(units) === 'imperial';
  const gridLabel = gridSpacingText(GRID_EXAMPLE_M, units);
  const ceiling = imperial ? `${formatNumber(CLOUD_VALIDATION_CEILING_FT)} ft` : `${formatNumber(Math.round(CLOUD_VALIDATION_CEILING_FT * METRES_PER_FOOT / 100) * 100)} m`;
  const median = altText(CLOUD_BASE_MEDIAN_M, units);
  const bias = altText(CLOUD_BASE_BIAS_M, units);
  const large = altText(CLOUD_BASE_LARGE_MISS_M, units);
  return {
    gridNote: `A ${gridLabel} cell spans an entire side valley; individual ridges and thermal triggers smooth out`,
    cloudLead: `Cloud observed (≤ ${ceiling}) at 220 US airports by forecast tier (GFS, July 2025):`,
    cloudBase: `GFS July 2025 (US): median error ${median}, median bias +${bias} high; 39% off by more than ${large}`,
    storms: 'Lightning near about 1 in 5 forecast storm bolts; about 2 in 3 lightning areas missed',
    stormsDetail: 'GFS and RRFS summer eastern US (GOES-19 GLM); ICON, HRDPS, WRF, winter, and western US remain unscored'
  };
}

export const UNRESOLVED_RISKS: readonly { readonly id: string; readonly icon: GlyphId; readonly title: string; readonly body: string }[] = [
  { id: 'rotor', icon: 'wind-aloft', title: 'Rotor and lee turbulence', body: 'Strong cross-ridge flow creates turbulent sink behind crests' },
  { id: 'valley', icon: 'wind', title: 'Local valley wind strength', body: 'Narrow constrictions and thermal venturi accelerate locally' },
  { id: 'outflow', icon: 'storm', title: 'Single-cell outflow and gust fronts', body: 'Outflow surges travel far ahead of rain' },
  { id: 'micro', icon: 'warn', title: 'Dust devils, cables, trees, and traffic', body: 'Micro-scale launch and landing hazards stay below model resolution' }
];

export const CONTROL_SECTIONS: readonly ControlSection[] = [
  {
    title: 'Clock and time',
    rows: [
      { icon: 'day', mouse: 'Drag the timeline or use ← / → for hours, Page Up / Down for days', touch: 'Drag the timeline or day strip to scrub hours' },
      { icon: 'days', mouse: 'Click a day chip to jump; click Now to return', touch: 'Tap a day chip to jump; tap Now to return' }
    ]
  },
  {
    title: 'Map and layers',
    rows: [
      { icon: 'aim', mouse: 'Click the map or a launch for the point card; hover reads values live', touch: 'Tap the map or a launch for the point card' },
      { icon: 'field', mouse: 'Click the active Field or Clouds / Precip caret to open its key', touch: 'Tap the active Field or Clouds / Precip caret for its key; long-press a dock icon to name it' },
      { icon: 'peek', mouse: 'Press P or hold Space to peek at bare terrain', touch: 'Pan or zoom to inspect under the centre reticle; tap its chip for the point card, or hold the eye button to peek' },
      { icon: 'orbit', mouse: 'Right-drag or Ctrl-drag to rotate and tilt; Shift-drag zooms to box', touch: 'Tap 3D, then drag the orbit pad on the right rail, or twist and slide two fingers to rotate and tilt' }
    ]
  },
  {
    title: 'Wind column',
    rows: [
      { icon: 'tol', mouse: 'Click or drag heights, or press A for AGL / MSL and W for wind', touch: 'Slide one finger from TOL through heights to SFC without lifting' }
    ]
  },
  {
    title: 'Point card and Windgram',
    rows: [
      { icon: 'wind', mouse: 'Click the wind rose for day wind; press Enter for Windgram, 1 / 3 for days', touch: 'Tap the wind rose for day wind; tap the handle to open charts' },
      { icon: 'windgram', mouse: 'Hover or click the Windgram to inspect altitude, climb, wind, and temperature', touch: 'Drag across the Windgram to read altitude, climb, wind, and temperature' },
      { icon: 'full-screen', mouse: 'Click the expand icon for full-screen charts; press Esc to step back', touch: 'Pull the handle down to collapse charts back to the card' }
    ]
  },
  {
    title: 'Glide and Route',
    rows: [
      { icon: 'launch', mouse: 'Open Glide from the point card wing icon; right-click to move launch', touch: 'Open Glide from the point card wing icon; drag launch or arrival pins' },
      { icon: 'route-planner', mouse: 'Press X for Route; right-click to add, drag midpoints, double-click or right-click a turnpoint to remove, Ctrl+Z to undo', touch: 'Open Route, then long-press the map or tap + to add turnpoints, drag midpoints, or use Draw' }
    ]
  }
];
