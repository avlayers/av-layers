import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import { cappedPeakNetClimbMps, cloudBaseM, KPH_PER_MPS, METRES_PER_FOOT, MPH_PER_MPS, pilotCeiling, windSpeedUnitLabel } from '@av/contracts/units';
import { gridSpacingM, normalizeLon, type Grid } from '@av/contracts/geometry';
import { renderedLayers, SUPPORT_PARCEL_CROSSING, SUPPORT_PROFILE_TOP, SUPPORT_PBL_CLOSURE, SUPPORT_CUMULUS,
  SUPPORT_OVERDEVELOPED, SUPPORT_CLOUD_CAPPED, CONVERGENCE_SWATCH_NEUTRAL, CONVERGENCE_SWATCH_TOP, convergenceTopMps, type LayerId } from '@av/contracts/layers';
import { layerRasterMaxZoom, renderedFrames, type ManifestV5 } from '@av/contracts/publication';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { PaletteSummary, PinnedBuild, FrameSample, FrameSampleLayer, GeoPoint, PointFrame } from './client-types.ts';
import { FEET_PER_MINUTE_TO_MPS, NATIVE_DIAGNOSTIC_PARAMETERS, shearedLift, STAR_RATING_PARAMETERS, windFromComponents, type StarFactor } from '@av/soaring';
import { assessHour, boltLevel, hourStars, RING_SUPPRESSING_FACTORS, STORM_WORD_FACTORS, type HourAssessment } from './client-assessment.ts';
import { runCycle } from './client-time.ts';

/** Highest zoom of the layer's raster tiles; below `layerMaxZoom` on builds whose numeric map-data draws the detail. */
export { layerRasterMaxZoom };

export type UnitSystem = 'metric' | 'imperial';
export { pointSeriesSelection } from './client-point.ts';

const numberFormats = new Map<number, Intl.NumberFormat>();
let groupSeparator = ',';

/**
 * Sets the thousands separator from a BCP 47 language: `,` where the decimal mark is `.`, else a narrow no-break
 * space (SI), so `1,503 m` never reads as 1.5 m. The decimal mark stays `.` everywhere.
 */
export function setNumberLanguage(language: string): void {
  try {
    groupSeparator = new Intl.NumberFormat(language).formatToParts(1.5).find(part => part.type === 'decimal')?.value === '.' ? ',' : '\u202f';
  } catch { groupSeparator = ','; }
}

/** A number with thousands separators and exactly `digits` decimals (`10,500`, `2.5`); a value that rounds to zero reads `0`, never `-0`. */
export function formatNumber(value: number, digits = 0): string {
  let format = numberFormats.get(digits);
  if (!format) numberFormats.set(digits, format = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: 'negative' }));
  const text = format.format(value);
  return groupSeparator === ',' ? text : text.replaceAll(',', groupSeparator);
}

export function formatAltitude(meters: number | null, unitSystem: UnitSystem): string {
  return meters === null || !Number.isFinite(meters) ? '—' : `${formatNumber(unitSystem === 'imperial' ? meters / METRES_PER_FOOT : meters)} ${unitSystem === 'imperial' ? 'ft' : 'm'}`;
}

/** A climb rate in m/s, or ft/min rounded to 5 in imperial; '—' without one. */
export function formatClimbRate(mps: number | null, unitSystem: UnitSystem, digits = 1): string {
  if (mps === null || !Number.isFinite(mps)) return '—';
  return unitSystem === 'imperial'
    ? `${formatNumber(Math.round(mps / FEET_PER_MINUTE_TO_MPS / 5) * 5)} ft/min`
    : `${formatNumber(mps, digits)} m/s`;
}

/** Recover fine terrain only from two valid values with the same sampled surface. */
export function deriveTerrainM(frame: FrameSample, build: PinnedBuild): number | null {
  const msl = frame.layers['usable-lift-msl'], agl = frame.layers['usable-lift-agl'];
  if (!msl || !agl || msl.status !== 'valid' || agl.status !== 'valid' || msl.value === null || agl.value === null || msl.interpolated || agl.interpolated || msl.support !== agl.support) return null;
  if (msl.surfaceId === agl.surfaceId &&
    build.manifest.surfaces.find(surface => surface.id === msl.surfaceId)?.kind === 'fine' && build.manifest.descriptors.layers['usable-lift-agl'].verticalReference === 'terrain-AGL') return msl.value - agl.value;
  return null;
}

/** Map values retain their own statuses, flags and source surface. */
export function pointMapLift(frame: FrameSample | undefined, build: PinnedBuild) {
  const msl: FrameSampleLayer | undefined = frame?.layers['usable-lift-msl'];
  const agl: FrameSampleLayer | undefined = frame?.layers['usable-lift-agl'];
  return {
    msl, agl,
    mslM: msl?.status === 'valid' ? msl.value : null,
    aglM: agl?.status === 'valid' ? agl.value : null,
    terrainM: frame ? deriveTerrainM(frame, build) : null
  };
}

export function formatMapLiftCell(cell: FrameSampleLayer | undefined, units: UnitSystem): string {
  switch (cell?.status) {
    case 'valid': return formatAltitude(cell.value, units);
    case 'no-usable-lift': return 'no usable lift';
    case 'outside-domain': return 'outside coverage';
    default: return 'unavailable';
  }
}

/** Short label for a point outside a model's coverage domain: `Outside GFS`, `Outside ICON-EU`, or `Outside coverage`. */
export function outsideCoverageLabel(modelId?: string | null): string {
  const name = modelId ? MODEL_OPTIONS.find(item => item.modelId === modelId)?.label : undefined;
  return `Outside ${name ?? 'coverage'}`;
}

function liftSupport(cell: FrameSampleLayer | undefined): number {
  return cell?.status === 'valid' || cell?.status === 'no-usable-lift' ? cell.support : 0;
}

function cloudRegime(support: number): 'Cu' | 'OD' | null {
  return support & SUPPORT_OVERDEVELOPED ? 'OD' : support & SUPPORT_CUMULUS ? 'Cu' : null;
}

/** Native thermal flags survive even when another factor limits the stars. */
export function nativeCloud(frame: FrameSample) {
  const support = liftSupport(frame.layers['thermal-velocity']) | liftSupport(frame.layers['thermal-top-msl']);
  return { regime: cloudRegime(support), capped: !!(support & SUPPORT_CLOUD_CAPPED) };
}

