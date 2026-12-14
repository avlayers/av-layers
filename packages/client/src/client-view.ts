import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import { cloudBaseM, KPH_PER_MPS, METRES_PER_FOOT, MPH_PER_MPS, peakNetClimbMps, pilotCeiling, windSpeedUnitLabel } from '@av/contracts/units';
import { gridSpacingM, normalizeLon, type Grid } from '@av/contracts/geometry';
import { renderedLayers, SUPPORT_PARCEL_CROSSING, SUPPORT_PROFILE_TOP, SUPPORT_PBL_CLOSURE, SUPPORT_CUMULUS,
  SUPPORT_OVERDEVELOPED, SUPPORT_CLOUD_CAPPED, CONVERGENCE_SWATCH_NEUTRAL, CONVERGENCE_SWATCH_TOP, convergenceTopMps, isWholeMotionConvergence, type LayerId } from '@av/contracts/layers';
import { layerRasterMaxZoom, renderedFrames, type ManifestV5 } from '@av/contracts/publication';
import type { PaletteSummary, PinnedBuild, FrameSample, FrameSampleLayer, GeoPoint, PointFrame } from './client-types.ts';
import { runCycle } from './client-time.ts';
import { decodeStarReason, FEET_PER_MINUTE_TO_MPS, gustWindowExcessKmh, shownStars, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, windFromComponents, type StarFactor } from '@av/soaring';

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

