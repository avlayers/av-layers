/**
 * Star rating: thermal soaring quality on a paraglider, ½–5 stars, with a separate hazard state.
 * Climb and usable height make a quality score; continuous caps from wind, gusts, storms,
 * spreading cloud, rain and low cloud can only lower it. Hazards never average with stars.
 *
 * Two stages so a grid can add neighbourhood rain and storms: `rateStarColumn` reads one column,
 * `finishStarRating` adds the rain at the cell (or its neighbourhood maximum) and nearby storms.
 * The method is documented in docs/science.md "Star rating".
 */
import { KPH_PER_MPS } from './velocity.js';
import {
  MAX_STARS, SHOWN_STEPS_PER_STAR, STAR_GUST_SUPPORT_ANCHORS, STAR_LOW_CLOUD as DECK,
  STAR_RATING_ANCHORS as A, STAR_RATING_PARAMETERS as P, STAR_ROUNDING_EPSILON,
  STAR_WIND_SOFTENING_PARAMETERS as W, STORED_STEPS_PER_STAR, STORM_BOLT_PARAMETERS as B, WEAKER_SCORE_WEIGHT
} from './parameters.js';
import { usableLiftTopM, type SoaringViewInput } from './views.js';

/** Relative to the nearest storm source. Only the inner radius sets the immediate hazard. */
export const STORM_RING = 1, STORM_NEAR = 2;
export type StormProximity = 0 | typeof STORM_RING | typeof STORM_NEAR;

/** Reason codes in publication order; append only. */
const STAR_FACTORS = [
  'night', 'no-thermals', 'cloud-too-low', 'climb', 'height', 'strong-thermals', 'wind-aloft', 'gusts',
  'storms', 'spreading-out', 'rain', 'low-cloud', 'hazard-data-missing', 'storm-nearby', 'storm', 'showers', 'wind-low'
] as const;
export type StarFactor = (typeof STAR_FACTORS)[number];
/** Weather flags carried above the reason code: a storm nearby, unstable air, rain. */
export const STAR_FLAG_STORM = 1, STAR_FLAG_UNSTABLE = 2, STAR_FLAG_WET = 4;
/**
 * Check bits carried above the flags: wind hazards and wind-profile missing (v8+), low-cloud deck (v13+/v15+),
 * 15 km boundary-incomplete and hazard-input-missing (v15+).
 * Bit budget: `starReasonCode` packs into signed Int16 (<= 32767) in route packs; bits 8–14 are full (max 32752),
 * so adding bit 7 (128) overflows Int16 and requires widening the wire encoding first.
 */
export const STAR_CHECK_WIND_LOW = 1, STAR_CHECK_GUSTS = 2, STAR_CHECK_WIND_ALOFT = 4, STAR_CHECK_WIND_PROFILE_MISSING = 8,
  STAR_CHECK_LOW_CLOUD = 16, STAR_CHECK_BOUNDARY_INCOMPLETE = 32, STAR_CHECK_HAZARD_INPUT_MISSING = 64;
const STAR_REASON_FLAG_SHIFT = 5, STAR_REASON_CHECK_SHIFT = 8;
const FACTOR_MASK = (1 << STAR_REASON_FLAG_SHIFT) - 1;
const FLAG_MASK = (1 << (STAR_REASON_CHECK_SHIFT - STAR_REASON_FLAG_SHIFT)) - 1;

export interface StarModel {
  /** Rain is concentrated in cells (convection-resolving model), so the grid passes a neighbourhood maximum. */
  readonly convectionResolving: boolean;
  /** Multiplies w* before the climb score; 1 until calibrated. */
  readonly climbScale: number;
  /** Multiplies source CAPE: 1 for surface-based or most-unstable, `mixedLayerCapeFactor` for mixed-layer. */
  readonly capeFactor: number;
  /** Hours the source gust maximum spans; 0 for an instantaneous gust. */
  readonly gustWindowH: number;
  /**
   * Fixed pressure top (hPa) of the model's low-cloud layer (e.g. 642 hPa for NCEP UPP), so its cover ramps out as
   * surface pressure approaches that top; null for a terrain-following layer whose cover always counts.
   */
  readonly lowCloudTopHpa: number | null;
}