export function formatPointMapLift(lift: ReturnType<typeof pointMapLift>, units: UnitSystem): string {
  const support = liftSupport(lift.agl) | liftSupport(lift.msl);
  const regime = cloudRegime(support);
  return [
    `MSL ${formatMapLiftCell(lift.msl, units)}`, `AGL ${formatMapLiftCell(lift.agl, units)}`,
    `Surface elevation ${lift.terrainM === null ? 'unknown' : formatAltitude(lift.terrainM, units)}`,
    ...(regime ? [`Map ${regime}`] : []), ...(support & SUPPORT_CLOUD_CAPPED ? ['Map cloud capped'] : [])
  ].join(' · ');
}

/** A layer's value when valid, else null. */
const validValue = (frame: FrameSample, layer: LayerId): number | null => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;

/** Row spacing of the build's native grid, which sets the convergence scale; 3 km without one. */
const nativeSpacingM = (build: PinnedBuild): number => {
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  return grid ? gridSpacingM(grid) : 3000;
};

/** 10 m convergence (s⁻¹) worth naming beside rising air: about 0.2 per hour. */
const WIND_CONVERGING_PER_S = 5e-5;

/** Whole motion and the part left after removing terrain flow and, on finer grids, wave. */
function convergenceText(frame: FrameSample, units: UnitSystem, build: PinnedBuild): string | null {
  const cell = frame.layers['bl-convergence'];
  if (!cell || cell.status === 'outside-domain') return null;
  // An API from before `not-evaluated` sends its no-lift code as `no-usable-lift`.
  if (cell.status === 'not-evaluated' || cell.status === 'no-usable-lift') return 'BL convergence not evaluated';
  if (cell.status !== 'valid' || cell.value === null) return 'BL convergence unavailable';
  const id = build.manifest.descriptors.layers['bl-convergence']?.methodId ?? '', spacingM = nativeSpacingM(build);
  const wave = spacingM <= (build.manifest.descriptors.methods[id]?.parameters.maximumAloftRemovalSpacingM ?? 0);
  const top = convergenceTopMps(spacingM), neutral = top * CONVERGENCE_SWATCH_NEUTRAL / CONVERGENCE_SWATCH_TOP;
  const terrain = validValue(frame, 'bl-terrain-w'), winds = validValue(frame, 'bl-wind-convergence');
  const windCause = (w: number) => winds !== null && Math.abs(winds) >= WIND_CONVERGING_PER_S && Math.sign(winds) === Math.sign(w) ? (w > 0 ? ' (10 m winds converging)' : ' (10 m winds spreading)') : '';
  const direction = (w: number) => `BL air ${w > 0 ? 'rising' : 'sinking'} ${formatClimbRate(Math.abs(w), units, 2)}`;
  const kept = cell.value, parts = wave ? 'terrain flow and wave' : 'terrain flow';
  // Without the removed part the whole motion is unknown, so only the kept part is worded.
  if (terrain === null) return Math.abs(kept) < neutral ? `BL air steady beyond ${parts}` : `${direction(kept)} beyond ${parts}`;
  // The removed part shares the kept part's sign, so their sum is the whole motion.
  const whole = kept + terrain;
  if (Math.abs(whole) < neutral) return 'BL air steady';
  if (Math.abs(terrain) < neutral) return `${direction(whole)}${Math.abs(kept) < neutral ? '' : windCause(kept)}`;
  return Math.abs(kept) < neutral ? `${direction(whole)} (${parts.replace(' and ', ' or ')})` : `${direction(whole)}, ${formatClimbRate(Math.abs(kept), units, 2)} beyond ${parts}`;
}

/** What limits an hour's stars, or its hazard, in a pilot's words. */
const STAR_WHY: Readonly<Record<StarFactor, string>> = {
  night: 'night', 'no-thermals': 'no thermals', 'cloud-too-low': 'cloud too low', climb: 'limited by climb', height: 'limited by height',
  'strong-thermals': 'strong, rough thermals', 'wind-aloft': 'strong wind aloft', gusts: 'gusts', storms: 'storm risk',
  'spreading-out': 'spreading cloud', rain: 'precip', 'low-cloud': 'low cloud', 'hazard-data-missing': 'missing data',
  'storm-nearby': 'storm nearby', storm: 'storm', showers: 'showers', 'wind-low': 'strong wind near the ground'
};

/** A storm level in the map key's words: "Dry lightning" at level 1, "Storm" at level 2, "Storm, model lightning" at level 3, or null below a bolt. */
export const stormWord = (level: number | null): string | null =>
  (level ?? 0) < PRECIP_DRY_LIGHTNING ? null : level! >= PRECIP_LIGHTNING ? 'Storm, model lightning' : level! >= PRECIP_STORM ? 'Storm' : 'Dry lightning';

/** The hour's stars and what limits them, or the hazard, then storm, unstable and rain warnings. */
function starText(hour: HourAssessment): string {
  const factor = hour.limit;
  // A bolt at the cell names the storm: its words replace a storm factor's, and otherwise stand for the storm nearby and its rain.
  const bolt = stormWord(boltLevel(hour))?.toLowerCase() ?? null, named = bolt !== null && STORM_WORD_FACTORS.has(factor);
  const why = named ? bolt : factor ? STAR_WHY[factor] : null;
  const ring = hour.hazards.some(hazard => hazard.id === 'storm-ring') && !RING_SUPPRESSING_FACTORS.has(factor);
  const warnings = [...(bolt && !named ? [bolt] : ring ? ['storm nearby'] : []), ...(hour.advisories.includes('unstable') ? ['unstable air'] : []),
    ...(hour.advisories.includes('wet') && factor !== 'rain' && !bolt ? ['precip'] : [])].map(text => ` · ${text}`).join('');
  if (hour.status === 'hazard') return `Hazard${why ? `: ${why}` : ''}${warnings}`;
  if (hour.stars === null) return `Stars unavailable${bolt ? ` · ${bolt}` : ''}`;
  // Nothing limits a 5 star hour.
  return `${hour.stars}★${why ? ` (${why})` : ''}${warnings}`;
}

export { windFromComponents, type StarFactor };

/** An hour's stars for the point card: its assessment (`assessHour`) and the same in words, for a label or tooltip. */
export interface PointCardStars extends HourAssessment {
  readonly text: string;
}

/** Strongest wind in a vertical band of the hour's profile, at its model-AGL height. */
interface BandWindPeak {
  readonly mps: number;
  readonly fromDeg: number | null;
  readonly aglM: number;
}