/** A climb rate in m/s, or ft/min in imperial; '—' without one. */
export function formatClimbRate(mps: number | null, unitSystem: UnitSystem, digits = 1): string {
  if (mps === null || !Number.isFinite(mps)) return '—';
  return unitSystem === 'imperial' ? `${formatNumber(mps / FEET_PER_MINUTE_TO_MPS)} ft/min` : `${formatNumber(mps, digits)} m/s`;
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

function liftSupport(cell: FrameSampleLayer | undefined): number {
  return cell?.status === 'valid' || cell?.status === 'no-usable-lift' ? cell.support : 0;
}

function cloudRegime(support: number): string | null {
  return support & SUPPORT_OVERDEVELOPED ? 'OD' : support & SUPPORT_CUMULUS ? 'Cu' : null;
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

/**
 * Convergence at a point in words on a grid of `spacingM` metres: the boundary layer's whole up/down
 * motion (steady inside the map swatch's clear band) and how much of it terrain flow and deep motion
 * leave unexplained, which is what the map draws; null when not published. A `wholeMotion` build
 * (`isWholeMotionConvergence`) publishes the whole motion itself, with a likely terrain or 10 m wind part.
 * `wave` says the build's grid is fine enough that motion continuing aloft was removed too.
 */
function convergenceText(frame: FrameSample, units: UnitSystem, spacingM: number, wholeMotion: boolean, wave: boolean): string | null {
  const cell = frame.layers['bl-convergence'];
  if (!cell || cell.status === 'outside-domain') return null;
  // An API from before `not-evaluated` sends its no-lift code as `no-usable-lift`.
  if (cell.status === 'not-evaluated' || cell.status === 'no-usable-lift') return 'BL convergence not evaluated';
  if (cell.status !== 'valid' || cell.value === null) return 'BL convergence unavailable';
  const top = convergenceTopMps(spacingM), neutral = top * CONVERGENCE_SWATCH_NEUTRAL / CONVERGENCE_SWATCH_TOP;
  const terrain = validValue(frame, 'bl-terrain-w'), winds = validValue(frame, 'bl-wind-convergence');
  const windCause = (w: number) => winds !== null && Math.abs(winds) >= WIND_CONVERGING_PER_S && Math.sign(winds) === Math.sign(w) ? (w > 0 ? ' (10 m winds converging)' : ' (10 m winds spreading)') : '';
  if (!wholeMotion) {
    const kept = cell.value, parts = wave ? 'terrain flow and wave' : 'terrain flow';
    const direction = (w: number) => `BL air ${w > 0 ? 'rising' : 'sinking'} ${formatClimbRate(Math.abs(w), units, 2)}`;
    // Without the removed part the whole motion is unknown, so only the kept part is worded.
    if (terrain === null) return Math.abs(kept) < neutral ? `BL air steady beyond ${parts}` : `${direction(kept)} beyond ${parts}`;
    // The removed part shares the kept part's sign, so their sum is the whole motion.
    const whole = kept + terrain;
    if (Math.abs(whole) < neutral) return 'BL air steady';
    if (Math.abs(terrain) < neutral) return `${direction(whole)}${Math.abs(kept) < neutral ? '' : windCause(kept)}`;
    return Math.abs(kept) < neutral ? `${direction(whole)} (${parts.replace(' and ', ' or ')})` : `${direction(whole)}, ${formatClimbRate(Math.abs(kept), units, 2)} beyond ${parts}`;
  }
  const w = cell.value;
  if (Math.abs(w) < neutral) return 'BL air steady';
  const cause = terrain !== null && Math.sign(terrain) === Math.sign(w) && Math.abs(terrain) >= 0.5 * Math.abs(w) ? ' (terrain contribution likely)'
    : windCause(w);
  return `BL air ${w > 0 ? 'rising' : 'sinking'} ${formatClimbRate(Math.abs(w), units, 2)}${cause}`;
}

/** What limits an hour's stars, or its hazard, in a pilot's words. */
const STAR_WHY: Readonly<Record<StarFactor, string>> = {
  night: 'night', 'no-thermals': 'no thermals', 'cloud-too-low': 'cloud too low', climb: 'limited by climb', height: 'limited by height',
  'strong-thermals': 'strong, rough thermals', 'wind-aloft': 'strong wind aloft', gusts: 'gusts', storms: 'storm risk',
  'spreading-out': 'spreading cloud', rain: 'rain', 'low-cloud': 'low cloud', 'hazard-data-missing': 'missing data',
  'storm-nearby': 'storm nearby', storm: 'storm', showers: 'showers', 'wind-low': 'strong wind near the ground'
};

/** A storm factor the cell's storm level, at 2 or more, names more exactly. */
export const STORM_FACTORS: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby']);

/** A storm level in the map key's words: "Storm", "Storm, model lightning" at level 3, or null below a bolt. */
export const stormWord = (level: number | null): string | null =>
  (level ?? 0) < PRECIP_STORM ? null : level! >= PRECIP_LIGHTNING ? 'Storm, model lightning' : 'Storm';

/**
 * The cell's storm level (`storm-level`, `PRECIP_STORM` or `PRECIP_LIGHTNING` for the map's bolt, else 0); null on a
 * build without the layer.
 */
export function stormLevel(frame: FrameSample): number | null {
  return frame.layers['storm-level'] ? validValue(frame, 'storm-level') ?? 0 : null;
}

/** The hour's stars and what limits them, or the hazard, then storm, unstable and rain warnings; null when not published. */
function starText(frame: FrameSample): string | null {
  const cell = frame.layers['star-rating'];
  if (!cell || cell.status === 'outside-domain') return null;
  const reason = frame.layers['star-rating-reason'], decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
  const factor = decoded?.factor ?? null, flags = decoded?.flags ?? 0, level = stormLevel(frame);
  // A bolt at the cell names the storm: its words replace a storm factor's, and otherwise stand for the storm nearby and its rain.
  const bolt = stormWord(level)?.toLowerCase() ?? null, named = bolt !== null && STORM_FACTORS.has(factor);
  const why = named ? bolt : factor ? STAR_WHY[factor] : null;
  const stormy = factor === 'storm' || factor === 'storms' || factor === 'storm-nearby' || factor === 'showers';
  const warnings = [...(bolt && !named ? [bolt] : flags & STAR_FLAG_STORM && !stormy ? ['storm nearby'] : []), ...(flags & STAR_FLAG_UNSTABLE ? ['unstable air'] : []),
    ...(flags & STAR_FLAG_WET && factor !== 'rain' && !bolt ? ['rain'] : [])].map(text => ` · ${text}`).join('');
  if (cell.status === 'hazard') return `Hazard${why ? `: ${why}` : ''}${warnings}`;
  if (cell.status !== 'valid' || cell.value === null) return `Stars unavailable${bolt ? ` · ${bolt}` : ''}`;
  // Nothing limits a 5 star hour.
  const stars = shownStars(cell.value);
  return `${stars}★${why && stars < 5 ? ` (${why})` : ''}${warnings}`;
}

export { decodeStarReason, STAR_FLAG_STORM, STAR_FLAG_WET, windFromComponents, type StarFactor };

/** An hour's stars for the point card: the shown stars, or a hazard, with what caps them and the weather flags. */
export interface PointCardStars {
  readonly status: 'valid' | 'hazard' | 'unavailable';
  /** Shown stars, to the half star; null for a hazard or without a value. */
  readonly stars: number | null;
  /** What caps the stars (never on 5 stars), or the hazard. */
  readonly factor: StarFactor | null;
  /** `STAR_FLAG_*` bits. */
  readonly flags: number;
  /** The cell's storm level (`stormLevel`): 0, 2 or 3; null on a build without it. */
  readonly storm: number | null;
  /** The same in words, for a label or tooltip. */
  readonly text: string;
}

/** One hour at a point as the point card shows it; null where the hour lacks a value. */
export interface PointCardValues {
  /** The 10 m wind: the bearing it blows from, its speed and the gust. */
  readonly windFromDeg: number | null;
  readonly windMps: number | null;
  readonly gustMps: number | null;
  /** The gust as the stars and the launch marks judge it (`launchGustKmh`); null without a build or a gust. */
  readonly launchGustKmh: number | null;
  /** The ceiling (`pilotCeiling`, as the route reads it) above the card's ground, at least 0, and above sea level. */
  readonly liftAglM: number | null;
  readonly liftMslM: number | null;
  /** Dry top retained when cloud base lowers the pilot ceiling. */
  readonly dryTopMslM?: number;
  readonly dryTopAglM?: number;
  /** Cloud base sets the ceiling. */
  readonly cloudBase: boolean;
  /** Peak net climb (`peakNetClimbMps`); null at or below zero, or with no depth under the ceiling. */
  readonly climbMps: number | null;
  /** The model finds no usable lift here: a forecast, not missing data. */
  readonly noLift: boolean;
  /** Null on a build without the star rating. */
  readonly stars: PointCardStars | null;
}

/** An hour's shown stars, `'hazard'`, or null without a rating: the point card's day strip. */
export type PointHourStars = number | 'hazard' | null;

export function pointHourStars(frame: PointFrame): PointHourStars {
  const cell = frame.layers['star-rating'];
  return cell?.status === 'hazard' ? 'hazard' : cell?.status === 'valid' && cell.value !== null ? shownStars(cell.value) : null;
}

/**
 * A gust of `mps` as the star rating's launch gust, in km/h: an interval-maximum gust (by the build's descriptor) spans
 * the frame's interval, whose excess comes off.
 */
export function launchGustKmh(mps: number, build: PinnedBuild, frame: { intervalStart: string; intervalEnd: string }): number {
  return mps * 3.6 - (build.manifest.descriptors.layers['wind-gust-10m']?.timeSupport === 'interval-maximum'
    ? gustWindowExcessKmh((Date.parse(frame.intervalEnd) - Date.parse(frame.intervalStart)) / 3_600_000) : 0);
}

/** The point card's values for `frame`; `build` (the frame's) reads the launch gust. */
export function pointCardValues(frame: PointFrame, build?: PinnedBuild): PointCardValues {
  const read = (layer: LayerId) => validValue(frame, layer);
  const gustMps = read('wind-gust-10m');
  // The Windgram's surface row prefers the profile's 10 m wind too.
  const sampled = windFromComponents(read('wind-10m-u'), read('wind-10m-v')), derived = frame.derived;
  const wind = derived?.wind10mSpeedMps != null ? { speedMps: derived.wind10mSpeedMps, directionDeg: derived.wind10mDirDeg ?? sampled.directionDeg } : sampled;
  const cell = frame.layers['star-rating'], text = starText(frame);
  let stars: PointCardStars | null = null;
  if (cell && cell.status !== 'outside-domain' && text !== null) {
    const reason = frame.layers['star-rating-reason'], decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
    const status = cell.status === 'hazard' ? 'hazard' : cell.status === 'valid' && cell.value !== null ? 'valid' : 'unavailable';
    const shown = status === 'valid' ? shownStars(cell.value!) : null;
    stars = { status, stars: shown, factor: shown === 5 ? null : decoded?.factor ?? null, flags: decoded?.flags ?? 0, storm: stormLevel(frame), text };
  }
  const liftMslM = read('usable-lift-msl'), liftAglM = read('usable-lift-agl');
  const ceiling = pilotCeiling(liftMslM, cloudBaseM(read('surface-lcl-msl'), liftSupport(frame.layers['thermal-velocity'])));
  const noLift = frame.layers['usable-lift-agl']?.status === 'no-usable-lift' || frame.layers['usable-lift-msl']?.status === 'no-usable-lift';
  const ceilingAglM = ceiling && liftAglM !== null ? Math.max(0, liftAglM - (liftMslM! - ceiling.m)) : liftAglM;
  // A ceiling at the ground (cloud base there) leaves no depth to climb in.
  const usable = !noLift && (liftMslM !== null || liftAglM !== null) && !(ceilingAglM !== null && ceilingAglM <= 0);
  return {
    windFromDeg: wind.directionDeg, windMps: wind.speedMps, gustMps, launchGustKmh: build && gustMps !== null ? launchGustKmh(gustMps, build, frame) : null,
    liftAglM: ceilingAglM,
    liftMslM: ceiling?.m ?? null, cloudBase: ceiling?.cloudBase ?? false, climbMps: usable ? peakNetClimbMps(read('thermal-velocity')) : null,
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
  const convergenceMethodId = build.manifest.descriptors.layers['bl-convergence']?.methodId ?? '';
  const nativeSupport = liftSupport(frame.layers['thermal-velocity']) | liftSupport(frame.layers['thermal-top-msl']);
  const regime = cloudRegime(nativeSupport);
  const thermalText = formatClimbRate(thermal, units);
  const summary = [
    ...[starText(frame)].filter(text => text !== null),
    formatPointMapLift(lift, units),
    `w* ${thermalText}`, `LCL ${formatAltitude(lclM, units)}`,
    `Native top ${formatAltitude(thermalTopM, units)}`, `Cloud ${cloud === null ? 'unknown' : `${Math.round(cloud)}%`}`,
    `10 m ${windText(w10.speedMps, w10.directionDeg)}`, `BL ${windText(bl.speedMps, bl.directionDeg)}`,
    regime ? `Native ${regime}` : 'Native cloud regime unknown', ...(nativeSupport & SUPPORT_CLOUD_CAPPED ? ['Native cloud capped'] : []),
    ...[convergenceText(frame, units, nativeSpacingM(build), isWholeMotionConvergence(convergenceMethodId), nativeSpacingM(build) <= (build.manifest.descriptors.methods[convergenceMethodId]?.parameters.maximumAloftRemovalSpacingM ?? 0))].filter(text => text !== null)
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