/**
 * One column at one time. Heights m MSL, speeds m/s; null where the source lacks the value. A wind band is 0 when it
 * has no depth (calm) and null when its wind is unknown (the wind-profile-missing check and the missing-data cap).
 */
export interface StarRatingInput {
  readonly daylight: boolean;
  readonly terrainM: number | null;
  readonly reliefM: number;
  readonly thermalTopM: number | null;
  readonly thermalVelocityMps: number | null;
  readonly effectiveCloudLimitM: number | null;
  readonly surfaceLclM: number | null;
  readonly mixedLayerLclM: number | null;
  readonly saturatedLayerM: number | null;
  /** Base (m MSL) of the lowest run of two or more consecutive near-saturated levels. */
  readonly saturatedDeckM?: number | null;
  readonly thermalTopRhPercent: number | null;
  readonly surfacePressureHpa: number | null;
  readonly wind10mMps: number | null;
  readonly gust10mMps: number | null;
  /** Validity gate only: a column without a boundary-layer wind is unavailable. */
  readonly blMeanWindMps: number | null;
  /** Terrain reference: high terrain around the cell, m MSL (`terrainReference`). */
  readonly ridgeM: number;
  /** At model terrain + 1000 m when within the near-terrain band; 0 when above it; null when unknown. */
  readonly crestWindMps: number | null;
  /** Strongest from the ground to 500 m above it. */
  readonly lowWindMps: number | null;
  /** Strongest from 500 m above the ground to min(`ridgeClearanceM` above the terrain reference, max(usable top, ridge + `ridgeFlightMarginM`)). */
  readonly nearWindMps: number | null;
  /** Strongest from max(500 m above the ground, `ridgeClearanceM` above the terrain reference) to the usable top. */
  readonly clearWindMps: number | null;
  /** Same clear-band wind for the hazard (bounded by usable top). */
  readonly clearHazardWindMps: number | null;
  /** True when any wind band above is incomplete (missing level or truncated profile), even if observed lower-band winds are finite. */
  readonly windProfileMissing?: boolean;
  /**
   * Max wind (m/s) from ground through a confirmed dynamically stable capping inversion lid (`ΔT >= 1 °C`, lid at least
   * 200 m AGL, at or above `ridgeM`, and at or above usable lift) when levels are complete; null otherwise.
   * When passed as a callback from `starInput`, it borrows `columnReader`'s mutable column buffer and is valid only
   * until the next `columnReader.read()` call.
   */
  readonly subInversionWindMps?: number | null | (() => number | null);
  /**
   * The lowest height from the clear band's base where the wind reaches a speed (m/s): Infinity if never, null without
   * wind data. Used to distinguish lower-climb gales from gales beginning high in a deep climb.
   * When passed from `starInput`, it borrows `columnReader`'s mutable column buffer and is valid only until the next
   * `columnReader.read()` call.
   */
  readonly clearWindReachM?: (thresholdMps: number) => number | null;
  readonly capeJkg: number | null;
  readonly lowCloudPercent: number | null;
  readonly cloudCoverTotalPercent?: number | null;
}

const KIND_UNAVAILABLE = 0, KIND_NIGHT = 1, KIND_NONE = 2, KIND_RATED = 3;
const KIND_MASK = KIND_NIGHT | KIND_NONE;
const STORM_READY = 4, SHOWERS_READY = 8, MOIST_TOP = 16, UNSTABLE = 32, RESOLVING = 64, DAY = 128;

/** A column's rain-independent result; `finishStarRating` completes it. */
export interface StarColumn {
  /** Kind (low 2 bits) and storm/showers readiness, moist top, unstable, resolving and daylight bits. */
  bits: number;
  /** Rating before the rain and storm-ring caps and the ½ star floor. */
  stars: number;
  factor: number;
  /** Wind hazard factor index, or -1. */
  windHazard: number;
  /** `STAR_CHECK_*` bits on valid hours (wind/gust caution + missing/low-cloud checks). */
  checks: number;
  /** `STAR_CHECK_*` bits on hazard hours (hard wind/gust hazard + missing/low-cloud checks). */
  hardChecks?: number;
}