/** One hour at a point as the point card shows it; null where the hour lacks a value. */
export interface PointCardValues {
  readonly modelGroundM?: number | null;
  /** The 10 m wind: the bearing it blows from, its speed and the gust. */
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  readonly gustMps: number | null;
  /** The raw published launch gust in km/h (`launchGustKmh`); null without a gust. */
  readonly launchGustKmh: number | null;
  /** Gust time support in hours: interval span for interval-maximum, 0 for valid-time, null when unknown or without a build/gust. */
  readonly gustWindowH?: number | null;
  /** Precipitation time support in hours: interval span for interval-mean, 0 for valid-time, null when unknown or without a build/precip value. */
  readonly precipWindowH?: number | null;
  /** True when the frame is a point-only outlook frame past the build's map horizon (e.g. GFS 3h outlook). */
  readonly precipOutlook?: boolean;
  /** The 750 m AGL wind from the hour's profile, when loaded: used to flag lee-side launches. */
  readonly aloft?: { readonly mps: number; readonly fromDeg: number } | null;
  /** Strongest wind in the 0–500 m model-AGL band when the hour's profile is valid. */
  readonly lowBandWind?: BandWindPeak | null;
  /** Strongest wind in the aloft band (>500 m model AGL) when the hour's profile is valid. */
  readonly aloftBandWind?: BandWindPeak | null;
  /** The ceiling (`pilotCeiling`, as the route reads it) above the card's ground, at least 0, and above sea level. */
  readonly liftAglM: number | null;
  readonly liftMslM: number | null;
  /** Dry top retained when cloud base lowers the pilot ceiling. */
  readonly dryTopMslM?: number;
  readonly dryTopAglM?: number;
  /** Cloud base sets the ceiling. */
  readonly cloudBase: boolean;
  /** Peak net climb (`cappedPeakNetClimbMps`); null at or below zero, or when cloud base leaves no climbable subcloud depth. */
  readonly climbMps: number | null;
  /** True when dry climbing thermals (`climbMps >= 0.2`) have low buoyancy/shear ratio (`<= 0.35`). */
  readonly sheared?: boolean;
  /** The model finds no usable lift here: a forecast, not missing data. */
  readonly noLift: boolean;
  /** Null on a build without the star rating. */
  readonly stars: PointCardStars | null;
}

/** An hour's shown stars, `'hazard'`, or null without a rating: the launch page's day strip, the Clock and the outlook. */
export type PointHourStars = number | 'hazard' | null;

export function pointHourStars(frame: PointFrame): PointHourStars {
  const { status, stars } = hourStars(frame);
  return status === 'hazard' ? 'hazard' : stars;
}

/** Raw published launch gust speed in km/h (`mps * 3.6`). */
export function launchGustKmh(mps: number): number {
  return mps * 3.6;
}

function windowHours(build: PinnedBuild, frame: { intervalStart: string; intervalEnd: string }, layer: 'wind-gust-10m' | 'precip-rate', interval: string): number | null {
  const support = build.manifest.descriptors?.layers?.[layer]?.timeSupport;
  if (support === 'valid-time') return 0;
  if (support !== interval) return null;
  const hours = (Date.parse(frame.intervalEnd) - Date.parse(frame.intervalStart)) / 3_600_000;
  return Number.isFinite(hours) && hours > 0 ? hours : null;
}

/** Gust time support in hours: interval span for `interval-maximum`, `0` for `valid-time`, or null when unknown or invalid. */
export const gustWindowHours = (build: PinnedBuild, frame: { intervalStart: string; intervalEnd: string }): number | null =>
  windowHours(build, frame, 'wind-gust-10m', 'interval-maximum');

/** Precipitation time support in hours: interval span for `interval-mean`, `0` for `valid-time`, or null when unknown or invalid. */
export const precipWindowHours = (build: PinnedBuild, frame: { intervalStart: string; intervalEnd: string }): number | null =>
  windowHours(build, frame, 'precip-rate', 'interval-mean');

const LOW_WIND_DEPTH_M = 500, CREST_HEIGHT_M = 1000;
const MIN_ALOFT_HAZARD_MPS = (STAR_RATING_PARAMETERS.galeKmh - STAR_RATING_PARAMETERS.mountainGaleReductionKmh) / KPH_PER_MPS;

type ProfileLevel = NonNullable<PointFrame['profile']>['levels'][number];
const hasProfileWind = (l: ProfileLevel): l is ProfileLevel & { heightM: number; uWindMps: number; vWindMps: number } =>
  l.heightM !== null && l.uWindMps !== null && l.vWindMps !== null
  && Number.isFinite(l.heightM) && Number.isFinite(l.uWindMps) && Number.isFinite(l.vWindMps);

/** Linearly interpolates the profile's wind at `aglM` above `modelTerrainM`, or null when unavailable, unbracketed, or split by a missing level. */
function profileWindAtAgl(profile: PointFrame['profile'], aglM: number): { mps: number; fromDeg: number } | null {
  if (profile?.status !== 'valid' || profile.modelTerrainM === null || !Number.isFinite(profile.modelTerrainM)) return null;
  const target = profile.modelTerrainM + aglM;
  const { levels } = profile;
  for (let i = 0; i < levels.length; i++) {
    const a = levels[i]!;
    if (a.heightM === null || !Number.isFinite(a.heightM)) continue;
    if (Math.abs(a.heightM - target) < 1e-5) {
      if (!hasProfileWind(a)) return null;
      const w = windFromComponents(a.uWindMps, a.vWindMps);
      return w.speedMps !== null ? { mps: w.speedMps, fromDeg: w.directionDeg ?? 0 } : null;
    }
    const b = levels[i + 1];
    if (!b || b.heightM === null || !Number.isFinite(b.heightM)) continue;
    if (target > a.heightM && target < b.heightM) {
      if (!hasProfileWind(a) || !hasProfileWind(b)) return null;
      const t = (target - a.heightM) / (b.heightM - a.heightM);
      const w = windFromComponents(a.uWindMps + (b.uWindMps - a.uWindMps) * t, a.vWindMps + (b.vWindMps - a.vWindMps) * t);
      return w.speedMps !== null ? { mps: w.speedMps, fromDeg: w.directionDeg ?? 0 } : null;
    }
  }
  return null;
}

/** Bilinear 10 m wind (`wind-10m-u`/`v`) with `frame.derived` speed/direction fallback. */
function surfaceWind10m(frame: PointFrame) {
  const uRaw = validValue(frame, 'wind-10m-u'), vRaw = validValue(frame, 'wind-10m-v');
  const sampled = windFromComponents(uRaw, vRaw), derived = frame.derived;
  if (sampled.speedMps !== null) return { speedMps: sampled.speedMps, directionDeg: sampled.directionDeg, uMps: uRaw, vMps: vRaw };
  const speedMps = derived?.wind10mSpeedMps ?? null, directionDeg = derived?.wind10mDirDeg ?? null;
  if (speedMps === 0) return { speedMps: 0, directionDeg, uMps: 0, vMps: 0 };
  if (speedMps !== null && Number.isFinite(speedMps)) {
    const rad = directionDeg !== null && Number.isFinite(directionDeg) ? directionDeg * Math.PI / 180 : null;
    return { speedMps, directionDeg, uMps: rad !== null ? -speedMps * Math.sin(rad) : null, vMps: rad !== null ? -speedMps * Math.cos(rad) : null };
  }
  return { speedMps: null, directionDeg: null, uMps: null, vMps: null };
}

function walkProfileWind(
  levels: readonly NonNullable<PointFrame['profile']>['levels'][number][],
  target: number,
  minLevelMsl: number,
  prevZ: number,
  prevU: number | null,
  prevV: number | null,
  abortOnGap: boolean,
): { readonly mps: number; readonly fromDeg: number | null } | null {
  for (const level of levels) {
    if (level.heightM === null || !Number.isFinite(level.heightM)) {
      if (abortOnGap) return null;
      prevU = null;
      prevV = null;
      continue;
    }
    if (level.heightM <= minLevelMsl) continue;
    if (level.heightM <= prevZ) return null;
    if (Math.abs(level.heightM - target) < 1e-5) {
      if (!hasProfileWind(level)) return null;
      const w = windFromComponents(level.uWindMps, level.vWindMps);
      return w.speedMps !== null ? { mps: w.speedMps, fromDeg: w.directionDeg } : null;
    }
    if (level.heightM > target) {
      if (prevU === null || prevV === null || !Number.isFinite(prevU) || !Number.isFinite(prevV) || !hasProfileWind(level)) return null;
      const t = (target - prevZ) / (level.heightM - prevZ);
      const w = windFromComponents(prevU + t * (level.uWindMps - prevU), prevV + t * (level.vWindMps - prevV));
      return w.speedMps !== null ? { mps: w.speedMps, fromDeg: w.directionDeg } : null;
    }
    prevZ = level.heightM;
    prevU = level.uWindMps;
    prevV = level.vWindMps;
  }
  return null;
}

/**
 * Interpolates wind at `targetMsl` from `frame.profile` and 10 m surface wind (`wind-10m-u`/`v` or `derived`),
 * anchored at `min(modelTerrainM, groundM ?? modelTerrainM) + 10` and blocking interpolation across missing-height gaps.
 */
export function sampleFrameWindAtMsl(
  frame: PointFrame,
  targetMsl: number,
  groundM?: number | null,
): { readonly mps: number; readonly fromDeg: number | null } | null {
  const profile = frame.profile;
  if (profile?.status !== 'valid' || profile.modelTerrainM === null || !Number.isFinite(profile.modelTerrainM) || !Number.isFinite(targetMsl)) return null;
  const modelGround = profile.modelTerrainM;
  const baseGround = groundM != null && Number.isFinite(groundM) ? Math.min(modelGround, groundM) : modelGround;
  if (targetMsl < baseGround - 1e-5) return null;
  const anchorZ = baseGround + 10;
  const { speedMps, directionDeg, uMps: u10, vMps: v10 } = surfaceWind10m(frame);
  if (targetMsl <= anchorZ + 1e-5) return speedMps !== null ? { mps: speedMps, fromDeg: directionDeg } : null;
  return walkProfileWind(profile.levels, targetMsl, modelGround + 10, anchorZ, u10, v10, false);
}

/**
 * Interpolates band-endpoint wind at `aglM` above `modelTerrainM` matching `bracketWindSpeed` in `native-fields.ts`:
 * anchors at `(modelTerrainM, wind10mU, wind10mV)`, skips levels within `minimumLevelAglM` of ground, and never bridges gaps.
 */
function bracketProfileWindAtAgl(
  profile: PointFrame['profile'],
  aglM: number,
  wind10mU: number | null,
  wind10mV: number | null,
): { readonly mps: number; readonly fromDeg: number | null } | null {
  if (profile?.status !== 'valid' || profile.modelTerrainM === null || !Number.isFinite(profile.modelTerrainM)) return null;
  const ground = profile.modelTerrainM, target = ground + aglM;
  if (!Number.isFinite(target) || target < ground) return null;
  if (Math.abs(target - ground) < 1e-5) {
    const w = windFromComponents(wind10mU, wind10mV);
    return w.speedMps !== null ? { mps: w.speedMps, fromDeg: w.directionDeg } : null;
  }
  return walkProfileWind(profile.levels, target, ground + NATIVE_DIAGNOSTIC_PARAMETERS.minimumLevelAglM, ground, wind10mU, wind10mV, true);
}

/** Picks the stronger band peak, breaking ties in favour of the lower height. */
function pickBandPeak(best: BandWindPeak | null, candidate: BandWindPeak | null): BandWindPeak | null {
  if (candidate === null) return best;
  if (best === null || candidate.mps > best.mps + 1e-9) return candidate;
  return Math.abs(candidate.mps - best.mps) <= 1e-9 && candidate.aglM < best.aglM ? candidate : best;
}