export interface StarRating {
  status: 'valid' | 'hazard' | 'unavailable';
  /** Stored stars in 0.05 steps; 0 for night, no thermals or hazard; null when unavailable. */
  stars: number | null;
  factor: StarFactor | null;
  flags: number;
  /** `STAR_CHECK_*` bits; 0 when unavailable. */
  checks: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const finite = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const factorIndex = (factor: StarFactor): number => STAR_FACTORS.indexOf(factor);

/** Piecewise-linear through `[x, y]` anchors, constant beyond the ends. */
function lerpAnchors(x: number, anchors: readonly (readonly [number, number])[]): number {
  if (x <= anchors[0]![0]) return anchors[0]![1];
  for (let i = 1; i < anchors.length; i++) {
    const [x1, y1] = anchors[i]!;
    if (x <= x1) {
      const [x0, y0] = anchors[i - 1]!;
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return anchors[anchors.length - 1]![1];
}

/** km/h a gust published as the maximum over `windowH` hours exceeds the gust at an instant (0 for an instant). */
export const gustWindowExcessKmh = (windowH: number): number => lerpAnchors(windowH, STAR_GUST_SUPPORT_ANCHORS);

/** Stars as stored: an exact 0.05 step at or below `r`. */
export const storedStars = (r: number): number => Math.floor(r * STORED_STEPS_PER_STAR + STAR_ROUNDING_EPSILON) / STORED_STEPS_PER_STAR;
/** Stars as shown: the half star at or below the stored value. */
export const shownStars = (stored: number): number => Math.floor(stored * SHOWN_STEPS_PER_STAR + STAR_ROUNDING_EPSILON) / SHOWN_STEPS_PER_STAR;

/** Rain cap for the model's rain class. */
const rainCap = (rainMmPerHour: number, resolving: boolean): number =>
  lerpAnchors(rainMmPerHour, resolving ? A.rainResolving : A.rainParameterised);

/**
 * Everything but rain and nearby storms, from one column. Wind and storm hazards are read from whatever
 * inputs exist before the thermal inputs gate the quality, so a known hazard survives a missing w* or night.
 * Thermal quality and stars require both `input.daylight` and `sunUp`; otherwise a rated column is `night`
 * (0★ when no hazard is present).
 */
export function rateStarColumn(input: StarRatingInput, model: StarModel, sunUp = true): StarColumn {
  return rateStarColumnWithLimits(input, model, sunUp);
}

/** Internal to the solver and the offline study. The published method always uses the configured limits. */
export function rateStarColumnWithLimits(input: StarRatingInput, model: StarModel, sunUp: boolean, limits?: {
  readonly lowKmh?: number; readonly gustKmh?: number; readonly ridgeKmh?: number; readonly clearKmh?: number; readonly columnKmh?: number; readonly strict?: boolean;
}): StarColumn {
  const out: StarColumn = { bits: KIND_UNAVAILABLE | (model.convectionResolving ? RESOLVING : 0), stars: 0, factor: factorIndex('no-thermals'), windHazard: -1, checks: 0 };
  const { terrainM: zM, thermalTopM: zT, thermalVelocityMps: w, wind10mMps, blMeanWindMps } = input;
  const rated = finite(zM) && finite(zT) && finite(w) && finite(wind10mMps) && finite(blMeanWindMps);
  const sunlit = input.daylight && sunUp;
  if (sunlit) out.bits |= DAY;

  const cuPot = finite(zT) && finite(input.surfaceLclM) ? zT - input.surfaceLclM : null;
  const odPot = finite(zT) && finite(input.mixedLayerLclM) ? zT - input.mixedLayerLclM : null;
  const rhTop = input.thermalTopRhPercent;

  // Wind in three bands: near the ground, near the terrain (with crest wind as relief rises) and clear above it.
  // On strong days the curves ease away from terrain; wind clear of mountain ridges eases halfway, fully once
  // the usable top is `ridgeClearFullM` above the ridge clearance.
  const m = clamp01((input.reliefM - P.mountainReliefStartM) / P.mountainReliefRampM);
  const kmh = (x: number | null) => finite(x) ? x * KPH_PER_MPS : 0;
  const wlow = kmh(input.lowWindMps), wnear = kmh(input.nearWindMps), wridge = Math.max(wnear, m * kmh(input.crestWindMps) + (1 - m) * wnear);
  const wclear = kmh(input.clearWindMps), wclearHazard = Math.max(wclear, kmh(input.clearHazardWindMps));

  // The hazard reads the source gust as published; the cap allows for an interval maximum's excess.
  const w10 = kmh(wind10mMps);
  const gust = finite(input.gust10mMps) ? input.gust10mMps * KPH_PER_MPS : null;
  const [[gustFirst], , [gustOff], [gustHalf]] = A.gust;
  const gale = P.galeKmh - P.mountainGaleReductionKmh * m;
  const lowCautionKmh = gale;
  const ridgeCautionKmh = gale;
  const clearCautionKmh = P.clearGaleKmh - P.mountainClearGaleReductionKmh * m;
  const columnCautionKmh = P.columnGaleKmh;
  const hardLowKmh = limits?.lowKmh ?? P.lowWindHazardKmh;
  const hardGustKmh = limits?.gustKmh ?? P.gustHazardKmh;
  const hardRidgeKmh = limits?.ridgeKmh ?? P.lowWindHazardKmh;
  const hardClearKmh = limits?.clearKmh ?? P.extremeAloftKmh;
  const hardColumnKmh = limits?.columnKmh ?? P.galeKmh;
  const strict = Boolean(limits?.strict);
  // A band whose wind is unknown or incomplete is missing data, like CAPE and gust: a check bit and the missing-data cap.
  const windMissing = Boolean(input.windProfileMissing) || input.lowWindMps === null || input.nearWindMps === null || input.clearWindMps === null
    || input.clearHazardWindMps === null || (m > 0 && input.crestWindMps === null);
  // Ordinary gale and >= 40 km/h gust exceedances set their check bit (surfaced as a ½★ caution on valid hours); hard 0★
  // hatching fires on severe/extreme gales, 10 m surface gales, full-column gales, or when an incomplete profile prevents softening.
  const surfaceGale = w10 >= Math.min(P.columnGaleKmh, hardLowKmh);
  const lowTriggered = surfaceGale || wlow >= Math.min(lowCautionKmh, hardLowKmh);
  const gustTriggered = gust !== null && gust >= Math.min(gustHalf, hardGustKmh);
  const ridgeTriggered = wridge >= Math.min(ridgeCautionKmh, hardRidgeKmh);
  const clearTriggered = wclearHazard >= Math.min(clearCautionKmh, hardClearKmh);
  const columnTriggered = wlow >= Math.min(columnCautionKmh, hardColumnKmh) && Math.max(wridge, wclearHazard) >= Math.min(columnCautionKmh, hardColumnKmh);
  const aloftTriggered = ridgeTriggered || clearTriggered || columnTriggered;
  let subInversionLoaded = false;
  let subInversionKmh: number | null = null;
  const getSubInversionKmh = (): number | null => {
    if (!subInversionLoaded) {
      subInversionLoaded = true;
      const raw = typeof input.subInversionWindMps === 'function' ? input.subInversionWindMps() : input.subInversionWindMps;
      subInversionKmh = finite(raw) ? raw * KPH_PER_MPS : null;
    }
    return subInversionKmh;
  };
  const isLowShielded = (): boolean => {
    const v = getSubInversionKmh();
    return v !== null && v < lowCautionKmh;
  };
  const isRidgeShielded = (): boolean => {
    const v = getSubInversionKmh();
    return v !== null && v < ridgeCautionKmh;
  };
  const clearHardFloorKmh = Math.min(hardRidgeKmh, hardClearKmh);
  const clearReach = clearTriggered && wclearHazard >= clearHardFloorKmh && wclearHazard < hardClearKmh
    && !windMissing && finite(zM) && input.clearWindReachM
    ? input.clearWindReachM(clearHardFloorKmh / KPH_PER_MPS) : null;
  const clearHighReach = !windMissing && finite(zM) && finite(clearReach)
    && clearReach >= Math.max(zM! + W.clearSoftMinAglM, input.ridgeM + W.clearSoftMinAglM);
  const hardLow = (strict || windMissing) ? lowTriggered : surfaceGale || (wlow >= hardLowKmh && (wlow >= P.extremeAloftKmh || !isLowShielded()));
  const hardGust = gust !== null && gust >= hardGustKmh;
  const hardRidge = (strict || windMissing) ? ridgeTriggered : (wridge >= hardRidgeKmh && (wridge >= P.extremeAloftKmh || !isRidgeShielded()));
  const hardClear = (strict || windMissing) ? clearTriggered : wclearHazard >= (clearHighReach ? hardClearKmh : Math.min(hardRidgeKmh, hardClearKmh));
  const hardColumn = (strict || windMissing) ? columnTriggered : (wlow >= hardColumnKmh && Math.max(wridge, wclearHazard) >= hardColumnKmh && !isLowShielded());
  const hardAloft = hardColumn || hardRidge || hardClear;
  out.checks = (lowTriggered ? STAR_CHECK_WIND_LOW : 0) | (gustTriggered ? STAR_CHECK_GUSTS : 0)
    | (aloftTriggered ? STAR_CHECK_WIND_ALOFT : 0) | (windMissing ? STAR_CHECK_WIND_PROFILE_MISSING : 0);
  out.hardChecks = ((hardLow || hardColumn) ? STAR_CHECK_WIND_LOW : 0) | (hardGust ? STAR_CHECK_GUSTS : 0)
    | (hardAloft ? STAR_CHECK_WIND_ALOFT : 0);
  if (hardLow) out.windHazard = factorIndex('wind-low');
  else if (hardGust) out.windHazard = factorIndex('gusts');
  else if (hardAloft) out.windHazard = factorIndex('wind-aloft');

  // Storms, continuous in cumulus depth and CAPE.
  const capeEff = finite(input.capeJkg) ? Math.max(0, input.capeJkg) * model.capeFactor : null;
  if (capeEff === null || gust === null) out.checks |= STAR_CHECK_HAZARD_INPUT_MISSING;
  let capC = MAX_STARS;
  if (capeEff !== null) {
    const g = cuPot === null ? 0 : clamp01((cuPot + P.stormCuOffsetM) / P.stormCuRampM);
    const gEff = Math.max(g, lerpAnchors(capeEff, A.stormCapeWeight));
    capC = MAX_STARS - gEff * (MAX_STARS - lerpAnchors(capeEff, A.stormCape));
    if (g >= P.stormGrowthMinimum && capeEff >= P.stormCapeJkg) out.bits |= STORM_READY;
    if (capeEff >= P.showersCapeJkg) out.bits |= SHOWERS_READY;
    if (capC <= P.unstableStars) out.bits |= UNSTABLE;
  }
  if (odPot !== null && odPot >= 0 && finite(rhTop) && rhTop >= P.stormTopHumidityPercent) out.bits |= MOIST_TOP;
  if (!rated) return out;
  if (!sunlit) { out.bits |= KIND_NIGHT; out.factor = factorIndex('night'); return out; }

  const view = { terrainM: zM, thermalTopM: zT, thermalVelocityMps: w, effectiveCloudLimitM: input.effectiveCloudLimitM };
  const top = starLiftTopM(view);
  const k = top === null ? 1 : clamp01(1 - (top - input.ridgeM - P.ridgeClearanceM) / P.ridgeClearFullM);
  const s = clamp01((w - P.windLeniencyStartMps) / P.windLeniencyRampMps);
  const windCap = (x: number, lenient: readonly (readonly [number, number])[], weight: number) =>
    weight * lerpAnchors(x, lenient) + (1 - weight) * lerpAnchors(x, A.wind);
  const capLow = lowTriggered ? 0 : windCap(wlow, A.lowWindLenient, s * (1 - m));
  const capAloft = aloftTriggered ? 0 : Math.min(windCap(wridge, A.climbWindLenient, s * (1 - m)), windCap(wclear, A.climbWindLenient, s * (1 - m * k / 2)));
  // Launch gust, less the source window's excess and convective gust; both taper out linearly over 24–36 km/h on raw
  // gust, so at 36 km/h and above every model reads the raw launch gust.
  const excess = gustWindowExcessKmh(model.gustWindowH);
  const convective = Math.min(P.convectiveGustKmhPerMps * Math.max(0, w), P.maximumConvectiveGustKmh);
  const taper = gust === null ? 0 : clamp01((gustOff - gust) / (gustOff - gustFirst));
  const capB = gustTriggered ? 0 : gust === null ? MAX_STARS : lerpAnchors(Math.max(wind10mMps * KPH_PER_MPS, gust - taper * (excess + convective)), A.gust);

  // Cumulus spreading into broken or overcast cloud.
  const d = odPot === null ? 0 : clamp01((odPot + P.spreadingOffsetM) / P.spreadingRampM);
  const capD = finite(rhTop) ? MAX_STARS - d * (MAX_STARS - lerpAnchors(rhTop, A.spreadingHumidity)) : MAX_STARS;

  // Stratiform low cloud, weighted to blue and weak-thermal hours. A fixed-pressure low-cloud band thins out smoothly
  // as surface pressure approaches its top; when low-band coverage is unconfirmed, saturated-layer deck evidence still
  // withholds 5★.
  const f = Math.max(clamp01(-(cuPot ?? 0) / P.blueCuRampM), clamp01((P.weakThermalMps - w) / P.weakThermalRampMps));
  const lowWeight = model.lowCloudTopHpa !== null && finite(input.surfacePressureHpa)
    ? clamp01((input.surfacePressureHpa - model.lowCloudTopHpa) / P.lowCloudPressureRampHpa) : 1;
  const lowConfirmed = finite(input.lowCloudPercent) ? lowWeight : 0;
  const rawF1 = finite(input.lowCloudPercent) ? lerpAnchors(input.lowCloudPercent, A.lowCloud) : MAX_STARS;
  const f1 = MAX_STARS - lowConfirmed * (MAX_STARS - rawF1);
  const f1Corroborate = lowConfirmed * rawF1 + (1 - lowConfirmed) * P.missingHazardDataStars;
  const f2 = finite(input.saturatedLayerM) ? lerpAnchors(input.saturatedLayerM - zM, A.saturatedLayer) : MAX_STARS;
  // Cover and a low saturated layer corroborate a deck even under strong thermals.
  const capF = Math.min(MAX_STARS - f * (MAX_STARS - Math.min(f1, f2)), Math.max(f1Corroborate, f2));
  const heightRefM = zM + P.heightReferenceRidgeShare * m * (input.ridgeM - zM);
  const baseDeckLimitM = top !== null ? Math.min(top, zM + DECK.maximumAglM) : zM + DECK.maximumAglM;
  const surfaceLclM = finite(input.surfaceLclM) ? input.surfaceLclM : null;
  const deckLimitM = top !== null && cuPot !== null && cuPot >= 0 && surfaceLclM !== null
    && surfaceLclM - heightRefM >= DECK.minimumCuLclAboveReferenceM && surfaceLclM - DECK.lclMarginM >= input.ridgeM
    ? Math.min(baseDeckLimitM, surfaceLclM - DECK.lclMarginM)
    : baseDeckLimitM;
  const confirmedLowDeck = lowConfirmed > 0 && finite(input.lowCloudPercent) && input.lowCloudPercent >= DECK.minimumLowCoverPercent
    && finite(input.saturatedLayerM) && input.saturatedLayerM < deckLimitM;
  const fallbackLowDeck = lowConfirmed === 0 && finite(input.cloudCoverTotalPercent) && input.cloudCoverTotalPercent >= DECK.fallbackTotalCoverPercent
    && finite(input.saturatedDeckM) && input.saturatedDeckM < deckLimitM;
  if (confirmedLowDeck || fallbackLowDeck) out.checks |= STAR_CHECK_LOW_CLOUD;
  // Missing CAPE, gust or wind never reads as calm, stable air.
  const capG = capeEff === null || gust === null || windMissing ? P.missingHazardDataStars : MAX_STARS;

  // Quality: climb and usable height above the terrain pilots fly from, part way from model ground to the ridges as
  // relief rises; whether there is usable lift at all is read above model ground.
  if (top === null || top <= zM) {
    out.bits |= KIND_NONE;
    out.factor = factorIndex(w > 0 && usableLiftTopM(view, P.sinkRateMps, false) !== null ? 'cloud-too-low' : 'no-thermals');
    return out;
  }
  const h = Math.max(0, top - heightRefM);
  const c = lerpAnchors(w * model.climbScale, A.climb), hs = lerpAnchors(h, A.height);
  const q = (WEAKER_SCORE_WEIGHT * Math.min(c, hs) + Math.max(c, hs)) / (WEAKER_SCORE_WEIGHT + 1);
  let cloud = cuPot === null ? 0 : P.cloudBonusStars * Math.max(-1, Math.min(1, cuPot / P.cloudScaleM));
  if (cloud > 0) cloud *= clamp01((h - (P.cloudBonusFullHeightM - P.cloudBonusRampM)) / P.cloudBonusRampM);
  const strong = m * lerpAnchors(w, A.strongThermal) + (1 - m) * lerpAnchors(w, A.strongThermalFlat);
  const quality = Math.min(MAX_STARS, Math.max(0, Math.min(q + cloud, strong)));
  const qualityFactor = strong < Math.min(MAX_STARS, q + cloud) ? 'strong-thermals' : c <= hs ? 'climb' : 'height';

  // Minimum in tie order: hazard-like caps, then wind, then quality.
  const caps: [number, StarFactor][] = [[capC, 'storms'], [capLow, 'wind-low'], [capAloft, 'wind-aloft'], [capB, 'gusts'], [capD, 'spreading-out'],
    [capF, 'low-cloud'], [capG, 'hazard-data-missing']];
  // A cap names the reason only when it is below quality (or a softened 0-cap caution ties a 0-quality thermal before the ½★ floor).
  let best: [number, StarFactor] = [quality, qualityFactor];
  for (const cap of caps) if (cap[0] < best[0] || (cap[0] === 0 && best[0] === 0 && best[1] === qualityFactor)) best = cap;
  out.bits |= KIND_RATED;
  out.stars = best[0];
  out.factor = factorIndex(best[1]);
  return out;
}

/** Top of usable lift for stars (sink-rate climb, cloud-capped), or null without thermals; also ends the clear wind band. */
export function starLiftTopM(view: SoaringViewInput): number | null {
  return (view.thermalVelocityMps ?? 0) > 0 ? usableLiftTopM(view, P.sinkRateMps, true) : null;
}

/** Storm, showers or rain hazard from the rain at the cell, or null. */
export function rainHazard(column: StarColumn, rainMmPerHour: number | null): StarFactor | null {
  if (rainMmPerHour === null) return null;
  if ((column.bits & STORM_READY) && (rainMmPerHour >= P.stormRainMmPerHour || ((column.bits & MOIST_TOP) && rainMmPerHour >= P.stormMoistRainMmPerHour))) return 'storm';
  if ((column.bits & SHOWERS_READY) && rainMmPerHour >= P.showersRainMmPerHour) return 'showers';
  return rainMmPerHour >= P.rainHazardMmPerHour ? 'rain' : null;
}

/**
 * A thunderstorm at any hour: rain (`rainHazard`'s neighbourhood rain) with the largest bolt CAPE within `capeRadiusM`
 * past the grid class's threshold (`STORM_BOLT_PARAMETERS`).
 */
export const stormBolt = (rainMmPerHour: number, capeNearJkg: number, model: Pick<StarModel, 'convectionResolving'>): boolean =>
  rainMmPerHour >= B.rainMmPerHour && capeNearJkg >= (model.convectionResolving ? B.resolvingCapeJkg : B.parameterisedCapeJkg);

/**
 * Dry lightning at any hour (models with `lightningThreat`, e.g. RRFS): rain below `rainMmPerHour`, model lightning
 * within `lightningRadiusM` at least `dryLtngMinimum`, and largest bolt CAPE within `capeRadiusM` at least `dryCapeJkg`.
 */
export const dryLightningBolt = (rainMmPerHour: number, ltngNear: number, capeNearJkg: number): boolean =>
  rainMmPerHour < B.rainMmPerHour && ltngNear >= B.dryLtngMinimum && capeNearJkg >= B.dryCapeJkg;

/**
 * Completes a column with its rain (the neighbourhood maximum on convection-resolving models;
 * null when missing), storms around it (`near` 2 within the dilation radius, 1 within the ring) and whether the cell
 * holds a storm bolt (`stormBolt`), which is its storm at every hour.
 */
export function finishStarRating(column: StarColumn, rainMmPerHour: number | null, near: StormProximity, bolt = false): StarRating {
  const kind = column.bits & KIND_MASK;
  const capE = rainMmPerHour === null ? MAX_STARS : rainCap(rainMmPerHour, (column.bits & RESOLVING) !== 0);
  const hazard = bolt ? 'storm' : rainHazard(column, rainMmPerHour);
  const flags = (hazard === 'storm' || hazard === 'showers' || near > 0 ? STAR_FLAG_STORM : 0)
    | (column.bits & UNSTABLE ? STAR_FLAG_UNSTABLE : 0) | (hazard === 'rain' || capE <= P.wetStars ? STAR_FLAG_WET : 0);
  const windHazard = column.windHazard >= 0 ? STAR_FACTORS[column.windHazard]! : null;
  const hazardFactor = hazard ?? (near === STORM_NEAR ? 'storm-nearby' : windHazard);
  const windMask = STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_WIND_ALOFT;
  const baseChecks = hazardFactor && column.hardChecks !== undefined
    ? (column.checks & ~windMask) | (column.hardChecks & windMask)
    : column.checks;
  const checks = baseChecks | (rainMmPerHour === null ? STAR_CHECK_HAZARD_INPUT_MISSING : 0);
  if (hazardFactor) return { status: 'hazard', stars: 0, factor: hazardFactor, flags, checks };
  if (kind === KIND_NIGHT) return { status: 'valid', stars: 0, factor: 'night', flags, checks };
  if (kind === KIND_UNAVAILABLE) return { status: 'unavailable', stars: null, factor: null, flags: 0, checks: 0 };
  if (kind === KIND_NONE) return { status: 'valid', stars: 0, factor: STAR_FACTORS[column.factor]!, flags, checks };
  const caps: [number, StarFactor][] = [[capE, 'rain'], [near === STORM_RING ? P.stormRingStars : MAX_STARS, 'storm-nearby'],
    [rainMmPerHour === null ? P.missingHazardDataStars : MAX_STARS, 'hazard-data-missing']];
  let best: [number, StarFactor] = [column.stars, STAR_FACTORS[column.factor]!];
  for (const cap of caps) if (cap[0] < best[0]) best = cap;
  return { status: 'valid', stars: storedStars(Math.max(P.minimumStars, best[0])), factor: best[1], flags, checks };
}

/** Reason code: factor index in the low 5 bits, weather flags in bits 5–7, check bits from bit 8 (star method v8+). */
export const starReasonCode = (rating: StarRating): number | null =>
  rating.factor === null ? null : factorIndex(rating.factor) + (rating.flags << STAR_REASON_FLAG_SHIFT) + (rating.checks << STAR_REASON_CHECK_SHIFT);
/** `checks` is 0 on builds before star method v8, which carry no check bits: there it means unknown, not none. */
export function decodeStarReason(code: number): { factor: StarFactor | null; flags: number; checks: number } {
  return { factor: STAR_FACTORS[code & FACTOR_MASK] ?? null, flags: (code >> STAR_REASON_FLAG_SHIFT) & FLAG_MASK, checks: code >> STAR_REASON_CHECK_SHIFT };
}