/** Band wind peaks over the low (0–500 m model AGL) and aloft ((500 m, crest/hazard top]) star-rating bands. */
function profileBandWinds(
  profile: PointFrame['profile'],
  wind10m: { readonly speedMps: number | null; readonly directionDeg: number | null; readonly uMps: number | null; readonly vMps: number | null },
  hazardTopMsl: number | null,
  aloftHazard: boolean,
): { lowBandWind: BandWindPeak | null; aloftBandWind: BandWindPeak | null } | null {
  if (profile?.status !== 'valid' || profile.modelTerrainM === null || !Number.isFinite(profile.modelTerrainM)) return null;
  const terrain = profile.modelTerrainM;
  const w500 = bracketProfileWindAtAgl(profile, LOW_WIND_DEPTH_M, wind10m.uMps, wind10m.vMps);
  let lowBandWind: BandWindPeak | null = wind10m.speedMps !== null && Number.isFinite(wind10m.speedMps)
    ? { mps: wind10m.speedMps, fromDeg: wind10m.directionDeg, aglM: 10 } : null;
  if (w500) lowBandWind = pickBandPeak(lowBandWind, { ...w500, aglM: LOW_WIND_DEPTH_M });

  const hazardTopAgl = hazardTopMsl !== null && Number.isFinite(hazardTopMsl) ? hazardTopMsl - terrain : null;
  const aloftTopAgl = Math.max(CREST_HEIGHT_M, hazardTopAgl ?? 0);
  let aloftBandWind: BandWindPeak | null = null;
  const w1000 = bracketProfileWindAtAgl(profile, CREST_HEIGHT_M, wind10m.uMps, wind10m.vMps);
  if (w1000) aloftBandWind = pickBandPeak(aloftBandWind, { ...w1000, aglM: CREST_HEIGHT_M });
  if (hazardTopAgl !== null && hazardTopAgl > LOW_WIND_DEPTH_M + 1e-5 && Math.abs(hazardTopAgl - CREST_HEIGHT_M) > 1e-5) {
    const wTop = bracketProfileWindAtAgl(profile, hazardTopAgl, wind10m.uMps, wind10m.vMps);
    if (wTop) aloftBandWind = pickBandPeak(aloftBandWind, { ...wTop, aglM: hazardTopAgl });
  }

  let fallbackAloft: BandWindPeak | null = null;
  for (const level of profile.levels) {
    if (!hasProfileWind(level)) continue;
    const aglM = level.heightM - terrain;
    if (aglM <= 0) continue;
    const w = windFromComponents(level.uWindMps, level.vWindMps);
    if (w.speedMps === null) continue;
    const reading: BandWindPeak = { mps: w.speedMps, fromDeg: w.directionDeg, aglM };
    if (aglM <= LOW_WIND_DEPTH_M + 1e-5) lowBandWind = pickBandPeak(lowBandWind, reading);
    if (aglM > LOW_WIND_DEPTH_M + 1e-5 && aglM <= aloftTopAgl + 1e-5) aloftBandWind = pickBandPeak(aloftBandWind, reading);
    if (aloftHazard && aglM > LOW_WIND_DEPTH_M + 1e-5 && w.speedMps + 1e-9 >= MIN_ALOFT_HAZARD_MPS
      && (fallbackAloft === null || aglM < fallbackAloft.aglM)) fallbackAloft = reading;
  }
  if (aloftHazard && (aloftBandWind === null || aloftBandWind.mps + 1e-9 < MIN_ALOFT_HAZARD_MPS)) {
    if (fallbackAloft) aloftBandWind = fallbackAloft;
    else if (w500 && w500.mps + 1e-9 >= MIN_ALOFT_HAZARD_MPS) aloftBandWind = { ...w500, aglM: LOW_WIND_DEPTH_M };
  }
  return { lowBandWind, aloftBandWind };
}

/** The point card's values for `frame`; `build` (the frame's) reads the launch gust, and `options.aloft` overrides the profile's 750 m wind when the map's bilinear field is loaded. */
export function pointCardValues(
  frame: PointFrame,
  build?: PinnedBuild,
  options?: { readonly aloft?: { readonly mps: number; readonly fromDeg: number } | null },
): PointCardValues {
  const read = (layer: LayerId) => validValue(frame, layer);
  const rawGustMps = read('wind-gust-10m'), precipMmHr = read('precip-rate');
  const precipWindowH = build && precipMmHr !== null ? precipWindowHours(build, frame) : null;
  const precipOutlook = Boolean(build && precipWindowH !== null && precipWindowH > 1 && !renderedFrames(build.manifest).some(f => f.id === frame.id));
  // Prefer the sampled (4-donor bilinear) 10 m wind components over the single-donor profile diagnostic.
  const wind = surfaceWind10m(frame);
  const cell = frame.layers['star-rating'], hour = cell && cell.status !== 'outside-domain' ? assessHour(frame, build ?? null) : null;
  const stars: PointCardStars | null = hour && { ...hour, text: starText(hour) };
  const liftMslM = read('usable-lift-msl'), liftAglM = read('usable-lift-agl');
  const baseM = cloudBaseM(read('surface-lcl-msl'), liftSupport(frame.layers['thermal-velocity']));
  const ceiling = pilotCeiling(liftMslM, baseM);
  const noLift = frame.layers['usable-lift-agl']?.status === 'no-usable-lift' || frame.layers['usable-lift-msl']?.status === 'no-usable-lift';
  const ceilingAglM = ceiling && liftAglM !== null ? Math.max(0, liftAglM - (liftMslM! - ceiling.m)) : liftAglM;
  // A ceiling at the ground (cloud base there) leaves no depth to climb in.
  const usable = !noLift && (liftMslM !== null || liftAglM !== null) && !(ceilingAglM !== null && ceilingAglM <= 0);
  const thermalTopM = read('thermal-top-msl'), cloudLimitM = frame.derived?.effectiveCloudLimitM ?? baseM;
  const hazardTopMsl = thermalTopM !== null
    ? (cloudLimitM !== null && Number.isFinite(cloudLimitM) ? Math.min(thermalTopM, cloudLimitM) : thermalTopM)
    : (ceiling?.m ?? null);
  const bands = profileBandWinds(frame.profile, wind, hazardTopMsl, Boolean(stars?.hazards.some(h => h.id === 'wind-aloft')));
  const gustMps = rawGustMps !== null && wind.speedMps !== null ? Math.max(rawGustMps, wind.speedMps) : rawGustMps;
  const climbMps = usable ? cappedPeakNetClimbMps(read('thermal-velocity'), liftMslM, liftAglM, baseM) : null;
  const sheared = !noLift && shearedLift(climbMps, frame.derived?.buoyancyShearRatio, precipMmHr);
  return {
    windFromDeg: wind.directionDeg, windMps: wind.speedMps, gustMps,
    launchGustKmh: rawGustMps !== null ? launchGustKmh(rawGustMps) : null,
    gustWindowH: build && rawGustMps !== null ? gustWindowHours(build, frame) : null,
    precipWindowH,
    ...(precipOutlook ? { precipOutlook: true } : {}),
    aloft: options?.aloft !== undefined ? options.aloft : profileWindAtAgl(frame.profile, 750),
    ...(bands ?? {}),
    modelGroundM: frame.profile?.modelTerrainM ?? null,
    liftAglM: ceilingAglM,
    liftMslM: ceiling?.m ?? null, cloudBase: ceiling?.cloudBase ?? false,
    climbMps,
    ...(sheared ? { sheared: true } : {}),
    ...(ceiling && liftMslM !== null && Math.round(liftMslM) !== Math.round(ceiling.m) ? { dryTopMslM: liftMslM, ...(liftAglM !== null ? { dryTopAglM: liftAglM } : {}) } : {}),
    noLift, stars
  };
}

export function pointFrameView(frame: FrameSample, build: PinnedBuild, units: UnitSystem) {
  const read = (layer: LayerId) => validValue(frame, layer);
  const lift = pointMapLift(frame, build), lclM = read('surface-lcl-msl'), thermalTopM = read('thermal-top-msl');
  const w10 = windFromComponents(read('wind-10m-u'), read('wind-10m-v')), bl = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
  const windFactor = units === 'imperial' ? MPH_PER_MPS : KPH_PER_MPS;
  const windText = (speed: number | null, direction: number | null) => speed === null ? '—' : `${(speed * windFactor).toFixed(1)} ${windSpeedUnitLabel(units)}${direction === null ? '' : ` ${Math.round(direction)}°`}`;
  const thermal = read('thermal-velocity'), cloud = read('cloud-cover-total');
  const { regime, capped } = nativeCloud(frame);
  const thermalText = formatClimbRate(thermal, units);
  const summary = [
    ...(frame.layers['star-rating'] && frame.layers['star-rating'].status !== 'outside-domain' ? [starText(assessHour(frame, build))] : []),
    formatPointMapLift(lift, units),
    `w* ${thermalText}`, `LCL ${formatAltitude(lclM, units)}`,
    `Native top ${formatAltitude(thermalTopM, units)}`, `Cloud ${cloud === null ? 'unknown' : `${Math.round(cloud)}%`}`,
    `10 m ${windText(w10.speedMps, w10.directionDeg)}`, `BL ${windText(bl.speedMps, bl.directionDeg)}`,
    regime ? `Native ${regime}` : 'Native cloud regime unknown', ...(capped ? ['Native cloud capped'] : []),
    ...[convergenceText(frame, units, build)].filter(text => text !== null)
  ].join(' · ');
  return { id: frame.id, validTime: frame.validTime, terrainM: lift.terrainM, mslM: lift.mslM, aglM: lift.aglM, lclM, thermalTopM, summary };
}

export function activePalettes(palettes: readonly PaletteSummary[], layerId: string | null, descriptors: ManifestV5['descriptors']['layers']): readonly PaletteSummary[] {
  if (!layerId || !Object.hasOwn(descriptors, layerId)) return palettes;
  // A palette the descriptor names keys the layer whatever its delivery: samples-only Lift draws it from map-data.
  const { palette: targetId, delivery } = descriptors[layerId];
  const matched = targetId === undefined ? [] : palettes.filter(palette => palette.id === targetId);
  if (matched.length > 0) return matched;
  return delivery === 'samples-only' ? [] : palettes;
}

export function normalizePoint(lat: number, lon: number): GeoPoint {
  return { lat, lon: normalizeLon(lon) };
}

export function samePoint(a: GeoPoint | null | undefined, b: GeoPoint | null | undefined): boolean {
  if (!a || !b) return false;
  return Math.abs(a.lat - b.lat) <= 1e-9 && Math.abs(a.lon - b.lon) <= 1e-9;
}

function layerSurface(manifest: ManifestV5, layer: LayerId) {
  const surface = manifest.surfaces.find(surface => surface.layers.includes(layer));
  if (!surface) throw new Error(`No surface owns ${layer}`);
  return surface;
}

export function layerMaxZoom(manifest: ManifestV5, layer: LayerId): number {
  return layerSurface(manifest, layer).coverage.maxZoom;
}

function rasterZoomNote(manifest: ManifestV5, surface: ManifestV5['surfaces'][number]): string {
  const coarse = manifest.artifacts.find(artifact => surface.layers.includes(artifact.layer))?.maxZoom;
  return coarse === undefined ? '' : ` (raster z0–${coarse})`;
}

function gridSpacing(grid: Grid): string {
  return grid.kind === 'lambert-conformal' ? `${formatNumber(Math.abs(grid.dxM))} × ${formatNumber(Math.abs(grid.dyM))} m` : `${grid.dx}° × ${Math.abs(grid.dy)}°`;
}

export function buildDiagnosticRows(build: PinnedBuild): Array<[string, string]> {
  const manifest = build.manifest;
  const source = manifest.source as Record<string, unknown>;
  const model = typeof source.model === 'string' ? source.model : build.manifest.model.toUpperCase();
  const native = typeof source.nativeResolutionDeg === 'number' ? `${source.nativeResolutionDeg}° native columns` : 'native model columns';
  const validTimes = manifest.frames.map(f => Date.parse(f.validTime)).filter(Number.isFinite);
  const horizonStart = validTimes.length > 0 ? new Date(Math.min(...validTimes)).toISOString() : manifest.cycle;
  const horizonEnd = validTimes.length > 0 ? new Date(Math.max(...validTimes)).toISOString() : manifest.cycle;
  const rows: Array<[string, string]> = [
    ['Build', manifest.buildId],
    ['Cycle', manifest.cycle],
    ...(runCycle(manifest) === manifest.cycle ? [] : [['Forcing cycle', runCycle(manifest)] satisfies [string, string]]),
    ['Horizon', `${horizonStart} → ${horizonEnd}`],
    ['Method', `${manifest.method.id} · ${manifest.method.hash.slice(0, 12)}…`],
    ['Source', `${model} · ${native}`]
  ];
  for (const surface of manifest.surfaces) {
    const elevation = surface.terrain ? ` · ${surface.terrain.surface} · ${surface.terrain.verticalDatum}` : '';
    rows.push([`Surface ${surface.id}`, `${formatNumber(surface.grid.width)} × ${formatNumber(surface.grid.height)} · ${gridSpacing(surface.grid)} · ${surface.layers.join(', ')} · z0–${surface.coverage.maxZoom}${rasterZoomNote(manifest, surface)}${elevation}`]);
  }
  rows.push(
    ['Coverage', manifest.descriptors.coverageDescription],
    ['Recipe', `${manifest.recipe.id} · ${manifest.recipe.hash.slice(0, 12)}…`],
    ...manifest.layers.map(layer => {
      const descriptor = manifest.descriptors.layers[layer];
      return [descriptor.label, `${descriptor.units} · ${descriptor.verticalReference} · ${descriptor.timeSupport} · ${descriptor.methodId}`] as [string, string];
    }),
    ['Expires', manifest.expiresAt]
  );
  if (typeof source.provenanceUrl === 'string') {
    rows.push(['Source data', source.provenanceUrl]);
  } else if (typeof source.provenanceKey === 'string') {
    rows.push(['Source data', `${source.provenanceKey}${typeof source.provenanceSha256 === 'string' ? ` (${source.provenanceSha256.slice(0, 12)}…)` : ''}`]);
  }
  return rows;
}

function formatSampleStatus(sample: FrameSampleLayer): string {
  if (sample.status === 'valid') return sample.value === null ? '—' : String(sample.value);
  if (sample.status === 'no-usable-lift') return 'no lift';
  if (sample.status === 'not-evaluated') return 'not evaluated';
  if (sample.status === 'hazard') return 'hazard';
  if (sample.status === 'unavailable') return 'unavailable';
  return 'outside coverage';
}

export function formatSupportFlags(support: number): string {
  const flags: string[] = [];
  if (support & SUPPORT_PARCEL_CROSSING) flags.push('parcel');
  if (support & SUPPORT_PROFILE_TOP) flags.push('top');
  if (support & SUPPORT_PBL_CLOSURE) flags.push('PBL');
  if (support & SUPPORT_CUMULUS) flags.push('Cu');
  if (support & SUPPORT_OVERDEVELOPED) flags.push('OD');
  if (support & SUPPORT_CLOUD_CAPPED) flags.push('capped');
  return flags.join('+') || '—';
}

export function seriesTable(payload: { frames: readonly FrameSample[] }, layers: readonly string[], descriptors: ManifestV5['descriptors']['layers'] = {}): { headings: string[]; rows: string[][] } {
  const label = (layer: string) => {
    const spec = descriptors[layer];
    return spec ? `${spec.label} (${spec.units})` : layer;
  };
  return {
    headings: ['Frame', 'Valid', ...layers.map(label), ...layers.map(layer => `${label(layer)} status/support`)],
    rows: payload.frames.map(frame => [frame.id, frame.validTime, ...layers.map(layer => formatSampleStatus(frame.layers[layer])), ...layers.map(layer => {
      const value = frame.layers[layer];
      return `${value.status} / ${formatSupportFlags(value.support)}${value.interpolated ? ' / interpolated' : ''} / ${value.surfaceId}`;
    })])
  };
}

const DEFAULT_OPACITY = 0.5;
const OVERLAY_SOURCE_ID = 'av-overlay';
const OVERLAY_LAYER_ID = 'av-overlay-raster';

interface PreviewRasterSource {
  type: 'raster';
  tiles: string[];
  tileSize: number;
  minzoom: number;
  maxzoom: number;
  attribution: string;
  bounds?: readonly [number, number, number, number];
}

interface PreviewRasterLayer {
  id: string;
  type: 'raster';
  source: string;
  paint: Record<string, number>;
}

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OPACITY;
  return Math.min(1, Math.max(0, value));
}

export function frameTileUrl(template: string | undefined, frame: string): string {
  if (!template) throw new RangeError('Layer has no tile template');
  if (!template.includes('{frame}')) throw new RangeError('tile template is missing {frame}');
  if (!template.includes('{z}') || !template.includes('{x}') || !template.includes('{y}')) {
    throw new RangeError('tile template is missing {z}/{x}/{y}');
  }
  return template.split('{frame}').join(encodeURIComponent(frame));
}

interface ViewportTile { z: number; x: number; y: number }

/** Enumerate at most 64 visible XYZ tiles for one world-width viewport. */
export function viewportTiles(bounds: { west: number; south: number; east: number; north: number }, zoom: number): ViewportTile[] {
  if (!Object.values(bounds).every(Number.isFinite) || !Number.isInteger(zoom) || zoom < 0 || zoom > 30 || bounds.north <= bounds.south) return [];
  const n = 2 ** zoom, east = bounds.east < bounds.west ? bounds.east + 360 : bounds.east;
  if (east <= bounds.west) return [];
  const x0 = Math.floor((bounds.west + 180) / 360 * n), x1 = Math.min(Math.ceil((east + 180) / 360 * n) - 1, x0 + n - 1);
  const yAt = (latitude: number) => Math.max(0, Math.min(n - 1, Math.floor((1 - Math.asinh(Math.tan(Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180)) / Math.PI) * n / 2)));
  const tiles: ViewportTile[] = [], y1 = yAt(bounds.south);
  for (let y = yAt(bounds.north); y <= y1 && tiles.length < 64; y++) {
    for (let x = x0; x <= x1 && tiles.length < 64; x++) tiles.push({ z: zoom, x, y });
  }
  return tiles;
}

/** True when a drawn edge meets the viewport, including another world copy of that edge. */
export function outlineMeetsView(lines: readonly { lat: number; lon: number }[][], bounds: { west: number; south: number; east: number; north: number }): boolean {
  if (![bounds.west, bounds.south, bounds.east, bounds.north].every(Number.isFinite) || !(bounds.north > bounds.south)) return false;
  const east = bounds.east < bounds.west ? bounds.east + 360 : bounds.east;
  if (!(east > bounds.west)) return false;
  const viewMid = (bounds.west + east) / 2;
  for (const line of lines) for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1]!, end = line[index]!;
    if (![start.lat, start.lon, end.lat, end.lon].every(Number.isFinite)) continue;
    const shift = 360 * Math.round((viewMid - (start.lon + end.lon) / 2) / 360);
    if (segmentMeets(start.lon + shift, start.lat, end.lon + shift, end.lat, bounds.west, bounds.south, east, bounds.north)) return true;
  }
  return false;
}

function segmentMeets(x1: number, y1: number, x2: number, y2: number, left: number, bottom: number, right: number, top: number): boolean {
  const inside = (x: number, y: number) => x >= left && x <= right && y >= bottom && y <= top;
  if (inside(x1, y1) || inside(x2, y2)) return true;
  if ((x1 < left && x2 < left) || (x1 > right && x2 > right) || (y1 < bottom && y2 < bottom) || (y1 > top && y2 > top)) return false;
  const crosses = (ax: number, ay: number, bx: number, by: number) => {
    const abx = x2 - x1, aby = y2 - y1, cdx = bx - ax, cdy = by - ay, den = abx * cdy - aby * cdx;
    if (den === 0) return false;
    const t = ((ax - x1) * cdy - (ay - y1) * cdx) / den, u = ((ax - x1) * aby - (ay - y1) * abx) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  return crosses(left, bottom, right, bottom) || crosses(right, bottom, right, top) || crosses(right, top, left, top) || crosses(left, top, left, bottom);
}

/** Warm one preferred viewport before neighboring frames and pan tiles. */
export function planViewportPrefetch(options: {
  build: PinnedBuild;
  activeLayer: LayerId;
  activeFrame: string;
  viewportTiles: readonly ViewportTile[];
  preferred?: { layer: LayerId; frame: string };
  direction?: 1 | -1;
  prepared?: readonly { layer: LayerId; frame: string }[];
  timelineFrames?: readonly string[];
}): string[] {
  const { build, activeLayer, activeFrame } = options, manifest = build.manifest;
  const frames = renderedFrames(manifest);
  const frameIndex = frames.findIndex(frame => frame.id === activeFrame);
  const rendered = renderedLayers(manifest.layers, manifest.descriptors.layers);
  if (frameIndex < 0 || !rendered.includes(activeLayer) || !build.templates[activeLayer]) return [];
  const urls = new Set<string>();
  const [west, south, east, north] = manifest.descriptors.bounds;
  function normalize(tile: ViewportTile, layer: LayerId): ViewportTile | undefined {
    if (![tile.z, tile.x, tile.y].every(Number.isSafeInteger) || tile.z < 0 || tile.z > 30) return;
    const grid = layerSurface(manifest, layer).grid;
    const z = Math.min(tile.z, layerRasterMaxZoom(manifest, layer)), scale = 2 ** (tile.z - z), width = 2 ** z;
    let x = Math.floor(tile.x / scale);
    const y = Math.floor(tile.y / scale);
    if (grid.wrapLongitude) x = ((x % width) + width) % width;
    if (x < 0 || x >= width || y < 0 || y >= width) return;
    return { z, x, y };
  }
  const viewport = options.viewportTiles.slice(0, 64).flatMap(tile => { const valid = normalize(tile, activeLayer); return valid ? [valid] : []; });
  function add(layer: LayerId, frame: string | undefined, tile: ViewportTile): void {
    if (!frame || !frames.some(item => item.id === frame) || urls.size >= 64 || !build.templates[layer] || !rendered.includes(layer)) return;
    const valid = normalize(tile, layer);
    if (!valid) return;
    const { z, x, y } = valid, width = 2 ** z;
    const tileWest = x / width * 360 - 180, tileEast = (x + 1) / width * 360 - 180;
    const latitude = (row: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / width))) * 180 / Math.PI;
    const overlapsLongitude = west <= east ? tileEast > west && tileWest < east : tileEast > west || tileWest < east;
    if (!overlapsLongitude || latitude(y) <= south || latitude(y + 1) >= north) return;
    const template = frameTileUrl(build.templates[layer], frame);
    urls.add(template.replaceAll('{z}', String(z)).replaceAll('{x}', String(x)).replaceAll('{y}', String(y)));
  }
  const frame = (offset: number) => frames[frameIndex + offset]?.id;
  function warm(layer: LayerId, id: string | undefined): void {
    if ((layer === activeLayer && id === activeFrame) || options.prepared?.some(item => item.layer === layer && item.frame === id)) return;
    for (const tile of viewport) add(layer, id, tile);
  }
  const sibling = activeLayer === 'usable-lift-agl' ? 'usable-lift-msl' : activeLayer === 'usable-lift-msl' ? 'usable-lift-agl' : undefined;
  const preferred = options.preferred ?? (sibling ? { layer: sibling, frame: activeFrame } : undefined);
  if (preferred) warm(preferred.layer, preferred.frame);
  for (const id of options.timelineFrames ?? []) {
    if (urls.size >= 64) break;
    warm(activeLayer, id);
  }
  const direction = options.direction ?? 1;
  for (const offset of [direction, -direction]) warm(activeLayer, frame(offset));
  if (sibling && options.preferred) warm(sibling, activeFrame);
  warm(activeLayer, frame(2 * direction));
  const visible = new Set(viewport.map(tile => `${tile.z}/${tile.x}/${tile.y}`));
  for (const tile of viewport) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) {
    const neighbor = normalize({ z: tile.z, x: tile.x + dx, y: tile.y + dy }, activeLayer);
    if (neighbor && !visible.has(`${neighbor.z}/${neighbor.x}/${neighbor.y}`)) add(activeLayer, activeFrame, neighbor);
  }
  return [...urls];
}

export function previewRasterSource(template: string | undefined, frame: string, maxNativeZoom: number, attribution: string, bounds?: readonly [number, number, number, number]): PreviewRasterSource & { bounds?: [number, number, number, number] } {
  if (!Number.isInteger(maxNativeZoom) || maxNativeZoom < 0) throw new RangeError('maxNativeZoom must be a non-negative integer');
  let canonicalBounds: [number, number, number, number] | undefined;
  if (bounds) {
    const [west, south, east, north] = bounds;
    const span = east >= west ? east - west : east + 360 - west;
    if ([west, south, east, north].every(Number.isFinite) && span > 0 && span <= 360 && south >= -90 && north <= 90 && south < north) {
      const canonicalWest = ((west + 180) % 360 + 360) % 360 - 180;
      const canonicalEast = canonicalWest + span;
      if (span === 360) canonicalBounds = [-180, south, 180, north];
      else if (canonicalEast <= 180) canonicalBounds = [canonicalWest, south, canonicalEast, north];
    }
  }
  return {
    type: 'raster',
    tiles: [frameTileUrl(template, frame)],
    tileSize: RASTER_TILE_SIZE,
    minzoom: 0,
    maxzoom: maxNativeZoom,
    attribution,
    ...(canonicalBounds ? { bounds: canonicalBounds } : {})
  };
}

export function previewRasterLayer(opacity = DEFAULT_OPACITY): PreviewRasterLayer {
  return {
    id: OVERLAY_LAYER_ID,
    type: 'raster',
    source: OVERLAY_SOURCE_ID,
    paint: {
      'raster-opacity': clampOpacity(opacity),
      'raster-fade-duration': 0
    }
  };
}
